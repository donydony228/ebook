import { type DBSchema, type IDBPDatabase, openDB } from 'idb';
import type { Book, BookContent, Progress } from '../shared/book';

/** 一本書附帶的檔案：原檔、封面，以及內文圖片 */
export type FileName = 'original' | 'cover' | `image:${string}`;

interface Schema extends DBSchema {
  books: { key: string; value: Book };
  progress: { key: string; value: Progress };
  content: { key: string; value: BookContent & { bookId: string } };
  files: { key: [string, string]; value: { bookId: string; name: FileName; blob: Blob } };
}

type Migration = (db: IDBPDatabase<Schema>) => void;

/** 第 n 項把資料庫升級到版本 n+1。已發布的項目不可修改，只能往後新增。 */
export const MIGRATIONS: readonly Migration[] = [
  (db) => {
    db.createObjectStore('books', { keyPath: 'id' });
    db.createObjectStore('progress', { keyPath: 'bookId' });
    db.createObjectStore('content', { keyPath: 'bookId' });
    db.createObjectStore('files', { keyPath: ['bookId', 'name'] });
  },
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

type StoreName = 'books' | 'progress' | 'content' | 'files';

export function createStorage(name = 'ebook', migrations = MIGRATIONS) {
  let connection: Promise<IDBPDatabase<Schema>> | undefined;

  function open() {
    const reset = () => {
      connection = undefined;
    };
    connection ??= openDB<Schema>(name, migrations.length, {
      upgrade(db, from) {
        for (const migrate of migrations.slice(from)) migrate(db);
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
  async function write<T>(
    stores: StoreName[],
    run: (tx: ReturnType<typeof begin>) => Promise<T>,
  ): Promise<T> {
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
      await write(['books', 'content', 'files'], async (tx) => {
        await tx.objectStore('files').delete(filesOf(book.id));
        await tx.objectStore('books').put(book);
        await tx.objectStore('content').put({ ...content, bookId: book.id });
        for (const [file, blob] of Object.entries(files)) {
          signal?.throwIfAborted();
          if (blob)
            await tx.objectStore('files').put({ bookId: book.id, name: file as FileName, blob });
        }
        signal?.throwIfAborted();
      });
    },

    async listBooks(): Promise<Array<{ book: Book; progress: Progress | undefined }>> {
      const tx = (await open()).transaction(['books', 'progress']);
      const [books, progress] = await Promise.all([
        tx.objectStore('books').getAll(),
        tx.objectStore('progress').getAll(),
      ]);
      const byBook = new Map(progress.map((p) => [p.bookId, p]));
      return books.map((book) => ({ book, progress: byBook.get(book.id) }));
    },

    /** 沒有內容代表這本書尚未下載到這台裝置 */
    async getContent(bookId: string): Promise<BookContent | undefined> {
      return (await open()).get('content', bookId);
    },

    async getFile(bookId: string, file: FileName): Promise<Blob | undefined> {
      return (await (await open()).get('files', [bookId, file]))?.blob;
    },

    async getProgress(bookId: string): Promise<Progress | undefined> {
      return (await open()).get('progress', bookId);
    },

    /** 書已刪除時不寫入，避免留下孤兒進度。回傳是否已保存。 */
    saveProgress(progress: Progress): Promise<boolean> {
      return write(['books', 'progress'], async (tx) => {
        if (!(await tx.objectStore('books').getKey(progress.bookId))) return false;
        await tx.objectStore('progress').put(progress);
        return true;
      });
    },

    async deleteBook(bookId: string) {
      await write(['books', 'progress', 'content', 'files'], async (tx) => {
        await tx.objectStore('books').delete(bookId);
        await tx.objectStore('progress').delete(bookId);
        await tx.objectStore('content').delete(bookId);
        await tx.objectStore('files').delete(filesOf(bookId));
      });
    },
  };
}

function begin(db: IDBPDatabase<Schema>, stores: StoreName[]) {
  return db.transaction(stores, 'readwrite');
}

/** 一本書的所有檔案；陣列鍵排在任何字串鍵之後 */
function filesOf(bookId: string) {
  return IDBKeyRange.bound([bookId], [bookId, []]);
}
