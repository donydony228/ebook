import type { Block, Book, BookContent, Position } from '../shared/book';
import './reader.css';
import type { createStorage } from './storage';
import { button, h } from './ui';

export type TextPosition = Extract<Position, { kind: 'text' }>;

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
  onClose: () => void;
}) {
  const { book, content, storage } = options;
  const { chapters } = content;
  /** 目前頁面的開頭。改變尺寸時不更新，來回縮放才不會逐漸偏移 */
  let anchor: TextPosition = { kind: 'text', chapter: 0, block: 0, offset: 0 };
  let page = 0;
  let pageCount = 1;
  let imageUrls: string[] = [];

  const flow = h('article', { className: 'reader__flow' });
  const view = h('div', { className: 'reader__view', tabIndex: -1 }, flow);
  const title = h('span');
  const count = h('span');
  const label = h('p', { className: 'reader__label text-sub' }, title, count);
  const back = button({
    label: '返回書庫',
    icon: 'back',
    iconOnly: true,
    onClick: options.onClose,
  });
  const previous = button({ label: '上一頁', onClick: prev });
  const following = button({ label: '下一頁', onClick: next });
  const el = h(
    'section',
    { className: 'reader', ariaLabel: book.title },
    view,
    h('div', { className: 'reader__bar' }, back, label, previous, following),
  );

  // ---- 頁面與閱讀位置的換算 ----

  const gap = () => Number.parseFloat(getComputedStyle(flow).columnGap);
  /** 相鄰兩頁的水平距離 */
  const pageStep = () => flow.getBoundingClientRect().width + gap();
  const pageAt = (rect: DOMRect | undefined) =>
    rect
      ? Math.floor((rect.left - flow.getBoundingClientRect().left + gap() / 2) / pageStep())
      : undefined;

  /** 某個字所在的頁；沒有顯示寬度的字（如被合併的空白）往後找 */
  function pageOfCharacter(block: Element, offset: number): number | undefined {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let before = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.nodeValue?.length ?? 0;
      for (let i = Math.max(0, offset - before); i < length; i++) {
        const range = document.createRange();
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

  function showPage(target: number) {
    page = Math.min(Math.max(0, target), pageCount - 1);
    flow.style.translate = `${-page * pageStep()}px`;
    title.textContent = chapters[anchor.chapter]?.title || book.title;
    count.textContent = `　${page + 1}／${pageCount}`;
    previous.disabled = page === 0 && anchor.chapter === 0;
    following.disabled = page === pageCount - 1 && anchor.chapter >= chapters.length - 1;
  }

  /** 內容或尺寸改變後重算頁數，並停在同一個位置 */
  function layout() {
    if (!el.isConnected) return; // 還沒放進畫面，量不到尺寸
    pageCount = Math.max(1, Math.round((flow.scrollWidth + gap()) / pageStep()));
    showPage(pageOf(anchor));
  }

  function openChapter(chapter: number, target: 'first' | 'last') {
    anchor = { kind: 'text', chapter, block: 0, offset: 0 };
    renderChapter(chapter);
    layout();
    if (target === 'last') turnTo(pageCount - 1);
  }
  function turnTo(target: number) {
    showPage(target);
    anchor = positionOf(page);
  }

  function next() {
    if (page < pageCount - 1) turnTo(page + 1);
    else if (anchor.chapter < chapters.length - 1) openChapter(anchor.chapter + 1, 'first');
  }
  function prev() {
    if (page > 0) turnTo(page - 1);
    else if (anchor.chapter > 0) openChapter(anchor.chapter - 1, 'last');
  }
  /** 位置失效時退到同章開頭；章節也不存在時退到書首 */
  function goTo(position: TextPosition) {
    const chapter = chapters[position.chapter] ? position.chapter : 0;
    const valid = chapter === position.chapter && chapters[chapter]?.blocks[position.block];
    renderChapter(chapter);
    anchor = valid ? { ...position } : { kind: 'text', chapter, block: 0, offset: 0 };
    layout();
  }

  // 首次放進畫面時也會觸發，那時才量得到尺寸
  const resized = new ResizeObserver(layout);
  resized.observe(view);
  // load 不會冒泡，所以在擷取階段監聽；圖片載入後才知道高度
  flow.addEventListener('load', layout, true);
  goTo(options.position ?? anchor);

  return {
    el,
    next,
    prev,
    goTo,
    position: (): TextPosition => ({ ...anchor }),
    focus: () => view.focus(),
    destroy() {
      resized.disconnect();
      releaseImages();
      el.remove();
    },
  };
}
