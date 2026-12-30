import './styles/tokens.css';
import './styles/base.css';
import { ApiFailure, unlock } from './api';
import { startAppearance } from './appearance';
import { importPanel } from './import-panel';
import { parsers } from './parsers';
import { latestWriter } from './progress';
import { reader } from './reader';
import { createStorage, StorageError } from './storage';
import { createSync } from './sync';
import { bookUploader, downloadBook } from './transfer';
import { button, emptyState, h, progressBar, toast } from './ui';
import './library.css';
import type { Book } from '../shared/book';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('找不到 #app');

startAppearance();

const storage = createStorage();
const main = h('div', { className: 'library__main' });
const sync = createSync({
  storage,
  senders: { book: bookUploader(storage) },
  onApplied: showBooks,
});
const panel = importPanel({
  storage,
  parsers,
  onImported: () => {
    showBooks();
    sync.run();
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
  const view = reader({
    book,
    content,
    storage,
    ...(progress && { position: progress.position }),
    onMove: (position, fraction) =>
      save({ bookId: book.id, position, fraction, readAt: Date.now() }),
    onClose: () => history.back(),
  });
  // 讓 iPhone 的返回手勢與瀏覽器的上一頁回到書庫，而不是離開 app
  history.pushState(null, '');
  addEventListener(
    'popstate',
    () => {
      view.destroy();
      library.hidden = false;
      if (opener instanceof HTMLElement) opener.focus();
    },
    { once: true },
  );
  library.hidden = true;
  app?.append(view.el);
  view.focus();
}

// 尚未解鎖時會顯示解鎖對話框；離線或失敗不影響本機內容。
sync.run();
