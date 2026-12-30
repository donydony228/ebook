import type { Book, BookContent, Position, TocEntry } from '../shared/book';
import { ImportError } from './import';
import type { TextPosition } from './reader';
import type { createStorage } from './storage';
import type { Pages } from './text-pages';
import { button, emptyState, h } from './ui';

export type PagePosition = Extract<Position, { kind: 'page' }>;

const MAX_ZOOM = 5;
const DOUBLE_TAP_ZOOM = 2.5;
/** 毫秒；等待可能的第二下 */
const DOUBLE_TAP_WAIT = 250;
/** iPhone 的單張畫布上限約 1,670 萬像素，超過會變成空白 */
const MAX_CANVAS_PIXELS = 16_000_000;

/** 重排位置對應的原頁；沒有來源頁的區塊（如補上的標題）往前找 */
export function toPage({ chapters }: BookContent, position: TextPosition): PagePosition {
  for (let c = position.chapter; c >= 0; c--) {
    const blocks = chapters[c]?.blocks ?? [];
    for (let b = c === position.chapter ? position.block : blocks.length - 1; b >= 0; b--) {
      const page = blocks[b]?.page;
      if (page !== undefined) return { kind: 'page', page };
    }
  }
  return { kind: 'page', page: 0 };
}

/** 原頁對應的重排位置；這一頁沒有文字時取前面最接近的一段 */
export function toText({ chapters }: BookContent, { page }: PagePosition): TextPosition {
  let found: TextPosition = { kind: 'text', chapter: 0, block: 0, offset: 0 };
  for (const [chapter, { blocks }] of chapters.entries())
    for (const [block, { page: from = 0 }] of blocks.entries()) {
      if (from > page) return found;
      found = { kind: 'text', chapter, block, offset: 0 };
      if (from === page) return found;
    }
  return found;
}

export const toPageToc = (content: BookContent): TocEntry[] =>
  content.toc.map((entry) =>
    entry.target.kind === 'text' ? { ...entry, target: toPage(content, entry.target) } : entry,
  );

type Pdf = Awaited<ReturnType<typeof import('./parsers/pdf')['openPdf']>>;
interface Sheet {
  el: HTMLElement;
  /** 已繪製的像素倍率；0 代表尚未完成 */
  drawn: number;
}

/** 原頁模式。只繪製目前與前後各一頁，其餘立即釋放，長篇掃描檔才不會耗盡記憶體 */
export function pdfPages(options: {
  book: Book;
  content: BookContent;
  storage: Pick<ReturnType<typeof createStorage>, 'getFile'>;
  onLayout: () => void;
  /** 點一下；放大時也會觸發 */
  onTap: (x: number, zoomed: boolean) => void;
}): Pages<PagePosition> {
  const { book, storage } = options;
  const count = Math.max(1, book.pageCount ?? 1);
  const last = Math.max(1, count - 1);
  const toc = toPageToc(options.content);

  let page = 0;
  let pdf: Pdf | undefined;
  let destroyed = false;
  /** 頁面的寬高比；繪製前先用上一張的比例佔位 */
  let aspect = 0.7;
  const sheets = new Map<number, Sheet>();

  const strip = h('div', { className: 'pdf__strip' });
  const el = h(
    'div',
    { className: 'pdf', tabIndex: -1, role: 'group', ariaLabel: 'PDF 原頁' },
    strip,
  );

  // ---- 縮放：x、y 是紙張左上角在畫面上的位置 ----

  let zoom = 1;
  let x = 0;
  let y = 0;

  const fitted = (ratio: number) => {
    const width = Math.min(el.clientWidth, el.clientHeight * ratio);
    return { width, height: width / ratio };
  };
  function transform() {
    const sheet = sheets.get(page)?.el;
    if (!sheet) return;
    const place = (view: number, size: number, at: number) =>
      size <= view ? (view - size) / 2 : Math.min(0, Math.max(view - size, at));
    x = place(el.clientWidth, sheet.offsetWidth * zoom, x);
    y = place(el.clientHeight, sheet.offsetHeight * zoom, y);
    sheet.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
    el.classList.toggle('is-zoomed', zoom > 1);
  }
  /** 以畫面上的某一點為中心縮放 */
  function zoomTo(next: number, atX: number, atY: number) {
    const to = Math.min(MAX_ZOOM, Math.max(1, next));
    x = atX - ((atX - x) * to) / zoom;
    y = atY - ((atY - y) * to) / zoom;
    zoom = to;
    transform();
  }
  function resetZoom() {
    zoom = 1;
    transform();
  }

  // ---- 繪製 ----

  function size(sheet: HTMLElement, ratio: number) {
    const { width, height } = fitted(ratio);
    sheet.style.width = `${width}px`;
    sheet.style.height = `${height}px`;
    sheet.style.transform = `translate(${(el.clientWidth - width) / 2}px, ${(el.clientHeight - height) / 2}px)`;
  }

  function release(n: number) {
    const sheet = sheets.get(n);
    if (!sheet) return;
    for (const canvas of sheet.el.querySelectorAll('canvas')) canvas.width = 0; // Safari 不會立刻回收
    sheet.el.parentElement?.remove();
    sheets.delete(n);
  }

  function place() {
    const wanted = [page, page + 1, page - 1].filter((n) => n >= 0 && n < count);
    for (const n of sheets.keys()) if (!wanted.includes(n)) release(n);
    for (const n of wanted) {
      if (sheets.has(n)) continue;
      const sheet = h('div', { className: 'pdf__sheet', role: 'img', ariaLabel: `第 ${n + 1} 頁` });
      const slot = h('div', { className: 'pdf__slot' }, sheet);
      slot.style.left = `${n * 100}%`;
      strip.append(slot);
      size(sheet, aspect);
      sheets.set(n, { el: sheet, drawn: 0 });
    }
    for (const [n, { el: sheet }] of sheets) sheet.ariaHidden = n === page ? null : 'true';
    draw();
  }

  let drawing = false;
  let stop: (() => void) | undefined;
  /** 一次畫一頁，目前這頁優先；翻得很快時中間的頁直接略過 */
  async function draw() {
    if (drawing) return;
    drawing = true;
    try {
      for (let drawnPages = 1; pdf && !destroyed && el.clientWidth > 0; drawnPages++) {
        const wanted = [page, page + 1, page - 1]
          .map((n) => ({
            n,
            sheet: sheets.get(n),
            target: devicePixelRatio * (n === page ? zoom : 1),
          }))
          .find(({ sheet, target }) => sheet && sheet.drawn < target);
        if (!wanted?.sheet) return;
        await drawPage(pdf, wanted.n, wanted.sheet, wanted.target);
        // 字體與圖片會留在 PDF.js 裡，定期清掉
        if (!destroyed && drawnPages % 20 === 0) await pdf.pdf.cleanup();
      }
    } catch {
      if (!destroyed) fail(); // Worker 停止運作
    } finally {
      drawing = false;
    }
  }
  async function drawPage({ pdf, wait }: Pdf, n: number, sheet: Sheet, target: number) {
    const canvas = h('canvas');
    const unwanted = () => sheets.get(n) !== sheet;
    try {
      const source = await wait(pdf.getPage(n + 1));
      if (unwanted()) return;
      const base = source.getViewport({ scale: 1 });
      aspect = base.width / base.height;
      if (sheet.drawn === 0) {
        size(sheet.el, aspect);
        if (n === page) transform();
      }
      const { width, height } = fitted(aspect);
      const density = Math.min(target, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
      const viewport = source.getViewport({ scale: (width * density) / base.width });
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const task = source.render({ canvas, viewport });
      stop = () => task.cancel();
      await wait(task.promise);
      source.cleanup();
      if (unwanted()) return;
      for (const old of sheet.el.querySelectorAll('canvas')) old.width = 0;
      sheet.el.replaceChildren(canvas);
      sheet.drawn = target;
    } catch (error) {
      if (destroyed || error instanceof ImportError) throw error;
      if (unwanted()) return;
      sheet.drawn = Number.POSITIVE_INFINITY; // 不重試，其他頁仍可閱讀
      sheet.el.replaceChildren(h('p', { className: 'pdf__failed' }, '這一頁無法顯示'));
    } finally {
      stop = undefined;
      if (!canvas.isConnected) canvas.width = 0;
    }
  }

  function fail() {
    pdf?.close();
    pdf = undefined;
    el.append(
      emptyState({
        icon: 'warning',
        title: '無法顯示原頁',
        body: '請檢查網路，或重新匯入這本書。',
        action: button({ label: '再試一次', onClick: load }),
      }),
    );
  }

  async function load() {
    el.querySelector('.empty')?.remove();
    el.ariaBusy = 'true';
    try {
      const [file, { openPdf }] = await Promise.all([
        storage.getFile(book.id, 'original'),
        import('./parsers/pdf'),
      ]);
      if (!file) throw new Error('沒有原檔');
      const opened = await openPdf(file, async () => {
        if (destroyed) throw new Error('已關閉');
      });
      if (destroyed) return opened.close();
      pdf = opened;
      draw();
    } catch {
      if (!destroyed) fail();
    } finally {
      el.ariaBusy = null;
    }
  }

  function slide(animate: boolean, offset = 0) {
    strip.classList.toggle('is-turning', animate);
    strip.style.translate = `calc(${-page * 100}% + ${offset}px)`;
  }
  function show(target: number, animate = false) {
    resetZoom();
    page = Math.min(Math.max(0, target), count - 1);
    slide(animate);
    if (!sheets.has(page)) stop?.(); // 已經翻過頭，不必畫完
    place();
    transform();
  }

  function layout() {
    if (!el.isConnected || el.clientWidth === 0) return;
    for (const n of [...sheets.keys()]) release(n);
    show(page);
    options.onLayout();
  }

  // ---- 手勢。沒有放大時的單指滑動留給 reader.ts 翻頁 ----

  const pointers = new Map<number, { x: number; y: number }>();
  let moved = false;
  let start = { x: 0, y: 0 };
  const local = (e: { clientX: number; clientY: number }) => {
    const box = el.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return a && b
      ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) }
      : undefined;
  };

  el.addEventListener('pointerdown', (e) => {
    if ((e.target as Element).closest('button')) return;
    if (e.isPrimary) {
      pointers.clear(); // 前一次的放開事件可能遺失
      moved = false;
      start = local(e);
    } else moved = true;
    pointers.set(e.pointerId, local(e));
    if (zoom > 1) {
      if (e.pointerType === 'mouse') el.setPointerCapture(e.pointerId);
      e.stopPropagation();
    }
  });
  el.addEventListener('pointermove', (e) => {
    const from = pointers.get(e.pointerId);
    if (!from) return;
    const to = local(e);
    if (Math.hypot(to.x - start.x, to.y - start.y) > 8) moved = true;
    const before = spread();
    pointers.set(e.pointerId, to);
    const after = spread();
    if (before && after) {
      x += after.x - before.x;
      y += after.y - before.y;
      zoomTo((zoom * after.distance) / Math.max(1, before.distance), after.x, after.y);
    } else if (zoom > 1) {
      x += to.x - from.x;
      y += to.y - from.y;
      transform();
    } else return;
    e.stopPropagation();
  });
  const release1 = (e: PointerEvent) => {
    const pinched = pointers.size > 1;
    if (!pointers.delete(e.pointerId)) return;
    if (zoom > 1 || pinched) e.stopPropagation();
    if (pinched && zoom < 1.05) resetZoom();
    if (pinched) draw(); // 以新的倍率重畫，字才清楚
  };
  el.addEventListener('pointerup', release1);
  el.addEventListener('pointercancel', release1);

  let tapped: ReturnType<typeof setTimeout> | undefined;
  el.addEventListener('click', (e) => {
    if ((e.target as Element).closest('button')) return;
    e.stopPropagation();
    if (moved) return;
    if (tapped !== undefined) {
      clearTimeout(tapped);
      tapped = undefined;
      const at = local(e);
      zoomTo(zoom > 1 ? 1 : DOUBLE_TAP_ZOOM, at.x, at.y);
      draw();
      return;
    }
    tapped = setTimeout(() => {
      tapped = undefined;
      options.onTap(e.clientX, zoom > 1);
    }, DOUBLE_TAP_WAIT);
  });

  let wheeled: ReturnType<typeof setTimeout> | undefined;
  el.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && zoom === 1) return;
      e.preventDefault();
      if (e.ctrlKey) {
        const at = local(e); // 觸控板的雙指縮放
        zoomTo(zoom * Math.exp(-e.deltaY / 100), at.x, at.y);
      } else {
        x -= e.deltaX;
        y -= e.deltaY;
        transform();
      }
      clearTimeout(wheeled);
      wheeled = setTimeout(draw, 150);
    },
    { passive: false },
  );

  const resized = new ResizeObserver(layout);
  resized.observe(el);
  load();

  return {
    el,
    page: () => page,
    pageCount: () => count,
    atStart: () => page === 0,
    atEnd: () => page === count - 1,
    position: () => ({ kind: 'page', page }),
    goTo(position) {
      show(position.page);
      options.onLayout();
    },
    next: () => show(page + 1, true),
    prev: () => show(page - 1, true),
    drag: (offset) =>
      slide(false, (offset < 0 ? page < count - 1 : page > 0) ? offset : offset / 3),
    settle: () => slide(true),
    fractionOf: (position) => position.page / last,
    positionAt: (fraction) => ({
      kind: 'page',
      page: Math.min(count - 1, Math.round(fraction * last)),
    }),
    step: 1 / last,
    titleOf(position) {
      let title = '';
      for (const entry of toc)
        if (entry.target.kind === 'page' && entry.target.page <= position.page) title = entry.title;
      return title || book.title;
    },
    layout,
    onKey(e) {
      const center = [el.clientWidth / 2, el.clientHeight / 2] as const;
      const by = 80;
      const pan = {
        ArrowLeft: [by, 0],
        ArrowRight: [-by, 0],
        ArrowUp: [0, by],
        ArrowDown: [0, -by],
      };
      const move = pan[e.key as keyof typeof pan];
      if (e.key === '+' || e.key === '=') zoomTo(zoom * 1.5, ...center);
      else if (e.key === '-') zoomTo(zoom / 1.5, ...center);
      else if (e.key === '0') resetZoom();
      else if (move && zoom > 1) {
        x += move[0] ?? 0;
        y += move[1] ?? 0;
        transform();
      } else return false;
      draw();
      return true;
    },
    destroy() {
      destroyed = true;
      clearTimeout(tapped);
      clearTimeout(wheeled);
      resized.disconnect();
      stop?.();
      for (const n of [...sheets.keys()]) release(n);
      pdf?.close();
      el.remove();
    },
  };
}
