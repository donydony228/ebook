import './styles/tokens.css';
import './styles/base.css';
import { ApiFailure, unlock } from './api';
import { startAppearance } from './appearance';
import { importPanel } from './import-panel';
import { parsers } from './parsers';
import { latestWriter, remoteProgress } from './progress';
import { reader } from './reader';
import { createStorage, StorageError } from './storage';
import { createSync } from './sync';
import {
  bookUploader,
  coverFetcher,
  deleteSender,
  downloadBook,
  editSender,
  progressSender,
} from './transfer';
import { button, emptyState, h, progressBar, toast } from './ui';
import './library.css';
import type { Book, Progress } from '../shared/book';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('找不到 #app');

startAppearance();

const storage = createStorage();
const main = h('div', { className: 'library__main' });
const sync = createSync({
  storage,
  senders: {
    delete: deleteSender,
    book: bookUploader(storage),
    edit: editSender(storage),
    progress: progressSender(storage),
    cover: coverFetcher(storage),
  },
  onApplied: () => {
    showBooks();
    closeDeleted?.();
  },
  onProgress: (progress) => receive?.(progress),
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
const panel = importPanel({
  storage,
  parsers,
  onImported: () => {
    showBooks();
    syncNow();
  },
});
/** 正在下載的書與它的進度列 */
const downloads = new Map<string, ReturnType<typeof progressBar>>();
const library = h(
  'div',
  { className: 'library' },
  h('div', { className: 'library__side' }, h('h1', {}, '書庫'), panel.el),
  main,
);
app.append(library);
showBooks();

// 暫時只列書名，供確認匯入結果；書架由 TASK-026 取代。
async function showBooks() {
  try {
    const books = (await storage.listBooks()).sort((a, b) => b.book.addedAt - a.book.addedAt);
    main.replaceChildren(
      books.length
        ? h(
            'ul',
            { attrs: { role: 'list' } },
            ...books.map(({ book, downloaded }) =>
              h(
                'li',
                {},
                downloads.get(book.id)?.el ??
                  button({
                    label: downloaded ? book.title : `${book.title}（尚未下載）`,
                    onClick: () => (downloaded ? openBook(book) : download(book)),
                  }),
              ),
            ),
          )
        : emptyState({
            icon: 'book',
            title: '還沒有書',
            body: '在電腦匯入的書會出現在這裡。',
            action: button({ label: '選擇檔案', variant: 'primary', onClick: panel.choose }),
          }),
    );
  } catch {
    main.replaceChildren(
      emptyState({
        icon: 'warning',
        title: '無法載入書庫',
        body: '請重新載入後再試一次。',
        action: button({ label: '重新載入', onClick: () => location.reload() }),
      }),
    );
  }
}

/** 下載完成後直接開啟；期間已開始看別本書時不打斷 */
async function download(book: Book) {
  if (downloads.has(book.id)) return;
  const bar = progressBar(`正在下載 ${book.title}`, 0);
  downloads.set(book.id, bar);
  showBooks();
  try {
    await downloadBook(storage, book.id, { onProgress: bar.setValue });
    downloads.delete(book.id);
    if (!library.hidden) await openBook(book);
  } catch (error) {
    downloads.delete(book.id);
    const code = error instanceof ApiFailure || error instanceof StorageError ? error.code : '';
    if (code === 'deleted') await storage.dropBook(book.id).catch(() => {});
    const messages: Partial<Record<typeof code, string>> = {
      deleted: '這本書已從雲端刪除。',
      full: '這台裝置的儲存空間不足。請清出空間後再試一次。',
      offline: '目前無法連線。連線後再點一次，會從中斷處繼續下載。',
      unauthorized: '需要解鎖才能下載。',
    };
    const retry = async () => {
      if (code !== 'unauthorized' || (await unlock())) download(book);
    };
    toast(
      messages[code] ?? '下載沒有完成。再試一次會從中斷處繼續。',
      code === 'deleted'
        ? undefined
        : { label: code === 'unauthorized' ? '解鎖' : '再試一次', onClick: retry },
    );
  } finally {
    showBooks();
  }
}

async function openBook(book: Book) {
  const [content, progress] = await Promise.all([
    storage.getContent(book.id),
    storage.getProgress(book.id),
  ]).catch(() => []);
  if (!content) return toast('無法開啟這本書。請重新載入後再試一次。');
  const opener = document.activeElement;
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
      if (opener instanceof HTMLElement) opener.focus();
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
