import './styles/tokens.css';
import './styles/base.css';
import { api } from './api';
import { importPanel } from './import-panel';
import { parsers } from './parsers';
import { createStorage } from './storage';
import { button, emptyState, h } from './ui';
import './library.css';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('找不到 #app');

const storage = createStorage();
const main = h('div', { className: 'library__main' });
const panel = importPanel({ storage, parsers, onImported: showBooks });
app.className = 'library';
app.append(h('div', { className: 'library__side' }, h('h1', {}, '書庫'), panel.el), main);
showBooks();

// 暫時只列書名，供確認匯入結果；書架由 TASK-026 取代。
async function showBooks() {
  try {
    const books = (await storage.listBooks())
      .map(({ book }) => book)
      .sort((a, b) => b.addedAt - a.addedAt);
    main.replaceChildren(
      books.length
        ? h('ul', { attrs: { role: 'list' } }, ...books.map((b) => h('li', {}, b.title)))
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

// 尚未解鎖時會顯示解鎖對話框；離線或失敗不影響本機內容。同步完成後由 TASK-018 的首次同步取代。
api('/api/usage').catch(() => {});
