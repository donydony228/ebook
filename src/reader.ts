import type { Book, BookContent, Position } from '../shared/book';
import { activeAppearance, openAppearance, SPEED, saveAppearance } from './appearance';
import { autoScroll } from './auto-scroll';
import { pdfPages, toPage, toPageToc, toText } from './pdf-pages';
import './reader.css';
import type { createStorage } from './storage';
import { type Pages, textPages } from './text-pages';
import { openToc } from './toc';
import { BRIEF, button, h, icon, slider, toast } from './ui';

export type TextPosition = Extract<Position, { kind: 'text' }>;

/** 從這個距離內開始的滑動留給 iPhone 的返回手勢 */
const SYSTEM_EDGE = 24;
const SWIPE_DISTANCE = 40;
/** 滑桿的最大值，代表 100% */
const SCALE = 1000;
/** 播放中，工具列閒置多久後收起，毫秒 */
const BAR_IDLE = 3000;

/** 閱讀畫面：重排或 PDF 原頁，共用工具列、滑桿與翻頁操作 */
export function reader(options: {
  book: Book;
  content: BookContent;
  storage: Pick<ReturnType<typeof createStorage>, 'getFile'>;
  position?: Position;
  /** 使用者移動到新位置後觸發；開書與改變尺寸不算。fraction 為 0 到 1，最後一頁為 1 */
  onMove?: (position: Position, fraction: number) => void;
  onClose: () => void;
}) {
  const { book, content } = options;
  const pageToc = toPageToc(content);

  /** 兩種模式的位置型別不同；一律先經過 convert 才交給目前的模式 */
  let pages: Pages;
  let mode: Position['kind'];
  function convert(position: Position): Position {
    if (position.kind === mode) return position;
    return position.kind === 'text' ? toPage(content, position) : toText(content, position);
  }
  function createPages(kind: Position['kind']): Pages {
    const shared = { ...options, onLayout: update };
    const created =
      kind === 'page'
        ? pdfPages({ ...shared, onTap: (x, zoomed) => tap(x, zoomed) })
        : textPages({ ...shared, onScroll: moved, onChapter: openChapter });
    return created as unknown as Pages;
  }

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
      pause();
      const toc = mode === 'page' ? pageToc : content.toc;
      closeSheet = openToc({ toc, position: pages.position(), onSelect });
    },
  });
  const appearance = button({
    label: '閱讀外觀',
    icon: 'text',
    iconOnly: true,
    onClick: () => {
      pause();
      closeSheet = openAppearance(() => mode === 'text' && pages.layout(), {
        themeOnly: mode === 'page',
      });
    },
  });
  const original = button({
    label: '原頁模式',
    icon: 'page',
    iconOnly: true,
    onClick: () => switchMode(mode === 'page' ? 'text' : 'page'),
  });
  original.hidden = book.format !== 'pdf' || !book.reflowable;
  /** 滑桿選的值。拖曳中與跳轉後都維持它，直到用其他方式移動 */
  let chosen: number | undefined;
  let beforeChoosing: Position | undefined;
  const seek = slider({
    label: '閱讀進度',
    min: 0,
    max: SCALE,
    value: 0,
    format: (value) => `${((value / SCALE) * 100).toFixed(1)}%`,
    onInput: (value) => {
      pause();
      if (chosen === undefined) beforeChoosing = pages.position();
      chosen = value;
      showSeek(true);
    },
    onChange: (value) => {
      jump(pages.positionAt(value / SCALE));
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
      pages.el.focus(); // 按鈕即將隱藏
      undo.hidden = true;
      if (beforeChoosing) jump(beforeChoosing);
    },
  });
  undo.hidden = true;
  const previous = button({ label: '上一頁', icon: 'previous', iconOnly: true, onClick: prev });
  const following = button({ label: '下一頁', icon: 'next', iconOnly: true, onClick: next });
  const speed = slider({
    label: '播放速度',
    ...SPEED,
    value: activeAppearance().speed,
    format: (value) => `每分鐘 ${value} 行`,
    onInput: (speed) => saveAppearance({ ...activeAppearance(), speed }),
  });
  const playing = button({
    label: '播放',
    icon: 'play',
    iconOnly: true,
    onClick: () => (stopPlaying ? pause() : play()),
  });
  // 收起時只是看不見：朗讀仍讀得到，用 Tab 移進去也會顯示
  const bar = h(
    'div',
    { className: 'reader__bar', role: 'toolbar', ariaLabel: '閱讀工具列' },
    seek.el,
    speed.el,
    back,
    contents,
    appearance,
    original,
    undo,
    playing,
    previous,
    following,
  );

  // ---- 顯示 ----

  function setLabel({ firstChild, lastChild }: HTMLElement, position: Position, count: string) {
    if (firstChild) firstChild.textContent = pages.titleOf(position);
    if (lastChild) lastChild.textContent = count;
  }
  const pageLabel = () => `　${pages.page() + 1}／${pages.pageCount()}`;

  /** 更新滑桿與上方的章名；拖曳中顯示放開後會到的章節 */
  function showSeek(preview = false) {
    const position = pages.position();
    // 讀完才顯示 100%
    const actual = pages.atEnd()
      ? SCALE
      : Math.min(SCALE - 1, Math.round(pages.fractionOf(position) * SCALE));
    seek.setValue(chosen ?? actual);
    const target = chosen === undefined ? position : pages.positionAt(chosen / SCALE);
    setLabel(barLabel, target, preview ? '' : pageLabel());
    const percent = seek.input.getAttribute('aria-valuetext');
    seek.input.setAttribute('aria-valuetext', `${pages.titleOf(target)}，${percent}`);
  }

  function update() {
    setLabel(foot, pages.position(), pageLabel());
    previous.disabled = pages.atStart();
    following.disabled = pages.atEnd();
    const scrolling = pages.scrolling?.() ?? false;
    previous.hidden = following.hidden = scrolling;
    playing.hidden = speed.el.hidden = !scrolling;
    speed.setValue(activeAppearance().speed);
    showSeek();
  }

  function moved() {
    chosen = undefined;
    update();
    const position = pages.position();
    options.onMove?.(position, pages.atEnd() ? 1 : pages.fractionOf(position));
  }

  let hintedAt = Number.NEGATIVE_INFINITY;
  function stopAt(message: string) {
    pages.settle(); // 滑到一半時彈回
    if (performance.now() - hintedAt < BRIEF) return; // 上一則提示還在
    hintedAt = performance.now();
    toast(message, 'brief');
  }

  function next() {
    if (pages.atEnd()) stopAt('已經是最後一頁');
    else pages.next();
    moved(); // 只有一頁的書，要在最後一頁繼續翻才知道讀完
  }
  function prev() {
    if (pages.atStart()) return stopAt('已經是第一頁');
    pages.prev();
    moved();
  }
  function jump(position: Position) {
    pages.goTo(convert(position));
    moved();
  }

  // ---- 自動播放，只用於上下捲動 ----

  let stopPlaying: (() => void) | undefined;
  /** 播放到章末停下；按「下一章」時接著播放 */
  let waiting = false;
  function setPlaying(stop?: () => void) {
    stopPlaying = stop;
    waiting = false;
    playing.ariaLabel = stop ? '暫停' : '播放';
    playing.replaceChildren(icon(stop ? 'pause' : 'play'));
  }
  function start() {
    stopPlaying?.();
    setPlaying(
      autoScroll(pages.el, {
        atBottom: () => pages.atBottom?.() ?? true,
        onEnd: () => {
          pause();
          if (pages.atEnd()) return stopAt('已經是最後一頁');
          showBar(false); // 不擋住「下一章」
          waiting = true;
        },
      }),
    );
    hideBarSoon();
  }
  function play() {
    const ended = pages.atEnd();
    if (pages.atBottom?.()) next(); // 已在章末，從下一章開始
    if (!ended) start();
  }
  function pause() {
    stopPlaying?.();
    setPlaying();
  }
  function openChapter(direction: 'next' | 'prev') {
    const position = pages.position();
    if (position.kind !== 'text') return;
    const resume = waiting;
    pages.el.focus(); // 按鈕可能即將隱藏
    showBar(false);
    const chapter = position.chapter + (direction === 'next' ? 1 : -1);
    jump({ kind: 'text', chapter, block: 0, offset: 0 });
    if (resume) start();
  }
  const onHide = () => {
    if (document.hidden) pause();
  };
  document.addEventListener('visibilitychange', onHide);

  // ---- 重排與原頁 ----

  function setMode(kind: Position['kind'], position: Position) {
    mode = kind;
    pages = createPages(kind);
    seek.input.step = `${pages.step * SCALE}`;
    original.ariaPressed = `${kind === 'page'}`;
    pages.goTo(convert(position));
  }
  /** 切換前的位置；沒有翻頁就切回來時，要回到原本那一句 */
  let left: { from: Position; to: Position } | undefined;
  function switchMode(kind: Position['kind']) {
    pause();
    const from = pages.position();
    const same = left && JSON.stringify(left.to) === JSON.stringify(from);
    const target = same && left ? left.from : from;
    const old = pages;
    chosen = undefined;
    setMode(kind, target);
    old.el.replaceWith(pages.el);
    old.destroy();
    pages.layout();
    left = { from, to: pages.position() };
    moved();
  }

  const initial: Position = options.position ?? { kind: 'text', chapter: 0, block: 0, offset: 0 };
  setMode(book.reflowable ? (book.format === 'pdf' ? initial.kind : 'text') : 'page', initial);
  // biome-ignore lint/style/noNonNullAssertion: setMode 已經建立
  const el = h('section', { className: 'reader', ariaLabel: book.title }, pages!.el, foot, bar);

  // ---- 操作 ----

  let idle: ReturnType<typeof setTimeout> | undefined;
  /** 播放中，操作工具列後過一會兒才收起，方便調整速度 */
  function hideBarSoon() {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (stopPlaying) showBar(false);
    }, BAR_IDLE);
  }
  for (const type of ['pointerdown', 'pointerup', 'input', 'keydown'])
    bar.addEventListener(type, hideBarSoon);
  /** 播放中先暫停並露出工具列 */
  function toggleBar() {
    const open = stopPlaying ? true : !bar.classList.contains('is-open');
    pause();
    showBar(open);
  }
  function showBar(open: boolean) {
    if (!open && bar.contains(document.activeElement)) pages.el.focus();
    bar.classList.toggle('is-open', open);
  }
  function onSelect(target: Position) {
    pages.el.focus(); // Safari 點按鈕時不會移動焦點，關閉目錄後焦點不在內文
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
    if (dragging) pages.settle();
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
        !pages.scrolling?.() &&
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
    pages.drag(x);
  });
  el.addEventListener('pointerup', (e) => {
    if (!dragging || !press?.swipe || !e.isPrimary) return;
    press.swipe = false;
    const x = e.clientX - press.x;
    if (Math.abs(x) < SWIPE_DISTANCE) pages.settle();
    else turn(x < 0 ? 'next' : 'prev');
  });
  el.addEventListener('pointercancel', cancelDrag);
  el.addEventListener('click', (e) => {
    // 不用 e.target 往上找：播放鈕按下後會換圖示，被點的那個已經不在畫面上
    const onControl = e.composedPath().some((n) => n === bar || n instanceof HTMLButtonElement);
    if (dragging || onControl) return;
    if (press?.selecting || selecting()) return; // 正在選字，或這一下是用來取消選取
    tap(e.clientX);
  });
  /** 點兩側翻頁，點中間切換工具列；放大或上下捲動時點哪裡都不翻頁 */
  function tap(x: number, zoomed = false) {
    if (pages.scrolling?.()) return toggleBar();
    const { left, width } = el.getBoundingClientRect();
    const at = (x - left) / width;
    if (!zoomed && at < 1 / 3) turn('prev');
    else if (!zoomed && at > 2 / 3) turn('next');
    else toggleBar();
  }

  function onKey(e: KeyboardEvent) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    const target = e.target as Element;
    if (
      (target.matches('input, select') && e.key !== 'Escape') ||
      (e.key === ' ' && target.matches('button'))
    )
      return;
    if (pages.onKey?.(e)) return e.preventDefault();
    if (['ArrowRight', 'PageDown'].includes(e.key) || (e.key === ' ' && !e.shiftKey)) turn('next');
    else if (['ArrowLeft', 'PageUp', ' '].includes(e.key)) turn('prev');
    else if (e.key === 'Escape') toggleBar();
    else return;
    e.preventDefault();
  }
  document.addEventListener('keydown', onKey);

  showBar(true); // 開書時先露出，翻頁後收起

  return {
    el,
    next,
    prev,
    goTo: jump,
    position: () => pages.position(),
    focus: () => pages.el.focus(),
    destroy() {
      closeSheet?.(); // 面板開著時也可能用返回手勢離開
      pause();
      clearTimeout(idle);
      document.removeEventListener('visibilitychange', onHide);
      document.removeEventListener('keydown', onKey);
      pages.destroy();
      el.remove();
    },
  };
}
