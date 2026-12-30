import type {
  FileEntry,
  FilesResponse,
  PatchBookRequest,
  PutBookRequest,
  PutProgressRequest,
  RemoteBook,
  RemoteFileName,
} from '../shared/api';
import type { BookContent, Progress } from '../shared/book';
import { ApiFailure, api } from './api';
import type { createStorage } from './storage';
import type { Sender } from './sync';

type Storage = ReturnType<typeof createStorage>;

/** 同時下載的檔案數；圖片多的書逐一下載太慢 */
const PARALLEL = 4;

async function sha256(blob: Blob): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 上傳一本書。先試著登記，伺服器會列出缺少的檔案，中斷後重試時就不必重傳整本。
 * 檔案逐一上傳：同時上傳時，伺服器提早回應可能讓其他連線中斷。
 */
export const bookUploader =
  (storage: Pick<Storage, 'getParts'>): Sender =>
  async (bookId, signal) => {
    const { book, content, files } = await storage.getParts(bookId);
    if (!book || !content) return undefined; // 已刪除，或內容本來就來自雲端
    const blobs = new Map<string, Blob>();
    const entries: FileEntry[] = [];
    const parts: { name: RemoteFileName; blob: Blob }[] = [
      { name: 'content', blob: new Blob([JSON.stringify(content)]) },
      ...files,
    ];
    for (const { name, blob } of parts) {
      signal.throwIfAborted();
      if (blob.size === 0) continue; // 損壞的圖片；雲端不收空檔案
      const hash = await sha256(blob);
      blobs.set(hash, blob);
      entries.push({ name, size: blob.size, sha256: hash });
    }

    const register = async () => {
      const body = JSON.stringify({ book, files: entries } satisfies PutBookRequest);
      const res = await api(`/api/books/${bookId}`, { method: 'PUT', body, signal });
      return (await res.json()) as RemoteBook;
    };
    try {
      return { book: await register() };
    } catch (error) {
      if (!(error instanceof ApiFailure) || error.code !== 'incomplete') throw error;
      for (const hash of error.details.missing ?? []) {
        const body = blobs.get(hash);
        if (body) await api(`/api/books/${bookId}/files/${hash}`, { method: 'PUT', body, signal });
      }
      return { book: await register() };
    }
  };

/** 送出書名、作者與更換的封面。不可重送整本：這台的檔案清單可能較舊 */
export const editSender =
  (storage: Pick<Storage, 'getParts'>): Sender =>
  async (bookId, signal, { withCover }) => {
    const { book, files } = await storage.getParts(bookId);
    if (!book) return undefined;
    const { title, author, updatedAt } = book;
    const blob = withCover && files.find((file) => file.name === 'cover')?.blob;
    const cover = blob && { size: blob.size, sha256: await sha256(blob) };
    const body = JSON.stringify({
      updatedAt,
      title,
      author,
      ...(cover && { cover }),
    } satisfies PatchBookRequest);
    const patch = async () => {
      const res = await api(`/api/books/${bookId}`, { method: 'PATCH', body, signal });
      return { book: (await res.json()) as RemoteBook };
    };
    try {
      return await patch();
    } catch (error) {
      if (!cover || !(error instanceof ApiFailure) || error.code !== 'incomplete') throw error;
      const path = `/api/books/${bookId}/files/${cover.sha256}` as const;
      await api(path, { method: 'PUT', body: blob, signal });
      return await patch();
    }
  };

export const deleteSender: Sender = async (bookId, signal) => {
  await api(`/api/books/${bookId}`, { method: 'DELETE', signal });
  return undefined;
};

/** 下載其他裝置更換的封面；已經是同一張時不下載 */
export const coverFetcher =
  (storage: Pick<Storage, 'getFile'>): Sender =>
  async (bookId, signal, { sha256: hash }) => {
    const old = await storage.getFile(bookId, 'cover');
    if (!hash || (old && (await sha256(old)) === hash)) return undefined;
    return { cover: await downloadFile(bookId, hash, { signal }) };
  };

/** 送出最新的閱讀進度；雲端回應較新的一方，可能是其他裝置的 */
export const progressSender =
  (storage: Pick<Storage, 'getProgress'>): Sender =>
  async (bookId, signal) => {
    const progress = await storage.getProgress(bookId);
    if (!progress) return undefined;
    const { position, fraction, readAt } = progress;
    const body = JSON.stringify({ position, fraction, readAt } satisfies PutProgressRequest);
    const res = await api(`/api/books/${bookId}/progress`, { method: 'PUT', body, signal });
    return { progress: (await res.json()) as Progress };
  };

/**
 * 下載一本書。每個檔案核對後立即保存，中斷後再次呼叫會接續；
 * 內容最後才寫入，所以沒下載完的書不會被當成可離線閱讀。
 * 失敗時丟出 ApiFailure 或 StorageError；取消時丟出 signal 的原因。
 */
export async function downloadBook(
  storage: Pick<Storage, 'getParts' | 'saveFile' | 'saveContent'>,
  bookId: string,
  options: { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {},
): Promise<void> {
  const { signal, onProgress } = options;
  const init: RequestInit = signal ? { signal } : {};
  const res = await api(`/api/books/${bookId}/files`, init);
  const { files } = (await res.json()) as FilesResponse;
  const saved = new Map((await storage.getParts(bookId)).files.map((f) => [f.name, f.blob]));
  const total = files.reduce((sum, file) => sum + file.size, 0);
  let loaded = 0;
  const advance = (bytes: number) => {
    loaded += bytes;
    onProgress?.(Math.min(1, loaded / total));
  };

  let content: BookContent | undefined;
  const waiting = [...files];
  let failed = false;
  const work = async () => {
    for (let file = waiting.shift(); file && !failed; file = waiting.shift()) {
      signal?.throwIfAborted();
      const { name, size } = file;
      const old = name === 'content' ? undefined : saved.get(name);
      if (old?.size === size && (await sha256(old)) === file.sha256) {
        advance(size);
        continue;
      }
      const blob = await downloadFile(bookId, file.sha256, init, advance);
      if (name === 'content') content = JSON.parse(await blob.text());
      else if (!(await storage.saveFile(bookId, name, blob))) throw new ApiFailure('deleted');
    }
  };
  try {
    await Promise.all(Array.from({ length: PARALLEL }, work));
  } finally {
    failed = true; // 其餘的下載做完手上的檔案就停止
  }
  signal?.throwIfAborted();
  if (!content) throw new ApiFailure('internal');
  if (!(await storage.saveContent(bookId, content))) throw new ApiFailure('deleted');
}

async function downloadFile(
  bookId: string,
  hash: string,
  init: RequestInit,
  advance?: (bytes: number) => void,
): Promise<Blob> {
  const res = await api(`/api/books/${bookId}/files/${hash}`, init);
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  try {
    const reader = res.body?.getReader();
    for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
      chunks.push(part.value);
      advance?.(part.value.length);
    }
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ApiFailure('offline');
  }
  const blob = new Blob(chunks);
  if ((await sha256(blob)) !== hash) throw new ApiFailure('hash_mismatch');
  init.signal?.throwIfAborted(); // 取消後就不再寫入檔案
  return blob;
}
