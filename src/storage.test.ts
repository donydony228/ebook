import 'fake-indexeddb/auto';
import { IDBObjectStore } from 'fake-indexeddb';
import { afterEach, expect, test, vi } from 'vitest';
import type { Book, BookContent, Progress } from '../shared/book';
import { createStorage, MIGRATIONS } from './storage';

const book = (id = 'a'): Book => ({
  id,
  format: 'epub',
  title: '紅樓夢',
  author: '曹雪芹',
  reflowable: true,
  addedAt: 1,
  updatedAt: 1,
});
const content: BookContent = {
  chapters: [
    { title: '第一回', blocks: [{ type: 'paragraph', spans: [{ text: '此開卷第一回也。' }] }] },
  ],
  toc: [{ title: '第一回', depth: 0, target: { kind: 'text', chapter: 0, block: 0, offset: 0 } }],
};
const progress = (bookId = 'a'): Progress => ({
  bookId,
  position: { kind: 'text', chapter: 0, block: 0, offset: 3 },
  fraction: 0.5,
  readAt: 2,
});

let n = 0;
const freshName = () => `test-${n++}`;
afterEach(() => vi.restoreAllMocks());

test('存入後可完整讀回書籍、內容、檔案與進度', async () => {
  const s = createStorage(freshName());
  await s.saveBook(book(), content, { original: new Blob(['原檔']), 'image:1': new Blob(['圖']) });
  expect(await s.saveProgress(progress())).toBe(true);

  expect(await s.listBooks()).toEqual([{ book: book(), progress: progress() }]);
  expect(await s.getContent('a')).toMatchObject(content);
  expect(await (await s.getFile('a', 'original'))?.text()).toBe('原檔');
  expect(await s.getFile('a', 'cover')).toBeUndefined();
});

test('刪除只影響指定的書，且不留下任何資料', async () => {
  const s = createStorage(freshName());
  for (const id of ['a', 'ab']) {
    await s.saveBook(book(id), content, { cover: new Blob([id]) });
    await s.saveProgress(progress(id));
  }
  await s.deleteBook('a');

  expect((await s.listBooks()).map((b) => b.book.id)).toEqual(['ab']);
  expect(await s.getContent('a')).toBeUndefined();
  expect(await s.getFile('a', 'cover')).toBeUndefined();
  expect(await (await s.getFile('ab', 'cover'))?.text()).toBe('ab');
  expect(await s.saveProgress(progress('a'))).toBe(false);
});

test('重新存入同一本書時清掉舊檔案', async () => {
  const s = createStorage(freshName());
  await s.saveBook(book(), content, { 'image:old': new Blob(['x']) });
  await s.saveBook(book(), content, { 'image:new': new Blob(['y']) });
  expect(await s.getFile('a', 'image:old')).toBeUndefined();
  expect(await s.getFile('a', 'image:new')).toBeDefined();
});

test('寫入中途失敗時不留半成品，原有資料不變', async () => {
  const s = createStorage(freshName());
  await s.saveBook(book(), content, { cover: new Blob(['舊']) });
  // 函式無法存入 IndexedDB，put 會在其他寫入送出後才拋錯
  const bad = { cover: (() => {}) as unknown as Blob };
  await expect(s.saveBook({ ...book(), title: '新' }, content, bad)).rejects.toThrow();
  await expect(s.saveBook(book('b'), content, bad)).rejects.toThrow();

  expect((await s.listBooks()).map((b) => b.book.title)).toEqual(['紅樓夢']);
  expect(await (await s.getFile('a', 'cover'))?.text()).toBe('舊');
  expect(await s.getContent('b')).toBeUndefined();
});

test('空間不足時回報 full，且不留半成品', async () => {
  const s = createStorage(freshName());
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    v,
    k,
  ) {
    if (this.name === 'files') throw new DOMException('', 'QuotaExceededError');
    return put.call(this, v, k);
  });
  await expect(s.saveBook(book(), content, { cover: new Blob(['x']) })).rejects.toMatchObject({
    code: 'full',
  });
  expect(await s.listBooks()).toEqual([]);
});

test('升級資料庫時保留資料，舊分頁得知需要重新載入', async () => {
  const name = freshName();
  const old = createStorage(name);
  await old.saveBook(book(), content, { cover: new Blob(['封面']) });
  await old.saveProgress(progress());

  const upgrade = vi.fn();
  const next = createStorage(name, [...MIGRATIONS, upgrade]);
  expect(await next.listBooks()).toEqual([{ book: book(), progress: progress() }]);
  expect(await (await next.getFile('a', 'cover'))?.text()).toBe('封面');
  expect(upgrade).toHaveBeenCalledOnce();

  await expect(old.listBooks()).rejects.toMatchObject({ code: 'outdated' });
});
