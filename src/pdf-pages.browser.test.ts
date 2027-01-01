import './styles/tokens.css';
import './styles/base.css';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { Book, BookContent, Position } from '../shared/book';
import type { ParsedBook } from './import';
import { parsePdf } from './parsers/pdf';
import { makePdf, typeset } from './parsers/pdf-sample';
import { toPage, toText } from './pdf-pages';
import { reader } from './reader';

const PARAGRAPH =
  '很久以前，有一個人住在海邊的小鎮。他每天清晨都會走到碼頭，看著漁船一艘一艘地離開。';
const NUMBERS = '甲乙丙丁戊己庚辛壬癸';
const COUNT = 30;
/** 每頁一段，每 10 頁一個書籤 */
const file = makePdf({
  pages: Array.from({ length: COUNT }, (_, i) => {
    const n = `${NUMBERS[i % 10]}${NUMBERS[Math.floor(i / 10)]}`;
    return typeset([`${n}${PARAGRAPH}${n}說。`])[0] ?? [];
  }),
  outline: [0, 10, 20].map((n) => ({ title: `第${n}頁起`, page: n })),
});
let parsed: ParsedBook;

let view: ReturnType<typeof reader> | undefined;
async function open(
  options: { scanned?: boolean; position?: Position; missing?: boolean; onMove?: () => void } = {},
) {
  parsed ??= await parsePdf(file, async () => {});
  const toc = parsed.content.toc.map((t, i) => ({
    ...t,
    target: { kind: 'page' as const, page: i * 10 },
  }));
  const book: Book = {
    id: 'b',
    format: 'pdf',
    title: '書',
    author: '',
    reflowable: !options.scanned,
    pageCount: COUNT,
    addedAt: 0,
    updatedAt: 0,
  };
  const content: BookContent = options.scanned ? { chapters: [], toc } : parsed.content;
  view = reader({
    book,
    content,
    storage: { getFile: async () => (options.missing ? undefined : file) },
    ...(options.position && { position: options.position }),
    ...(options.onMove && { onMove: options.onMove }),
    onClose: () => {},
  });
  document.body.append(view.el);
  return view;
}
beforeEach(async () => {
  document.documentElement.style.setProperty('--duration-base', '0s');
  await page.viewport(390, 844);
});
afterEach(() => {
  view?.destroy();
  document.body.replaceChildren();
  localStorage.clear();
});

const at = (n: number): Position => ({ kind: 'page', page: n });
const one = <T extends Element = HTMLElement>(selector: string) =>
  document.querySelector(selector) as T;
const button = (name: string) => one<HTMLButtonElement>(`.reader [aria-label="${name}"]`);
const pdf = () => one('.pdf');
const labelText = () => one('.reader__label').textContent;
const sheet = () => one('.pdf__sheet:not([aria-hidden])');
const barOpen = () => one('.reader__bar').classList.contains('is-open');
const drawn = (n: number) =>
  vi.waitFor(
    () => {
      expect(sheet().ariaLabel).toBe(`第 ${n} 頁`);
      expect(sheet().querySelector('canvas')?.width).toBeGreaterThan(0);
    },
    { timeout: 5000 },
  );
const zoom = () => new DOMMatrix(getComputedStyle(sheet()).transform).a;
const offset = () => {
  const m = new DOMMatrix(getComputedStyle(sheet()).transform);
  return [m.e, m.f];
};
function pointer(type: string, id: number, x: number, y = 400) {
  pdf().dispatchEvent(
    new PointerEvent(type, {
      pointerId: id,
      isPrimary: id === 1,
      pointerType: 'touch',
      clientX: x,
      clientY: y,
      bubbles: true,
    }),
  );
}
function swipe(from: number, to: number) {
  pointer('pointerdown', 1, from);
  pointer('pointermove', 1, (from + to) / 2);
  pointer('pointermove', 1, to);
  pointer('pointerup', 1, to);
}
function tap(x: number, y = 400) {
  pointer('pointerdown', 1, x, y);
  pointer('pointerup', 1, x, y);
  pdf().dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true }));
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('切換模式後位於對應的頁，沒翻頁就切回時回到同一句', async () => {
  const onMove = vi.fn();
  const r = await open({ onMove });
  const text = toText(parsed.content, { kind: 'page', page: 14 });
  r.goTo({ ...text, offset: 5 });
  const before = r.position();
  button('原頁模式').click();
  await drawn(15);
  expect(r.position()).toEqual(at(14));
  expect(button('原頁模式').ariaPressed).toBe('true');
  expect(labelText()).toBe('第10頁起　15／30');
  expect(onMove).toHaveBeenLastCalledWith(at(14), expect.closeTo(14 / 29));
  button('原頁模式').click();
  expect(r.position()).toEqual(before);
  expect(document.querySelector('.pdf')).toBeNull();

  button('原頁模式').click();
  r.next();
  button('原頁模式').click();
  expect(r.position()).toEqual(toText(parsed.content, { kind: 'page', page: 15 }));
});

test('每一頁都能換算到重排位置再換回來', async () => {
  await open();
  for (let n = 0; n < COUNT; n++)
    expect(toPage(parsed.content, toText(parsed.content, { kind: 'page', page: n }))).toEqual(
      at(n),
    );
  expect(
    toPage({ chapters: [], toc: [] }, { kind: 'text', chapter: 3, block: 0, offset: 0 }),
  ).toEqual(at(0));
});

test('掃描檔直接進入原頁，不顯示切換按鈕；以保存的頁開啟', async () => {
  const r = await open({ scanned: true, position: at(20) });
  await drawn(21);
  expect(button('原頁模式').checkVisibility()).toBe(false);
  expect(labelText()).toBe('第20頁起　21／30');
  r.goTo(at(29));
  expect(button('下一頁').disabled).toBe(true);
  expect(one('.reader output').textContent).toBe('100.0%');
});

test('滑動翻頁；只保留目前與前後各一頁', async () => {
  const r = await open({ position: at(0) });
  await drawn(1);
  swipe(300, 100);
  expect(r.position()).toEqual(at(1));
  swipe(300, 100);
  swipe(100, 300);
  expect(r.position()).toEqual(at(1));
  for (let i = 0; i < 20; i++) r.next();
  await drawn(22);
  expect(document.querySelectorAll('.pdf__sheet')).toHaveLength(3);
  await vi.waitFor(() => expect(document.querySelectorAll('.pdf canvas')).toHaveLength(3));
});

test('雙指縮放；放大時拖曳不翻頁也不超出邊界，換頁後還原', async () => {
  const r = await open({ position: at(5) });
  await drawn(6);
  const sharp = (sheet().querySelector('canvas') as HTMLCanvasElement).width;
  pointer('pointerdown', 1, 150);
  pointer('pointerdown', 2, 250);
  pointer('pointermove', 1, 100);
  pointer('pointermove', 2, 300);
  pointer('pointerup', 2, 300);
  pointer('pointerup', 1, 100);
  expect(zoom()).toBeCloseTo(2, 1);
  await vi.waitFor(() =>
    expect((sheet().querySelector('canvas') as HTMLCanvasElement).width).toBeGreaterThan(
      sharp * 1.5,
    ),
  );
  const [before = 0] = offset();
  swipe(200, 120);
  expect(offset()[0]).toBeCloseTo(before - 80);
  for (let i = 0; i < 5; i++) swipe(380, 10);
  expect(offset()[0]).toBeCloseTo(390 - 390 * zoom());
  expect(r.position()).toEqual(at(5));
  tap(380);
  await wait(300);
  expect(r.position()).toEqual(at(5)); // 放大時點兩側只切換工具列
  expect(barOpen()).toBe(false);

  // 縮到最小時還原
  pointer('pointerdown', 1, 50);
  pointer('pointerdown', 2, 350);
  pointer('pointermove', 2, 80);
  pointer('pointerup', 2, 80);
  pointer('pointerup', 1, 50);
  expect(zoom()).toBe(1);
  expect(r.position()).toEqual(at(5));
  r.next();
  expect(zoom()).toBe(1);
});

test('雙擊以點的位置放大，再雙擊還原；單擊仍可翻頁', async () => {
  const r = await open({ position: at(5) });
  await drawn(6);
  const [x0 = 0] = offset();
  tap(350);
  tap(350);
  expect(zoom()).toBe(2.5);
  expect(offset()[0]).toBeCloseTo(Math.max(390 - 390 * 2.5, 350 - (350 - x0) * 2.5));
  await wait(300);
  expect(r.position()).toEqual(at(5));
  tap(100);
  tap(100);
  expect(zoom()).toBe(1);
  await wait(300);
  tap(350);
  await vi.waitFor(() => expect(r.position()).toEqual(at(6)));
});

test('鍵盤可縮放與移動，沒有放大時方向鍵翻頁', async () => {
  const r = await open({ position: at(5) });
  await drawn(6);
  r.focus();
  await userEvent.keyboard('+');
  expect(zoom()).toBeCloseTo(1.5);
  const [before = 0] = offset();
  await userEvent.keyboard('{ArrowRight}');
  expect(offset()[0]).toBeLessThan(before);
  await userEvent.keyboard('0{ArrowRight}');
  expect(zoom()).toBe(1);
  expect(r.position()).toEqual(at(6));
});

test('滑桿以頁為單位，拖曳時預覽章名，可返回', async () => {
  const r = await open({ position: at(3) });
  const seek = one<HTMLInputElement>('.reader input[type="range"]');
  const set = (value: number, type: string) => {
    seek.valueAsNumber = value;
    seek.dispatchEvent(new Event(type, { bubbles: true }));
  };
  set(700, 'input');
  expect(one('.slider__head').textContent).toContain('第20頁起');
  expect(r.position()).toEqual(at(3));
  set(700, 'input');
  seek.dispatchEvent(new Event('change', { bubbles: true }));
  expect(r.position()).toEqual(at(20));
  seek.focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(r.position()).toEqual(at(21));
  await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
  expect(r.position()).toEqual(at(19));
  expect(seek.getAttribute('aria-valuetext')).toMatch(/^第10頁起，65\.5%$/);
  button('回到跳轉前的位置').click();
  expect(r.position()).toEqual(at(3));
});

test('目錄跳到對應的頁；外觀面板停用字體與排版', async () => {
  const r = await open({ position: at(12) });
  button('目錄').click();
  expect(one('.toc__item[aria-current]').textContent).toBe('第10頁起');
  [...document.querySelectorAll<HTMLElement>('.toc__item')].at(-1)?.click();
  expect(r.position()).toEqual(at(20));

  button('閱讀外觀').click();
  expect(one('dialog[open]').textContent).toContain('原頁模式只能更換主題');
  expect(one<HTMLInputElement>('dialog[open] input[type="range"]').disabled).toBe(true);
  const sections = [...document.querySelectorAll<HTMLFieldSetElement>('dialog[open] fieldset')];
  expect(sections.map((f) => f.disabled)).toEqual([false, false, true, true, true, true]);
});

test('讀不到原檔時說明原因，仍可切回重排', async () => {
  const r = await open({ position: at(3), missing: true });
  await vi.waitFor(() => expect(pdf().textContent).toContain('無法顯示原頁'));
  button('原頁模式').click();
  expect(r.position().kind).toBe('text');
});

test('375 寬時所有按鈕仍在同一排', async () => {
  await page.viewport(375, 667);
  await open({ position: at(3) });
  button('回到跳轉前的位置').hidden = false;
  const buttons = [...document.querySelectorAll('.reader__bar button')].filter((b) =>
    b.checkVisibility(),
  );
  expect(buttons).toHaveLength(7);
  expect(new Set(buttons.map((b) => b.getBoundingClientRect().top)).size).toBe(1);
  for (const b of buttons) expect(b.getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
});
