import {
  type FileEntry,
  type FilesResponse,
  FREE_STORAGE_BYTES,
  MAX_FILE_BYTES,
  MAX_FILES_PER_BOOK,
  MAX_JSON_BYTES,
  type PutBookRequest,
  type RemoteBook,
} from '../shared/api';
import type { Book } from '../shared/book';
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

/** R2 的鍵一律由伺服器以檢查過的識別碼組成 */
const keyOf = (bookId: string, sha256: string) => `books/${bookId}/${sha256}`;

const isDeleted = async ({ DB }: Env, id: string) =>
  (await DB.prepare('SELECT 1 FROM deleted_books WHERE id = ?').bind(id).first()) !== null;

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
  return (await isDeleted(env, id)) ? fail(410, 'deleted') : fail(404, 'not_found');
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

/** 名稱不重複，且必有原檔與解析後內容 */
function isFileList(value: unknown): value is FileEntry[] {
  if (!Array.isArray(value) || value.length > MAX_FILES_PER_BOOK) return false;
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

// ---- 路由 ----

const notAllowed = (allow: string) =>
  fail(405, 'method_not_allowed', { headers: { Allow: allow } });

/** 不屬於這裡的路徑回傳 undefined */
export async function bookRoutes(request: Request, env: Env): Promise<Response | undefined> {
  const match = new URL(request.url).pathname.match(
    /^\/api\/books\/([^/]+)(?:\/(files)(?:\/([^/]+))?)?$/,
  );
  if (!match) return undefined;
  const [, id = '', files, sha256] = match;
  if (!UUID.test(id) || (sha256 !== undefined && !SHA256.test(sha256))) return fail(400, 'invalid');
  const { method } = request;
  if (sha256 !== undefined) {
    if (method === 'PUT') return putFile(request, env, id, sha256);
    return method === 'GET' ? getFile(env, id, sha256) : notAllowed('GET, PUT');
  }
  if (files) return method === 'GET' ? listFiles(env, id) : notAllowed('GET');
  return method === 'PUT' ? putBook(request, env, id) : notAllowed('PUT');
}
