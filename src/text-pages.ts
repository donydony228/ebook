import type { Block, Book, BookContent, Position } from '../shared/book';
import { activeAppearance } from './appearance';
import { progressScale, textLength } from './progress';
import type { TextPosition } from './reader';
import type { createStorage } from './storage';
import { button, h } from './ui';

/** 捲動時隔多久回報一次位置，毫秒 */
const REPORT_EVERY = 500;

/** 一種翻頁方式。工具列、滑桿與滑動由 reader.ts 處理，兩種方式共用 */
export interface Pages<P extends Position = Position> {
  el: HTMLElement;
  /** 從 0 起算；重排模式以章計，原頁模式以全書計 */
  page(): number;
  pageCount(): number;
  atStart(): boolean;
  atEnd(): boolean;
  position(): P;
  goTo(position: P): void;
  /** 呼叫前須確認不在書首、書末 */
  next(): void;
  prev(): void;
  /** 跟著手指移動；放開後以 settle 彈回 */
  drag(x: number): void;
  settle(): void;
  /** 全書比例與位置互相換算 */
  fractionOf(position: P): number;
  positionAt(fraction: number): P;
  /** 滑桿一格的比例 */
  step: number;
  titleOf(position: P): string;
  /** 內容或尺寸改變後重新排版，停在同一個位置 */
  layout(): void;
  /** 回傳 true 代表已處理 */
  onKey?(e: KeyboardEvent): boolean;
  /** 正在使用上下捲動 */
  scrolling?(): boolean;
  /** 已捲到本章末尾 */
  atBottom?(): boolean;
  destroy(): void;
}

const TAGS = { paragraph: 'p', listItem: 'p', quote: 'blockquote', code: 'pre' } as const;

/** 元素內的文字與各 span 相接的結果完全一致，字元偏移才對得上；清單符號因此放在 CSS */
function renderBlock(block: Block): HTMLElement {
  if (block.type === 'divider') return h('hr');
  if (block.type === 'image')
    return h('img', { alt: block.alt, decoding: 'async', attrs: { 'data-image': block.imageId } });
  const spans = block.spans.map(({ text, bold, italic }) => {
    const inner = italic ? h('i', {}, text) : text;
    return bold ? h('b', {}, inner) : inner;
  });
  if (block.type === 'heading') return h(`h${block.level}`, {}, ...spans);
  const el = h(TAGS[block.type], {}, ...spans);
  if (block.type === 'listItem') {
    el.className = 'reader__item';
    el.dataset.marker = block.marker;
    el.style.setProperty('--depth', `${block.depth}`);
  }
  return el;
}

/** 重排模式。一次只排版一章，以 CSS 多欄切成頁，或整章上下捲動。 */
export function textPages(options: {
  book: Book;
  content: BookContent;
  storage: Pick<ReturnType<typeof createStorage>, 'getFile'>;
  /** 重新排版後觸發，頁數可能改變 */
  onLayout: () => void;
  /** 使用者捲動時觸發，已限制頻率 */
  onScroll: () => void;
  onChapter: (direction: 'next' | 'prev') => void;
}): Pages<TextPosition> {
  const { book, content, storage } = options;
  const { chapters } = content;
  /** 目前頁面的開頭。改變尺寸時不更新，來回縮放才不會逐漸偏移 */
  let anchor: TextPosition = { kind: 'text', chapter: 0, block: 0, offset: 0 };
  let page = 0;
  /** 0 代表還沒量過 */
  let pageCount = 0;
  let imageUrls: string[] = [];

  /** 上下捲動。此時「頁」的位置以捲動距離（px）表示，與分頁共用同一套換算 */
  let scroll = false;
  /** 捲動位置與 anchor 那一行的差距，重新排版後才不會跳動 */
  let shift = 0;
  /** 上次處理過的捲動位置，用來分辨使用者的捲動與程式的定位 */
  let seen = 0;
  /** 上次排版的尺寸；尺寸剛改變時瀏覽器可能自行移動捲動位置 */
  let size = '';
  let report: ReturnType<typeof setTimeout> | undefined;

  const flow = h('article', { className: 'reader__flow' });
  const before = button({ label: '上一章', onClick: () => options.onChapter('prev') });
  const after = button({
    label: '下一章',
    variant: 'primary',
    onClick: () => options.onChapter('next'),
  });
  const turns = h('nav', { className: 'reader__turns', ariaLabel: '章節' }, before, after);
  const el = h('div', { className: 'reader__view', tabIndex: -1 }, flow, turns);

  // ---- 頁面與閱讀位置的換算 ----

  const gap = () => Number.parseFloat(getComputedStyle(flow).columnGap);
  /** 相鄰兩頁的水平距離 */
  const pageStep = () => flow.getBoundingClientRect().width + gap();
  const pageAt = (rect: DOMRect | undefined) =>
    rect && scroll
      ? rect.top - flow.getBoundingClientRect().top
      : rect
        ? Math.floor((rect.left - flow.getBoundingClientRect().left + gap() / 2) / pageStep())
        : undefined;

  /** 共用一個：WebKit 會追蹤每個未回收的 Range，翻很多頁後會拖慢所有 DOM 操作 */
  const range = document.createRange();

  /** 某個字所在的頁；沒有顯示寬度的字（如被合併的空白）往後找 */
  function pageOfCharacter(block: Element, offset: number): number | undefined {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let before = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.nodeValue?.length ?? 0;
      for (let i = Math.max(0, offset - before); i < length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const found = pageAt(range.getClientRects()[0]);
        if (found !== undefined) return found;
      }
      before += length;
    }
    return undefined;
  }

  const startPage = (block: Element) => pageAt(block.getClientRects()[0]) ?? 0;

  function pageOf({ block, offset }: TextPosition): number {
    const target = flow.children[block];
    if (!target) return 0;
    return (offset > 0 ? pageOfCharacter(target, offset) : undefined) ?? startPage(target);
  }

  /** 第一個讓 test 成立的索引；沒有則為 length。test 須由 false 單調變為 true */
  function firstIndex(length: number, test: (index: number) => boolean): number {
    let low = 0;
    let high = length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (test(middle)) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  const bottomOf = (block: Element) =>
    block.getBoundingClientRect().bottom - flow.getBoundingClientRect().top;

  function positionOf(target: number): TextPosition {
    const { chapter } = anchor;
    const blocks = flow.children;
    const next = firstIndex(blocks.length, (i) => startPage(blocks[i] as Element) >= target);
    // 前一個區塊可能延續到這一頁
    const spanning = blocks[next - 1];
    const length = spanning?.textContent?.length ?? 0;
    if (spanning && target > 0) {
      const offset = firstIndex(
        length,
        (i) => (pageOfCharacter(spanning, i) ?? Number.POSITIVE_INFINITY) >= target,
      );
      if (offset < length && pageOfCharacter(spanning, offset) !== undefined)
        return { kind: 'text', chapter, block: next - 1, offset };
      // 捲到圖片中間時停在這張圖片，不跳到後面的文字
      if (scroll && spanning.matches('img') && bottomOf(spanning) > target + 1)
        return { kind: 'text', chapter, block: next - 1, offset: 0 };
    }
    return {
      kind: 'text',
      chapter,
      block: Math.min(next, Math.max(0, blocks.length - 1)),
      offset: 0,
    };
  }

  // ---- 顯示 ----

  function releaseImages() {
    for (const url of imageUrls) URL.revokeObjectURL(url);
    imageUrls = [];
  }

  async function loadImage(img: HTMLImageElement) {
    const blob = await storage
      .getFile(book.id, `image:${img.dataset.image}`)
      .catch(() => undefined);
    if (!blob || !img.isConnected) return; // 讀不到時顯示替代文字
    const url = URL.createObjectURL(blob);
    imageUrls.push(url);
    img.src = url;
  }

  function renderChapter(chapter: number) {
    releaseImages();
    flow.replaceChildren(...(chapters[chapter]?.blocks ?? []).map(renderBlock));
    for (const img of flow.querySelectorAll('img')) loadImage(img);
    before.hidden = chapter === 0;
    after.hidden = chapter >= chapters.length - 1;
  }

  function slide(animate: boolean, offset = 0) {
    flow.classList.toggle('is-turning', animate);
    flow.style.translate = `${offset - page * pageStep()}px`;
  }

  const sizeNow = () => `${el.clientWidth}×${el.clientHeight}`;
  const atBottom = () => el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
  function scrollTo(top: number) {
    if (Math.abs(el.scrollTop - top) >= 1) el.scrollTop = top; // 不必要的寫入會打斷 iPhone 的慣性捲動
    seen = el.scrollTop;
  }
  /** 依目前的捲動位置更新閱讀位置 */
  function track() {
    seen = el.scrollTop;
    anchor = positionOf(seen - 1); // 捲動位置會四捨五入，容許 1px 誤差
    shift = seen - pageOf(anchor);
  }
  function onScroll() {
    if (!scroll || sizeNow() !== size || Math.abs(el.scrollTop - seen) < 1) return;
    track();
    report ??= setTimeout(() => {
      report = undefined;
      options.onScroll();
    }, REPORT_EVERY);
  }

  function showPage(target: number, animate = false) {
    page = Math.min(Math.max(0, target), pageCount - 1);
    slide(animate);
  }

  function layout() {
    if (!el.isConnected) return; // 還沒放進畫面，量不到尺寸
    const wanted = activeAppearance().flow === 'scroll';
    if (wanted !== scroll) {
      scroll = wanted;
      shift = 0;
      el.scrollTop = 0;
      el.classList.toggle('is-scroll', scroll);
      flow.classList.remove('is-turning');
      flow.style.translate = '';
    }
    if (scroll) {
      size = sizeNow();
      pageCount = Math.max(1, Math.ceil(el.scrollHeight / Math.max(1, el.clientHeight)));
      scrollTo(pageOf(anchor) + shift);
      return options.onLayout();
    }
    pageCount = Math.max(1, Math.round((flow.scrollWidth + gap()) / pageStep()));
    showPage(pageOf(anchor));
    options.onLayout();
  }

  function openChapter(chapter: number, target: 'first' | 'last') {
    anchor = { kind: 'text', chapter, block: 0, offset: 0 };
    shift = 0;
    renderChapter(chapter);
    layout();
    if (target === 'first') return;
    if (scroll) scrollBy(el.scrollHeight);
    else turnTo(pageCount - 1);
  }
  function scrollBy(distance: number) {
    scrollTo(el.scrollTop + distance);
    track();
  }
  /** 捲動一個畫面，保留約兩行方便接續 */
  const screen = () =>
    Math.max(40, el.clientHeight - 2 * Number.parseFloat(getComputedStyle(flow).lineHeight));

  function turnTo(target: number, animate = false) {
    showPage(target, animate);
    anchor = positionOf(page);
  }

  /** 剛打開就翻頁時可能還沒排版，會把第一頁誤認成最後一頁，並記錄為讀完 */
  function measure() {
    if (!pageCount) layout();
  }

  // 首次放進畫面時也會觸發，那時才量得到尺寸
  const resized = new ResizeObserver(layout);
  resized.observe(el);
  // load 不會冒泡，所以在擷取階段監聽；圖片載入後才知道高度
  flow.addEventListener('load', layout, true);
  el.addEventListener('scroll', onScroll, { passive: true });

  return {
    el,
    page() {
      if (!scroll) return page;
      return atBottom()
        ? pageCount - 1
        : Math.min(pageCount - 1, Math.max(0, Math.floor(el.scrollTop / el.clientHeight)));
    },
    pageCount: () => Math.max(1, pageCount),
    atStart() {
      measure();
      return (scroll ? el.scrollTop < 1 : page === 0) && anchor.chapter === 0;
    },
    atEnd() {
      measure();
      return (scroll ? atBottom() : page >= pageCount - 1) && anchor.chapter >= chapters.length - 1;
    },
    position: () => ({ ...anchor }),
    /** 位置失效時退到同章開頭；章節也不存在時退到書首 */
    goTo(position) {
      const chapter = chapters[position.chapter] ? position.chapter : 0;
      const block = chapters[position.chapter]?.blocks[position.block];
      const valid = block && position.offset < Math.max(1, textLength(block));
      renderChapter(chapter);
      anchor = valid ? { ...position } : { kind: 'text', chapter, block: 0, offset: 0 };
      shift = 0;
      layout();
    },
    next() {
      if (scroll && !atBottom()) scrollBy(screen());
      else if (!scroll && page < pageCount - 1) turnTo(page + 1, true);
      else openChapter(anchor.chapter + 1, 'first');
    },
    prev() {
      if (scroll && el.scrollTop >= 1) scrollBy(-screen());
      else if (!scroll && page > 0) turnTo(page - 1, true);
      else openChapter(anchor.chapter - 1, 'last');
    },
    drag(x) {
      if (scroll) return;
      const more = x < 0 ? page < pageCount - 1 : page > 0;
      slide(false, more ? x : x / 3); // 本章沒有下一頁可露出時，移動得較少
    },
    settle() {
      if (!scroll) slide(true);
    },
    scrolling: () => scroll,
    atBottom,
    ...progressScale(content),
    step: 0.001, // 長篇小說的百分之一就有二十多頁
    titleOf: ({ chapter }) => chapters[chapter]?.title || book.title,
    layout,
    destroy() {
      if (report !== undefined) {
        clearTimeout(report);
        if (el.isConnected) options.onScroll(); // 最後一段捲動還沒回報
      }
      resized.disconnect();
      releaseImages();
      el.remove();
    },
  };
}
