// 在本機的 workerd 執行真正的 Worker，並接上模擬的 D1 與 R2。
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { fileURLToPath } from 'node:url';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { build } from 'vite';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import {
  type FileEntry,
  FREE_STORAGE_BYTES,
  MAX_FILE_BYTES,
  type PutBookRequest,
} from '../shared/api';
import { bookRoutes } from './books';

const KEY = 'b2'.repeat(32);
const ORIGIN = 'https://ebook.test';
const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SECOND = 1000;

let mf: Miniflare;
let cookie = '';
let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
let bucket: Awaited<ReturnType<Miniflare['getR2Bucket']>>;

beforeAll(async () => {
  const output = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: {
        entry: fileURLToPath(new URL('./index.ts', import.meta.url)),
        formats: ['es'],
        fileName: 'worker',
      },
    },
  });
  const [bundle] = Array.isArray(output) ? output : [output];
  const chunk = bundle && 'output' in bundle ? bundle.output[0] : undefined;
  if (chunk?.type !== 'chunk') throw new Error('打包失敗');
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: chunk.code,
      compatibilityDate: '2026-12-01',
      bindings: { ACCESS_KEY: KEY },
      d1Databases: ['DB'],
      r2Buckets: ['BOOKS'],
    }),
  );
  db = await mf.getD1Database('DB');
  bucket = await mf.getR2Bucket('BOOKS');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    const sql = readFileSync(new URL(file, dir), 'utf8').replace(/^\s*--.*$/gm, '');
    // 觸發器裡也有分號，以行尾的 ); 或 END; 等完整陳述式切開
    for (const statement of sql.split(/;\n(?!END)/).filter((s) => s.trim()))
      await db.prepare(statement).run();
  }
  const body = JSON.stringify({ key: KEY });
  const res = await mf.dispatchFetch(`${ORIGIN}/api/unlock`, {
    method: 'POST',
    body,
    headers: { Origin: ORIGIN },
  });
  cookie = (res.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '';
}, 30 * SECOND);
afterAll(() => mf?.dispose());
beforeEach(async () => {
  await db.batch(
    ['books', 'deleted_books', 'stored_files'].map((t) => db.prepare(`DELETE FROM ${t}`)),
  );
  for (;;) {
    const { objects } = await bucket.list();
    if (objects.length === 0) break;
    await bucket.delete(objects.map((o) => o.key));
  }
});

type Init = NonNullable<Parameters<Miniflare['dispatchFetch']>[1]>;
const call = (path: string, { headers, ...init }: Init = {}) =>
  mf.dispatchFetch(`${ORIGIN}/api/books/${path}`, {
    ...init,
    headers: { Cookie: cookie, Origin: ORIGIN, ...(headers as Record<string, string>) },
  });
const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const put = (data: string, { id = ID, hash = sha(data) } = {}) =>
  call(`${id}/files/${hash}`, { method: 'PUT', body: data });
const used = async () =>
  (await db.prepare('SELECT used_bytes FROM storage_usage').first<number>('used_bytes')) ?? -1;
const keys = async () => (await bucket.list()).objects.map((o) => o.key);
const entry = (name: FileEntry['name'], data: string): FileEntry => ({
  name,
  size: Buffer.byteLength(data),
  sha256: sha(data),
});
const request = (changes: Partial<PutBookRequest['book']> = {}): PutBookRequest => ({
  book: {
    id: ID,
    format: 'pdf',
    title: '書名',
    author: '作者',
    reflowable: true,
    pageCount: 12,
    addedAt: 1000,
    updatedAt: 2000,
    ...changes,
  },
  files: [entry('original', '原檔'), entry('content', '{}'), entry('cover', '封面')],
});
const register = (body: unknown, id = ID) =>
  call(id, { method: 'PUT', body: typeof body === 'string' ? body : JSON.stringify(body) });
const uploadAll = async (id = ID) => {
  for (const data of ['原檔', '{}', '封面']) expect((await put(data, { id })).status).toBe(204);
};
/** 假裝已經用掉這麼多空間 */
const fill = (size: number) =>
  db
    .prepare('INSERT INTO stored_files (book_id, sha256, size) VALUES (?, ?, ?)')
    .bind(OTHER, sha('佔用'), size)
    .run();

test('未解鎖時所有端點都是 401，且沒有任何效果', async () => {
  await uploadAll();
  for (const [method, path] of [
    ['PUT', `${ID}/files/${sha('x')}`],
    ['GET', `${ID}/files/${sha('原檔')}`],
    ['GET', `${ID}/files`],
    ['PUT', ID],
  ] as const) {
    const res = await call(path, {
      method,
      headers: { Cookie: '' },
      ...(method === 'PUT' && { body: 'x' }),
    });
    expect([path, res.status]).toEqual([path, 401]);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  }
  const foreign = await call(`${ID}/files/${sha('x')}`, {
    method: 'PUT',
    body: 'x',
    headers: { Origin: 'https://evil.test' },
  });
  expect(foreign.status).toBe(403);
  expect(await keys()).toHaveLength(3);
});

test('上傳後可完整下載；只能下載，不可快取，也不會當成網頁執行', async () => {
  const html = '<script>alert(1)</script>中文';
  expect((await put(html)).status).toBe(204);
  expect(await keys()).toEqual([`books/${ID}/${sha(html)}`]);
  const res = await call(`${ID}/files/${sha(html)}`);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(html);
  expect(Object.fromEntries(res.headers)).toMatchObject({
    'cache-control': 'private, no-store',
    'content-type': 'application/octet-stream',
    'content-disposition': 'attachment',
    'x-content-type-options': 'nosniff',
    'content-length': `${Buffer.byteLength(html)}`,
  });
  expect(res.headers.get('Content-Security-Policy')).toContain('sandbox');
  expect((await call(`${ID}/files/${sha('沒有')}`)).status).toBe(404);
  expect((await call(`${OTHER}/files/${sha(html)}`)).status).toBe(404); // 屬於另一本書
});

test('路徑只接受 UUID 與 SHA-256', async () => {
  const hash = sha('x');
  for (const path of [
    `${ID.toUpperCase().replace('1', 'A')}/files/${hash}`,
    `x/files/${hash}`,
    `${ID}/files/${hash.slice(1)}`,
    `${ID}/files/${hash.toUpperCase()}`,
    `${ID}/files/${encodeURIComponent('../')}${hash}`,
    `%2e%2e%2f${ID}/files/${hash}`,
  ])
    expect([path, (await call(path, { method: 'PUT', body: 'x' })).status]).toEqual([path, 400]);
  expect((await call(`${ID}/files/${hash}/x`, { method: 'PUT', body: 'x' })).status).toBe(404);
  for (const path of [`${ID}/files/${hash}`, `${ID}/files`, ID])
    expect((await call(path, { method: 'POST', body: 'x' })).status).toBe(405);
  expect(await keys()).toEqual([]);
});

test('內容與檢查碼不符時拒絕，不留下檔案', async () => {
  const res = await put('內容', { hash: sha('別的') });
  expect(res.status).toBe(422);
  expect(await res.json()).toEqual({ error: 'hash_mismatch' });
  expect(await keys()).toEqual([]);
});

test(
  '檢查大小：過大、空白與沒有長度',
  async () => {
    const path = `${ID}/files/${sha('x')}`;
    const stream = () =>
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('x'));
          c.close();
        },
      });
    const chunked = { method: 'PUT', body: stream(), duplex: 'half' } as unknown as Init;
    expect((await call(path, chunked)).status).toBe(411);
    expect((await call(path, { method: 'PUT', body: '' })).status).toBe(400);
    // 只送標頭：伺服器不等內容就拒絕，真的送出 95 MB 時連線可能先中斷
    const url = await mf.ready;
    const tooLarge = await new Promise<[number | undefined, string]>((resolve, reject) => {
      const req = httpRequest(new URL(`/api/books/${path}`, url), {
        method: 'PUT',
        headers: { Cookie: cookie, Origin: url.origin, 'Content-Length': MAX_FILE_BYTES + 1 },
      });
      req.on('error', reject);
      req.on('response', async (res) => {
        resolve([res.statusCode, Buffer.concat(await res.toArray()).toString()]);
        req.destroy();
      });
      req.flushHeaders();
    });
    expect(tooLarge).toEqual([413, '{"error":"too_large"}']);
    expect(await used()).toBe(0);
  },
  20 * SECOND,
);

test(
  '剛好等於單檔上限的檔案可上傳並完整下載',
  async () => {
    const data = new Uint8Array(MAX_FILE_BYTES).fill(7);
    const path = `${ID}/files/${sha(data)}`;
    expect((await call(path, { method: 'PUT', body: data })).status).toBe(204);
    expect(await used()).toBe(MAX_FILE_BYTES);
    const back = new Uint8Array(await (await call(path)).arrayBuffer());
    expect(sha(back)).toBe(sha(data));
  },
  30 * SECOND,
);

test('總用量剛好等於 10 GB 可以上傳，多一個位元組就拒絕', async () => {
  await fill(FREE_STORAGE_BYTES - 10);
  expect((await put('12345')).status).toBe(204);
  expect((await put('67890')).status).toBe(204);
  expect(await used()).toBe(FREE_STORAGE_BYTES);
  const res = await put('x');
  expect(res.status).toBe(507);
  expect(await res.json()).toEqual({ error: 'storage_full' });
  expect(await keys()).toHaveLength(2);
  // 已滿時仍可重送先前的檔案
  expect((await put('12345')).status).toBe(204);
  expect(await used()).toBe(FREE_STORAGE_BYTES);
});

test('同時上傳多個檔案，總和也不會超過上限', async () => {
  await fill(FREE_STORAGE_BYTES - 25);
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => put(`內容${i}abc`))); // 各 10 位元組
  expect(results.map((r) => r.status).sort()).toEqual([204, 204, 507, 507, 507, 507, 507, 507]);
  expect(await used()).toBe(FREE_STORAGE_BYTES - 5);
  expect(await keys()).toHaveLength(2);
});

test('尚未登記成書的檔案也計入用量；重送不重複計算，謊報大小不會變少', async () => {
  await put('12345');
  await put('12345');
  expect(await used()).toBe(5);
  await call(`${ID}/files/${sha('12345')}`, { method: 'PUT', body: '1' });
  expect(await used()).toBe(5);
  await put('12345', { id: OTHER }); // 另一本書各存一份
  expect(await used()).toBe(10);
  // 先登記了較小的大小，之後改用實際大小
  await call(`${ID}/files/${sha('abcde')}`, { method: 'PUT', body: '1' });
  expect(await used()).toBe(11);
  await put('abcde');
  expect(await used()).toBe(15);
});

test('全部檔案上傳後才能登記，缺少時列出來', async () => {
  await put('原檔');
  const early = await register(request());
  expect(early.status).toBe(409);
  expect(await early.json()).toEqual({ error: 'incomplete', missing: [sha('{}'), sha('封面')] });
  expect(await db.prepare('SELECT count(*) AS n FROM books').first('n')).toBe(0);
  expect((await call(`${ID}/files`)).status).toBe(404);

  await uploadAll();
  const wrong = request();
  wrong.files = wrong.files.map((f) => (f.name === 'cover' ? { ...f, size: f.size + 1 } : f));
  expect(await (await register(wrong)).json()).toMatchObject({ missing: [sha('封面')] });

  const res = await register(request());
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    ...request().book,
    coverSha256: sha('封面'),
    totalBytes: 6 + 2 + 6,
  });
  expect(await (await call(`${ID}/files`)).json()).toEqual({ files: request().files });
});

test('重送登記結果相同；較舊的不覆蓋較新的，未來的時間改用現在', async () => {
  await uploadAll();
  const seq = () => db.prepare('SELECT seq FROM books').first<number>('seq');
  await register(request({ updatedAt: 5000, title: '新' }));
  const first = await seq();
  expect(await (await register(request({ updatedAt: 5000, title: '新' }))).json()).toMatchObject({
    title: '新',
  });
  expect(await (await register(request({ updatedAt: 4000, title: '舊' }))).json()).toMatchObject({
    title: '新',
    updatedAt: 5000,
  });
  expect(await seq()).toBe(first); // 沒有改變，其他裝置不必重新取得

  const ahead = Date.now() + 1e9;
  const body = (await (await register(request({ updatedAt: ahead, addedAt: ahead }))).json()) as {
    updatedAt: number;
    addedAt: number;
  };
  expect(body.updatedAt).toBeLessThanOrEqual(Date.now());
  expect(body.addedAt).toBeLessThanOrEqual(Date.now());
  expect(await seq()).toBeGreaterThan(first ?? 0);
});

test('登記的欄位全部檢查', async () => {
  await uploadAll();
  const good = request();
  const file = entry('image:1', '{}');
  const bad: unknown[] = [
    'null',
    '[]',
    '{}',
    '不是 JSON',
    { ...good, files: undefined },
    ...[
      { id: OTHER },
      { format: 'exe' },
      { title: '' },
      { title: 'x'.repeat(501) },
      { author: 1 },
      { author: 'x'.repeat(501) },
      { reflowable: 1 },
      { pageCount: 0 },
      { pageCount: 1.5 },
      { pageCount: 1_000_001 },
      { addedAt: -1 },
      { updatedAt: '1' },
    ].map((change) => ({ ...good, book: { ...good.book, ...change } })),
    ...[
      [],
      good.files.slice(1),
      good.files.filter((f) => f.name !== 'content'),
      [...good.files, { ...file, name: `image:${'x'.repeat(65)}` }],
      [...good.files, entry('cover', '{}')],
      [...good.files, { ...file, name: 'image:../x' }],
      [...good.files, { ...file, name: 'other' }],
      [...good.files, { ...file, sha256: 'x' }],
      [...good.files, { ...file, size: 0 }],
      [...good.files, { ...file, size: MAX_FILE_BYTES + 1 }],
      [...good.files, null],
      [...good.files, ...Array.from({ length: 2000 }, (_, i) => ({ ...file, name: `image:${i}` }))],
    ].map((files) => ({ ...good, files })),
  ];
  for (const body of bad) expect([body, (await register(body)).status]).toEqual([body, 400]);
  expect((await register('x'.repeat(1_000_001))).status).toBe(413);
  expect((await register(good)).status).toBe(200);
});

test(
  '檔案數達到上限的書也能登記',
  async () => {
    const images = Array.from({ length: 1998 }, (_, i) => entry(`image:${i}`, `圖${i}`));
    for (let at = 0; at < images.length; at += 50)
      await Promise.all(
        images
          .slice(at, at + 50)
          .map((f, i) => bucket.put(`books/${ID}/${f.sha256}`, `圖${at + i}`)),
      );
    await put('原檔');
    await put('{}');
    const body = { ...request(), files: [...request().files.slice(0, 2), ...images] };
    expect((await register(body)).status).toBe(200);
    expect(await (await call(`${ID}/files`)).json()).toEqual({ files: body.files });
  },
  30 * SECOND,
);

test('已刪除的書不能再上傳或登記', async () => {
  await uploadAll();
  await db.prepare('INSERT INTO deleted_books VALUES (?, 1)').bind(ID).run();
  for (const res of [await put('新'), await register(request()), await call(`${ID}/files`)]) {
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ error: 'deleted' });
  }
  expect(await keys()).toHaveLength(3);
  expect(await used()).toBe(14); // 被拒絕的檔案不佔用量
  // 重送先前的檔案時，清掉還留著的
  expect((await put('原檔')).status).toBe(410);
  expect(await keys()).toHaveLength(2);
});

test('登記途中書被刪除時，不會重新出現', async () => {
  await uploadAll();
  await db
    .prepare(
      `CREATE TRIGGER deleting AFTER UPDATE ON sync_state BEGIN
         INSERT OR IGNORE INTO deleted_books VALUES ('${ID}', 1); END`,
    )
    .run();
  try {
    expect((await register(request())).status).toBe(410);
    expect(await db.prepare('SELECT count(*) AS n FROM books').first('n')).toBe(0);
  } finally {
    await db.prepare('DROP TRIGGER deleting').run();
  }
});

test('R2 寫入失敗時不回報成功，並保留用量登記', async () => {
  const BOOKS = {
    head: async () => null,
    put: async () => {
      throw new Error('put: We encountered an internal error. (10001)');
    },
  };
  const req = new Request(`${ORIGIN}/api/books/${ID}/files/${sha('x')}`, {
    method: 'PUT',
    body: 'x',
    headers: { 'Content-Length': '1' },
  });
  const env = { ACCESS_KEY: KEY, DB: db, BOOKS } as unknown as Parameters<typeof bookRoutes>[1];
  await expect(bookRoutes(req, env)).rejects.toThrow('10001');
  expect(await used()).toBe(1);
});

test('同內容的檔案只存一份，大小只算一次', async () => {
  await put('原檔');
  await put('{}');
  const files = [entry('original', '原檔'), entry('content', '{}'), entry('image:1', '{}')];
  expect(await (await register({ ...request(), files })).json()).toMatchObject({ totalBytes: 8 });
});

test('上傳期間書被刪除時，不留下檔案', async () => {
  const data = 'x'.repeat(300_000);
  let push: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      push = controller;
      controller.enqueue(new TextEncoder().encode(data.slice(0, 1000)));
    },
  });
  const uploading = call(`${ID}/files/${sha(data)}`, {
    method: 'PUT',
    body,
    duplex: 'half',
    headers: { 'Content-Length': `${data.length}` },
  } as unknown as Init);
  // 已登記大小，表示通過了第一次刪除檢查
  await vi.waitFor(async () => expect(await used()).toBe(data.length), { timeout: 5000 });
  await db.prepare('INSERT INTO deleted_books VALUES (?, 1)').bind(ID).run();
  push?.enqueue(new TextEncoder().encode(data.slice(1000)));
  push?.close();
  expect((await uploading).status).toBe(410);
  expect(await keys()).toEqual([]);
});

test('重送已存在的檔案不會再寫入 R2', async () => {
  await put('原檔');
  const before = await bucket.head(`books/${ID}/${sha('原檔')}`);
  expect((await put('原檔')).status).toBe(204);
  expect((await bucket.head(`books/${ID}/${sha('原檔')}`))?.version).toBe(before?.version);
});

test(
  '上傳中斷後可重試，且不留下不完整的檔案',
  async () => {
    const data = 'x'.repeat(300_000);
    const path = `${ID}/files/${sha(data)}`;
    let push: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        push = controller;
        controller.enqueue(new TextEncoder().encode(data.slice(0, 1000)));
      },
    });
    const broken = call(path, {
      method: 'PUT',
      body,
      duplex: 'half',
      headers: { 'Content-Length': `${data.length}` },
    } as unknown as Init).catch(() => 'aborted');
    await vi.waitFor(async () => expect(await used()).toBe(data.length), { timeout: 5000 }); // 已送達伺服器
    push?.error(new Error('斷線'));
    await broken;
    expect(await keys()).toEqual([]);
    expect((await call(path)).status).toBe(404);
    expect((await put(data)).status).toBe(204);
    expect(await used()).toBe(data.length);
  },
  20 * SECOND,
);
