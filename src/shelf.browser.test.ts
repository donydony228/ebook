import './styles/tokens.css';
import './styles/base.css';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { type Entry, shelf } from './shelf';
import type { Filter } from './shelf-filter';
import { h } from './ui';

const DAY = 86_400_000;
const entry = (
  id: string,
  changes: Partial<Entry['book']> & { read?: number; at?: number } = {},
) => {
  const { read, at = 0, ...book } = changes;
  return {
    book: {
      id,
      format: 'epub',
      title: `書${id}`,
      author: `作者${id}`,
      reflowable: true,
      addedAt: 1,
      updatedAt: 1,
      ...book,
    },
    progress:
      read === undefined
        ? undefined
        : { bookId: id, position: { kind: 'page', page: 0 }, fraction: read, readAt: at },
    downloaded: true,
  } as Entry;
};

let view: ReturnType<typeof shelf>;
const covers = new Map<string, Blob>();
const onOpen = vi.fn();
const onClear = vi.fn();
const onMore = vi.fn();
const filter: Filter = { query: '', status: 'all', sort: 'recent' };
beforeEach(async () => {
  await page.viewport(1200, 800);
  covers.clear();
  onOpen.mockClear();
  Object.assign(filter, { query: '', status: 'all', sort: 'recent' });
  view = shelf({
    storage: { getFile: async (id) => covers.get(id) },
    onOpen,
    onMore,
    empty: () => h('p', {}, '沒有書'),
    filter,
    onClear,
  });
  document.body.append(view.el);
});
afterEach(() => view.el.remove());

const tiles = () => [...view.el.querySelectorAll<HTMLElement>('.tile')];
const texts = () => tiles().map((t) => [...t.children].map((c) => c.textContent).join(' '));
const heading = () => view.el.querySelector('.shelf__heading');
const hero = () => view.el.querySelector<HTMLElement>('.shelf__hero');
async function image(color: string) {
  const canvas = new OffscreenCanvas(20, 30);
  const context = canvas.getContext('2d');
  if (!context) throw new Error();
  context.fillStyle = color;
  context.fillRect(0, 0, 20, 30);
  return canvas.convertToBlob();
}

test('載入中、沒有書與錯誤', () => {
  expect(view.el.querySelector('[aria-busy=true]')).not.toBeNull();
  view.show([]);
  expect(view.el.textContent).toBe('沒有書');
  view.show([entry('a')]);
  expect(tiles()).toHaveLength(1);
  view.show([]);
  expect(view.el.textContent).toBe('沒有書');
  view.fail();
  expect(view.el.textContent).toContain('無法載入書庫');
  expect(view.el.querySelector('button')?.textContent).toBe('重新載入');
});

test('以最近閱讀或加入排序，顯示作者、進度與下載狀態', () => {
  view.show([
    entry('未讀', { addedAt: 5 }),
    entry('讀完', { read: 1, at: 30 }),
    entry('在讀', { read: 0.996, at: 20 }),
    { ...entry('雲端', { read: 0.2, at: 40 }), downloaded: false },
    entry('新加入', { addedAt: 50, author: '' }),
  ]);
  expect(texts()).toEqual([
    '書新加入 書新加入 未讀',
    '書雲端 書雲端 作者雲端 未下載',
    '書讀完 書讀完 作者讀完 讀完',
    '書在讀 書在讀 作者在讀 99%',
    '書未讀 書未讀 作者未讀 未讀',
  ]);
  tiles()[2]?.click();
  expect(onOpen.mock.calls[0]?.[0].book.id).toBe('讀完');
});

test('手機顯示三欄與「繼續閱讀」，同一本不重複；讀完的不算', async () => {
  await page.viewport(390, 844);
  view.show([
    entry('a', { read: 1, at: 9 * DAY }),
    entry('b', { read: 0.42, at: 8 * DAY }),
    ...['c', 'd', 'e'].map((id) => entry(id)),
  ]);
  expect(hero()?.textContent).toContain('書b');
  expect(hero()?.textContent).toContain('42%');
  const shown = tiles().filter((t) => t.checkVisibility());
  expect(shown).toHaveLength(4);
  expect(new Set(shown.slice(0, 3).map((t) => t.getBoundingClientRect().top)).size).toBe(1);
  hero()?.click();
  expect(onOpen.mock.calls[0]?.[0].book.id).toBe('b');
  view.focus('b');
  expect(document.activeElement).toBe(hero());

  view.show([entry('b', { read: 0.42, at: 1 })]);
  expect(heading()?.checkVisibility()).toBe(false);
  view.show([entry('c')]); // 都沒讀過
  expect(hero()?.checkVisibility()).toBe(false);
  expect(heading()?.checkVisibility()).toBe(true);

  await page.viewport(1200, 800);
  view.show([entry('b', { read: 0.42, at: 1 })]);
  expect(hero()?.checkVisibility()).toBe(false);
  view.focus('b');
  expect(document.activeElement).toBe(tiles()[0]);
});

test('「更多」不會打開書，名稱隨書名更新', async () => {
  const more = () => view.el.querySelector<HTMLElement>('li .shelf__more');
  view.show([entry('a', { read: 0.4, at: 9 })]);
  expect(more()?.ariaLabel).toBe('更多：書a');
  more()?.click();
  expect(onMore.mock.calls[0]?.[0].book.id).toBe('a');
  expect(onOpen).not.toHaveBeenCalled();
  view.show([entry('a', { read: 0.4, at: 9, title: '新名' })]);
  expect(more()?.ariaLabel).toBe('更多：新名');

  await page.viewport(390, 844);
  const onHero = view.el.querySelector<HTMLElement>('.shelf__current .shelf__more');
  expect(onHero?.checkVisibility()).toBe(true);
  onHero?.click();
  expect(onMore).toHaveBeenCalledTimes(2);
});

test('更新時保留焦點與原有項目，只重排有變動的書', () => {
  view.show([entry('a', { addedAt: 3 }), entry('b', { addedAt: 2 }), entry('c')]);
  const [a, b] = tiles();
  b?.focus();
  view.show([entry('a', { addedAt: 3 }), entry('b', { addedAt: 2, title: '新名' }), entry('d')]);
  expect(document.activeElement).toBe(b);
  expect(tiles()[0]).toBe(a);
  expect(tiles().map((t) => t.querySelector('b')?.textContent)).toEqual(['書a', '新名', '書d']);
});

test('有封面時顯示封面，更換後更新，移除時釋放', async () => {
  const revoke = vi.spyOn(URL, 'revokeObjectURL');
  covers.set('a', await image('red'));
  view.show([entry('a'), entry('b')]);
  const img = () => tiles()[0]?.querySelector('img');
  await vi.waitFor(() => expect(img()?.naturalWidth).toBe(20));
  const first = img()?.src;
  expect(tiles()[1]?.querySelector('img')).toBeNull();
  expect(tiles()[1]?.querySelector('.cover')?.textContent).toBe('書b');

  covers.set('a', await image('blue'));
  view.refreshCover('a');
  await vi.waitFor(() => expect(img()?.src).not.toBe(first));
  expect(revoke).toHaveBeenCalledWith(first);
  const second = img()?.src;
  view.show([entry('b')]);
  expect(revoke).toHaveBeenCalledWith(second);
});

test('下載進度顯示在封面下方與「繼續閱讀」', async () => {
  await page.viewport(390, 844);
  const books = [
    { ...entry('a', { read: 0.3, at: 1 }), downloaded: false },
    { ...entry('b'), downloaded: false },
  ];
  view.show(books);
  view.setDownload('a', 0);
  view.setDownload('b', 0.459);
  const bar = hero()?.querySelector('[role=progressbar]');
  view.setDownload('a', 0.5);
  expect(hero()?.textContent).toContain('下載中');
  expect(hero()?.querySelector('[role=progressbar]')).toBe(bar);
  expect(bar?.ariaValueNow).toBe('50');
  expect(texts().find((t) => t.includes('書b'))).toContain('下載中 45%');
  view.setDownload('a', undefined);
  expect(hero()?.textContent).toContain('已讀');
  view.setDownload('b', undefined);
  expect(texts().find((t) => t.includes('書b'))).toContain('未下載');
});

test('書名只當成文字，過長時截短，不撐開版面', async () => {
  await page.viewport(375, 667);
  const title = `<img src=x onerror=alert(1)>${'很長的書名'.repeat(80)}`;
  view.show([
    entry('a', { title, author: 'x'.repeat(500) }),
    entry('b', { title, author: 'x'.repeat(500), read: 0.1, at: 5 }),
    ...['c', 'd'].map((id) => entry(id)),
  ]);
  expect(view.el.querySelector('img')).toBeNull();
  expect(document.documentElement.scrollWidth).toBe(375);
  for (const tile of tiles().filter((t) => t.checkVisibility()))
    expect(tile.getBoundingClientRect().height).toBeLessThan(260);
});

test('兩百本書', async () => {
  const blob = await image('green');
  const books = Array.from({ length: 200 }, (_, i) =>
    entry(`${i}`, { addedAt: i, read: 0.5, at: i }),
  );
  for (const { book } of books) covers.set(book.id, blob);
  let start = performance.now();
  view.show(books);
  view.el.getBoundingClientRect();
  expect(performance.now() - start).toBeLessThan(500);
  await vi.waitFor(() => expect(view.el.querySelectorAll('.tile img')).toHaveLength(200), 5000);
  start = performance.now();
  view.show(books.with(100, entry('100', { addedAt: 100, read: 0.6, at: 999 })));
  view.el.getBoundingClientRect();
  expect(performance.now() - start).toBeLessThan(200);
  expect(texts()[0]).toContain('60%');
});

test('搜尋時不顯示「繼續閱讀」，清除後恢復，封面不重新讀取', async () => {
  await page.viewport(390, 844);
  covers.set('a', await image('red'));
  view.show([entry('a', { read: 0.4, at: 9 }), entry('b'), entry('c')]);
  await vi.waitFor(() => expect(tiles()[0]?.querySelector('img')).not.toBeNull());
  const src = tiles()[0]?.querySelector('img')?.src;

  filter.query = '書a';
  view.refilter();
  expect(hero()?.checkVisibility()).toBe(false);
  expect(tiles().map((t) => t.checkVisibility())).toEqual([true]);
  expect(heading()?.textContent).toBe('找到 1 本');
  const none = () => view.el.querySelector('.empty');
  expect(none()?.checkVisibility()).toBe(false);

  filter.query = '沒有這本';
  view.refilter();
  expect(tiles()).toEqual([]);
  expect(none()?.checkVisibility()).toBe(true);
  none()?.querySelector('button')?.click();
  expect(onClear).toHaveBeenCalledOnce();

  filter.query = '';
  view.refilter();
  expect(tiles()).toHaveLength(3);
  expect(hero()?.checkVisibility()).toBe(true);
  expect(tiles()[0]?.querySelector('img')?.src).toBe(src);
  expect(heading()?.textContent).toBe('所有書籍');
});

test('搜尋期間加入的書，清除條件後也有封面；書庫是空的時不顯示查無結果', async () => {
  covers.set('b', await image('red'));
  filter.query = '書a';
  view.show([entry('a'), entry('b')]);
  expect(tiles()).toHaveLength(1);
  filter.query = '';
  view.refilter();
  await vi.waitFor(() => expect(view.el.querySelectorAll('.tile img')).toHaveLength(1));
  filter.query = '書a';
  view.show([]);
  expect(view.el.textContent).toBe('沒有書');
  view.refilter();
  expect(view.el.textContent).toBe('沒有書');
});
