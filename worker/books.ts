import {
  type ChangesResponse,
  type FileEntry,
  type FilesResponse,
  FREE_STORAGE_BYTES,
  MAX_FILE_BYTES,
  MAX_FILES_PER_BOOK,
  MAX_JSON_BYTES,
  type PatchBookRequest,
  type PutBookRequest,
  type PutProgressRequest,
  type RemoteBook,
  type UsageResponse,
} from '../shared/api';
import type { Book, Position, Progress } from '../shared/book';
import { contentLength, fail, readJson } from './http';

export interface Env {
  ACCESS_KEY: string;
  DB: D1Database;
  BOOKS: R2Bucket;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const FILE_NAME = /^(?:original|content|cover|image:[\w-]{1,64})$/;
const FORMATS: readonly unknown[] = ['pdf', 'epub', 'txt', 'md'];
const MAX_TEXT = 500;
/** 每頁變更的筆數 */
const CHANGES_PER_PAGE = 200;

/** R2 的鍵一律由伺服器以檢查過的識別碼組成 */
const keyOf = (bookId: string, sha256: string) => `books/${bookId}/${sha256}`;

const isDeleted = async ({ DB }: Env, id: string) =>
  (await DB.prepare('SELECT 1 FROM deleted_books WHERE id = ?').bind(id).first()) !== null;

const missingBook = async (env: Env, id: string) =>
  (await isDeleted(env, id)) ? fail(410, 'deleted') : fail(404, 'not_found');

// ---- 檔案 ----

/**
 * 登記要存放的大小。在同一個陳述式內檢查總用量，同時上傳多個檔案也不會一起超過。
 * 重送時沿用原本的登記，並取較大的值，謊報較小的大小不會讓用量變少。
 */
const RESERVE = `
  INSERT INTO stored_files (book_id, sha256, size)
  SELECT ?1, ?2, ?3
  WHERE NOT EXISTS (SELECT 1 FROM deleted_books WHERE id = ?1)
    AND (SELECT used_bytes FROM storage_usage)
      + max(0, ?3 - coalesce((SELECT size FROM stored_files WHERE book_id = ?1 AND sha256 = ?2), 0))
      <= ?4
  ON CONFLICT (book_id, sha256) DO UPDATE SET size = max(size, excluded.size)`;

async function putFile(request: Request, env: Env, id: string, sha256: string) {
  const size = contentLength(request, MAX_FILE_BYTES);
  if (size instanceof Response) return size;
  if (size === 0 || !request.body) return fail(400, 'invalid');

  const reserved = await env.DB.prepare(RESERVE).bind(id, sha256, size, FREE_STORAGE_BYTES).run();
  if (reserved.meta.changes === 0)
    return (await removeIfDeleted(env, id, sha256)) ?? fail(507, 'storage_full');

  try {
    // 重送時不再寫入一次；寫入的免費次數比讀取少得多
    if (!(await env.BOOKS.head(keyOf(id, sha256))))
      await env.BOOKS.put(keyOf(id, sha256), request.body, { sha256 });
  } catch (error) {
    // R2 沒有提供錯誤類型，只能看訊息；10037 是檢查碼不符
    if (error instanceof Error && /\(10037\)/.test(error.message))
      return fail(422, 'hash_mismatch');
    throw error;
  }
  // 上傳期間書可能已被刪除，那次清除不會包含這個檔案
  return (await removeIfDeleted(env, id, sha256)) ?? new Response(null, { status: 204 });
}

/** 書已刪除時一併清掉這個檔案；前一次清除若失敗，重送時會補做 */
async function removeIfDeleted(env: Env, id: string, sha256: string) {
  if (!(await isDeleted(env, id))) return null;
  await env.BOOKS.delete(keyOf(id, sha256));
  return fail(410, 'deleted');
}

async function getFile(env: Env, id: string, sha256: string) {
  const file = await env.BOOKS.get(keyOf(id, sha256));
  if (!file) return fail(404, 'not_found');
  return new Response(file.body, {
    headers: {
      'Content-Length': `${file.size}`,
      // 書檔可能含有腳本；直接以網址開啟時只能下載，不可當成網頁執行
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function listFiles(env: Env, id: string) {
  const row = await env.DB.prepare('SELECT files FROM books WHERE id = ?')
    .bind(id)
    .first<{ files: string }>();
  if (row) return Response.json({ files: JSON.parse(row.files) } satisfies FilesResponse);
  return missingBook(env, id);
}

// ---- 書籍 ----

/** 不讀 files：清單可能有數百 KB，回應也用不到 */
const BOOK_COLUMNS =
  'id, format, title, author, reflowable, page_count, added_at, updated_at, cover_sha256, total_bytes';

interface BookRow {
  id: string;
  format: Book['format'];
  title: string;
  author: string;
  reflowable: number;
  page_count: number | null;
  added_at: number;
  updated_at: number;
  cover_sha256: string | null;
  total_bytes: number;
}

const toRemoteBook = (row: BookRow): RemoteBook => ({
  id: row.id,
  format: row.format,
  title: row.title,
  author: row.author,
  reflowable: row.reflowable === 1,
  ...(row.page_count !== null && { pageCount: row.page_count }),
  addedAt: row.added_at,
  updatedAt: row.updated_at,
  coverSha256: row.cover_sha256,
  totalBytes: row.total_bytes,
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const isInteger = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
const isText = (value: unknown, min: number) =>
  typeof value === 'string' && value.length >= min && value.length <= MAX_TEXT;

function isBook(value: unknown, id: string): value is Book {
  return (
    isObject(value) &&
    value.id === id &&
    FORMATS.includes(value.format) &&
    isText(value.title, 1) &&
    isText(value.author, 0) &&
    typeof value.reflowable === 'boolean' &&
    (value.pageCount === undefined || isInteger(value.pageCount, 1, 1_000_000)) &&
    isInteger(value.addedAt, 0) &&
    isInteger(value.updatedAt, 0)
  );
}

function isPatch(value: unknown): value is PatchBookRequest {
  if (!isObject(value) || !isInteger(value.updatedAt, 0)) return false;
  const { title, author, cover } = value;
  return (
    (title !== undefined || author !== undefined || cover !== undefined) &&
    (title === undefined || isText(title, 1)) &&
    (author === undefined || isText(author, 0)) &&
    (cover === undefined ||
      (isObject(cover) &&
        typeof cover.sha256 === 'string' &&
        SHA256.test(cover.sha256) &&
        isInteger(cover.size, 1, MAX_FILE_BYTES)))
  );
}

/** 名稱不重複，且必有原檔與解析後內容 */
function isFileList(value: unknown): value is FileEntry[] {
  if (!Array.isArray(value)) return false;
  // 封面不計入上限：檔案數已滿的書仍可能之後才加上封面
  if (value.filter((file) => file?.name !== 'cover').length > MAX_FILES_PER_BOOK) return false;
  const valid = value.every(
    (file: unknown) =>
      isObject(file) &&
      typeof file.name === 'string' &&
      FILE_NAME.test(file.name) &&
      typeof file.sha256 === 'string' &&
      SHA256.test(file.sha256) &&
      isInteger(file.size, 1, MAX_FILE_BYTES),
  );
  const names = new Set(value.map((file) => file?.name));
  return valid && names.size === value.length && names.has('original') && names.has('content');
}

/** 這本書在 R2 的檔案大小。用列舉而非逐一查詢，否則會超過每次請求的次數上限 */
async function storedSizes({ BOOKS }: Env, id: string) {
  const sizes = new Map<string, number>();
  const prefix = keyOf(id, '');
  let cursor: string | undefined;
  do {
    const page: R2Objects = await BOOKS.list({ prefix, ...(cursor && { cursor }) });
    for (const { key, size } of page.objects) sizes.set(key.slice(prefix.length), size);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return sizes;
}

/** 檔案都已上傳才登記；在這之前其他裝置看不到這本書 */
async function putBook(request: Request, env: Env, id: string) {
  const body = await readJson(request, MAX_JSON_BYTES);
  if (body instanceof Response) return body;
  const { book, files } = (isObject(body) ? body : {}) as Partial<PutBookRequest>;
  if (!isBook(book, id) || !isFileList(files)) return fail(400, 'invalid');
  if (await isDeleted(env, id)) return fail(410, 'deleted');

  const stored = await storedSizes(env, id);
  const missing = files.filter((f) => stored.get(f.sha256) !== f.size).map((f) => f.sha256);
  if (missing.length > 0) return fail(409, 'incomplete', { missing: [...new Set(missing)] });

  // 時鐘過快的裝置不可永遠獲勝
  const now = Date.now();
  const entries = files.map(({ name, size, sha256 }) => ({ name, size, sha256 }));
  const bytes = new Map(files.map((f) => [f.sha256, f.size])); // 內容相同的檔案只存一份
  const [, , selected] = await env.DB.batch<BookRow>([
    env.DB.prepare('UPDATE sync_state SET seq = seq + 1'),
    env.DB.prepare(
      `INSERT INTO books (id, format, title, author, reflowable, page_count, added_at, updated_at,
         files, cover_sha256, total_bytes, seq)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, (SELECT seq FROM sync_state)
       WHERE NOT EXISTS (SELECT 1 FROM deleted_books WHERE id = ?1)
       ON CONFLICT (id) DO UPDATE SET
         format = excluded.format, title = excluded.title, author = excluded.author,
         reflowable = excluded.reflowable, page_count = excluded.page_count,
         added_at = excluded.added_at, updated_at = excluded.updated_at, files = excluded.files,
         cover_sha256 = excluded.cover_sha256, total_bytes = excluded.total_bytes, seq = excluded.seq
       WHERE excluded.updated_at > books.updated_at`,
    ).bind(
      id,
      book.format,
      book.title,
      book.author,
      book.reflowable ? 1 : 0,
      book.pageCount ?? null,
      Math.min(book.addedAt, now),
      Math.min(book.updatedAt, now),
      JSON.stringify(entries),
      files.find((f) => f.name === 'cover')?.sha256 ?? null,
      [...bytes.values()].reduce((sum, size) => sum + size, 0),
    ),
    env.DB.prepare(`SELECT ${BOOK_COLUMNS} FROM books WHERE id = ?`).bind(id),
  ]);
  const row = selected?.results[0];
  return row ? Response.json(toRemoteBook(row)) : fail(410, 'deleted');
}

/** 修改書名、作者或封面；較舊的修改不套用，回應目前的值 */
async function patchBook(request: Request, env: Env, id: string) {
  const body = await readJson(request, MAX_JSON_BYTES);
  if (body instanceof Response) return body;
  if (!isPatch(body)) return fail(400, 'invalid');
  const { title, author, cover } = body;
  if (cover && (await env.BOOKS.head(keyOf(id, cover.sha256)))?.size !== cover.size)
    return (await isDeleted(env, id))
      ? fail(410, 'deleted')
      : fail(409, 'incomplete', { missing: [cover.sha256] });

  // ponytail: 換下的舊封面留在 R2 並計入用量，刪除書籍時才清除；常換封面時再另外清理
  const entry = cover && JSON.stringify({ name: 'cover', size: cover.size, sha256: cover.sha256 });
  const results = await env.DB.batch<BookRow>([
    env.DB.prepare('UPDATE sync_state SET seq = seq + 1'),
    env.DB.prepare(
      `UPDATE books SET
         title = coalesce(?2, title), author = coalesce(?3, author),
         cover_sha256 = coalesce(?4, cover_sha256),
         files = CASE WHEN ?5 IS NULL THEN files ELSE json_insert(
           (SELECT json_group_array(json(value)) FROM json_each(books.files)
            WHERE value ->> 'name' <> 'cover'), '$[#]', json(?5)) END,
         updated_at = ?6, seq = (SELECT seq FROM sync_state)
       WHERE id = ?1 AND ?6 > updated_at`,
    ).bind(
      id,
      title ?? null,
      author ?? null,
      cover?.sha256 ?? null,
      entry ?? null,
      Math.min(body.updatedAt, Date.now()),
    ),
    ...(cover
      ? [
          env.DB.prepare(
            `UPDATE books SET total_bytes = (SELECT sum(size) FROM (
               SELECT DISTINCT value ->> 'sha256', value ->> 'size' AS size FROM json_each(books.files)))
             WHERE id = ?`,
          ).bind(id),
        ]
      : []),
    env.DB.prepare(`SELECT ${BOOK_COLUMNS} FROM books WHERE id = ?`).bind(id),
  ]);
  const row = results.at(-1)?.results[0];
  return row ? Response.json(toRemoteBook(row)) : missingBook(env, id);
}

/**
 * 永久刪除。順序不可改變：先留下刪除標記擋住新的上傳，再清除 R2，最後才移除用量登記。
 * 任何一步失敗都回 500，重送會從頭再做一次。沒有登記成書的 id 也照做，才能清掉中途放棄的上傳。
 */
async function deleteBook(env: Env, id: string) {
  await env.DB.batch([
    env.DB.prepare('UPDATE sync_state SET seq = seq + 1'),
    env.DB.prepare(
      `INSERT INTO deleted_books (id, seq) SELECT ?, seq FROM sync_state WHERE true
       ON CONFLICT (id) DO NOTHING`,
    ).bind(id),
    env.DB.prepare('DELETE FROM books WHERE id = ?').bind(id), // 進度由外鍵一併刪除
  ]);
  for (let more = true; more; ) {
    const page = await env.BOOKS.list({ prefix: keyOf(id, '') });
    if (page.objects.length > 0) await env.BOOKS.delete(page.objects.map((o) => o.key));
    more = page.truncated;
  }
  await env.DB.prepare('DELETE FROM stored_files WHERE book_id = ?').bind(id).run();
  return new Response(null, { status: 204 });
}

// ---- 進度 ----

interface ProgressRow {
  book_id: string;
  position: string;
  fraction: number;
  read_at: number;
}

const toProgress = (row: ProgressRow): Progress => ({
  bookId: row.book_id,
  position: JSON.parse(row.position),
  fraction: row.fraction,
  readAt: row.read_at,
});

async function putProgress(request: Request, env: Env, id: string) {
  const body = await readJson(request, MAX_JSON_BYTES);
  if (body instanceof Response) return body;
  const position = isObject(body) ? toPosition(body.position) : null;
  const { fraction, readAt } = (isObject(body) ? body : {}) as Partial<PutProgressRequest>;
  if (!position || !isInteger(readAt, 0)) return fail(400, 'invalid');
  if (typeof fraction !== 'number' || !(fraction >= 0 && fraction <= 1))
    return fail(400, 'invalid');

  const [, , selected] = await env.DB.batch<ProgressRow>([
    env.DB.prepare('UPDATE sync_state SET seq = seq + 1'),
    env.DB.prepare(
      `INSERT INTO progress (book_id, position, fraction, read_at, seq)
       SELECT id, ?2, ?3, ?4, (SELECT seq FROM sync_state) FROM books WHERE id = ?1
       ON CONFLICT (book_id) DO UPDATE SET
         position = excluded.position, fraction = excluded.fraction,
         read_at = excluded.read_at, seq = excluded.seq
       WHERE excluded.read_at > progress.read_at`,
    ).bind(id, JSON.stringify(position), fraction, Math.min(readAt as number, Date.now())),
    env.DB.prepare('SELECT * FROM progress WHERE book_id = ?').bind(id),
  ]);
  const row = selected?.results[0];
  return row ? Response.json(toProgress(row)) : missingBook(env, id);
}

/** 只保留已知欄位；不合法時回傳 null */
function toPosition(value: unknown): Position | null {
  if (!isObject(value)) return null;
  const { kind, chapter, block, offset, page } = value;
  if (kind === 'page' && isInteger(page, 0)) return { kind, page: page as number };
  if (kind === 'text' && [chapter, block, offset].every((n) => isInteger(n, 0)))
    return { kind, chapter, block, offset } as Position;
  return null;
}

// ---- 同步 ----

/** 依 seq 由小到大分頁。每次寫入只會讓一筆資料取得新的 seq，所以在任一筆切開都不會漏 */
async function getChanges(env: Env, since: number) {
  const after = (columns: string, table: string) =>
    env.DB.prepare(`SELECT ${columns} FROM ${table} WHERE seq > ? ORDER BY seq LIMIT ?`).bind(
      since,
      CHANGES_PER_PAGE + 1,
    );
  type Row<T> = T & { seq: number };
  // 同一個 batch 才會讀到同一時間點的資料
  const [books, progress, deleted, ofBooks] = (await env.DB.batch([
    after(`${BOOK_COLUMNS}, seq`, 'books'),
    after('*', 'progress'),
    after('id, seq', 'deleted_books'),
    // 書籍比進度晚修改時，進度可能排在前一頁，而裝置會略過沒有書的進度；所以隨書再附一次
    env.DB.prepare(
      `SELECT progress.* FROM
         (SELECT id FROM books WHERE seq > ? ORDER BY seq LIMIT ?) AS page
       JOIN progress ON progress.book_id = page.id`,
    ).bind(since, CHANGES_PER_PAGE + 1),
  ])) as unknown as [
    D1Result<Row<BookRow>>,
    D1Result<Row<ProgressRow>>,
    D1Result<Row<{ id: string }>>,
    D1Result<ProgressRow>,
  ];
  const seqs = [books, progress, deleted]
    .flatMap(({ results }) => results.map((row) => row.seq))
    .sort((a, b) => a - b);
  const cursor = seqs.slice(0, CHANGES_PER_PAGE).at(-1) ?? since;
  const inPage = (row: { seq: number }) => row.seq <= cursor;

  const pageBooks = books.results.filter(inPage);
  const ids = new Set(pageBooks.map((row) => row.id));
  const pageProgress = new Map(
    [
      ...progress.results.filter(inPage),
      ...ofBooks.results.filter((row) => ids.has(row.book_id)),
    ].map((row) => [row.book_id, row]),
  );
  return Response.json({
    books: pageBooks.map(toRemoteBook),
    progress: [...pageProgress.values()].map(toProgress),
    deleted: deleted.results.filter(inPage).map((row) => row.id),
    cursor,
    more: seqs.length > CHANGES_PER_PAGE,
  } satisfies ChangesResponse);
}

async function getUsage(env: Env) {
  const usedBytes = await env.DB.prepare('SELECT used_bytes FROM storage_usage').first<number>(
    'used_bytes',
  );
  return Response.json({
    usedBytes: usedBytes ?? 0,
    limitBytes: FREE_STORAGE_BYTES,
  } satisfies UsageResponse);
}

// ---- 路由 ----

const notAllowed = (allow: string) =>
  fail(405, 'method_not_allowed', { headers: { Allow: allow } });

/** 不屬於這裡的路徑回傳 undefined */
export async function bookRoutes(request: Request, env: Env): Promise<Response | undefined> {
  const { pathname, searchParams } = new URL(request.url);
  if (pathname === '/api/usage')
    return request.method === 'GET' ? getUsage(env) : notAllowed('GET');
  if (pathname === '/api/changes') {
    if (request.method !== 'GET') return notAllowed('GET');
    const since = searchParams.get('since') ?? '';
    return /^\d{1,15}$/.test(since) ? getChanges(env, Number(since)) : fail(400, 'invalid');
  }
  const match = pathname.match(/^\/api\/books\/([^/]+)(?:\/(progress|files)(?:\/([^/]+))?)?$/);
  if (!match) return undefined;
  const [, id = '', resource, sha256] = match;
  if (resource === 'progress' && sha256 !== undefined) return undefined; // 進度底下沒有子路徑
  if (!UUID.test(id) || (sha256 !== undefined && !SHA256.test(sha256))) return fail(400, 'invalid');
  const { method } = request;
  if (sha256 !== undefined) {
    if (method === 'PUT') return putFile(request, env, id, sha256);
    return method === 'GET' ? getFile(env, id, sha256) : notAllowed('GET, PUT');
  }
  if (resource === 'files') return method === 'GET' ? listFiles(env, id) : notAllowed('GET');
  if (resource) return method === 'PUT' ? putProgress(request, env, id) : notAllowed('PUT');
  if (method === 'PUT') return putBook(request, env, id);
  if (method === 'PATCH') return patchBook(request, env, id);
  return method === 'DELETE' ? deleteBook(env, id) : notAllowed('DELETE, PATCH, PUT');
}
