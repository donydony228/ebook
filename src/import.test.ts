import 'fake-indexeddb/auto';
import { IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MAX_FILE_BYTES } from '../shared/api';
import type { BookContent } from '../shared/book';
import { detectFormat, ImportError, importBook, type ParsedBook, type Parser } from './import';
import { createStorage } from './storage';

const content: BookContent = {
  chapters: [{ title: '一', blocks: [{ type: 'paragraph', spans: [{ text: '內文' }] }] }],
  toc: [],
};
const parsed = (extra: Partial<ParsedBook> = {}): ParsedBook => ({
  title: '紅樓夢',
  author: '曹雪芹',
  reflowable: true,
  content,
  cover: new Blob(['封面']),
  images: new Map([['1', new Blob(['圖'])]]),
  ...extra,
});
const file = (data: BlobPart, name = 'a.txt') => new File([data], name);

let n = 0;
let storage: ReturnType<typeof createStorage>;
beforeEach(async () => {
  storage = createStorage(`import-${n++}`);
  await storage.listBooks(); // 先建立資料庫，才檢查得到殘留資料
});
afterEach(() => vi.restoreAllMocks());

const run = (
  parser: Parser,
  options: { file?: File; signal?: AbortSignal; onProgress?: (f: number) => void } = {},
) =>
  importBook(options.file ?? file('內容'), {
    storage,
    parsers: { txt: async () => parser, pdf: async () => parser },
    ...options,
  });

/** 失敗原因正確，且書庫沒有留下任何資料 */
async function expectFailure(result: Promise<unknown>, code: ImportError['code']) {
  const error = await result.then(
    () => undefined,
    (e) => e,
  );
  expect(error).toBeInstanceOf(ImportError);
  expect(error.code).toBe(code);
  expect(error.message).toMatch(/[\u4e00-\u9fff].*。$/);
  await expectNothingSaved();
}
async function expectNothingSaved() {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(`import-${n - 1}`);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  expect(db.objectStoreNames).toHaveLength(6);
  for (const store of db.objectStoreNames) {
    const count = await new Promise((resolve) => {
      const request = db.transaction(store).objectStore(store).count();
      request.onsuccess = () => resolve(request.result);
    });
    expect([store, count]).toEqual([store, 0]);
  }
  db.close();
}

test('成功時一次存入書籍、內容、原檔、封面與圖片，進度只增不減', async () => {
  const seen: number[] = [];
  const book = await run(
    async (_file, step) => {
      for (const f of [0.2, 0.1, 0.6, 3]) await step(f);
      return parsed({ title: '  紅樓夢\n上冊 ' });
    },
    { onProgress: (f) => seen.push(f) },
  );
  expect(seen).toEqual([0.2, 0.6, 1]);
  expect(book).toMatchObject({ format: 'txt', title: '紅樓夢 上冊', author: '曹雪芹' });
  expect(await storage.listBooks()).toEqual([{ book, progress: undefined, downloaded: true }]);
  expect(await storage.getContent(book.id)).toMatchObject(content);
  for (const [name, text] of [
    ['original', '內容'],
    ['cover', '封面'],
    ['image:1', '圖'],
  ] as const)
    expect(await (await storage.getFile(book.id, name))?.text()).toBe(text);
});

test('沒有書名時使用檔名', async () => {
  const parser: Parser = async () => parsed({ title: ' ', author: undefined });
  const title = async (name: string) => (await run(parser, { file: file('x', name) })).title;
  expect(await title('三國.演義.txt')).toBe('三國.演義');
  // macOS 的檔名是拆開的組合字元
  expect(await title('Cafe\u0301.txt')).toBe('Café');
  expect(await title('.txt')).toBe('未命名');
});

test('依內容判斷格式，不受副檔名影響', async () => {
  const zip = (body: string) => `PK\x03\x04${'\0'.repeat(26)}${body}`;
  const bytes = (...b: number[]) => new Uint8Array(b);
  for (const [data, name, expected] of [
    ['%PDF-1.7', '書.txt', 'pdf'],
    [`${'x'.repeat(500)}%PDF-1.7`, '書', 'pdf'],
    [zip('mimetypeapplication/epub+zip'), '書.zip', 'epub'],
    [zip(`${'x'.repeat(9000)}META-INF/container.xml`), '書.epub', 'epub'],
    [zip('word/document.xml'), '書.epub', null],
    ['第一章', '書.TXT', 'txt'],
    ['# 第一章', '書.md', 'md'],
    ['# 第一章', '書.markdown', 'md'],
    ['<html>', '書.html', null],
    ['文字', '沒有副檔名', null],
    ['文字', 'x.constructor', null],
    [bytes(0xff, 0xfe, 0x2c, 0x7b, 0x0a, 0x00), 'utf16.txt', 'txt'],
    [bytes(0x2c, 0x7b, 0x0a, 0x00, 0x41, 0x00), 'utf16-無BOM.txt', 'txt'],
    // 全形空格的空位元組在另一側
    [bytes(0x00, 0x30, 0x2c, 0x7b, 0x0a, 0x00), 'utf16-全形空格.txt', 'txt'],
    [bytes(0x89, 0x50, 0x00, 0x00, 0x0d), '圖片.txt', null],
  ] as const)
    expect([name, await detectFormat(file(data as BlobPart, name))]).toEqual([name, expected]);
});

test('每種失敗都有對應的中文原因，且不留下資料', async () => {
  const ok: Parser = async () => parsed();
  await expectFailure(run(ok, { file: file('x', 'a.docx') }), 'unsupported');
  await expectFailure(run(ok, { file: file('', 'a.pdf') }), 'empty');

  const large = file('%PDF-');
  Object.defineProperty(large, 'size', { value: MAX_FILE_BYTES + 1 });
  await expectFailure(run(ok, { file: large }), 'too_large');

  const missing = file('x');
  vi.spyOn(missing, 'slice').mockImplementation(() => {
    throw new DOMException('', 'NotFoundError');
  });
  await expectFailure(run(ok, { file: missing }), 'unreadable');

  const fail = (error: unknown) =>
    run(async () => {
      throw error;
    });
  await expectFailure(fail(new ImportError('encrypted')), 'encrypted');
  await expectFailure(fail(new TypeError('x is undefined')), 'corrupt');

  await expectFailure(
    run(async () => parsed({ content: { chapters: [], toc: [] } })),
    'empty',
  );
  const many = new Map(Array.from({ length: 1998 }, (_, i) => [`${i}`, new Blob()]));
  await expectFailure(
    run(async () => parsed({ images: many })),
    'too_many_images',
  );
  const huge = new Blob(['x']);
  Object.defineProperty(huge, 'size', { value: MAX_FILE_BYTES + 1 });
  await expectFailure(
    run(async () => parsed({ cover: huge })),
    'too_large',
  );

  const load = async () => {
    throw new TypeError('Failed to fetch dynamically imported module');
  };
  await expectFailure(importBook(file('x'), { storage, parsers: { txt: load } }), 'unavailable');
  await expectFailure(importBook(file('x'), { storage, parsers: {} }), 'unsupported');
});

test('掃描型 PDF 沒有文字內容仍可匯入', async () => {
  const book = await run(
    async () => parsed({ reflowable: false, pageCount: 12, content: { chapters: [], toc: [] } }),
    { file: file('%PDF-1.7', '掃描.pdf') },
  );
  expect(book).toMatchObject({ format: 'pdf', reflowable: false, pageCount: 12 });
});

test('空間不足時說明原因，並復原已寫入的部分', async () => {
  const put = IDBObjectStore.prototype.put;
  let calls = 0;
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    if (++calls === 4) throw new DOMException('', 'QuotaExceededError');
    return put.apply(this, args);
  });
  await expectFailure(
    run(async () => parsed()),
    'no_space',
  );
  expect(calls).toBe(4);
});

test('任何時點取消都拋出取消原因，且不留下資料', async () => {
  const cancelled = async (start: (c: AbortController) => Promise<unknown>) => {
    const controller = new AbortController();
    await expect(start(controller)).rejects.toMatchObject({ name: 'AbortError' });
    await expectNothingSaved();
  };
  const parser = vi.fn<Parser>(async () => parsed());

  // 開始前
  await cancelled((c) => {
    c.abort();
    return run(parser, { signal: c.signal });
  });
  // 判斷格式時
  await cancelled((c) => {
    const result = run(parser, { signal: c.signal });
    c.abort();
    return result;
  });
  expect(parser).not.toHaveBeenCalled();
  // 解析中；取消後解析器不會再往下執行
  const after = vi.fn();
  await cancelled((c) =>
    run(
      async (_file, step) => {
        c.abort();
        await step(0.5);
        after();
        return parsed();
      },
      { signal: c.signal },
    ),
  );
  expect(after).not.toHaveBeenCalled();
  // 解析器因取消而拋出其他錯誤時，不會誤報為檔案損壞
  await cancelled((c) =>
    run(
      async () => {
        c.abort();
        throw new Error('worker terminated');
      },
      { signal: c.signal },
    ),
  );
  // 解析剛完成
  await cancelled((c) =>
    run(
      async () => {
        c.abort();
        return parsed();
      },
      { signal: c.signal },
    ),
  );
  // 寫入途中的每一步
  const put = IDBObjectStore.prototype.put;
  for (let at = 1; at <= 5; at++)
    await cancelled((c) => {
      let calls = 0;
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
        this: IDBObjectStore,
        ...args
      ) {
        if (++calls === at) c.abort();
        return put.apply(this, args);
      });
      return run(parser, { signal: c.signal });
    });
});

test('一次失敗不影響下一次匯入', async () => {
  await expectFailure(
    run(() => Promise.reject(new Error())),
    'corrupt',
  );
  await run(async () => parsed());
  expect(await storage.listBooks()).toHaveLength(1);
});
