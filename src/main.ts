import './styles/tokens.css';
import './styles/base.css';
import { ApiFailure, unlock } from './api';
import { startAppearance } from './appearance';
import { editDialog } from './book-edit';
import { importPanel } from './import-panel';
import { parsers } from './parsers';
import { latestWriter, remoteProgress } from './progress';
import { reader } from './reader';
import { shelf } from './shelf';
import { shelfFilter } from './shelf-filter';
import { createStorage, StorageError } from './storage';
import { createSync } from './sync';
import { syncStatus } from './sync-status';
import {
  bookUploader,
  coverFetcher,
  deleteSender,
  downloadBook,
  editSender,
  progressSender,
} from './transfer';
import { button, confirmDialog, emptyState, h, openSheet, toast } from './ui';
import './library.css';
import type { Book, Progress } from '../shared/book';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('找不到 #app');

startAppearance();

const storage = createStorage();
const sync = createSync({
  storage,
  senders: {
    delete: deleteSender,
    book: bookUploader(storage),
    edit: editSender(storage),
    progress: progressSender(storage),
    cover: coverFetcher(storage),
  },
  onState: (state) => status.setState(state),
  onApplied: () => {
    showBooks();
    closeDeleted?.();
  },
  onProgress: (progress) => receive?.(progress),
  onCover: (bookId) => books.refreshCover(bookId),
});
/** 正在閱讀時，處理雲端送來的進度 */
let receive: ((progress: Progress) => void) | undefined;
/** 正在閱讀的書已在其他裝置刪除時，回到書庫 */
let closeDeleted: (() => Promise<void>) | undefined;
/** 翻頁時不必每次都送出，每 30 秒合併成一次；離開 app 或關閉書時會立即送出 */
let soon: ReturnType<typeof setTimeout> | undefined;
function syncSoon() {
  soon ??= setTimeout(syncNow, 30_000);
}
function syncNow() {
  clearTimeout(soon);
  soon = undefined;
  sync.run();
}
const status = syncStatus({ storage, sync, unlock });
const panel = importPanel({
  storage,
  parsers,
  onImported: () => {
    showBooks();
    syncNow();
  },
});
const touch = matchMedia('(max-width: 767px) and (pointer: coarse)');
const filters = shelfFilter(() => books.refilter());
const books = shelf({
  storage,
  filter: filters.filter,
  onClear: filters.clear,
  onOpen: ({ book, downloaded }) => (downloaded ? openBook(book) : download(book)),
  onMore: ({ book }) => openMenu(book),
  empty: () =>
    emptyState({
      icon: 'book',
      title: '還沒有書',
      ...(touch.matches
        ? { body: '在電腦匯入書籍後，會自動出現在這裡。' }
        : {
            body: '把書檔拖到這裡，或從電腦選擇檔案。',
            action: button({ label: '選擇檔案', variant: 'primary', onClick: panel.choose }),
          }),
    }),
});
const library = h(
  'div',
  { className: 'library' },
  h(
    'div',
    { className: 'library__side' },
    h('h1', {}, '書庫'),
    filters.el,
    panel.el,
    status.el,
    filters.toggle,
  ),
  h('main', { className: 'library__main' }, books.el),
);
app.append(library);
showBooks();

/** 書架上每本書的「更多」 */
function openMenu(book: Book) {
  const item = (label: string, onClick: () => unknown, variant?: 'danger') =>
    button({
      label,
      ...(variant && { variant }),
      onClick: () => {
        close();
        onClick();
      },
    });
  const close = openSheet({
    title: book.title,
    content: [
      item('編輯書籍資訊', () => edit(book)),
      item('刪除書籍', () => remove(book), 'danger'),
    ],
  });
}

async function edit(book: Book) {
  const cover = await storage.getFile(book.id, 'cover').catch(() => undefined);
  editDialog({
    book,
    ...(cover && { cover }),
    async onSave(changes) {
      if (!(await storage.editBook(book.id, changes))) toast('這本書已刪除，沒有保存修改。');
      showBooks();
      syncNow();
    },
  });
}

async function remove(book: Book) {
  const confirmed = await confirmDialog({
    title: `刪除《${book.title}》？`,
    body: '會從雲端和所有裝置永久移除這本書與閱讀進度，無法復原。',
    confirmLabel: '永久刪除',
    danger: true,
  });
  if (!confirmed) return;
  try {
    await storage.deleteBook(book.id);
  } catch {
    return toast('無法刪除這本書。請重新載入後再試一次。');
  }
  showBooks();
  syncNow();
  toast(navigator.onLine ? '已刪除。' : '已從這台裝置刪除。連線後會從雲端和其他裝置移除。');
}

async function showBooks() {
  try {
    books.show(await storage.listBooks());
  } catch {
    books.fail();
  }
}

/** 正在下載的書 */
const downloading = new Set<string>();
/** 下載完成後直接開啟；期間已開始看別本書時不打斷 */
async function download(book: Book) {
  if (downloading.has(book.id)) return;
  downloading.add(book.id);
  books.setDownload(book.id, 0);
  try {
    await downloadBook(storage, book.id, {
      onProgress: (fraction) => books.setDownload(book.id, fraction),
    });
    if (!library.hidden) await openBook(book);
  } catch (error) {
    const code = error instanceof ApiFailure || error instanceof StorageError ? error.code : '';
    if (code === 'deleted') await storage.dropBook(book.id).catch(() => {});
    const messages: Partial<Record<typeof code, string>> = {
      deleted: '這本書已從雲端刪除。',
      full: '這台裝置的儲存空間不足。請清出空間後再試一次。',
      offline: '目前無法連線。連線後再點一次，會從中斷處繼續下載。',
      unauthorized: '需要解鎖才能下載。',
    };
    const retry = async () => {
      if (code === 'unauthorized') {
        if (!(await unlock())) return;
        syncNow(); // 同步也在等待解鎖
      }
      download(book);
    };
    toast(
      messages[code] ?? '下載沒有完成。再試一次會從中斷處繼續。',
      code === 'deleted'
        ? undefined
        : { label: code === 'unauthorized' ? '解鎖' : '再試一次', onClick: retry },
    );
  } finally {
    downloading.delete(book.id);
    books.setDownload(book.id, undefined);
    showBooks();
  }
}

async function openBook(book: Book) {
  const [content, progress] = await Promise.all([
    storage.getContent(book.id),
    storage.getProgress(book.id),
  ]).catch(() => []);
  if (!content) return toast('無法開啟這本書。請重新載入後再試一次。');
  let warned = false;
  // 每次翻頁都寫入：iPhone 關閉 app 時不保證有機會補存
  const save = latestWriter(storage.saveProgress, () => {
    if (!warned) toast('無法保存閱讀位置。請確認裝置還有儲存空間。');
    warned = true;
  });
  const remote = remoteProgress(progress?.readAt ?? 0);
  const view = reader({
    book,
    content,
    storage,
    ...(progress && { position: progress.position }),
    onMove: (position, fraction) => {
      remote.moved(position);
      save({ bookId: book.id, position, fraction, readAt: Date.now() });
      syncSoon();
    },
    onClose: () => history.back(),
  });
  // 不直接跳頁，由使用者決定；繼續翻頁就以這台裝置的位置為準
  receive = (progress) => {
    if (progress.bookId !== book.id || !remote.isNewer(progress)) return;
    toast(`其他裝置讀到較新的位置（${(progress.fraction * 100).toFixed(1)}%）。`, {
      label: '前往',
      onClick: () => {
        if (view.el.isConnected) view.goTo(progress.position); // 提示還在時可能已關閉這本書
      },
    });
  };
  closeDeleted = async () => {
    const books = await storage.listBooks().catch(() => undefined);
    if (!closeDeleted || !books || books.some((b) => b.book.id === book.id)) return;
    closeDeleted = undefined; // 只返回一次
    history.back();
    toast('這本書已在其他裝置刪除。');
  };
  const onResume = async () => {
    if (document.visibilityState !== 'visible') return;
    const known = await storage.getProgress(book.id).catch(() => undefined);
    if (known) remote.resumed(known.readAt);
  };
  document.addEventListener('visibilitychange', onResume);
  // 讓 iPhone 的返回手勢與瀏覽器的上一頁回到書庫，而不是離開 app
  history.pushState(null, '');
  addEventListener(
    'popstate',
    () => {
      view.destroy();
      receive = undefined;
      closeDeleted = undefined;
      document.removeEventListener('visibilitychange', onResume);
      syncNow();
      library.hidden = false;
      showBooks().then(() => books.focus(book.id));
    },
    { once: true },
  );
  library.hidden = true;
  app?.append(view.el);
  view.focus();
  syncNow(); // 取得其他裝置較新的位置
}

// 尚未解鎖時會顯示解鎖對話框；離線或失敗不影響本機內容。
sync.run();

if (import.meta.env.PROD) {
  // 等畫面與第一次同步都開始後，再下載離線要用的檔案
  addEventListener('load', () => {
    navigator.serviceWorker
      ?.register('/sw.js', { updateViaCache: 'none' })
      .catch((error) => console.warn('無法啟用離線開啟', error));
  });
}
// 請瀏覽器不要在空間不足時自動清除書籍；不同意也能使用
navigator.storage?.persist?.().catch(() => {});
