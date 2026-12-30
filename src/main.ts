import './styles/tokens.css';
import './styles/base.css';
import { api } from './api';
import { startAppearance } from './appearance';
import { importPanel } from './import-panel';
import { parsers } from './parsers';
import { latestWriter } from './progress';
import { reader } from './reader';
import { createStorage } from './storage';
import { button, emptyState, h, toast } from './ui';
import './library.css';
import type { Book } from '../shared/book';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('找不到 #app');

startAppearance();

const storage = createStorage();
const main = h('div', { className: 'library__main' });
const panel = importPanel({ storage, parsers, onImported: showBooks });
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
    const books = (await storage.listBooks())
      .map(({ book }) => book)
      .sort((a, b) => b.addedAt - a.addedAt);
    main.replaceChildren(
      books.length
        ? h(
            'ul',
            { attrs: { role: 'list' } },
            ...books.map((b) =>
              h('li', {}, button({ label: b.title, onClick: () => openBook(b) })),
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

async function openBook(book: Book) {
  // 由 TASK-035 的原頁模式取代
  if (!book.reflowable) return toast('這是掃描檔，只能看原頁。原頁閱讀功能尚未完成。');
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
    ...(progress?.position.kind === 'text' && { position: progress.position }),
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

// 尚未解鎖時會顯示解鎖對話框；離線或失敗不影響本機內容。同步完成後由 TASK-018 的首次同步取代。
api('/api/usage').catch(() => {});
