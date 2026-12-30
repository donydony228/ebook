import type { Change, ChangeKind, createStorage } from './storage';
import type { createSync, SyncState } from './sync';
import './sync-status.css';
import { button, h, type IconName, icon, openSheet } from './ui';

type Status = 'synced' | 'waiting' | 'running' | 'offline' | 'locked' | 'failed';

const LOOK: Record<Status, { icon: IconName; label: string; action: string }> = {
  synced: { icon: 'synced', label: '已同步', action: '立即同步' },
  waiting: { icon: 'sync', label: '等待同步', action: '立即同步' },
  running: { icon: 'sync', label: '同步中', action: '立即同步' },
  offline: { icon: 'offline', label: '離線', action: '再試一次' },
  locked: { icon: 'lock', label: '需要解鎖', action: '解鎖' },
  failed: { icon: 'warning', label: '同步失敗', action: '再試一次' },
};
const KIND: Record<ChangeKind, string> = {
  delete: '刪除',
  book: '上傳',
  edit: '修改書籍資料',
  progress: '閱讀進度',
  cover: '下載封面',
};

function reason({ error }: Change): string {
  if (!error) return '暫時無法完成，稍後會自動重試。';
  if (error === 'storage_full') return '雲端空間已滿。刪除一些書後再試一次。';
  if (error === 'too_large') return '檔案太大，無法上傳到雲端。';
  return '雲端無法處理。請重新載入後再試一次。';
}

/** 書庫的同步狀態；點開可查看原因與重試。閱讀時不顯示，也不主動跳出提示 */
export function syncStatus(options: {
  storage: Pick<ReturnType<typeof createStorage>, 'listChanges' | 'listBooks'>;
  sync: Pick<ReturnType<typeof createSync>, 'run' | 'retry'>;
  unlock: () => Promise<boolean>;
}) {
  const { storage, sync } = options;
  let state: SyncState = 'running';
  let queue: Change[] = [];
  let status: Status = 'running';

  const el = button({ label: '', onClick: open });
  el.classList.add('sync');

  function current(): Status {
    if (!navigator.onLine) return 'offline';
    if (state !== 'idle') return state;
    if (queue.some((c) => c.attempts)) return 'failed';
    return queue.length ? 'waiting' : 'synced';
  }

  function render() {
    status = current();
    const look = LOOK[status];
    el.className = `btn sync sync--${status}`;
    el.replaceChildren(icon(look.icon), look.label);
    el.ariaLabel = `同步狀態：${look.label}`;
    detail?.();
  }

  async function refresh() {
    try {
      queue = await storage.listChanges();
    } catch {
      if (state === 'idle') state = 'failed'; // 讀不到佇列，不能說已同步
    }
    render();
  }

  function summary(): string {
    const left = queue.length ? `還有 ${queue.length} 項尚未同步` : '';
    switch (status) {
      case 'synced':
        return '所有變更都已同步到雲端。';
      case 'waiting':
        return `${left}。`;
      case 'running':
        return left ? `正在同步，${left}。` : '正在同步。';
      case 'offline':
        return `目前無法連線。已下載的書仍可閱讀${left && `；${left}`}，連線後會自動繼續。`;
      case 'locked':
        return `需要輸入金鑰才能同步${left && `；${left}`}。`;
      case 'failed':
        return left ? `${left}。` : '雲端暫時沒有回應，稍後會自動重試。';
    }
  }

  /** 面板開啟時，跟著狀態更新內容 */
  let detail: (() => Promise<void>) | undefined;
  function open() {
    const text = h('p', { role: 'status' });
    const list = h('ul', { className: 'sync-list', attrs: { role: 'list' } });
    const action = button({
      label: '',
      variant: 'primary',
      onClick: async () => {
        if (status !== 'locked') await sync.retry();
        else if (await options.unlock()) await sync.run();
      },
    });
    detail = async () => {
      const message = summary();
      if (text.textContent !== message) text.textContent = message; // 相同時不重複朗讀
      action.textContent = LOOK[status].action;
      const failed = queue.filter((c) => c.attempts);
      const books = failed.length ? await storage.listBooks().catch(() => []) : [];
      const titles = new Map(books.map(({ book }) => [book.id, book.title]));
      list.replaceChildren(
        ...failed.map((change) =>
          h(
            'li',
            {},
            h('b', {}, titles.get(change.bookId) ?? '已刪除的書'),
            h('span', { className: 'text-sub' }, `${KIND[change.kind]}：${reason(change)}`),
          ),
        ),
      );
    };
    detail();
    openSheet({
      title: '同步狀態',
      content: [text, list, action],
      onClose: () => {
        detail = undefined;
      },
    });
    refresh();
  }

  addEventListener('offline', render);
  render();
  return {
    el,
    setState(next: SyncState) {
      state = next;
      refresh();
    },
  };
}
