import { type DBSchema, type IDBPDatabase, type IDBPTransaction, openDB } from 'idb';
import type { ApiErrorCode, ChangesResponse, RemoteBook } from '../shared/api';
import type { Book, BookContent, Progress } from '../shared/book';

/** 一本書附帶的檔案：原檔、封面，以及內文圖片 */
export type FileName = 'original' | 'cover' | `image:${string}`;

/** book：上傳整本；edit：修改書名、作者或封面；cover：下載其他裝置更換的封面 */
export type ChangeKind = 'book' | 'edit' | 'progress' | 'delete' | 'cover';

/**
 * 等待送出的變更。只記錄哪本書的什麼變了，送出時才讀取最新的值；
 * 同一本書的同類變更因此只會有一筆。
 */
export interface Change {
  /** `<kind>:<bookId>` */
  key: string;
  kind: ChangeKind;
  bookId: string;
  /** 每次變更都不同；送出期間又有新變更時，才不會把新的一起移除 */
  version: string;
  queuedAt: number;
  /** 連續失敗次數 */
  attempts: number;
  /** 毫秒時間戳；在此之前不重試 */
  retryAt: number;
  /** 不會自動重試的錯誤 */
  error?: ApiErrorCode;
  /** edit 才有：封面也換了。沒換時不可送出，這台的封面可能不是最新的 */
  withCover?: boolean;
  /** cover 才有：要下載的檔案 */
  sha256?: string;
}

/** 雲端接受變更後回應的內容 */
export interface Accepted {
  book?: RemoteBook;
  progress?: Progress;
  /** 下載完成的封面 */
  cover?: Blob;
}

interface Schema extends DBSchema {
  queue: { key: string; value: Change };
  /** cursor：已套用到哪一次雲端變更 */
  sync: { key: 'cursor'; value: number };
  books: { key: string; value: Book };
  progress: { key: string; value: Progress };
  content: { key: string; value: BookContent & { bookId: string } };
  files: { key: [string, string]; value: { bookId: string; name: FileName; blob: Blob } };
}

type StoreName = 'books' | 'progress' | 'content' | 'files' | 'queue' | 'sync';
type Upgrade = IDBPTransaction<Schema, StoreName[], 'versionchange'>;
/** 只能等待 tx 的操作，否則交易會提前結束 */
type Migration = (db: IDBPDatabase<Schema>, tx: Upgrade) => void | Promise<void>;

/** 第 n 項把資料庫升級到版本 n+1。已發布的項目不可修改，只能往後新增。 */
export const MIGRATIONS: readonly Migration[] = [
  (db) => {
    db.createObjectStore('books', { keyPath: 'id' });
    db.createObjectStore('progress', { keyPath: 'bookId' });
    db.createObjectStore('content', { keyPath: 'bookId' });
    db.createObjectStore('files', { keyPath: ['bookId', 'name'] });
  },
  async (db, tx) => {
    db.createObjectStore('queue', { keyPath: 'key' });
    db.createObjectStore('sync');
    // 在這個版本之前匯入的書也要上傳
    for (const kind of ['book', 'progress'] as const) {
      const ids = await tx.objectStore(kind === 'book' ? 'books' : 'progress').getAllKeys();
      for (const id of ids) await tx.objectStore('queue').put(change(kind, id));
    }
  },
  // 之前收到的書沒有記下封面，重新取得一次所有變更
  (_db, tx) => tx.objectStore('sync').delete('cursor'),
];

/** full：空間不足；outdated：其他分頁已升級資料庫，本頁需重新載入 */
export class StorageError extends Error {
  constructor(
    readonly code: 'full' | 'outdated',
    cause: unknown,
  ) {
    super(code, { cause });
    this.name = 'StorageError';
  }
}

function translate(error: unknown): unknown {
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';
  if (name === 'QuotaExceededError') return new StorageError('full', error);
  if (name === 'VersionError') return new StorageError('outdated', error);
  return error;
}

export function createStorage(name = 'ebook', migrations = MIGRATIONS) {
  let connection: Promise<IDBPDatabase<Schema>> | undefined;

  function open() {
    const reset = () => {
      connection = undefined;
    };
    connection ??= openDB<Schema>(name, migrations.length, {
      async upgrade(db, from, _to, tx) {
        try {
          for (const migrate of migrations.slice(from)) await migrate(db, tx);
        } catch {
          tx.done.catch(() => {}); // 錯誤由 openDB 回報
          tx.abort(); // 開啟會因此失敗，下次再從原版本升級
        }
      },
      // 讓開，否則其他分頁的新版本無法升級
      blocking(_current, _blocked, event) {
        (event.target as IDBDatabase).close();
        reset();
      },
      // iOS 可能在背景中斷連線；下次操作時重新開啟
      terminated: reset,
    }).catch((error) => {
      reset();
      throw translate(error);
    });
    return connection;
  }

  /**
   * 全部成功才寫入。包含 put 同步拋錯的情況，IndexedDB 不會自動復原那種錯誤。
   * run 內須逐一 await 每個請求；並行送出時，拋錯會讓其餘請求的失敗無人處理。
   */
  async function write<T>(stores: StoreName[], run: (tx: WriteTx) => Promise<T>): Promise<T> {
    const tx = begin(await open(), stores);
    const done = tx.done.then(
      () => undefined,
      (error: unknown) => ({ error }),
    );
    try {
      const result = await run(tx);
      const failure = await done;
      if (failure) throw failure.error;
      return result;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // 交易已經結束
      }
      await done; // 等復原完成才回報失敗
      throw translate(error);
    }
  }

  return {
    /** signal 取消時復原整筆寫入；已經寫完才取消則視為成功 */
    async saveBook(
      book: Book,
      content: BookContent,
      files: Partial<Record<FileName, Blob>>,
      signal?: AbortSignal,
    ) {
      await write(['books', 'content', 'files', 'queue'], async (tx) => {
        await tx.objectStore('files').delete(filesOf(book.id));
        await tx.objectStore('books').put(book);
        await tx.objectStore('content').put({ ...content, bookId: book.id });
        for (const [file, blob] of Object.entries(files)) {
          signal?.throwIfAborted();
          if (blob)
            await tx.objectStore('files').put({ bookId: book.id, name: file as FileName, blob });
        }
        await enqueue(tx, 'book', book.id);
        signal?.throwIfAborted();
      });
    },

    /** downloaded：內容與檔案都在這台裝置，可離線閱讀 */
    async listBooks(): Promise<
      Array<{ book: Book; progress: Progress | undefined; downloaded: boolean }>
    > {
      const tx = (await open()).transaction(['books', 'progress', 'content']);
      const [books, progress, content] = await Promise.all([
        tx.objectStore('books').getAll(),
        tx.objectStore('progress').getAll(),
        tx.objectStore('content').getAllKeys(),
      ]);
      const byBook = new Map(progress.map((p) => [p.bookId, p]));
      const downloaded = new Set(content);
      return books.map((book) => ({
        book,
        progress: byBook.get(book.id),
        downloaded: downloaded.has(book.id),
      }));
    },

    /** 沒有內容代表這本書尚未下載到這台裝置 */
    async getContent(bookId: string): Promise<BookContent | undefined> {
      return (await open()).get('content', bookId);
    },

    async getFile(bookId: string, file: FileName): Promise<Blob | undefined> {
      return (await (await open()).get('files', [bookId, file]))?.blob;
    },

    /** 一本書在這台裝置上的所有資料；讀取自同一時間點 */
    async getParts(bookId: string) {
      const tx = (await open()).transaction(['books', 'content', 'files']);
      const [book, stored, files] = await Promise.all([
        tx.objectStore('books').get(bookId),
        tx.objectStore('content').get(bookId),
        tx.objectStore('files').getAll(filesOf(bookId)),
      ]);
      const { bookId: _, ...content } = stored ?? {};
      return { book, content: stored && (content as BookContent), files };
    },

    /** 保存一個下載完成的檔案。書已刪除時不寫入，回傳是否已保存。 */
    saveFile(bookId: string, name: FileName, blob: Blob): Promise<boolean> {
      return write(['books', 'files'], async (tx) => {
        if (!(await tx.objectStore('books').getKey(bookId))) return false;
        await tx.objectStore('files').put({ bookId, name, blob });
        return true;
      });
    },

    /** 所有檔案都保存後才呼叫：有內容即代表整本可離線閱讀 */
    saveContent(bookId: string, content: BookContent): Promise<boolean> {
      return write(['books', 'content'], async (tx) => {
        if (!(await tx.objectStore('books').getKey(bookId))) return false;
        await tx.objectStore('content').put({ ...content, bookId });
        return true;
      });
    },

    async getProgress(bookId: string): Promise<Progress | undefined> {
      return (await open()).get('progress', bookId);
    },

    /**
     * 書已刪除時不寫入，避免留下孤兒進度。回傳是否已保存。
     * 時間一定比已知的進度晚：時鐘較慢的裝置看過其他裝置的進度後繼續閱讀，才會以這裡為準。
     */
    saveProgress(progress: Progress): Promise<boolean> {
      return write(['books', 'progress', 'queue'], async (tx) => {
        if (!(await tx.objectStore('books').getKey(progress.bookId))) return false;
        const known = await tx.objectStore('progress').get(progress.bookId);
        const readAt = Math.max(progress.readAt, (known?.readAt ?? -1) + 1);
        await tx.objectStore('progress').put({ ...progress, readAt });
        await enqueue(tx, 'progress', progress.bookId);
        return true;
      });
    },

    /** 修改書籍資訊。書已刪除時不寫入，回傳是否已保存。 */
    editBook(
      bookId: string,
      { cover, ...changes }: { title?: string; author?: string; cover?: Blob },
    ): Promise<boolean> {
      return write(['books', 'files', 'queue'], async (tx) => {
        const known = await tx.objectStore('books').get(bookId);
        if (!known) return false;
        // 一定比已知的晚，時鐘較慢的裝置才改得動
        const updatedAt = Math.max(Date.now(), known.updatedAt + 1);
        await tx.objectStore('books').put({ ...known, ...changes, updatedAt });
        const waiting = await tx.objectStore('queue').get(`edit:${bookId}`);
        await enqueue(tx, 'edit', bookId, { withCover: !!cover || !!waiting?.withCover });
        if (cover) {
          await tx.objectStore('files').put({ bookId, name: 'cover', blob: cover });
          await tx.objectStore('queue').delete(`cover:${bookId}`); // 不讓雲端的舊封面蓋回來
        }
        return true;
      });
    },

    /**
     * 只移除這台裝置上的內容，保留書籍資訊、封面與進度。回傳是否已移除。
     * 還沒上傳完成的書不移除：這台裝置上的可能是唯一一份。
     */
    removeDownload(bookId: string): Promise<boolean> {
      return write(['content', 'files', 'queue'], async (tx) => {
        if (await tx.objectStore('queue').getKey(`book:${bookId}`)) return false;
        await tx.objectStore('content').delete(bookId);
        // cover 排在 image:* 與 original 之前
        const others = IDBKeyRange.bound([bookId, 'cover'], [bookId, []], true);
        await tx.objectStore('files').delete(others);
        return true;
      });
    },

    async deleteBook(bookId: string) {
      await write([...BOOK_STORES, 'queue'], async (tx) => {
        await remove(tx, bookId);
        await enqueue(tx, 'delete', bookId);
      });
    },

    // ---- 同步 ----

    async listChanges(): Promise<Change[]> {
      return (await open()).getAll('queue');
    },

    /**
     * 已送達，改用雲端回應的內容：時鐘不準的裝置若保留自己的時間，會略過之後的雲端變更。
     * 送出期間又有新的變更時，兩者都保留本機的，之後再送。
     */
    async finishChange({ key, version, bookId }: Change, { book, progress, cover }: Accepted = {}) {
      await write(['books', 'progress', 'files', 'queue'], async (tx) => {
        const now = await tx.objectStore('queue').get(key);
        if (now?.version !== version) return;
        await tx.objectStore('queue').delete(key);
        // 書若已刪除，佇列也已一併清除，不會走到這裡
        // 上傳整本期間又修改了書籍資訊時，保留本機的
        if (book && !(await tx.objectStore('queue').getKey(`edit:${book.id}`)))
          await adopt(tx, book);
        if (progress) await tx.objectStore('progress').put(progress);
        if (cover) await tx.objectStore('files').put({ bookId, name: 'cover', blob: cover });
      });
    },

    /** 記錄失敗。有 error 代表不再自動重試，但不影響送出期間的新變更 */
    async failChange({ key, version }: Change, retryAt: number, error?: ApiErrorCode) {
      await write(['queue'], async (tx) => {
        const now = await tx.objectStore('queue').get(key);
        if (!now) return;
        const stop = error && now.version === version;
        await tx
          .objectStore('queue')
          .put({ ...now, attempts: now.attempts + 1, retryAt, ...(stop && { error }) });
      });
    },

    /** 使用者要求立即重試所有變更 */
    async retryChanges() {
      await write(['queue'], async (tx) => {
        for (const { error: _, ...rest } of await tx.objectStore('queue').getAll())
          await tx.objectStore('queue').put({ ...rest, attempts: 0, retryAt: 0 });
      });
    },

    async getCursor(): Promise<number> {
      return (await (await open()).get('sync', 'cursor')) ?? 0;
    },

    /**
     * 套用雲端的變更，並在同一筆交易記住進度，中途關閉也不會遺漏。
     * 刪除優先於一切；書籍資訊與閱讀進度以較新的為準。不加入佇列，因為雲端已經有了。
     */
    async applyChanges({ books, progress, deleted, cursor }: Omit<ChangesResponse, 'more'>) {
      await write([...BOOK_STORES, 'queue', 'sync'], async (tx) => {
        for (const id of deleted) {
          await remove(tx, id);
          await tx.objectStore('queue').delete(`delete:${id}`);
        }
        const deleting = async (id: string) =>
          (await tx.objectStore('queue').getKey(`delete:${id}`)) !== undefined;
        for (const remote of books) {
          const { id } = remote;
          if (await deleting(id)) continue;
          const local = await tx.objectStore('books').get(id);
          if (!local || local.updatedAt < remote.updatedAt) await adopt(tx, remote);
          else if (!(await tx.objectStore('files').getKey([id, 'cover'])))
            await fetchCover(tx, remote);
        }
        for (const item of progress) {
          const local = await tx.objectStore('progress').get(item.bookId);
          if (local && local.readAt >= item.readAt) continue;
          if (!(await tx.objectStore('books').getKey(item.bookId))) continue;
          await tx.objectStore('progress').put(item);
        }
        // 兩個分頁同時拉取時，較慢的一方不可把進度往回調
        const current = (await tx.objectStore('sync').get('cursor')) ?? 0;
        await tx.objectStore('sync').put(Math.max(current, cursor), 'cursor');
      });
    },

    /** 雲端回報這本書已刪除 */
    async dropBook(bookId: string) {
      await write([...BOOK_STORES, 'queue'], async (tx) => {
        await remove(tx, bookId);
        await tx.objectStore('queue').delete(`delete:${bookId}`);
      });
    },
  };
}

/** 去掉只有雲端才有的欄位 */
const toBook = ({ coverSha256: _, totalBytes: __, ...book }: RemoteBook): Book => book;

const BOOK_STORES = ['books', 'progress', 'content', 'files'] as const;
type WriteTx = ReturnType<typeof begin>;

function change(kind: ChangeKind, bookId: string): Change {
  return {
    key: `${kind}:${bookId}`,
    kind,
    bookId,
    version: crypto.randomUUID(),
    queuedAt: Date.now(),
    attempts: 0,
    retryAt: 0,
  };
}

/** 與資料同一筆交易寫入，兩者才會同時成功或失敗 */
async function enqueue(
  tx: WriteTx,
  kind: ChangeKind,
  bookId: string,
  extra: Pick<Change, 'withCover' | 'sha256'> = {},
) {
  const next = { ...change(kind, bookId), ...extra };
  const old = await tx.objectStore('queue').get(next.key);
  // 沿用重試間隔，伺服器異常時才不會每翻一頁就重試
  await tx
    .objectStore('queue')
    .put(old && !old.error ? { ...next, attempts: old.attempts, retryAt: old.retryAt } : next);
}

/** 改用雲端的書籍資訊；封面另外下載 */
async function adopt(tx: WriteTx, remote: RemoteBook) {
  await tx.objectStore('books').put(toBook(remote));
  await fetchCover(tx, remote);
}

async function fetchCover(tx: WriteTx, { id, coverSha256: sha256 }: RemoteBook) {
  if (sha256) await enqueue(tx, 'cover', id, { sha256 });
}

/** 移除這本書的所有資料，以及不再需要送出的變更 */
async function remove(tx: WriteTx, bookId: string) {
  await tx.objectStore('books').delete(bookId);
  await tx.objectStore('progress').delete(bookId);
  await tx.objectStore('content').delete(bookId);
  await tx.objectStore('files').delete(filesOf(bookId));
  for (const kind of ['book', 'edit', 'progress', 'cover'] satisfies ChangeKind[])
    await tx.objectStore('queue').delete(`${kind}:${bookId}`);
}

function begin(db: IDBPDatabase<Schema>, stores: StoreName[]) {
  return db.transaction(stores, 'readwrite');
}

/** 一本書的所有檔案；陣列鍵排在任何字串鍵之後 */
function filesOf(bookId: string) {
  return IDBKeyRange.bound([bookId], [bookId, []]);
}
