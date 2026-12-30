import 'fake-indexeddb/auto';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { ORIGIN, type Server, startServer } from '../dev/test-server';
import type { ChangesResponse, RemoteBook } from '../shared/api';
import type { Book, BookContent } from '../shared/book';
import { createStorage } from './storage';
import { bookUploader, downloadBook, progressSender } from './transfer';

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
  await bookUploader(computer)(book.id, signal());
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
  expect(await phone.listChanges()).toEqual([]);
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
  await expect(bookUploader(computer)(book.id, signal())).rejects.toMatchObject({
    code: 'offline',
  });
  expect(uploads()).toHaveLength(2);
  const page = (await (await fetch('/api/changes?since=0')).json()) as ChangesResponse;
  expect(page.books.map((b) => b.id)).not.toContain(book.id);

  intercept = (_, next) => next();
  sent = [];
  const remote = await bookUploader(computer)(book.id, signal());
  expect(remote?.book).toMatchObject({ ...book, totalBytes: expect.any(Number) });
  expect(uploads()).toHaveLength(2); // 共 4 種內容，已傳過 2 種
  // 已完成後再送一次，不會重傳
  sent = [];
  expect(await bookUploader(computer)(book.id, signal())).toEqual(remote);
  expect(sent).toHaveLength(1);
});

test('回傳伺服器認可的時間，供時鐘過快的裝置採用', async () => {
  const book = { ...newBook(), updatedAt: Date.now() + 1e9 };
  const computer = device();
  await computer.saveBook(book, content, FILES);
  const remote = (await bookUploader(computer)(book.id, signal()))?.book as RemoteBook;
  expect(remote.updatedAt).toBeLessThanOrEqual(Date.now());
});

test('空的圖片不上傳；沒有內容或已刪除的書不送出請求', async () => {
  const book = newBook();
  const computer = device();
  await computer.saveBook(book, content, { ...FILES, 'image:2': new Blob([]) });
  expect(await bookUploader(computer)(book.id, signal())).toBeDefined();
  const { phone, book: other } = await uploaded();
  expect(await bookUploader(phone)(other.id, signal())).toBeUndefined();
  expect(await bookUploader(phone)(crypto.randomUUID(), signal())).toBeUndefined();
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
  const controller = new AbortController();
  const running = downloadBook(phone, book.id, {
    signal: controller.signal,
    onProgress: () => controller.abort(),
  });
  await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  expect(await state()).toMatchObject({ downloaded: false });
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
    const accepted = await progressSender(device)(book.id, signal());
    if (change) await device.finishChange(change, accepted);
    return accepted?.progress;
  };
  const now = Date.now();
  expect(await progressSender(phone)(book.id, signal())).toBeUndefined(); // 還沒讀過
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
