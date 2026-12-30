import './styles/tokens.css';
import './styles/base.css';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { ChangesResponse } from '../shared/api';
import type { Book, Progress } from '../shared/book';
import type { ChangeKind } from './storage';

let api: typeof import('./api');
let createStorage: typeof import('./storage').createStorage;
let MIGRATIONS: typeof import('./storage').MIGRATIONS;
let createSync: typeof import('./sync').createSync;
const syncs: ReturnType<typeof createSync>[] = [];
let name = '';

/** 模擬伺服器：fail 依序決定接下來的寫入結果 */
let server: {
  received: string[];
  stored: Map<string, string>;
  fail: (number | 'offline' | 'lost' | 'hang')[];
  pages: ChangesResponse[];
  since: number[];
  unlocked: boolean;
};
const ERRORS: Record<number, string> = {
  400: 'invalid',
  404: 'not_found',
  410: 'deleted',
  500: 'internal',
};
const empty: ChangesResponse = { books: [], progress: [], deleted: [], cursor: 0, more: false };

beforeEach(async () => {
  vi.resetModules();
  api = await import('./api');
  ({ createStorage, MIGRATIONS } = await import('./storage'));
  ({ createSync } = await import('./sync'));
  name = `sync-${crypto.randomUUID()}`;
  server = { received: [], stored: new Map(), fail: [], pages: [], since: [], unlocked: true };
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    init.signal?.throwIfAborted();
    if (path === '/api/unlock') {
      server.unlocked = true;
      return new Response(null, { status: 204 });
    }
    if (!server.unlocked) return Response.json({ error: 'unauthorized' }, { status: 401 });
    if (path.startsWith('/api/changes')) {
      const since = Number(new URL(path, location.href).searchParams.get('since'));
      server.since.push(since);
      return Response.json(server.pages.shift() ?? { ...empty, cursor: since });
    }
    server.received.push(`${init.method} ${path}`);
    const result = server.fail.shift();
    if (result === 'offline') throw new TypeError('Failed to fetch');
    if (result === 'hang')
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    if (typeof result === 'number')
      return Response.json({ error: ERRORS[result] }, { status: result });
    server.stored.set(path, String(init.body));
    if (result === 'lost') throw new TypeError('Failed to fetch'); // 已存入，但回應沒送到
    return new Response(null, { status: 204 });
  });
});
afterEach(() => {
  for (const sync of syncs.splice(0)) sync.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const book = (id = 'a'): Book => ({
  id,
  format: 'txt',
  title: '書',
  author: '',
  reflowable: true,
  addedAt: 1,
  updatedAt: 1,
});
const progress = (bookId = 'a', readAt = 1): Progress => ({
  bookId,
  position: { kind: 'text', chapter: 0, block: 0, offset: 0 },
  fraction: 0,
  readAt,
});

/** 等同開啟一次 app */
function open(options: Partial<Parameters<typeof createSync>[0]> = {}) {
  const storage = createStorage(name);
  const put = (path: `/api/${string}`, body: unknown, signal: AbortSignal) =>
    api.api(path, { method: 'PUT', body: JSON.stringify(body), signal }).then(() => undefined);
  const states: string[] = [];
  const sync = createSync({
    storage,
    senders: {
      book: (id, signal) => put(`/api/books/${id}`, id, signal),
      progress: async (id, signal) =>
        put(`/api/books/${id}/progress`, (await storage.getProgress(id))?.readAt, signal),
      delete: (id, signal) =>
        api.api(`/api/books/${id}`, { method: 'DELETE', signal }).then(() => undefined),
    },
    onState: (state) => states.push(state),
    ...options,
  });
  syncs.push(sync);
  return { storage, sync, states };
}
const save = (storage: ReturnType<typeof createStorage>, id = 'a') =>
  storage.saveBook(book(id), { chapters: [], toc: [] }, {});
const keys = async (storage: ReturnType<typeof createStorage>) =>
  (await storage.listChanges()).map((c) => c.key);
/** 略過等待，直接到可以重試的時間 */
const later = (ms = 2 * 60 * 60_000) => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + ms);

test('離線時的變更留在佇列，重新開啟 app 後依序送出最新的值', async () => {
  const first = open();
  await first.storage.saveBook(book('a'), { chapters: [], toc: [] }, {});
  await first.storage.saveProgress(progress('a', 1));
  await save(first.storage, 'b');
  await first.storage.saveProgress(progress('a', 9));
  server.fail = ['offline'];
  await first.sync.run();
  expect(first.states).toEqual(['running', 'offline']);
  expect(server.received).toHaveLength(1); // 連不上就不再試其他變更
  expect(await keys(first.storage)).toHaveLength(3);
  first.sync.stop();

  const second = open();
  await second.sync.run();
  expect(server.received.slice(1)).toEqual([
    'PUT /api/books/a',
    'PUT /api/books/b',
    'PUT /api/books/a/progress',
  ]);
  expect(server.stored.get('/api/books/a/progress')).toBe('9');
  expect(await keys(second.storage)).toEqual([]);
  expect([...new Set(second.states)]).toEqual(['running', 'idle']);
});

test('恢復連線時自動補傳', async () => {
  const { storage, sync } = open();
  await save(storage);
  server.fail = ['offline'];
  await sync.run();
  dispatchEvent(new Event('online'));
  await vi.waitFor(async () => expect(await keys(storage)).toEqual([]));
});

test('回應遺失或送出途中關閉時重送，結果不重複', async () => {
  const { storage, sync } = open();
  await save(storage);
  server.fail = ['lost'];
  await sync.run();
  expect(await keys(storage)).toEqual(['book:a']); // 不確定是否成功，所以保留
  await sync.run();
  expect(server.received).toEqual(['PUT /api/books/a', 'PUT /api/books/a']);
  expect(server.stored.size).toBe(1);
  expect(await keys(storage)).toEqual([]);
});

test('401 時暫停並要求解鎖；選擇稍後則保留佇列，解鎖後繼續', async () => {
  const { storage, sync, states } = open();
  await save(storage);
  await save(storage, 'b');
  server.unlocked = false;
  const running = sync.run();
  await page.getByRole('button', { name: '稍後' }).click();
  await running;
  expect(states.at(-1)).toBe('locked');
  expect(await storage.listChanges()).toMatchObject([{ attempts: 0 }, { attempts: 0 }]);
  await sync.run(); // 不再跳出對話框
  expect(document.querySelector('dialog')).toBeNull();

  const unlocking = api.unlock();
  await page.getByLabelText('存取金鑰').fill('f'.repeat(64));
  await userEvent.keyboard('{Enter}');
  expect(await unlocking).toBe(true);
  await sync.run();
  expect(await keys(storage)).toEqual([]);
  expect(states.at(-1)).toBe('idle');
});

test('暫時錯誤延後重試，間隔逐次加長，不影響其他書', async () => {
  const { storage, sync, states } = open();
  await save(storage, 'a');
  await storage.saveProgress(progress('a'));
  await save(storage, 'b');
  vi.spyOn(Math, 'random').mockReturnValue(1);
  const start = Date.now();
  server.fail = [500];
  await sync.run();
  // a 的進度要等 a 上傳完成
  expect(server.received).toEqual(['PUT /api/books/a', 'PUT /api/books/b']);
  expect(await keys(storage)).toEqual(['book:a', 'progress:a']);
  const wait = async () => ((await storage.listChanges())[0]?.retryAt ?? 0) - Date.now();
  expect(await wait()).toBeGreaterThan(4000);
  expect(await wait()).toBeLessThanOrEqual(5000);
  expect(Date.now() - start).toBeLessThan(5000);
  await sync.run(); // 時間還沒到
  expect(server.received).toHaveLength(2);
  expect(states.at(-1)).toBe('idle');

  later();
  server.fail = [500];
  await sync.run();
  expect(await wait()).toBe(10_000);
  later();
  await sync.run();
  expect(await keys(storage)).toEqual([]);
});

test('時鐘過快的裝置送出後改用雲端的時間，才收得到之後的修改', async () => {
  const cloud = { ...book('a'), updatedAt: 5000, coverSha256: null, totalBytes: 1 };
  const { storage, sync } = open({ senders: { book: async () => ({ book: cloud }) } });
  const chapters = { chapters: [], toc: [] };
  await storage.saveBook({ ...book('a'), updatedAt: 9000 }, chapters, {});
  const edited = { ...cloud, title: '別台改的', updatedAt: 6000 };
  server.pages = [{ ...empty, books: [edited], cursor: 1 }];
  await sync.run();
  expect((await storage.listBooks())[0]?.book).toMatchObject({
    title: '別台改的',
    updatedAt: 6000,
  });
});

test('收到的進度逐筆通知，包含送出後雲端回應的', async () => {
  const seen: Progress[] = [];
  const winner = progress('a', 50);
  const { storage, sync } = open({
    senders: { book: async () => undefined, progress: async () => ({ progress: winner }) },
    onProgress: (p) => seen.push(p),
  });
  await save(storage);
  await storage.saveProgress(progress('a', 9));
  server.pages = [{ ...empty, progress: [progress('a', 60), progress('b', 70)], cursor: 1 }];
  await sync.run();
  expect(seen).toEqual([winner, progress('a', 60), progress('b', 70)]);
  expect((await storage.getProgress('a'))?.readAt).toBe(60);
});

test('離開 app 時立即送出，回來時取得變更', async () => {
  const { storage, sync } = open();
  await sync.run();
  await save(storage);
  const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.waitFor(() => expect(server.received).toEqual(['PUT /api/books/a']));
  await vi.waitFor(() => expect(server.since).toHaveLength(2));
  state.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.waitFor(() => expect(server.since).toHaveLength(3));
});

test('等待時間到了會自動重試', async () => {
  const { storage, sync } = open();
  await save(storage);
  server.fail = [500];
  const timers = vi.spyOn(window, 'setTimeout');
  await sync.run();
  const [retry] = timers.mock.calls.filter(([, ms]) => (ms ?? 0) > 2000 && (ms ?? 0) <= 5000);
  later();
  if (!retry) throw new Error('沒有安排重試');
  (retry[0] as () => void)();
  await vi.waitFor(async () => expect(await keys(storage)).toEqual([]));
});

test('永久錯誤停止重試並記錄原因；再次修改或手動重試才會送出', async () => {
  const { storage, sync } = open();
  await save(storage);
  await storage.saveProgress(progress());
  server.fail = [400];
  await sync.run();
  expect(await storage.listChanges()).toMatchObject([{ key: 'book:a', error: 'invalid' }, {}]);
  later();
  await sync.run();
  expect(server.received).toHaveLength(1);

  await sync.retry();
  expect(await keys(storage)).toEqual([]);

  server.fail = [404];
  await storage.saveProgress(progress());
  await sync.run();
  expect((await storage.listChanges())[0]?.error).toBe('not_found');
  await storage.saveProgress(progress());
  await sync.run();
  expect(await keys(storage)).toEqual([]);
});

test('沒有回應時逾時，視為暫時錯誤', async () => {
  const { storage, sync } = open();
  await save(storage);
  server.fail = ['hang'];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('', 'TimeoutError')), 20);
    return controller.signal;
  });
  await sync.run();
  const [left] = await storage.listChanges();
  expect(left).toMatchObject({ attempts: 1 });
  expect(left?.error).toBeUndefined();
});

test('送出期間的新變更會再送一次；持續變更也會結束', async () => {
  const { storage, sync } = open({
    senders: {
      book: async () => {},
      progress: async () => {
        sent++;
        await storage.saveProgress(progress('a', sent + 1));
      },
    },
  });
  let sent = 0;
  await save(storage);
  await storage.saveProgress(progress('a', 1));
  await sync.run();
  expect(sent).toBe(1);
  expect(await keys(storage)).toEqual(['progress:a']);
  await Promise.all([sync.run(), sync.run()]);
  expect(sent).toBe(3);
});

test('書在其他裝置刪除時移除本機資料，不再重送', async () => {
  const onApplied = vi.fn();
  const { storage, sync } = open({ onApplied });
  await save(storage);
  await storage.saveProgress(progress());
  server.fail = [410];
  await sync.run();
  expect(await storage.listBooks()).toEqual([]);
  expect(await keys(storage)).toEqual([]);
  expect(server.received).toHaveLength(1);
  expect(onApplied).toHaveBeenCalledOnce();
});

test('分頁拉取雲端變更，記住進度；沒有前進時停止', async () => {
  const onApplied = vi.fn();
  const { storage, sync } = open({ onApplied });
  const remote = (id: string) => ({ ...book(id), coverSha256: null, totalBytes: 1 });
  server.pages = [
    { ...empty, books: [remote('x')], cursor: 5, more: true },
    { ...empty, books: [remote('y')], progress: [progress('x')], cursor: 8 },
  ];
  await sync.run();
  expect(server.since).toEqual([0, 5]);
  expect((await storage.listBooks()).map((b) => b.book.id)).toEqual(['x', 'y']);
  expect(await keys(storage)).toEqual([]);
  expect(onApplied).toHaveBeenCalledTimes(2);

  server.pages = [{ ...empty, cursor: 8, more: true }];
  await sync.run();
  expect(server.since).toEqual([0, 5, 8]);
});

test('升級前就有的書與進度會補進佇列', async () => {
  const old = createStorage(name, MIGRATIONS.slice(0, 1));
  const db = await new Promise<IDBDatabase>((resolve) => {
    old.listBooks().then(() => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
    });
  });
  const tx = db.transaction(['books', 'progress'], 'readwrite');
  tx.objectStore('books').put(book('a'));
  tx.objectStore('books').put(book('b'));
  tx.objectStore('progress').put(progress('a'));
  await new Promise((resolve) => {
    tx.oncomplete = resolve;
  });
  db.close();
  const next = createStorage(name);
  expect((await next.listChanges()).map((c) => c.key)).toEqual(['book:a', 'book:b', 'progress:a']);
  expect(await next.listBooks()).toHaveLength(2);
});

test('兩個分頁同時同步時，同一筆只送一次', async () => {
  const [one, two] = [open(), open()];
  await save(one.storage);
  await Promise.all([one.sync.run(), two.sync.run()]);
  expect(server.received).toEqual(['PUT /api/books/a']);
});

test('還沒有對應功能的變更留在佇列，不發出請求', async () => {
  const { storage, sync } = open({ senders: {} as Partial<Record<ChangeKind, never>> });
  await save(storage);
  await sync.run();
  expect(server.received).toEqual([]);
  expect(await keys(storage)).toEqual(['book:a']);
});

test('雲端暫時無法處理時回報失敗，不會誤報已同步；每送完一筆就通知', async () => {
  const { storage, sync, states } = open();
  await save(storage);
  await save(storage, 'b');
  const real = fetch;
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) =>
    path.startsWith('/api/changes')
      ? Response.json({ error: 'internal' }, { status: 500 })
      : real(path, init),
  );
  await sync.run();
  expect(states).toEqual(['running', 'running', 'running', 'failed']);
});
