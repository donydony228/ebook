// 前後端共用的 API 契約。行為說明見 ai/context/architecture-map.md。
import type { Book, Progress } from './book';

/** Cloudflare 免費方案的請求上限是 100 MB，保留餘裕。更大的檔案需改用分段上傳。 */
export const MAX_FILE_BYTES = 95_000_000;
/** 不含封面 */
export const MAX_FILES_PER_BOOK = 2_000;
/** 書籍資料、進度等 JSON 請求 */
export const MAX_JSON_BYTES = 1_000_000;
/** R2 免費額度 */
export const FREE_STORAGE_BYTES = 10_000_000_000;

/** content 是 BookContent 的 JSON；名稱與裝置端書庫一致 */
export type RemoteFileName = 'original' | 'content' | 'cover' | `image:${string}`;

export interface FileEntry {
  name: RemoteFileName;
  size: number;
  /** 小寫十六進位，同時是下載路徑與完整性檢查 */
  sha256: string;
}

export interface RemoteBook extends Book {
  coverSha256: string | null;
  totalBytes: number;
}

/** PUT /api/books/:id */
export interface PutBookRequest {
  book: Book;
  files: FileEntry[];
}

/** PATCH /api/books/:id */
export interface PatchBookRequest {
  updatedAt: number;
  title?: string;
  author?: string;
  cover?: { size: number; sha256: string };
}

/** GET /api/books/:id/files */
export interface FilesResponse {
  files: FileEntry[];
}

/** PUT /api/books/:id/progress；回應為合併後的進度 */
export type PutProgressRequest = Omit<Progress, 'bookId'>;

/** GET /api/changes?since=<cursor>；第一次用 0 */
export interface ChangesResponse {
  books: RemoteBook[];
  progress: Progress[];
  deleted: string[];
  cursor: number;
  /** true 代表還有下一頁，須立刻以新 cursor 再取 */
  more: boolean;
}

/** GET /api/usage */
export interface UsageResponse {
  usedBytes: number;
  limitBytes: number;
}

/** POST /api/unlock */
export interface UnlockRequest {
  key: string;
}

export type ApiErrorCode =
  | 'invalid' // 400 欄位錯誤
  | 'unauthorized' // 401 需要解鎖
  | 'forbidden_origin' // 403 跨來源寫入
  | 'not_found' // 404
  | 'method_not_allowed' // 405
  | 'incomplete' // 409 檔案尚未全部上傳，missing 列出缺少的 sha256
  | 'deleted' // 410 書已刪除，裝置應移除本機資料且不再重送
  | 'length_required' // 411
  | 'too_large' // 413
  | 'hash_mismatch' // 422 內容與 sha256 不符，應重新上傳
  | 'storage_full' // 507 雲端總用量會超過 FREE_STORAGE_BYTES，須先刪除書籍
  | 'internal'; // 500 可重試

export interface ApiError {
  error: ApiErrorCode;
  missing?: string[];
}
