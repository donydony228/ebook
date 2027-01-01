import './styles/tokens.css';
import './styles/base.css';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import indexHtml from '../index.html?raw';
import type { Block, Book, BookContent, Position } from '../shared/book';
import { applyAppearance, loadAppearance, startAppearance } from './appearance';
import { reader, type TextPosition } from './reader';

const book: Book = {
  id: 'b',
  format: 'txt',
  title: '書',
  author: '',
  reflowable: true,
  addedAt: 0,
  updatedAt: 0,
};
const p = (text: string): Block => ({ type: 'paragraph', spans: [{ text }] });
const heading = (text: string): Block => ({ type: 'heading', level: 2, spans: [{ text }] });
const sentence = (n: number) => `第${n}句，很久以前有一個人住在海邊的小鎮，他每天都去看海。`;
const long = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => sentence(from + i)).join('');

const MIXED: Block[] = [
  heading('第一回　開始'),
  ...Array.from({ length: 12 }, (_, i) => p(long(1 + (i % 4), i * 10))),
  { type: 'quote', spans: [{ text: long(6) }] },
  { type: 'listItem', marker: '•', depth: 0, spans: [{ text: long(2) }] },
  {
    type: 'listItem',
    marker: '12.',
    depth: 1,
    spans: [{ text: '乙', bold: true }, { text: long(1) }],
  },
  { type: 'divider' },
  { type: 'code', spans: [{ text: `const a = 1;\n\n  ${'x'.repeat(300)}\nend` }] },
  heading('小節'),
  p(`${long(40)}`),
  p(`https://example.test/${'a'.repeat(400)}`),
  {
    type: 'paragraph',
    spans: [
      { text: 'English  words ' },
      { text: 'bold ', bold: true, italic: true },
      { text: 'end. '.repeat(80) },
    ],
  },
];
const contentOf = (...chapters: Block[][]): BookContent => ({
  chapters: chapters.map((blocks, i) => ({ title: `章${i + 1}`, blocks })),
  toc: [],
});

let view: ReturnType<typeof reader> | undefined;
const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
async function open(
  content: BookContent,
  options: {
    position?: TextPosition;
    files?: Record<string, Blob>;
    onMove?: (position: Position, fraction: number) => void;
  } = {},
) {
  view = reader({
    book,
    content,
    storage: { getFile: async (_id, name) => options.files?.[name] },
    ...(options.position && { position: options.position }),
    ...(options.onMove && { onMove: options.onMove }),
    onClose: () => {},
  });
  document.body.append(view.el);
  await frame();
  const opened = view;
  return { ...opened, position: () => opened.position() as TextPosition };
}
// 多數測試在翻頁後立即讀取畫面，所以關閉動畫
beforeEach(() => document.documentElement.style.setProperty('--duration-base', '0s'));
afterEach(() => {
  view?.destroy();
  localStorage.clear();
  applyAppearance(loadAppearance());
  document.documentElement.removeAttribute('style');
  delete document.documentElement.dataset.theme;
  for (const el of document.querySelectorAll('.toast')) el.remove();
  document.body.replaceChildren();
});

const labelText = () => document.querySelector('.reader__label')?.textContent ?? '';
const pages = () =>
  labelText()
    .match(/(\d+)／(\d+)$/)
    ?.slice(1)
    .map(Number) as [number, number];
const viewBox = () => (document.querySelector('.reader__view') as Element).getBoundingClientRect();

/** 目前頁面上完整可見的字；有字被切到就失敗 */
function visibleText(): string {
  const box = viewBox();
  const walker = document.createTreeWalker(
    document.querySelector('.reader__flow') as Element,
    NodeFilter.SHOW_TEXT,
  );
  // 共用一個 Range：WebKit 會追蹤每個未回收的 Range，累積上萬個會拖慢之後的 DOM 操作
  const range = document.createRange();
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.nodeValue ?? '';
    for (let i = 0; i < value.length; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = range.getClientRects()[0];
      if (!r || r.width === 0 || r.right <= box.left + 1 || r.left >= box.right - 1) continue;
      const inside =
        r.left >= box.left - 1 &&
        r.right <= box.right + 1 &&
        r.top >= box.top - 1 &&
        r.bottom <= box.bottom + 1;
      if (!inside)
        throw new Error(`「${value[i]}」被裁切：${JSON.stringify(r)} ${JSON.stringify(box)}`);
      text += value[i];
    }
  }
  return text;
}
const squash = (s: string) => s.replace(/\s/g, '');
const textOf = (blocks: Block[]) =>
  blocks.map((b) => ('spans' in b ? b.spans.map((s) => s.text).join('') : '')).join('');

test.each([
  [375, 667],
  [390, 844],
  [430, 932],
  [1200, 760],
])('%i×%i：每個字都完整出現一次，頁面與位置可互相換算', async (width, height) => {
  await page.viewport(width, height);
  const r = await open(contentOf(MIXED));
  const [, count] = pages();
  expect(count).toBeGreaterThan(3);
  let all = '';
  for (let n = 1; n <= count; n++) {
    expect(pages()[0]).toBe(n);
    const here = visibleText();
    expect(here).not.toBe('');
    all += here;
    const position = r.position();
    // 位置指向的字就是這一頁的第一個字
    const block = MIXED[position.block] as Block;
    if ('spans' in block)
      expect(
        squash(here).startsWith(squash(textOf([block]).slice(position.offset)).slice(0, 5)),
      ).toBe(true);
    r.goTo(position);
    expect(pages()[0]).toBe(n);
    r.next();
  }
  expect(squash(all)).toBe(squash(textOf(MIXED)));
});

test('改變尺寸後仍看得到同一句，來回縮放不偏移', async () => {
  await page.viewport(390, 844);
  const r = await open(contentOf([p(long(400))]));
  for (let i = 0; i < 9; i++) r.next();
  const before = r.position();
  const start = visibleText().slice(0, 12);
  for (const [w, h] of [
    [844, 390],
    [320, 568],
    [1200, 760],
    [390, 844],
  ] as const) {
    await page.viewport(w, h);
    await frame();
    expect(visibleText()).toContain(start);
    expect(r.position()).toEqual(before);
  }
  expect(visibleText().startsWith(start)).toBe(true);
  // 字級改變時由呼叫端重新定位
  document.documentElement.style.setProperty('--reading-size', '32px');
  r.goTo(before);
  expect(visibleText()).toContain(start);
  document.documentElement.style.removeProperty('--reading-size');
});

test('可跨章翻頁，書首與書末停住', async () => {
  await page.viewport(390, 844);
  const r = await open(contentOf([p(long(60))], [], [p('終')]));
  const [previous, following] = [...document.querySelectorAll('button')].slice(-2) as [
    HTMLButtonElement,
    HTMLButtonElement,
  ];
  expect(previous.disabled).toBe(true);
  r.prev();
  expect(labelText()).toMatch(/^章1　1／/);
  const [, count] = pages();
  for (let i = 0; i < count; i++) following.click();
  expect(labelText()).toBe('章2　1／1'); // 沒有內容的章節
  following.click();
  expect(labelText()).toBe('章3　1／1');
  expect(following.disabled).toBe(true);
  r.next();
  expect(labelText()).toBe('章3　1／1');
  previous.click();
  previous.click();
  expect(labelText()).toBe(`章1　${count}／${count}`);
});

test('很長的章名不會撐寬畫面', async () => {
  await page.viewport(375, 667);
  await open({ chapters: [{ title: '很長的章名'.repeat(20), blocks: [p('甲')] }], toc: [] });
  expect(viewBox().width).toBe(375);
  const last = [...document.querySelectorAll('button')].at(-1);
  expect(last?.getBoundingClientRect().right).toBeLessThanOrEqual(375);
  const count = document.querySelector('.reader__bar .reader__label :last-child') as HTMLElement;
  expect(count.scrollWidth).toBeLessThanOrEqual(count.clientWidth || count.offsetWidth);
  expect(count.getBoundingClientRect().right).toBeLessThanOrEqual(375);
});

test('從指定位置開啟；位置失效時退到同章開頭', async () => {
  await page.viewport(390, 844);
  const text = long(300);
  const at = (chapter: number, block: number, offset: number): TextPosition => ({
    kind: 'text',
    chapter,
    block,
    offset,
  });
  const offset = text.indexOf('第200句');
  const r = await open(contentOf([p('甲')], [p('乙'), p(text)]), { position: at(1, 1, offset) });
  expect(visibleText()).toContain('第200句');
  r.goTo(at(1, 9, 5));
  expect(r.position()).toEqual(at(1, 0, 0));
  expect(labelText()).toMatch(/^章2　1／/);
  r.goTo(at(1, 1, text.length));
  expect(r.position()).toEqual(at(1, 0, 0));
  r.goTo(at(7, 0, 0));
  expect(r.position()).toEqual(at(0, 0, 0));
});

test('圖片不超出頁面，載入後停在原位；讀不到時顯示替代文字', async () => {
  await page.viewport(390, 844);
  const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 3000 });
  canvas.getContext('2d')?.fillRect(0, 0, 600, 3000);
  const png = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b as Blob)));
  const image = (imageId: string): Block => ({ type: 'image', imageId, alt: `圖${imageId}` });
  const revoke = vi.spyOn(URL, 'revokeObjectURL');
  const text = long(300);
  const r = await open(contentOf([p(long(3)), image('1'), image('2'), p(text)]), {
    files: { 'image:1': png },
    position: { kind: 'text', chapter: 0, block: 3, offset: text.indexOf('第150句') },
  });
  const [img, missing] = [...document.querySelectorAll('img')] as [
    HTMLImageElement,
    HTMLImageElement,
  ];
  await vi.waitFor(() => expect(img.naturalWidth).toBe(600));
  await frame();
  expect(visibleText()).toContain('第150句');
  expect(missing.alt).toBe('圖2');
  expect(missing.getAttribute('src')).toBeNull();

  r.goTo({ kind: 'text', chapter: 0, block: 1, offset: 0 });
  await vi.waitFor(() => {
    const shown = document.querySelector('img')?.getBoundingClientRect() as DOMRect;
    const box = viewBox();
    expect(shown.height).toBeGreaterThan(300);
    expect(shown.top).toBeGreaterThanOrEqual(box.top - 1);
    expect(shown.bottom).toBeLessThanOrEqual(box.bottom + 1);
    expect(shown.left).toBeGreaterThanOrEqual(box.left);
    expect(shown.right).toBeLessThanOrEqual(box.right);
  });
  r.destroy();
  expect(revoke).toHaveBeenCalledTimes(2);
});

test('標題不會單獨留在頁尾', async () => {
  await page.viewport(390, 844);
  const blocks = Array.from({ length: 40 }, (_, i) => [
    p(long(1 + (i % 5))),
    heading(`標題${i}`),
  ]).flat();
  const r = await open(contentOf([...blocks, p('完')]));
  const [, count] = pages();
  for (let n = 1; n <= count; n++) {
    expect(visibleText()).not.toMatch(/標題\d+$/);
    r.next();
  }
});

test('書中的標記只當文字，畫面不會被捲動', async () => {
  const text = '<img src=x onerror=alert(1)><script>alert(1)</script>';
  await open(contentOf([p(text), p(long(200))]));
  const flow = document.querySelector('.reader__flow') as HTMLElement;
  expect(flow.querySelector('img, script')).toBeNull();
  expect(flow.firstElementChild?.textContent).toBe(text);
  flow.lastElementChild?.scrollIntoView({ block: 'end', inline: 'end' });
  expect((document.querySelector('.reader__view') as HTMLElement).scrollLeft).toBe(0);
});

test('長章節開啟與翻頁不明顯卡頓', async () => {
  await page.viewport(390, 844);
  const text = Array.from({ length: 3000 }, (_, i) => p(long(4, i))); // 約 35 萬字
  const start = performance.now();
  const r = await open(contentOf(text));
  const opened = performance.now() - start;
  r.goTo({ kind: 'text', chapter: 0, block: 1500, offset: 3 });
  const turning = performance.now();
  for (let i = 0; i < 20; i++) r.next();
  const turned = (performance.now() - turning) / 20;
  console.info(`開啟 ${Math.round(opened)} ms，每次翻頁 ${turned.toFixed(1)} ms，${pages()[1]} 頁`);
  expect(opened).toBeLessThan(2000);
  expect(turned).toBeLessThan(50);
});

// ---- 操作 ----

const root = () => document.querySelector('.reader') as HTMLElement;
const flowOf = () => document.querySelector('.reader__flow') as HTMLElement;
const barOpen = () =>
  getComputedStyle(document.querySelector('.reader__bar') as Element).pointerEvents !== 'none';
const toasts = () => [...document.querySelectorAll('.toast')].map((t) => t.textContent);

function pointer(type: string, x: number, y = 400, init: PointerEventInit = {}) {
  flowOf().dispatchEvent(
    new PointerEvent(type, {
      clientX: x,
      clientY: y,
      pointerType: 'touch',
      isPrimary: true,
      bubbles: true,
      ...init,
    }),
  );
}
function swipe(from: number, to: number, options: { y?: number; init?: PointerEventInit } = {}) {
  const { y = 0, init } = options;
  pointer('pointerdown', from, 400, init);
  for (let i = 1; i <= 5; i++)
    pointer('pointermove', from + ((to - from) * i) / 5, 400 + (y * i) / 5, init);
  pointer('pointerup', to, 400 + y, init);
}
function tap(x: number) {
  pointer('pointerdown', x);
  pointer('pointerup', x);
  flowOf().dispatchEvent(new MouseEvent('click', { clientX: x, clientY: 400, bubbles: true }));
}

test('左右滑動翻頁並可跨章；距離不足、上下滑動與螢幕邊緣不翻頁', async () => {
  await page.viewport(390, 844);
  await open(contentOf([p(long(60))], [p('終')]));
  const [, count] = pages();
  swipe(300, 100);
  expect(pages()[0]).toBe(2);
  swipe(10, 300); // iPhone 返回手勢
  swipe(385, 100);
  expect(pages()[0]).toBe(2);
  swipe(100, 300);
  expect(pages()[0]).toBe(1);
  swipe(300, 270); // 太短
  swipe(300, 240, { y: 200 }); // 上下
  swipe(300, 100, { init: { pointerType: 'mouse' } }); // 滑鼠是選字
  expect(pages()[0]).toBe(1);
  expect(flowOf().style.translate).toBe('0px');
  for (let i = 0; i < count; i++) swipe(300, 100);
  expect(labelText()).toBe('章2　1／1');
  swipe(100, 300);
  expect(labelText()).toBe(`章1　${count}／${count}`);
});

test('頁面跟著手指移動；中斷或多指時彈回', async () => {
  await page.viewport(390, 844);
  await open(contentOf([p(long(60))]));
  const offset = () => Number.parseFloat(flowOf().style.translate);
  pointer('pointerdown', 300);
  pointer('pointermove', 200);
  expect(offset()).toBe(-100);
  pointer('pointercancel', 200);
  expect(offset()).toBe(0);
  pointer('pointerdown', 300);
  pointer('pointermove', 200);
  pointer('pointerdown', 100, 100, { isPrimary: false });
  pointer('pointerup', 100);
  expect(offset()).toBe(0);
  expect(pages()[0]).toBe(1);
});

test('點兩側翻頁，點中間顯示或收起工具列', async () => {
  await page.viewport(390, 844);
  await open(contentOf([p(long(60))]));
  expect(barOpen()).toBe(true); // 開書時先露出
  tap(350);
  expect(pages()[0]).toBe(2);
  expect(barOpen()).toBe(false);
  tap(195);
  expect(barOpen()).toBe(true);
  expect(pages()[0]).toBe(2);
  tap(195);
  expect(barOpen()).toBe(false);
  tap(40);
  expect(pages()[0]).toBe(1);
});

test('選字時不翻頁，點一下只取消選取', async () => {
  await page.viewport(390, 844);
  await open(contentOf([p(long(60))]));
  getSelection()?.setBaseAndExtent(flowOf().firstChild as Node, 0, flowOf().firstChild as Node, 1);
  swipe(300, 100);
  tap(350);
  expect(pages()[0]).toBe(1);
  pointer('pointerdown', 350); // 按下時仍有選取，瀏覽器隨後才清除
  getSelection()?.removeAllRanges();
  flowOf().dispatchEvent(new MouseEvent('click', { clientX: 350, clientY: 400, bubbles: true }));
  expect(pages()[0]).toBe(1);
  // 拖到一半才開始選字
  pointer('pointerdown', 300);
  pointer('pointermove', 200);
  getSelection()?.setBaseAndExtent(flowOf().firstChild as Node, 0, flowOf().firstChild as Node, 1);
  pointer('pointermove', 150);
  pointer('pointerup', 100);
  expect(pages()[0]).toBe(1);
  expect(flowOf().style.translate).toBe('0px');
  getSelection()?.removeAllRanges();
  tap(350);
  expect(pages()[0]).toBe(2);
});

test('剛放進畫面、還沒排版就翻頁，不會誤認為書末', () => {
  const onMove = vi.fn();
  const view = reader({
    book,
    content: contentOf(Array.from({ length: 60 }, (_, i) => p(long(i)))),
    storage: { getFile: async () => undefined },
    position: at(0, 24),
    onMove,
    onClose() {},
  });
  document.body.append(view.el);
  // iOS 26 需要指定欄寬才會分頁；測試用的瀏覽器較新，不指定也會通過其他測試
  expect(getComputedStyle(flowOf()).columnWidth).not.toBe('auto');
  view.next();
  expect(toasts()).toEqual([]);
  expect(onMove.mock.lastCall?.[0].block).toBeGreaterThanOrEqual(24);
  expect(onMove.mock.lastCall?.[1]).toBeLessThan(1);
  view.destroy();
});

test('書首與書末有提示，短時間內不重複', async () => {
  await page.viewport(390, 844);
  await open(contentOf([p('只有一頁')]));
  swipe(300, 100);
  tap(350);
  expect(toasts()).toEqual(['已經是最後一頁']);
  view?.destroy();
  await open(contentOf([p('只有一頁')]));
  swipe(100, 300);
  expect(toasts()).toContain('已經是第一頁');
});

test('鍵盤翻頁；組合鍵、對話框與按鈕上的空白鍵不受影響', async () => {
  await page.viewport(390, 844);
  const r = await open(contentOf([p(long(200))]));
  r.focus();
  await userEvent.keyboard('{ArrowRight}{PageDown} ');
  expect(pages()[0]).toBe(4);
  await userEvent.keyboard('{ArrowLeft}{PageUp}');
  expect(pages()[0]).toBe(2);
  await userEvent.keyboard('{Shift>} {/Shift}');
  expect(pages()[0]).toBe(1);
  await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
  expect(pages()[0]).toBe(1);
  const dialog = document.createElement('dialog');
  document.body.append(dialog);
  dialog.showModal();
  await userEvent.keyboard('{ArrowRight}');
  expect(pages()[0]).toBe(1);
  dialog.remove();

  // 收起的工具列用 Tab 移入時會顯示；收起時焦點回到內文
  r.focus();
  await userEvent.keyboard('{Escape}');
  expect(barOpen()).toBe(true);
  await userEvent.keyboard('{Escape}');
  expect(barOpen()).toBe(false);
  const next = [...document.querySelectorAll<HTMLElement>('.reader button')].at(-1);
  next?.focus();
  expect(barOpen()).toBe(true);
  await userEvent.keyboard(' ');
  expect(pages()[0]).toBe(2);
  expect(document.activeElement).toBe(next);
  await userEvent.keyboard('{ArrowRight}');
  expect(pages()[0]).toBe(3);
  expect(barOpen()).toBe(false);
  expect(document.activeElement?.className).toBe('reader__view');

  r.destroy();
  await userEvent.keyboard('{ArrowRight}'); // 關閉後不再監聽
  expect(root()).toBeNull();
});

test('翻頁有動畫，途中位置仍正確；連續翻頁不會停在兩頁之間', async () => {
  document.documentElement.style.setProperty('--duration-base', '150ms');
  await page.viewport(390, 844);
  const r = await open(contentOf([p(long(200))]));
  r.next();
  expect(flowOf().getAnimations().length).toBe(1);
  const during = r.position();
  r.next();
  r.prev();
  expect(r.position()).toEqual(during);
  await Promise.all(
    flowOf()
      .getAnimations()
      .map((a) => a.finished),
  );
  expect(flowOf().getBoundingClientRect().left).toBeCloseTo(28 - 390, 0);
  // 改變尺寸時直接定位
  await page.viewport(430, 844);
  await frame();
  expect(flowOf().getAnimations()).toHaveLength(0);
});

test('翻頁後回報位置與百分比；開書與改變尺寸不回報，字級不影響百分比', async () => {
  await page.viewport(390, 844);
  const onMove = vi.fn();
  const content = contentOf([p(long(200))], [p(long(200, 200))]);
  const r = await open(content, { onMove });
  await page.viewport(844, 390);
  await frame();
  r.prev(); // 已在書首
  expect(onMove).not.toHaveBeenCalled();
  await page.viewport(390, 844);
  await frame();
  r.next();
  expect(onMove).toHaveBeenLastCalledWith(
    r.position(),
    expect.closeTo(r.position().offset / 11_000, 1),
  );

  // 同一個位置，換字級後重新開書，百分比相同且看得到同一句
  const middle: TextPosition = { kind: 'text', chapter: 1, block: 0, offset: 2000 };
  r.goTo(middle);
  const [, fraction] = onMove.mock.lastCall ?? [];
  expect(fraction).toBeGreaterThan(0.5);
  expect(fraction).toBeLessThan(1);
  const start = long(200, 200).slice(2000, 2010);
  r.destroy();
  document.documentElement.style.setProperty('--reading-size', '30px');
  const again = await open(content, { onMove, position: middle });
  expect(visibleText()).toContain(start);
  again.goTo(middle);
  expect(onMove.mock.lastCall?.[1]).toBe(fraction);
  document.documentElement.style.removeProperty('--reading-size');

  again.goTo({ ...middle, offset: long(200, 200).length - 1 });
  expect(onMove.mock.lastCall?.[1]).toBe(1); // 最後一頁
});

test('只有一頁的書，繼續翻頁時視為讀完', async () => {
  const onMove = vi.fn();
  const r = await open(contentOf([p('只有一頁')]), { onMove });
  r.next();
  expect(onMove.mock.lastCall?.[1]).toBe(1);
});

// ---- 目錄 ----

const at = (chapter: number, block = 0, offset = 0): TextPosition => ({
  kind: 'text',
  chapter,
  block,
  offset,
});
const button = (name: string) =>
  document.querySelector(`.reader [aria-label="${name}"]`) as HTMLButtonElement;
const sheet = () => document.querySelector<HTMLDialogElement>('dialog[open]');
const items = () => [...document.querySelectorAll<HTMLButtonElement>('dialog[open] .toc__item')];
const current = () =>
  [...document.querySelectorAll('dialog[open] .toc__item[aria-current]')].map((i) => i.textContent);

test('目錄標示目前章節，點選後跳到標題並收起工具列', async () => {
  await page.viewport(390, 844);
  const onMove = vi.fn();
  const content: BookContent = {
    ...contentOf(
      [p('序')],
      [heading('上卷'), heading('第一回'), p(long(100)), heading('第二回'), p(long(100))],
      [heading('下卷')],
    ),
    // 順序與內文不同也能判斷
    toc: [
      { title: '下卷', depth: 0, target: at(2) },
      { title: '上卷', depth: 0, target: at(1) },
      { title: '<b>第一回</b>', depth: 1, target: at(1, 1) },
      { title: '第二回', depth: 9, target: at(1, 3) },
    ],
  };
  const r = await open(content, { onMove });
  button('目錄').click();
  expect(current()).toEqual([]); // 還沒到第一個標題
  expect(items()[2]?.textContent).toBe('<b>第一回</b>');
  const [one, , two, deep] = items().map((i) => Number.parseFloat(getComputedStyle(i).paddingLeft));
  expect(two).toBeGreaterThan(one as number);
  expect(deep).toBeLessThan(150);
  for (const i of items()) expect(i.offsetHeight).toBeGreaterThanOrEqual(44);
  items()[3]?.click();
  expect(sheet()).toBeNull();
  expect(barOpen()).toBe(false);
  expect(document.activeElement?.className).toBe('reader__view');
  expect(r.position()).toEqual(at(1, 3));
  expect(visibleText()).toContain('第二回');
  expect(onMove).toHaveBeenCalledOnce();
  expect(onMove.mock.lastCall?.[0]).toEqual(at(1, 3));
  button('目錄').click();
  expect(current()).toEqual(['第二回']);
  sheet()?.close();
  r.next();
  button('目錄').click();
  expect(current()).toEqual(['第二回']); // 標題在前一頁
  sheet()?.close();
  r.goTo(at(1));
  button('目錄').click();
  expect(current()).toEqual(['上卷']);
  sheet()?.close();
  r.goTo(at(2));
  button('目錄').click();
  expect(current()).toEqual(['下卷']);
});

test('位置相同的上下層標題，標示較深的一層', async () => {
  await open({
    ...contentOf([p('甲')]),
    toc: [
      { title: '卷', depth: 0, target: at(0) },
      { title: '回', depth: 1, target: at(0) },
    ],
  });
  button('目錄').click();
  expect(current()).toEqual(['回']);
});

test('長目錄捲到目前章節，標題列固定；Esc 關閉且不影響閱讀器', async () => {
  await page.viewport(390, 844);
  const count = 3000;
  await open(
    {
      ...contentOf(...Array.from({ length: count }, (_, i) => [heading(`第${i}回`)])),
      toc: Array.from({ length: count }, (_, i) => ({
        title: `第${i}回`,
        depth: 0,
        target: at(i),
      })),
    },
    { position: at(2000) },
  );
  const start = performance.now();
  button('目錄').click();
  const opened = performance.now() - start;
  console.info(`開啟 ${count} 項目錄 ${Math.round(opened)} ms`);
  expect(opened).toBeLessThan(1000);
  const dialog = sheet() as HTMLDialogElement;
  await Promise.all(dialog.getAnimations().map((a) => a.finished));
  expect(document.activeElement?.textContent).toBe('第2000回');
  const box = dialog.getBoundingClientRect();
  const row = document.activeElement?.getBoundingClientRect() as DOMRect;
  expect(Math.abs((row.top + row.bottom) / 2 - (box.top + box.bottom) / 2)).toBeLessThan(60);
  const close = dialog.querySelector('[aria-label="關閉"]') as HTMLElement;
  expect(close.getBoundingClientRect().top).toBeGreaterThanOrEqual(box.top);
  expect(close.getBoundingClientRect().bottom).toBeLessThan(row.top);

  // 往回移動焦點時不會被標題列蓋住
  for (let i = 1999; i >= 1988; i--) {
    items()[i]?.focus();
    // WebKit 稍後才捲動
    await vi.waitFor(() =>
      expect(items()[i]?.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        close.getBoundingClientRect().bottom,
      ),
    );
  }

  await userEvent.keyboard('{Escape}');
  expect(sheet()).toBeNull();
  expect(barOpen()).toBe(true);
  expect(labelText()).toMatch(/^章2001/);
});

test('沒有目錄時說明原因；離開閱讀器時一併關閉', async () => {
  const r = await open(contentOf([p('甲')]));
  button('目錄').click();
  expect(sheet()?.textContent).toContain('這本書沒有目錄');
  r.destroy();
  expect(sheet()).toBeNull();
});

// ---- 進度滑桿 ----

const seekBar = () => document.querySelector('.reader input[type="range"]') as HTMLInputElement;
const seekText = () => document.querySelector('.reader .slider__head')?.textContent ?? '';
const undo = () => button('回到跳轉前的位置');
function drag(value: number) {
  seekBar().valueAsNumber = value;
  seekBar().dispatchEvent(new Event('input', { bubbles: true }));
}
function drop(value: number) {
  drag(value);
  seekBar().dispatchEvent(new Event('change', { bubbles: true }));
}

test('拖曳滑桿時只預覽章名，放開才跳轉，並可返回原位', async () => {
  await page.viewport(390, 844);
  const onMove = vi.fn();
  const r = await open(contentOf([p(long(200))], [p(long(200, 200))], [p(long(200, 400))]), {
    onMove,
  });
  expect(seekText()).toMatch(/章1　1／\d+0\.0%$/);
  expect(undo().checkVisibility()).toBe(false);
  r.next();
  const origin = r.position();
  onMove.mockClear();

  drag(500);
  expect(seekText()).toMatch(/章250\.0%$/);
  expect(seekBar().getAttribute('aria-valuetext')).toBe('章2，50.0%');
  expect(r.position()).toEqual(origin);
  await page.viewport(400, 844); // 拖曳中重新排版不影響滑桿
  await frame();
  expect(seekBar().valueAsNumber).toBe(500);
  expect(onMove).not.toHaveBeenCalled();

  drop(800);
  expect(r.position().chapter).toBe(2);
  expect(onMove).toHaveBeenCalledOnce();
  expect(onMove.mock.lastCall?.[1]).toBeCloseTo(0.8, 3);
  const { offset } = r.position();
  expect(visibleText()).toContain(long(200, 400).slice(offset, offset + 5));
  expect(barOpen()).toBe(true); // 可繼續調整

  drop(400); // 連續調整時仍回到最初的位置
  undo().click();
  expect(r.position()).toEqual(origin);
  expect(undo().checkVisibility()).toBe(false);
  expect(document.activeElement?.className).toBe('reader__view');

  // 跳轉後翻過頁，再跳轉時以新的位置為準
  drop(400);
  r.next();
  const later = r.position();
  drop(900);
  undo().click();
  expect(r.position()).toEqual(later);

  // 重新開書後百分比不變
  for (const value of [401, 606, 777]) {
    drop(value);
    const position = r.position();
    r.goTo(position);
    expect(seekBar().valueAsNumber).toBe(value);
  }

  drop(1000);
  expect(onMove.mock.lastCall?.[1]).toBe(1);
  expect(seekText()).toMatch(/章3　(\d+)／(?:\1)100\.0%$/);
});

test('滑桿跟著翻頁更新；用鍵盤可一格一格往回，Esc 收起工具列', async () => {
  await page.viewport(390, 844);
  const r = await open(contentOf([p(long(60))]));
  r.next();
  expect(seekBar().valueAsNumber).toBeGreaterThan(0);
  drop(1000);
  seekBar().focus();
  await userEvent.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}');
  expect(seekBar().valueAsNumber).toBe(997); // 仍在最後一頁也不會彈回 100%
  await userEvent.keyboard('{Escape}');
  expect(barOpen()).toBe(false);
  expect(document.activeElement?.className).toBe('reader__view');
});

test('用滑鼠拖曳滑桿並在內文上放開時不翻頁', async () => {
  await page.viewport(390, 844);
  const r = await open(contentOf([p(long(400))]));
  await userEvent.dragAndDrop(seekBar(), flowOf(), {
    sourcePosition: { x: 12, y: 22 },
    targetPosition: { x: 330, y: 300 },
  });
  expect(seekBar().valueAsNumber).toBeGreaterThan(700);
  expect(r.position()).toEqual(at(0, 0, r.position().offset));
  expect(undo().checkVisibility()).toBe(true);
  expect(barOpen()).toBe(true); // 翻頁會收起工具列
});

test('窄螢幕與長章名：工具列維持兩排，百分比不被擠掉', async () => {
  await page.viewport(375, 667);
  await open({ chapters: [{ title: '很長的章名'.repeat(20), blocks: [p(long(60))] }], toc: [] });
  drop(500);
  const box = (el: Element) => el.getBoundingClientRect();
  const bar = box(document.querySelector('.reader__bar') as Element);
  const output = box(document.querySelector('.reader output') as Element);
  expect(output.right).toBeLessThanOrEqual(bar.right);
  expect(output.width).toBeGreaterThan(30);
  const buttons = [...document.querySelectorAll('.reader__bar button')]
    .filter((b) => b.checkVisibility())
    .map((b) => box(b).top);
  expect(new Set(buttons).size).toBe(1);
});

// ---- 閱讀外觀 ----

const choose = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('dialog[open] .segmented label, dialog[open] .btn')]
    .find((el) => el.textContent === name)
    ?.click();
function setSize(value: number) {
  const input = sheet()?.querySelector('input[type="range"]') as HTMLInputElement;
  input.valueAsNumber = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
const reading = () => {
  const { fontFamily, fontSize, lineHeight, columnGap } = getComputedStyle(flowOf());
  return { fontFamily, fontSize, lineHeight, columnGap };
};

test('調整外觀立即套用並停在同一句，不改變閱讀位置；可恢復預設', async () => {
  await page.viewport(390, 844);
  const onMove = vi.fn();
  const start = at(0, 0, 3000);
  const r = await open(contentOf([p(long(200))]), { position: start, onMove });
  const before = reading(); // 只用 tokens.css
  const text = long(200).slice(3000, 3008);
  const [, count] = pages();
  button('閱讀外觀').click();
  choose('黑體');
  expect(visibleText()).toContain(text);
  setSize(30);
  choose('鬆');
  choose('寬');
  await frame();
  expect(before.fontFamily).toContain('Songti TC');
  expect(reading()).toEqual({
    fontFamily: getComputedStyle(document.body).fontFamily,
    fontSize: '30px',
    lineHeight: '60px',
    columnGap: '80px',
  });
  expect(pages()[1]).toBeGreaterThan(count * 2);
  expect(visibleText()).toContain(text);
  expect(r.position()).toEqual(start);
  expect(onMove).not.toHaveBeenCalled();
  expect(loadAppearance()).toEqual({
    theme: 'auto',
    lightTheme: 'light',
    font: 'sans',
    size: 30,
    leading: 'loose',
    margin: 'wide',
    flow: 'pages',
    speed: 15,
  });

  choose('恢復預設');
  await frame();
  expect(reading()).toEqual(before); // 程式的預設與 tokens.css 一致
  expect(pages()[1]).toBe(count);
  expect(visibleText()).toContain(text);
  expect(sheet()?.querySelector<HTMLInputElement>('input[type="range"]')?.value).toBe('20');
  expect(
    [...document.querySelectorAll('dialog[open] label:has(:checked)')].map((l) => l.textContent),
  ).toEqual(['跟隨系統', '亮色', '明體', '適中', '適中', '左右翻頁']);

  await userEvent.keyboard('{Escape}');
  expect(sheet()).toBeNull();
  button('閱讀外觀').click();
  r.destroy();
  expect(sheet()).toBeNull();
});

test('保存的外觀內容損壞時，只有無效的項目退回預設', () => {
  const defaults = {
    theme: 'auto',
    lightTheme: 'light',
    font: 'serif',
    size: 20,
    leading: 'normal',
    margin: 'normal',
    flow: 'pages',
    speed: 15,
  };
  for (const bad of [
    '{',
    'null',
    '3',
    '{"theme":"x","lightTheme":"dark","font":"x","size":99,"leading":"toString","margin":1,"flow":"x","speed":0}',
  ]) {
    localStorage.setItem('appearance', bad);
    expect(loadAppearance()).toEqual(defaults);
  }
  localStorage.setItem('appearance', '{"size":"24","leading":"loose"}');
  expect(loadAppearance()).toEqual({ ...defaults, leading: 'loose' });
});

test.each([
  [375, 667, 30, 'loose', 'wide', 'serif'],
  [375, 667, 30, 'loose', 'wide', 'sans'],
  [375, 667, 16, 'tight', 'narrow', 'serif'],
  [375, 667, 16, 'tight', 'narrow', 'sans'],
  [667, 375, 30, 'loose', 'wide', 'serif'],
] as const)(
  '%i×%i、字級 %i（%s、%s、%s）：內文與多層清單不被裁切',
  async (width, height, size, leading, margin, font) => {
    await page.viewport(width, height);
    applyAppearance({
      ...loadAppearance(),
      theme: 'light',
      font,
      size,
      leading,
      margin,
    });
    const blocks: Block[] = [
      ...MIXED,
      { type: 'listItem', marker: '•', depth: 9, spans: [{ text: long(2) }] },
    ];
    const r = await open(contentOf(blocks));
    let all = '';
    for (let n = pages()[1]; n > 0; n--) {
      all += visibleText();
      r.next();
    }
    expect(squash(all)).toBe(squash(textOf(blocks)));
    const item = [...flowOf().children].at(-1) as HTMLElement;
    expect(item.getClientRects()[0]?.width).toBeGreaterThan(200);
    const { paddingLeft } = getComputedStyle(item);
    expect(Number.parseFloat(paddingLeft)).toBeLessThan(width / 2);
  },
);

/** 重新啟動：只執行 index.html 的內嵌程式 */
function boot() {
  delete document.documentElement.dataset.theme;
  const script = document.createElement('script');
  script.textContent = indexHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1] as string;
  document.body.append(script);
}

test('切換主題立即生效並保存；主程式載入前就能套用', async () => {
  const root = document.documentElement;
  const background = () => getComputedStyle(root).backgroundColor;
  await open(contentOf([p('甲')]));
  const light = background();
  button('閱讀外觀').click();
  const seen = new Set([light]);
  for (const name of ['護眼', '暗色']) {
    choose(name);
    seen.add(background());
  }
  expect(seen.size).toBe(3);
  const dark = background();

  boot();
  expect(background()).toBe(dark);
  for (const saved of [undefined, '{', '{"size":20}']) {
    localStorage.clear();
    if (saved) localStorage.setItem('appearance', saved);
    boot();
    expect(background()).toBe(light);
  }
});

test('跟隨系統：系統切換時即時更新，淺色可用護眼；手動選定後不受影響', async () => {
  const system = Object.assign(new EventTarget(), { matches: false });
  const spy = vi.spyOn(window, 'matchMedia').mockReturnValue(system as unknown as MediaQueryList);
  const setSystem = (dark: boolean) => {
    system.matches = dark;
    system.dispatchEvent(new Event('change'));
  };
  const theme = () => document.documentElement.dataset.theme;
  const lightChoice = () =>
    [...document.querySelectorAll('dialog[open] fieldset')].find((f) =>
      f.textContent?.startsWith('系統為淺色時使用'),
    ) as HTMLElement;
  try {
    startAppearance();
    expect(theme()).toBe('light'); // 預設跟隨系統
    setSystem(true);
    expect(theme()).toBe('dark');

    await open(contentOf([p('甲')]));
    button('閱讀外觀').click();
    lightChoice().querySelectorAll('label')[1]?.click();
    expect(theme()).toBe('dark'); // 系統仍是深色
    setSystem(false);
    expect(theme()).toBe('sepia');
    boot();
    expect(theme()).toBe('sepia');

    choose('亮色');
    expect(lightChoice().checkVisibility()).toBe(false);
    setSystem(true);
    expect(theme()).toBe('light');
    boot();
    expect(theme()).toBe('light');

    choose('跟隨系統');
    expect(theme()).toBe('dark');
    expect(lightChoice().checkVisibility()).toBe(true);
    boot();
    expect(theme()).toBe('dark');
    setSystem(false);
    expect(theme()).toBe('sepia'); // 保留先前的選擇
  } finally {
    spy.mockRestore();
  }
});

// ---- 上下捲動與自動播放 ----

const scroller = () => document.querySelector('.reader__view') as HTMLElement;
const useScroll = (speed = 15) => applyAppearance({ ...loadAppearance(), flow: 'scroll', speed });
/** 畫面最上方第一行完整的字 */
function topLine(length = 12): string {
  const box = viewBox();
  const walker = document.createTreeWalker(flowOf(), NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    for (let i = 0; i < (node.nodeValue?.length ?? 0); i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const rect = range.getClientRects()[0];
      if (rect && rect.top >= box.top - 1) return (node.nodeValue ?? '').slice(i, i + length);
    }
  return '';
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function scrollTo(top: number) {
  scroller().scrollTop = top;
  await frame();
  await frame();
}

test.each([
  [375, 667],
  [1200, 760],
])('%i×%i：上下捲動時位置指向最上面一行，重開後回到同一行', async (width, height) => {
  await page.viewport(width, height);
  useScroll();
  const r = await open(contentOf(MIXED));
  expect(scroller().scrollWidth).toBeLessThanOrEqual(scroller().clientWidth);
  const end = scroller().scrollHeight - scroller().clientHeight;
  for (let top = 100; top < end; top += 37) {
    await scrollTo(top);
    const position = r.position();
    const line = topLine(5);
    // 最上面是分隔線時，位置指向它，第一行字在下一個區塊
    const divider = MIXED[position.block]?.type === 'divider';
    const block = MIXED[position.block + (divider ? 1 : 0)] as Block;
    expect(squash(textOf([block]).slice(position.offset))).toContain(squash(line));
    expect(squash(textOf([block]).slice(position.offset)).indexOf(squash(line))).toBeLessThan(2);
    r.goTo(position);
    expect(topLine(5)).toBe(line);
    expect(Math.abs(scroller().scrollTop - top)).toBeLessThan(80);
  }
});

test('捲動後回報位置；開書、改字級、旋轉與切換翻頁方式都停在同一句且不回報', async () => {
  await page.viewport(390, 844);
  const onMove = vi.fn();
  const text = long(300);
  const start = { ...at(0, 0, text.indexOf('第150句')) };
  const r = await open(contentOf([p(text)]), { position: start, onMove });
  button('閱讀外觀').click();
  choose('上下捲動');
  expect(loadAppearance().flow).toBe('scroll');
  await frame();
  expect(scroller().scrollTop).toBeGreaterThan(1000);
  const sees = () => {
    const box = viewBox();
    const range = document.createRange();
    const node = flowOf().querySelector('p')?.firstChild as Text;
    range.setStart(node, start.offset);
    range.setEnd(node, start.offset + 1);
    const { top } = range.getBoundingClientRect();
    return top >= box.top - 12 && top < box.top + 60;
  };
  expect(sees()).toBe(true);
  setSize(28);
  await frame();
  expect(sees()).toBe(true);
  await page.viewport(844, 390);
  await wait(100);
  expect(sees()).toBe(true);
  choose('左右翻頁');
  await frame();
  expect(scroller().scrollTop).toBe(0);
  expect(visibleText()).toContain('第150句');
  choose('上下捲動');
  await wait(700);
  expect(sees()).toBe(true);
  expect(r.position()).toEqual(start);
  expect(onMove).not.toHaveBeenCalled();
  await userEvent.keyboard('{Escape}');

  await scrollTo(scroller().scrollTop + 900);
  await vi.waitFor(() => expect(onMove).toHaveBeenCalledOnce());
  expect(onMove.mock.calls[0]?.[0].offset).toBeGreaterThan(start.offset);
  await scrollTo(scroller().scrollTop + 300);
  r.destroy(); // 立即關閉也會回報最後的位置
  expect(onMove).toHaveBeenCalledTimes(2);
  expect(onMove.mock.calls[1]?.[1]).toBeLessThan(1);
});

test('上下捲動：點哪裡都只切換工具列；章末按鈕換章，捲到全書末尾視為讀完', async () => {
  await page.viewport(390, 844);
  useScroll();
  const onMove = vi.fn();
  const r = await open(contentOf([p(long(60))], [p(long(60))]), { onMove });
  tap(350);
  expect(barOpen()).toBe(false);
  tap(40);
  expect(barOpen()).toBe(true);
  swipe(300, 100);
  expect(scroller().scrollTop).toBe(0);
  const turn = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('.reader__turns button')].find(
      (b) => b.textContent === label,
    ) as HTMLButtonElement;
  expect(turn('上一章').hidden).toBe(true);
  turn('下一章').click();
  expect(labelText()).toMatch(/^章2　1／/);
  expect(turn('下一章').hidden).toBe(true);
  turn('上一章').click();
  expect(labelText()).toMatch(/^章1　1／/);
  // 鍵盤一次一個畫面，可跨章
  const [, count] = pages();
  for (let i = 0; i < count * 2 && r.position().chapter === 0; i++) r.next();
  expect(r.position()).toEqual(at(1, 0, 0));
  r.prev();
  expect(pages()).toEqual([count, count]);
  r.goTo(at(1, 0, 0));
  onMove.mockClear();
  await scrollTo(1e6);
  await vi.waitFor(() => expect(onMove).toHaveBeenCalled());
  expect(onMove.mock.lastCall?.[1]).toBe(1);
});

test('捲到圖片中間時，重開後停在這張圖片', async () => {
  await page.viewport(390, 844);
  useScroll();
  const canvas = Object.assign(document.createElement('canvas'), { width: 300, height: 600 });
  const png = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b as Blob)));
  const r = await open(
    contentOf([p(long(20)), { type: 'image', imageId: '1', alt: '' }, p(long(60))]),
    { files: { 'image:1': png } },
  );
  const img = document.querySelector('.reader__flow img') as HTMLImageElement;
  await vi.waitFor(() => expect(img.getBoundingClientRect().height).toBe(600));
  await frame();
  await scrollTo(img.offsetTop - flowOf().offsetTop + 200);
  expect(r.position()).toEqual(at(0, 1, 0));
});

test('自動播放：速度以行計、可即時調整並保存；點一下暫停', async () => {
  await page.viewport(390, 844);
  useScroll(60);
  const request = vi.spyOn(navigator.wakeLock, 'request').mockRejectedValue(new Error('拒絕'));
  await open(contentOf([p(long(300))]));
  const travel = async (ms: number) => {
    const from = scroller().scrollTop;
    const began = performance.now();
    await wait(ms);
    return ((scroller().scrollTop - from) / (performance.now() - began)) * 1000;
  };
  expect(button('上一頁').hidden).toBe(true);
  button('播放').click();
  expect(request).toHaveBeenCalledWith('screen');
  const line = Number.parseFloat(getComputedStyle(flowOf()).lineHeight);
  const fast = await travel(1000);
  expect(fast).toBeGreaterThan(line * 0.8); // 每分鐘 60 行＝每秒一行
  expect(fast).toBeLessThan(line * 1.2);
  const input = document.querySelector('[aria-valuetext^="每分鐘"]') as HTMLInputElement;
  input.value = '15';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  expect(loadAppearance().speed).toBe(15);
  const slow = await travel(1000);
  expect(slow).toBeGreaterThan(line * 0.15);
  expect(slow).toBeLessThan(line * 0.35);
  // 閒置後收起工具列，仍在播放
  await vi.waitFor(() => expect(barOpen()).toBe(false), 4000);
  tap(195);
  expect(barOpen()).toBe(true);
  expect(button('播放')).toBeTruthy();
  await frame();
  expect(await travel(300)).toBe(0);
  expect(flowOf().style.translate).toBe('');
});

test('自動播放：手指滑動時讓位；打開面板與切到背景時停止', async () => {
  await page.viewport(390, 844);
  useScroll(60);
  await open(contentOf([p(long(300))]));
  const view = scroller();
  const touch = (type: string, touching: boolean) =>
    view.dispatchEvent(
      new TouchEvent(type, {
        touches: touching ? [new Touch({ identifier: 1, target: view })] : [],
      }),
    );
  button('播放').click();
  await wait(200);
  touch('touchstart', true);
  await frame();
  view.scrollTop = 500;
  await wait(300);
  expect(view.scrollTop).toBe(500);
  touch('touchend', false);
  await wait(300);
  expect(view.scrollTop).toBeGreaterThan(500);
  expect(view.scrollTop).toBeLessThan(540);

  button('閱讀外觀').click();
  expect(button('播放')).toBeTruthy();
  await userEvent.keyboard('{Escape}');
  button('播放').click();
  expect(button('暫停')).toBeTruthy();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  hidden.mockRestore();
  expect(button('播放')).toBeTruthy();
});

test('自動播放：章末停下，按「下一章」接著播放；書末停止並視為讀完', async () => {
  await page.viewport(390, 844);
  useScroll(60);
  const onMove = vi.fn();
  await open(contentOf([p(long(60))], [p(long(60))]), { onMove });
  button('播放').click();
  await scrollTo(scroller().scrollHeight - scroller().clientHeight - 10);
  await vi.waitFor(() => expect(button('播放')).toBeTruthy());
  expect(labelText()).toMatch(/^章1/);
  expect(barOpen()).toBe(false); // 不擋住「下一章」
  (document.querySelector('.reader__turns .btn--primary') as HTMLElement).click();
  expect(labelText()).toMatch(/^章2/);
  expect(button('暫停')).toBeTruthy();
  await wait(200);
  expect(scroller().scrollTop).toBeGreaterThan(0);
  await scrollTo(scroller().scrollHeight - scroller().clientHeight - 10);
  await vi.waitFor(() => expect(button('播放')).toBeTruthy());
  await vi.waitFor(() => expect(onMove.mock.lastCall?.[1]).toBe(1));
  expect(document.querySelector('.toast')?.textContent).toContain('已經是最後一頁');
});

test('自動播放：真正點在圖示上也會開始，再點一次暫停', async () => {
  await page.viewport(390, 844);
  useScroll(60);
  await open(contentOf([p(long(300))]));
  await userEvent.click(button('播放')); // 點在正中央的圖示，按下後圖示會被換掉
  await wait(500);
  expect(button('暫停')).toBeTruthy();
  const { scrollTop } = scroller();
  expect(scrollTop).toBeGreaterThan(5);
  await userEvent.click(button('暫停'));
  expect(button('播放')).toBeTruthy();
  expect(barOpen()).toBe(true);
});
