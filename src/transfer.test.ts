import 'fake-indexeddb/auto';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { ORIGIN, type Server, startServer } from '../dev/test-server';
import type { ChangesResponse, RemoteBook } from '../shared/api';
import type { Book, BookContent } from '../shared/book';
import { type Change, createStorage } from './storage';
import { createSync } from './sync';
import {
  bookUploader,
  coverFetcher,
  deleteSender,
  downloadBook,
  editSender,
  progressSender,
} from './transfer';

vi.mock('./unlock', () => ({ requestUnlock: async () => false }));

const content: BookContent = {
  chapters: [
    {
      title: '第一回',
      blocks: [
        { type: 'paragraph', spans: [{ text: '甄士隱夢幻識通靈' }] },
        { type: 'image', imageId: '0', alt: '' },
      ],
    },
  ],
  toc: [],
};
const FILES = {
  original: new Blob(['原檔'.repeat(1000)]),
  cover: new Blob(['封面']),
  'image:0': new Blob(['圖片']),
  'image:1': new Blob(['圖片']), // 與前一張相同，雲端只存一份
};

let server: Server;
/** 送達伺服器的請求 */
let sent: string[] = [];
/** 在請求送出前或收到回應後動手腳 */
let intercept: (request: string, next: () => Promise<Response>) => Promise<Response> = (_, next) =>
  next();

beforeAll(async () => {
  server = await startServer();
}, 30_000);
afterAll(() => server?.mf.dispose());
beforeEach(() => {
  sent = [];
  intercept = (_, next) => next();
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    init.signal?.throwIfAborted();
    const request = `${init.method ?? 'GET'} ${path}`;
    return intercept(request, async () => {
      sent.push(request);
      const { signal: _, ...rest } = init;
      return (await server.mf.dispatchFetch(`${ORIGIN}${path}`, {
        ...rest,
        headers: { Cookie: server.cookie, Origin: ORIGIN },
      } as Parameters<typeof server.mf.dispatchFetch>[1])) as unknown as Response;
    });
  });
});

let n = 0;
const device = () => createStorage(`transfer-${n++}`);
const signal = () => new AbortController().signal;
const newBook = (): Book => ({
  id: crypto.randomUUID(),
  format: 'epub',
  title: '紅樓夢',
  author: '曹雪芹',
  reflowable: true,
  addedAt: 1000,
  updatedAt: 1000,
});
const uploads = () => sent.filter((r) => r.startsWith('PUT') && r.includes('/files/'));
const downloads = () => sent.filter((r) => /^GET .*\/files\//.test(r));

/** 電腦匯入並上傳，手機取得書單 */
async function uploaded() {
  const book = newBook();
  const computer = device();
  await computer.saveBook(book, content, FILES);
  await bookUploader(computer)(book.id, signal(), {} as Change);
  const phone = device();
  const page = (await (await fetch('/api/changes?since=0')).json()) as ChangesResponse;
  await phone.applyChanges(page);
  sent = [];
  const state = async () => (await phone.listBooks()).find((b) => b.book.id === book.id);
  return { book, computer, phone, state };
}

test('上傳後，另一台裝置下載到相同的內容與檔案', async () => {
  const { book, phone, state } = await uploaded();
  expect(await state()).toMatchObject({ book, downloaded: false });
  const progress: number[] = [];
  await downloadBook(phone, book.id, { onProgress: (f) => progress.push(f) });
  expect(await state()).toMatchObject({ downloaded: true });
  const parts = await phone.getParts(book.id);
  expect(parts.content).toEqual(content);
  expect(parts.files.map((f) => f.name).sort()).toEqual(Object.keys(FILES).sort());
  for (const { name, blob } of parts.files)
    expect(await blob.text()).toBe(await FILES[name as keyof typeof FILES].text());
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
  expect(progress.at(-1)).toBe(1);
  // 下載不算本機的變更，不會再傳回雲端
  expect((await phone.listChanges()).filter((c) => c.kind !== 'cover')).toEqual([]);
});

test('上傳中斷時雲端看不到書；重試只傳缺少的檔案', async () => {
  const book = newBook();
  const computer = device();
  await computer.saveBook(book, content, FILES);
  let count = 0;
  intercept = (request, next) => {
    if (request.includes('/files/') && ++count === 3) throw new TypeError('斷線');
    return next();
  };
  await expect(bookUploader(computer)(book.id, signal(), {} as Change)).rejects.toMatchObject({
    code: 'offline',
  });
  expect(uploads()).toHaveLength(2);
  const page = (await (await fetch('/api/changes?since=0')).json()) as ChangesResponse;
  expect(page.books.map((b) => b.id)).not.toContain(book.id);

  intercept = (_, next) => next();
  sent = [];
  const remote = await bookUploader(computer)(book.id, signal(), {} as Change);
  expect(remote?.book).toMatchObject({ ...book, totalBytes: expect.any(Number) });
  expect(uploads()).toHaveLength(2); // 共 4 種內容，已傳過 2 種
  // 已完成後再送一次，不會重傳
  sent = [];
  expect(await bookUploader(computer)(book.id, signal(), {} as Change)).toEqual(remote);
  expect(sent).toHaveLength(1);
});

test('回傳伺服器認可的時間，供時鐘過快的裝置採用', async () => {
  const book = { ...newBook(), updatedAt: Date.now() + 1e9 };
  const computer = device();
  await computer.saveBook(book, content, FILES);
  const remote = (await bookUploader(computer)(book.id, signal(), {} as Change))
    ?.book as RemoteBook;
  expect(remote.updatedAt).toBeLessThanOrEqual(Date.now());
});

test('空的圖片不上傳；沒有內容或已刪除的書不送出請求', async () => {
  const book = newBook();
  const computer = device();
  await computer.saveBook(book, content, { ...FILES, 'image:2': new Blob([]) });
  expect(await bookUploader(computer)(book.id, signal(), {} as Change)).toBeDefined();
  const { phone, book: other } = await uploaded();
  expect(await bookUploader(phone)(other.id, signal(), {} as Change)).toBeUndefined();
  expect(await bookUploader(phone)(crypto.randomUUID(), signal(), {} as Change)).toBeUndefined();
  expect(sent).toEqual([]);
});

test('下載中斷時不算可離線閱讀；重試只下載缺少的檔案', async () => {
  const { book, phone, state } = await uploaded();
  let count = 0;
  intercept = async (request, next) => {
    if (!request.includes('/files/') || ++count !== 4) return next();
    const body = new ReadableStream({
      start: (c) => c.enqueue(new Uint8Array(1)),
      // 等其他檔案保存完才斷線
      pull: (c) =>
        new Promise((r) => setTimeout(r, 200)).then(() => c.error(new TypeError('斷線'))),
    });
    return new Response(body);
  };
  await expect(downloadBook(phone, book.id)).rejects.toMatchObject({ code: 'offline' });
  expect(await state()).toMatchObject({ downloaded: false });
  expect(await phone.getContent(book.id)).toBeUndefined();

  const saved = (await phone.getParts(book.id)).files.length;
  expect(saved).toBeGreaterThan(0);
  intercept = (_, next) => next();
  sent = [];
  const progress: number[] = [];
  await downloadBook(phone, book.id, { onProgress: (f) => progress.push(f) });
  expect(downloads()).toHaveLength(5 - saved);
  expect(progress.at(-1)).toBe(1);
  expect(await state()).toMatchObject({ downloaded: true });
});

test('內容損壞或不完整的檔案不保存；裝置上已損壞的檔案會重新下載', async () => {
  const { book, phone, state } = await uploaded();
  for (const bad of ['x'.repeat(Buffer.byteLength('原檔'.repeat(1000))), '原檔']) {
    intercept = async (request, next) => {
      const res = await next();
      const size = Number(res.headers.get('Content-Length'));
      return request.includes('/files/') && size === FILES.original.size ? new Response(bad) : res;
    };
    await expect(downloadBook(phone, book.id)).rejects.toMatchObject({ code: 'hash_mismatch' });
    expect(await phone.getFile(book.id, 'original')).toBeUndefined();
    expect(await state()).toMatchObject({ downloaded: false });
  }
  intercept = (_, next) => next();
  await phone.saveFile(book.id, 'cover', new Blob(['對面'])); // 大小相同，內容不同
  await downloadBook(phone, book.id);
  expect(await (await phone.getFile(book.id, 'cover'))?.text()).toBe('封面');
});

test('取消下載時丟出取消原因，不算可離線閱讀', async () => {
  const { book, phone, state } = await uploaded();
  // 各檔案核對完成的時間不同，取消時還有檔案正在核對
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let delay = 0;
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (...args) => {
    await new Promise((r) => setTimeout(r, 15 * delay++));
    return digest(...args);
  });
  const controller = new AbortController();
  const running = downloadBook(phone, book.id, {
    signal: controller.signal,
    onProgress: () => controller.abort(),
  });
  await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  expect(await state()).toMatchObject({ downloaded: false });
  // 取消後不再寫入，清掉已下載的部分就不會有殘留
  await phone.removeDownload(book.id);
  await new Promise((r) => setTimeout(r, 100));
  const { files } = await phone.getParts(book.id);
  expect(files.filter((f) => f.name !== 'cover')).toEqual([]);
  vi.restoreAllMocks();
});

test('移除下載後可重新下載到相同的內容', async () => {
  const { book, computer, phone } = await uploaded();
  await downloadBook(phone, book.id);
  expect(await phone.removeDownload(book.id)).toBe(true);
  expect(await phone.getContent(book.id)).toBeUndefined();
  await downloadBook(phone, book.id);
  expect((await phone.getParts(book.id)).content).toEqual(
    (await computer.getParts(book.id)).content,
  );
  expect((await phone.getParts(book.id)).files).toHaveLength(4);
});

test('下載期間書被刪除時，不留下任何檔案', async () => {
  const { book, phone } = await uploaded();
  intercept = async (request, next) => {
    if (request.includes('/files/')) await phone.dropBook(book.id);
    return next();
  };
  await expect(downloadBook(phone, book.id)).rejects.toMatchObject({ code: 'deleted' });
  await new Promise((r) => setTimeout(r, 100)); // 等其餘下載結束
  expect(await phone.getParts(book.id)).toEqual({
    book: undefined,
    content: undefined,
    files: [],
  });
  // 雲端已刪除
  await fetch(`/api/books/${book.id}`, { method: 'DELETE' });
  await expect(downloadBook(phone, book.id)).rejects.toMatchObject({ code: 'deleted' });
});

test('進度以最後閱讀的裝置為準，時鐘不準也能接續', async () => {
  const { book, computer, phone } = await uploaded();
  const position = (offset: number) => ({ kind: 'text', chapter: 0, block: 0, offset }) as const;
  const turn = async (device: typeof phone, offset: number, readAt: number) => {
    await device.saveProgress({
      bookId: book.id,
      position: position(offset),
      fraction: 0.1,
      readAt,
    });
    return send(device);
  };
  /** 如同步流程送出，並採用回應 */
  const send = async (device: typeof phone) => {
    const change = (await device.listChanges()).find((c) => c.kind === 'progress');
    const accepted = await progressSender(device)(book.id, signal(), {} as Change);
    if (change) await device.finishChange(change, accepted);
    return accepted?.progress;
  };
  const now = Date.now();
  expect(await progressSender(phone)(book.id, signal(), {} as Change)).toBeUndefined(); // 還沒讀過
  await turn(computer, 1, now - 60_000);
  // 手機較早讀過，現在才連線：回應電腦較新的位置，手機改用它
  expect(await turn(phone, 2, now - 120_000)).toMatchObject({ position: position(1) });
  expect(await phone.getProgress(book.id)).toMatchObject({ position: position(1) });
  // 手機時鐘慢一小時，但接著電腦的位置繼續讀，仍以手機為準
  expect(await turn(phone, 3, now - 3_600_000)).toMatchObject({ position: position(3) });
  // 電腦時鐘快一小時：雲端改用伺服器時間，之後手機仍可更新
  const fast = await turn(computer, 4, now + 3_600_000);
  expect(fast?.readAt).toBeLessThanOrEqual(Date.now());
  expect((await computer.getProgress(book.id))?.readAt).toBe(fast?.readAt);
  await new Promise((r) => setTimeout(r, 5));
  expect(await turn(phone, 5, Date.now())).toMatchObject({ position: position(5) });
});

// ---- 兩台裝置完整同步 ----

/** 在 node 執行完整的同步流程，只補上缺少的瀏覽器功能 */
function online(storage: ReturnType<typeof device>, onCover?: (id: string) => void) {
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('document', { addEventListener: () => {} });
  vi.stubGlobal('navigator', { locks: { request: (_: string, run: () => unknown) => run() } });
  const sync = createSync({
    storage,
    senders: {
      delete: deleteSender,
      book: bookUploader(storage),
      edit: editSender(storage),
      progress: progressSender(storage),
      cover: coverFetcher(storage),
    },
    onCover,
  });
  return sync.run;
}
async function pair() {
  const book = newBook();
  const [a, b] = [device(), device()];
  const covers: string[] = [];
  const [syncA, syncB] = [online(a), online(b, (id) => covers.push(id))];
  await a.saveBook(book, content, FILES);
  await syncA();
  await syncB();
  const find = async (s: typeof a) =>
    (await s.listBooks()).find((x) => x.book.id === book.id)?.book;
  const cover = async (s: typeof a) => (await s.getFile(book.id, 'cover'))?.text();
  expect(await find(b)).toEqual(book);
  expect(await cover(b)).toBe('封面'); // 還沒下載整本，也先有封面
  expect(covers).toContain(book.id);
  for (const s of [a, b]) expect(await s.listChanges()).toEqual([]);
  sent = [];
  return { id: book.id, a, b, syncA, syncB, find, cover };
}

test('修改書名、作者與封面會反映到另一台，沒換的不重傳', async () => {
  const { id, a, b, syncA, syncB, find, cover } = await pair();
  await a.editBook(id, { title: '新書名' });
  await syncA();
  expect(sent.filter((r) => !r.startsWith('GET /api/changes'))).toEqual([`PATCH /api/books/${id}`]);
  await syncB();
  expect(await find(b)).toMatchObject({ title: '新書名', author: '曹雪芹' });

  await b.editBook(id, { author: '新作者', cover: new Blob(['新封面']) });
  await b.editBook(id, { title: '再改' }); // 還沒送出又改，封面仍要送
  await syncB();
  await syncA();
  expect(await find(a)).toMatchObject({ title: '再改', author: '新作者' });
  expect(await cover(a)).toBe('新封面');
  expect(await find(a)).toEqual(await find(b));

  // 這台封面還是舊的時，改書名不會把舊封面送回去
  await a.saveFile(id, 'cover', new Blob(['舊']));
  await a.editBook(id, { title: '第三次' });
  await syncA();
  await syncB();
  expect(await cover(b)).toBe('新封面');
  for (const s of [a, b]) expect(await s.listChanges()).toEqual([]);
});

test('離線各自修改時以較晚的為準，兩台結果相同', async () => {
  const { id, a, b, syncA, syncB, find, cover } = await pair();
  await a.editBook(id, { title: '較早', cover: new Blob(['較早']) });
  await new Promise((r) => setTimeout(r, 5));
  await b.editBook(id, { title: '較晚', cover: new Blob(['較晚']) });
  await syncB();
  await syncA(); // 較早的修改較晚才送達
  await syncB();
  for (const s of [a, b]) {
    expect(await find(s)).toMatchObject({ title: '較晚' });
    expect(await cover(s)).toBe('較晚');
    expect(await s.listChanges()).toEqual([]);
  }
});

test('時鐘慢一小時的裝置，看過修改後仍能再改', async () => {
  const { id, a, b, syncA, syncB, find } = await pair();
  await a.editBook(id, { title: '一' });
  await syncA();
  await syncB();
  const real = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(real - 3_600_000);
  await b.editBook(id, { title: '二' });
  clock.mockRestore();
  await syncB();
  await syncA();
  expect(await find(a)).toMatchObject({ title: '二' });
});

test('離線刪除於連線後生效；舊裝置的修改、進度與重新上傳都不會讓書復活', async () => {
  const { id, a, b, syncA, syncB, find } = await pair();
  const other = newBook();
  await b.saveBook(other, content, FILES);
  await syncB();
  await syncA();

  await a.deleteBook(id);
  expect(await find(a)).toBeUndefined();
  intercept = async () => {
    throw new TypeError('離線');
  };
  await syncA();
  expect((await a.listChanges()).map((c) => c.kind)).toEqual(['delete']);

  // 另一台離線期間繼續使用這本書
  await b.editBook(id, { title: '還在改' });
  await b.saveProgress({ bookId: id, position: { kind: 'page', page: 1 }, fraction: 0, readAt: 1 });
  intercept = (_, next) => next();
  await syncA();
  await syncB();
  await b.saveBook(newBook(), content, {});
  for (const s of [a, b]) {
    expect(await find(s)).toBeUndefined();
    expect((await s.getParts(id)).files).toEqual([]);
    expect((await s.listBooks()).map((x) => x.book.id)).toContain(other.id); // 不影響其他書
  }
  expect((await a.listChanges()).length).toBe(0);
  await syncA();
  expect(await find(a)).toBeUndefined();
});

test('上傳整本的期間修改書名，不會被上傳的回應蓋掉', async () => {
  const book = newBook();
  const a = device();
  await a.saveBook(book, content, FILES);
  intercept = async (request, next) => {
    if (request.includes('/files/')) {
      intercept = (_, n) => n();
      await a.editBook(book.id, { title: '上傳中改的' });
    }
    return next();
  };
  await online(a)();
  const local = (await a.listBooks()).find((b) => b.book.id === book.id);
  expect(local?.book.title).toBe('上傳中改的');
  expect(await a.listChanges()).toEqual([]);
  const page = (await (await fetch('/api/changes?since=0')).json()) as ChangesResponse;
  expect(page.books.find((b) => b.id === book.id)?.title).toBe('上傳中改的');
});
