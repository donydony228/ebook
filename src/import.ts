import { MAX_FILE_BYTES, MAX_FILES_PER_BOOK } from '../shared/api';
import type { Book, BookContent, BookFormat } from '../shared/book';
import { type createStorage, type FileName, StorageError } from './storage';

const MESSAGES = {
  unsupported: '不支援這種檔案。可匯入 PDF、EPUB、TXT 與 Markdown。',
  unreadable: '無法讀取檔案。請確認檔案仍在原位置，且不是資料夾。',
  empty: '檔案裡沒有可閱讀的內容。',
  corrupt: '無法解析這個檔案，內容可能已損壞。',
  encrypted: '檔案有密碼或 DRM 保護，無法匯入。',
  too_large: `檔案太大。每個檔案上限為 ${MAX_FILE_BYTES / 1e6} MB。`,
  too_expanded: '檔案解壓縮後太大，無法匯入。',
  too_many_images: '書裡的圖片太多，無法匯入。',
  no_space: '這台裝置的儲存空間不足。請清出空間後再試一次。',
  outdated: 'app 已更新。請重新載入頁面後再試一次。',
  unavailable: '無法載入匯入功能。請檢查網路後再試一次。',
  failed: '無法儲存這本書。請再試一次。',
} as const;

/** message 是可直接顯示的中文原因 */
export class ImportError extends Error {
  constructor(
    readonly code: keyof typeof MESSAGES,
    cause?: unknown,
  ) {
    super(MESSAGES[code], { cause });
    this.name = 'ImportError';
  }
}

export interface ParsedBook {
  /** 空白時改用檔名 */
  title?: string;
  author?: string;
  reflowable: boolean;
  pageCount?: number;
  content: BookContent;
  cover?: Blob;
  /** 鍵為內容區塊的 imageId */
  images?: Map<string, Blob>;
}

/**
 * 解析過程須頻繁呼叫並等待（每處理一頁、一章或數百行一次），fraction 為 0 到 1 的進度。
 * 它會讓出執行權避免畫面凍結；使用者取消時拋錯，解析器不可攔截。
 */
export type Step = (fraction: number) => Promise<void>;

/** 已知原因拋出 ImportError；其他錯誤一律視為檔案損壞 */
export type Parser = (file: Blob, step: Step) => Promise<ParsedBook>;

/** 用到才載入，避免 PDF.js 這類大型套件拖慢開啟速度 */
export type Parsers = Partial<Record<BookFormat, () => Promise<Parser>>>;

/** 用 MessageChannel 而非 setTimeout：分頁在背景時，計時器會被限制成每秒一次 */
function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

const EPUB_MARKS = ['mimetypeapplication/epub+zip', 'META-INF/container.xml'];

/**
 * 辨識 UTF-16；沒有 BOM 時以換行的位元組順序判斷。
 * 不能只看空位元組落在哪一側，因為全形空格（U+3000）正好相反。
 */
export function utf16Encoding(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  let little = 0;
  let big = 0;
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const [a, b] = [bytes[i], bytes[i + 1]];
    if (a === 0 && b === 0) return null; // 文字檔不會有空字元
    // 換行遠比其他英文符號可靠
    if (b === 0) little += a === 0x0a ? 1000 : 1;
    if (a === 0) big += b === 0x0a ? 1000 : 1;
  }
  if (little === big) return null;
  return little > big ? 'utf-16le' : 'utf-16be';
}

/** 依內容判斷；純文字沒有特徵，才參考副檔名 */
export async function detectFormat(file: File): Promise<BookFormat | null> {
  const read = async (start: number, end?: number) =>
    new Uint8Array(await file.slice(start, end).arrayBuffer());
  const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);

  const bytes = await read(0, 4096);
  const head = text(bytes);
  // PDF 閱讀器允許標記前有少量雜訊
  if (head.slice(0, 1024).includes('%PDF-')) return 'pdf';
  if (head.startsWith('PK\x03\x04')) {
    // 檔名清單在 ZIP 結尾；部分 EPUB 沒有把 mimetype 放在最前面
    const tail = text(await read(Math.max(0, file.size - 1_000_000)));
    return EPUB_MARKS.some((mark) => head.includes(mark) || tail.includes(mark)) ? 'epub' : null;
  }

  const extension = file.name.toLowerCase().match(/\.([^.]+)$/)?.[1] ?? '';
  const format = { txt: 'txt', text: 'txt', md: 'md', markdown: 'md' } as const;
  if (!Object.hasOwn(format, extension)) return null;
  // 有空位元組卻不是 UTF-16，代表不是文字檔
  if (bytes.includes(0) && !utf16Encoding(bytes)) return null;
  return format[extension as keyof typeof format];
}

const clean = (text = '') => text.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 500);

/**
 * 匯入一個檔案：全部成功才一次寫入。
 * 失敗時拋出 ImportError；取消時拋出 signal 的原因。兩者都不留下資料。
 */
export async function importBook(
  file: File,
  options: {
    storage: Pick<ReturnType<typeof createStorage>, 'saveBook'>;
    parsers: Parsers;
    signal?: AbortSignal;
    /** 0 到 1，只增不減 */
    onProgress?: (fraction: number) => void;
  },
): Promise<Book> {
  const { storage, parsers, signal, onProgress } = options;
  signal?.throwIfAborted();
  if (file.size > MAX_FILE_BYTES) throw new ImportError('too_large');

  const format = await detectFormat(file).catch((error) => {
    throw new ImportError('unreadable', error);
  });
  // 空資料夾的大小也可能是 0，所以先確認讀得到
  if (file.size === 0) throw new ImportError('empty');
  const load = format && parsers[format];
  if (!load) throw new ImportError('unsupported');
  const parse = await load().catch((error) => {
    throw new ImportError('unavailable', error);
  });

  let reported = 0;
  let resumed = performance.now();
  const step: Step = async (fraction) => {
    signal?.throwIfAborted();
    if (fraction > reported) {
      reported = Math.min(1, fraction);
      onProgress?.(reported);
    }
    if (performance.now() - resumed < 12) return;
    await yieldToBrowser();
    resumed = performance.now();
    signal?.throwIfAborted();
  };

  let parsed: ParsedBook;
  try {
    await step(0);
    parsed = await parse(file, step);
  } catch (error) {
    signal?.throwIfAborted();
    throw error instanceof ImportError ? error : new ImportError('corrupt', error);
  }
  signal?.throwIfAborted();

  const { content, cover, images = new Map<string, Blob>(), reflowable, pageCount } = parsed;
  if (reflowable && !content.chapters.some((c) => c.blocks.length > 0))
    throw new ImportError('empty');
  // 超過雲端契約的書存得進裝置，卻永遠無法同步，所以在這裡就擋下
  if (images.size + 3 > MAX_FILES_PER_BOOK) throw new ImportError('too_many_images');
  const parts = [new Blob([JSON.stringify(content)]), cover, ...images.values()];
  if (parts.some((part) => part && part.size > MAX_FILE_BYTES)) throw new ImportError('too_large');

  const now = Date.now();
  const book: Book = {
    id: crypto.randomUUID(),
    format,
    title: clean(parsed.title) || clean(file.name.replace(/\.[^.]+$/, '')) || '未命名',
    author: clean(parsed.author),
    reflowable,
    ...(pageCount !== undefined && { pageCount }),
    addedAt: now,
    updatedAt: now,
  };
  const files: Partial<Record<FileName, Blob>> = { original: file, ...(cover && { cover }) };
  for (const [id, blob] of images) files[`image:${id}`] = blob;
  try {
    await storage.saveBook(book, content, files, signal);
  } catch (error) {
    signal?.throwIfAborted();
    const code = error instanceof StorageError ? error.code : undefined;
    throw new ImportError(code === 'full' ? 'no_space' : (code ?? 'failed'), error);
  }
  return book;
}
