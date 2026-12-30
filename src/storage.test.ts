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

  expect(await s.listBooks()).toEqual([{ book: book(), progress: progress(), downloaded: true }]);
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

test('移除下載只清掉內容；還沒上傳完成的書不移除', async () => {
  const s = createStorage(freshName());
  const files = { cover: new Blob(['封面']), 'image:0': new Blob(['圖']), original: new Blob() };
  for (const id of ['a', 'ab']) await s.saveBook(book(id), content, files);
  await s.saveProgress(progress());
  const before = await s.getParts('a');
  expect(await s.removeDownload('a')).toBe(false);
  expect(await s.getParts('a')).toEqual(before);

  const change = (await s.listChanges()).find((c) => c.key === 'book:a');
  if (!change) throw new Error('沒有等待上傳');
  await s.failChange(change, 0, 'storage_full'); // 不再自動重試，仍然沒有上傳
  expect(await s.removeDownload('a')).toBe(false);
  await s.finishChange(change);
  expect(await s.removeDownload('a')).toBe(true);
  expect(await s.getParts('a')).toMatchObject({ book: book(), content: undefined });
  expect((await s.getParts('a')).files.map((f) => f.name)).toEqual(['cover']);
  expect(await s.getProgress('a')).toEqual(progress());
  expect((await s.getParts('ab')).files).toHaveLength(3); // 不影響其他書
  expect(await s.getContent('ab')).toBeDefined();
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
  expect(await next.listBooks()).toEqual([
    { book: book(), progress: progress(), downloaded: true },
  ]);
  expect(await (await next.getFile('a', 'cover'))?.text()).toBe('封面');
  expect(upgrade).toHaveBeenCalledOnce();

  await expect(old.listBooks()).rejects.toMatchObject({ code: 'outdated' });
});

test('變更與資料一起進入佇列；同一本書的同類變更只留一筆', async () => {
  const s = createStorage(freshName());
  await s.saveBook(book(), content, {});
  for (let i = 0; i < 5; i++) await s.saveProgress({ ...progress(), readAt: i });
  expect((await s.listChanges()).map((c) => c.key)).toEqual(['book:a', 'progress:a']);

  // 資料沒寫成功時，佇列也不留下
  const bad = { cover: (() => {}) as unknown as Blob };
  await expect(s.saveBook(book('b'), content, bad)).rejects.toThrow();
  expect(await s.saveProgress(progress('none'))).toBe(false);
  expect(await s.listChanges()).toHaveLength(2);

  await s.deleteBook('a'); // 不必再上傳
  expect((await s.listChanges()).map((c) => c.key)).toEqual(['delete:a']);
});

test('送出期間的新變更不會被移除，也不會被標為失敗', async () => {
  const s = createStorage(freshName());
  await s.saveBook(book(), content, {});
  const [sent] = await s.listChanges();
  if (!sent) throw new Error('沒有變更');
  await s.saveBook(book(), content, {});
  await s.failChange(sent, 500, 'invalid');
  await s.finishChange(sent);
  const [left] = await s.listChanges();
  expect(left).toMatchObject({ attempts: 1, retryAt: 500 });
  expect(left?.error).toBeUndefined();
  expect(left?.version).not.toBe(sent.version);

  if (left) await s.failChange(left, 900, 'invalid');
  expect((await s.listChanges())[0]?.error).toBe('invalid');
  await s.retryChanges();
  expect((await s.listChanges())[0]).toMatchObject({ attempts: 0, retryAt: 0 });
  expect((await s.listChanges())[0]?.error).toBeUndefined();
});

test('升級失敗時保留原資料，下次可再升級', async () => {
  const name = freshName();
  await createStorage(name).saveBook(book(), content, {});
  const broken = createStorage(name, [
    ...MIGRATIONS,
    async (_, tx) => {
      await tx.objectStore('books').clear();
      throw new Error('壞掉');
    },
  ]);
  await expect(broken.listBooks()).rejects.toThrow();
  expect(await createStorage(name).listBooks()).toHaveLength(1);
});

const remote = (id: string, updatedAt: number, title = '雲端') => ({
  ...book(id),
  title,
  updatedAt,
  coverSha256: null,
  totalBytes: 9,
});

test('套用雲端變更：較新的為準，刪除優先，且不再送回雲端', async () => {
  const s = createStorage(freshName());
  for (const id of ['old', 'new', 'gone', 'deleting']) {
    await s.saveBook({ ...book(id), updatedAt: 5 }, content, { cover: new Blob([id]) });
    await s.saveProgress({ ...progress(id), readAt: 5 });
  }
  await s.deleteBook('deleting');
  for (const change of await s.listChanges())
    if (change.kind === 'progress') await s.finishChange(change);

  await s.applyChanges({
    books: [remote('old', 9), remote('new', 1), remote('deleting', 9), remote('other', 1)],
    progress: [
      { ...progress('old'), readAt: 9, fraction: 0.9 },
      { ...progress('new'), readAt: 1, fraction: 0.1 },
      { ...progress('deleting'), readAt: 9 },
      { ...progress('unknown'), readAt: 9 },
    ],
    deleted: ['gone', 'never'],
    cursor: 7,
  });

  const books = new Map((await s.listBooks()).map((b) => [b.book.id, b]));
  expect([...books.keys()].sort()).toEqual(['new', 'old', 'other']);
  expect(books.get('old')).toMatchObject({ book: { title: '雲端' }, progress: { fraction: 0.9 } });
  expect(books.get('new')).toMatchObject({
    book: { title: '紅樓夢' },
    progress: { fraction: 0.5 },
  });
  expect(books.get('old')?.book).not.toHaveProperty('totalBytes');
  expect(await s.getContent('old')).toMatchObject(content); // 內容不受影響
  expect(await s.getContent('other')).toBeUndefined(); // 尚未下載
  expect(await s.getFile('gone', 'cover')).toBeUndefined();
  expect((await s.listChanges()).map((c) => c.key)).toEqual([
    'book:new',
    'book:old',
    'delete:deleting',
  ]);
  expect(await s.getCursor()).toBe(7);

  await s.applyChanges({ books: [], progress: [], deleted: ['deleting'], cursor: 3 });
  expect((await s.listChanges()).map((c) => c.key)).toEqual(['book:new', 'book:old']);
  expect(await s.getCursor()).toBe(7);
});

test('送達後採用雲端的書籍資訊；送出期間又有新變更時保留本機的', async () => {
  const s = createStorage(freshName());
  await s.saveBook({ ...book(), updatedAt: 9000 }, content, {});
  const remote = { ...book(), updatedAt: 5000, coverSha256: null, totalBytes: 1 };
  const [old] = await s.listChanges();
  await s.saveBook({ ...book(), updatedAt: 9500 }, content, {});
  if (!old) throw new Error('沒有變更');
  await s.finishChange(old, { book: remote });
  expect((await s.listBooks())[0]?.book.updatedAt).toBe(9500);
  expect(await s.listChanges()).toHaveLength(1);

  const [now] = await s.listChanges();
  if (!now) throw new Error('沒有變更');
  await s.finishChange(now, { book: remote });
  expect((await s.listBooks())[0]?.book).toEqual({ ...book(), updatedAt: 5000 });
  expect(await s.listChanges()).toEqual([]);

  // 送出期間已刪除的書不會重新出現
  await s.saveBook(book(), content, {});
  const [last] = await s.listChanges();
  await s.deleteBook('a');
  if (last) await s.finishChange(last, { book: remote });
  expect(await s.listBooks()).toEqual([]);
});

test('書已刪除時不保存下載的檔案與內容', async () => {
  const s = createStorage(freshName());
  expect(await s.saveFile('a', 'cover', new Blob(['x']))).toBe(false);
  expect(await s.saveContent('a', content)).toBe(false);
  expect(await s.getParts('a')).toEqual({ book: undefined, content: undefined, files: [] });
});

test('進度的時間一定比已知的晚；送達後採用雲端回應的進度', async () => {
  const s = createStorage(freshName());
  await s.saveBook(book(), content, {});
  await s.applyChanges({
    books: [],
    deleted: [],
    cursor: 1,
    progress: [{ ...progress(), readAt: 9000 }],
  });
  await s.saveProgress({ ...progress(), readAt: 100, fraction: 0.7 }); // 這台的時鐘較慢
  expect(await s.getProgress('a')).toMatchObject({ readAt: 9001, fraction: 0.7 });
  await s.saveProgress({ ...progress(), readAt: 9500 });
  expect(await s.getProgress('a')).toMatchObject({ readAt: 9500 });

  const sent = (await s.listChanges()).find((c) => c.kind === 'progress');
  if (!sent) throw new Error('沒有變更');
  const cloud = { ...progress(), readAt: 9200, fraction: 0.9 };
  await s.finishChange(sent, { progress: cloud });
  expect(await s.getProgress('a')).toEqual(cloud);
});

test('下載封面期間又換了封面，不會被舊的蓋掉；已刪除的書不能修改', async () => {
  const s = createStorage(freshName());
  expect(await s.editBook('a', { title: 'x' })).toBe(false);
  await s.applyChanges({
    books: [{ ...remote('a', 5), coverSha256: 'f'.repeat(64) }],
    progress: [],
    deleted: [],
    cursor: 1,
  });
  const [fetching] = await s.listChanges();
  expect(fetching).toMatchObject({ key: 'cover:a', sha256: 'f'.repeat(64) });
  await s.editBook('a', { cover: new Blob(['自選']) });
  if (fetching) await s.finishChange(fetching, { cover: new Blob(['雲端']) });
  expect(await (await s.getFile('a', 'cover'))?.text()).toBe('自選');
  expect((await s.listChanges()).map((c) => c.key)).toEqual(['edit:a']);
  await s.deleteBook('a');
  expect((await s.listChanges()).map((c) => c.key)).toEqual(['delete:a']);
});
