import type { Block, Book, BookContent, Position } from '../shared/book';
import { openAppearance } from './appearance';
import { progressScale, textLength } from './progress';
import './reader.css';
import type { createStorage } from './storage';
import { openToc } from './toc';
import { button, h, slider, toast } from './ui';

export type TextPosition = Extract<Position, { kind: 'text' }>;

/** 從這個距離內開始的滑動留給 iPhone 的返回手勢 */
const SYSTEM_EDGE = 24;
const SWIPE_DISTANCE = 40;
/** 滑桿以千分之一為一格：長篇小說的百分之一就有二十多頁 */
const SCALE = 1000;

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

/** 分頁閱讀畫面。一次只排版一章，以 CSS 多欄切成頁。 */
export function reader(options: {
  book: Book;
  content: BookContent;
  storage: Pick<ReturnType<typeof createStorage>, 'getFile'>;
  position?: TextPosition;
  /** 使用者移動到新位置後觸發；開書與改變尺寸不算。fraction 為 0 到 1，最後一頁為 1 */
  onMove?: (position: TextPosition, fraction: number) => void;
  onClose: () => void;
}) {
  const { book, content, storage } = options;
  const { chapters } = content;
  const { fractionOf, positionAt } = progressScale(content);
  /** 目前頁面的開頭。改變尺寸時不更新，來回縮放才不會逐漸偏移 */
  let anchor: TextPosition = { kind: 'text', chapter: 0, block: 0, offset: 0 };
  let page = 0;
  let pageCount = 1;
  let imageUrls: string[] = [];

  const flow = h('article', { className: 'reader__flow' });
  const view = h('div', { className: 'reader__view', tabIndex: -1 }, flow);
  const label = (props = {}) =>
    h('p', { className: 'reader__label text-sub', ...props }, h('span'), h('span'));
  const foot = label({ role: 'status' });
  const barLabel = label();
  const back = button({
    label: '返回書庫',
    icon: 'back',
    iconOnly: true,
    onClick: options.onClose,
  });
  let closeSheet: (() => void) | undefined;
  const contents = button({
    label: '目錄',
    icon: 'list',
    iconOnly: true,
    onClick: () => {
      closeSheet = openToc({ toc: content.toc, position: anchor, onSelect });
    },
  });
  const appearance = button({
    label: '閱讀外觀',
    icon: 'text',
    iconOnly: true,
    onClick: () => {
      closeSheet = openAppearance(layout);
    },
  });
  /** 滑桿選的值。拖曳中與跳轉後都維持它，直到用其他方式移動 */
  let chosen: number | undefined;
  let beforeChoosing = anchor;
  const seek = slider({
    label: '閱讀進度',
    min: 0,
    max: SCALE,
    value: 0,
    format: (value) => `${((value / SCALE) * 100).toFixed(1)}%`,
    onInput: (value) => {
      if (chosen === undefined) beforeChoosing = anchor;
      chosen = value;
      showSeek(true);
    },
    onChange: (value) => {
      jump(positionAt(value / SCALE));
      chosen = value;
      showSeek();
      undo.hidden = false;
    },
  });
  seek.el.querySelector('label')?.classList.add('sr-only'); // 畫面上由章名代替
  seek.el.querySelector('output')?.before(barLabel);
  const undo = button({
    label: '回到跳轉前的位置',
    icon: 'undo',
    iconOnly: true,
    onClick: () => {
      view.focus(); // 按鈕即將隱藏
      undo.hidden = true;
      jump(beforeChoosing);
    },
  });
  undo.hidden = true;
  const previous = button({ label: '上一頁', onClick: prev });
  const following = button({ label: '下一頁', onClick: next });
  // 收起時只是看不見：朗讀仍讀得到，用 Tab 移進去也會顯示
  const bar = h(
    'div',
    { className: 'reader__bar', role: 'toolbar', ariaLabel: '閱讀工具列' },
    seek.el,
    back,
    contents,
    appearance,
    undo,
    previous,
    following,
  );
  const el = h('section', { className: 'reader', ariaLabel: book.title }, view, foot, bar);

  // ---- 頁面與閱讀位置的換算 ----

  const gap = () => Number.parseFloat(getComputedStyle(flow).columnGap);
  /** 相鄰兩頁的水平距離 */
  const pageStep = () => flow.getBoundingClientRect().width + gap();
  const pageAt = (rect: DOMRect | undefined) =>
    rect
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
  }

  function slide(animate: boolean, offset = 0) {
    flow.classList.toggle('is-turning', animate);
    flow.style.translate = `${offset - page * pageStep()}px`;
  }

  const titleOf = (chapter: number) => chapters[chapter]?.title || book.title;
  function setLabel({ firstChild, lastChild }: HTMLElement, chapter: number, pages: string) {
    if (firstChild) firstChild.textContent = titleOf(chapter);
    if (lastChild) lastChild.textContent = pages;
  }

  const atEnd = () => page === pageCount - 1 && anchor.chapter >= chapters.length - 1;
  const fraction = () => (atEnd() ? 1 : fractionOf(anchor));

  /** 更新滑桿與上方的章名；拖曳中顯示放開後會到的章節 */
  function showSeek(preview = false) {
    // 讀完才顯示 100%
    const actual = atEnd() ? SCALE : Math.min(SCALE - 1, Math.round(fractionOf(anchor) * SCALE));
    seek.setValue(chosen ?? actual);
    const { chapter } = chosen === undefined ? anchor : positionAt(chosen / SCALE);
    setLabel(barLabel, chapter, preview ? '' : `　${page + 1}／${pageCount}`);
    const percent = seek.input.getAttribute('aria-valuetext');
    seek.input.setAttribute('aria-valuetext', `${titleOf(chapter)}，${percent}`);
  }

  function showPage(target: number, animate = false) {
    page = Math.min(Math.max(0, target), pageCount - 1);
    slide(animate);
    setLabel(foot, anchor.chapter, `　${page + 1}／${pageCount}`);
    previous.disabled = page === 0 && anchor.chapter === 0;
    following.disabled = atEnd();
  }

  /** 內容或尺寸改變後重算頁數，並停在同一個位置 */
  function layout() {
    if (!el.isConnected) return; // 還沒放進畫面，量不到尺寸
    pageCount = Math.max(1, Math.round((flow.scrollWidth + gap()) / pageStep()));
    showPage(pageOf(anchor));
    showSeek();
  }

  function openChapter(chapter: number, target: 'first' | 'last') {
    anchor = { kind: 'text', chapter, block: 0, offset: 0 };
    renderChapter(chapter);
    layout();
    if (target === 'last') turnTo(pageCount - 1);
  }
  function turnTo(target: number, animate = false) {
    showPage(target, animate);
    anchor = positionOf(page);
  }

  function moved() {
    chosen = undefined;
    showSeek();
    options.onMove?.({ ...anchor }, fraction());
  }

  let hintedAt = Number.NEGATIVE_INFINITY;
  function stopAt(message: string) {
    slide(true); // 滑到一半時彈回
    if (performance.now() - hintedAt < 4000) return; // 上一則提示還在
    hintedAt = performance.now();
    toast(message);
  }

  function next() {
    if (page < pageCount - 1) turnTo(page + 1, true);
    else if (anchor.chapter < chapters.length - 1) openChapter(anchor.chapter + 1, 'first');
    else stopAt('已經是最後一頁');
    moved(); // 只有一頁的書，要在最後一頁繼續翻才知道讀完
  }
  function prev() {
    if (page > 0) turnTo(page - 1, true);
    else if (anchor.chapter > 0) openChapter(anchor.chapter - 1, 'last');
    else return stopAt('已經是第一頁');
    moved();
  }
  /** 位置失效時退到同章開頭；章節也不存在時退到書首 */
  function goTo(position: TextPosition) {
    const chapter = chapters[position.chapter] ? position.chapter : 0;
    const block = chapters[position.chapter]?.blocks[position.block];
    const valid = block && position.offset < Math.max(1, textLength(block));
    renderChapter(chapter);
    anchor = valid ? { ...position } : { kind: 'text', chapter, block: 0, offset: 0 };
    layout();
  }

  function jump(position: TextPosition) {
    goTo(position);
    moved();
  }

  // ---- 操作 ----

  function showBar(open: boolean) {
    if (!open && bar.contains(document.activeElement)) view.focus();
    bar.classList.toggle('is-open', open);
  }
  function onSelect(target: TextPosition) {
    view.focus(); // Safari 點按鈕時不會移動焦點，關閉目錄後焦點不在內文
    showBar(false);
    jump(target);
  }
  function turn(direction: 'next' | 'prev') {
    showBar(false);
    if (direction === 'next') next();
    else prev();
  }

  const selecting = () => getSelection()?.isCollapsed === false;
  let press: { x: number; y: number; selecting: boolean; swipe: boolean } | undefined;
  let dragging = false;
  const cancelDrag = () => {
    if (dragging) slide(true);
    if (press) press.swipe = false;
  };

  el.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return cancelDrag();
    dragging = false;
    press = {
      x: e.clientX,
      y: e.clientY,
      selecting: selecting(),
      // 滑鼠拖曳是選字
      swipe:
        e.pointerType !== 'mouse' &&
        !bar.contains(e.target as Node) &&
        e.clientX >= SYSTEM_EDGE &&
        e.clientX <= innerWidth - SYSTEM_EDGE,
    };
  });
  el.addEventListener('pointermove', (e) => {
    if (!press?.swipe || !e.isPrimary) return;
    if (selecting()) return cancelDrag(); // 長按後拖曳選字
    const x = e.clientX - press.x;
    if (!dragging && (Math.abs(x) < 10 || Math.abs(x) < Math.abs(e.clientY - press.y))) return;
    dragging = true;
    const more = x < 0 ? page < pageCount - 1 : page > 0;
    slide(false, more ? x : x / 3); // 本章沒有下一頁可露出時，移動得較少
  });
  el.addEventListener('pointerup', (e) => {
    if (!dragging || !press?.swipe || !e.isPrimary) return;
    press.swipe = false;
    const x = e.clientX - press.x;
    if (Math.abs(x) < SWIPE_DISTANCE) slide(true);
    else turn(x < 0 ? 'next' : 'prev');
  });
  el.addEventListener('pointercancel', cancelDrag);
  el.addEventListener('click', (e) => {
    if (dragging || bar.contains(e.target as Node)) return;
    if (press?.selecting || selecting()) return; // 正在選字，或這一下是用來取消選取
    const { left, width } = el.getBoundingClientRect();
    const at = (e.clientX - left) / width;
    if (at < 1 / 3) turn('prev');
    else if (at > 2 / 3) turn('next');
    else showBar(!bar.classList.contains('is-open'));
  });

  function onKey(e: KeyboardEvent) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    const target = e.target as Element;
    if (
      (target.matches('input, select') && e.key !== 'Escape') ||
      (e.key === ' ' && target.matches('button'))
    )
      return;
    if (['ArrowRight', 'PageDown'].includes(e.key) || (e.key === ' ' && !e.shiftKey)) turn('next');
    else if (['ArrowLeft', 'PageUp', ' '].includes(e.key)) turn('prev');
    else if (e.key === 'Escape') showBar(!bar.classList.contains('is-open'));
    else return;
    e.preventDefault();
  }
  document.addEventListener('keydown', onKey);

  // 首次放進畫面時也會觸發，那時才量得到尺寸
  const resized = new ResizeObserver(layout);
  resized.observe(view);
  // load 不會冒泡，所以在擷取階段監聽；圖片載入後才知道高度
  flow.addEventListener('load', layout, true);
  goTo(options.position ?? anchor);
  showBar(true); // 開書時先露出，翻頁後收起

  return {
    el,
    next,
    prev,
    goTo: jump,
    position: (): TextPosition => ({ ...anchor }),
    focus: () => view.focus(),
    destroy() {
      closeSheet?.(); // 面板開著時也可能用返回手勢離開
      resized.disconnect();
      document.removeEventListener('keydown', onKey);
      releaseImages();
      el.remove();
    },
  };
}
