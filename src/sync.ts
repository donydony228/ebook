import type { ApiErrorCode, ChangesResponse } from '../shared/api';
import type { Progress } from '../shared/book';
import { ApiFailure, api } from './api';
import type { Accepted, Change, ChangeKind, createStorage } from './storage';

/** offline、locked：全部暫停，等待連線或解鎖。failed：伺服器暫時無法處理，稍後自動重試 */
export type SyncState = 'idle' | 'running' | 'offline' | 'locked' | 'failed';

/**
 * 送出一種變更：讀取最新的本機資料後呼叫 API，失敗時讓 ApiFailure 直接拋出。
 * 同一筆變更可能送出不只一次，所以必須可安全重送；signal 要傳給每個請求。
 * 雲端回應書籍資訊或進度時須回傳，讓本機採用。
 */
export type Sender = (
  bookId: string,
  signal: AbortSignal,
  change: Change,
) => Promise<Accepted | undefined>;

/** 重送也不會成功的錯誤；其餘都視為暫時的 */
const PERMANENT: ReadonlySet<string> = new Set<ApiErrorCode>([
  'invalid',
  'forbidden_origin',
  'not_found',
  'method_not_allowed',
  'length_required',
  'too_large',
  'storage_full',
]);

/** 書籍要先上傳，雲端才能接受它的修改與進度；封面不影響閱讀，最後才下載 */
const ORDER: Record<ChangeKind, number> = { delete: 0, book: 1, edit: 2, progress: 3, cover: 4 };
const TIMEOUT: Record<ChangeKind, number> = {
  delete: 60_000,
  book: 30 * 60_000, // 上傳大檔案
  edit: 5 * 60_000,
  progress: 30_000,
  cover: 5 * 60_000,
};
const MAX_DELAY = 60 * 60_000;

/** 5 秒起，每次加倍，最長一小時；加入隨機值，避免多台裝置同時重試 */
const backoff = (attempts: number) =>
  Math.min(MAX_DELAY, 5_000 * 2 ** Math.min(attempts, 20)) * (0.5 + Math.random() / 2);

/**
 * 本機優先的同步：先送出佇列裡的變更，再拉取雲端的變更。
 * 只在 app 開啟時執行，不依賴背景同步（iPhone 不支援）。
 */
export function createSync(options: {
  storage: ReturnType<typeof createStorage>;
  /** 還沒有對應功能的變更會留在佇列 */
  senders: Partial<Record<ChangeKind, Sender>>;
  onState?: (state: SyncState) => void;
  /** 已套用雲端變更，畫面需要更新 */
  onApplied?: () => void;
  /** 收到雲端的進度，包含這台裝置自己送出的 */
  onProgress?: (progress: Progress) => void;
  /** 已下載其他裝置更換的封面 */
  onCover?: (bookId: string) => void;
}) {
  const { storage, senders } = options;
  let running: Promise<void> | undefined;
  let again = false;
  let stopped = false;
  /** 連續無法連線的次數 */
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function send(change: Change, sender: Sender) {
    let accepted: Accepted | undefined;
    try {
      accepted = await sender(change.bookId, AbortSignal.timeout(TIMEOUT[change.kind]), change);
    } catch (error) {
      const code = error instanceof ApiFailure ? error.code : 'internal';
      if (code === 'offline' || code === 'unauthorized') throw error;
      if (code === 'deleted') {
        await storage.dropBook(change.bookId);
        options.onApplied?.();
      } else {
        const permanent = PERMANENT.has(code) ? code : undefined;
        await storage.failChange(change, Date.now() + backoff(change.attempts), permanent);
      }
      return;
    }
    await storage.finishChange(change, accepted);
    if (accepted?.book) options.onApplied?.(); // 可能是其他裝置較新的修改
    if (accepted?.cover) options.onCover?.(change.bookId);
    if (accepted?.progress) options.onProgress?.(accepted.progress);
  }

  async function push(only?: ChangeKind) {
    /** 這一輪不再處理的書 */
    const waiting = new Set<string>();
    for (;;) {
      const changes = (await storage.listChanges())
        .filter((change) => !only || change.kind === only)
        .sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.queuedAt - b.queuedAt);
      // 每送完一筆就重新讀取，才會包含剛加入的變更
      const next = changes.find((change) => {
        if (waiting.has(change.bookId)) return false;
        if (senders[change.kind] && !change.error && change.retryAt <= Date.now()) return true;
        waiting.add(change.bookId);
        return false;
      });
      const sender = next && senders[next.kind];
      if (stopped || !next || !sender) return;
      // 送出期間持續有新變更（例如正在翻頁）時，留到下一輪，才不會停不下來
      await send(next, sender);
      options.onState?.('running'); // 剩餘數量變了
      if (next.kind === 'progress') waiting.add(next.bookId);
    }
  }

  async function pull() {
    for (let more = true; more && !stopped; ) {
      const since = await storage.getCursor();
      const response = await api(`/api/changes?since=${since}`, {
        signal: AbortSignal.timeout(30_000),
      });
      const page = (await response.json()) as ChangesResponse;
      await storage.applyChanges(page);
      if (page.books.length || page.progress.length || page.deleted.length) options.onApplied?.();
      for (const item of page.progress) options.onProgress?.(item);
      more = page.more && page.cursor > since; // 沒有前進時停止，避免無限迴圈
    }
  }

  async function round() {
    clearTimeout(timer);
    options.onState?.('running');
    let state: SyncState = 'idle';
    let delay = Number.POSITIVE_INFINITY;
    try {
      await push();
      await pull();
      await push('cover'); // 剛得知的封面
      failures = 0;
    } catch (error) {
      const code = error instanceof ApiFailure ? error.code : 'internal';
      if (code === 'unauthorized') state = 'locked';
      else {
        state = code === 'offline' ? 'offline' : 'failed';
        delay = backoff(failures++);
      }
    }
    if (stopped) return;
    if (state === 'idle') {
      const now = Date.now();
      for (const { kind, error, retryAt } of await storage.listChanges().catch(() => []))
        if (senders[kind] && !error && retryAt > now) delay = Math.min(delay, retryAt - now);
    }
    if (delay < Number.POSITIVE_INFINITY) timer = setTimeout(run, delay);
    options.onState?.(state);
  }

  /** 立即同步。執行中再次呼叫時，結束後會再跑一輪 */
  function run(): Promise<void> {
    again = true;
    running ??= (async () => {
      while (again && !stopped) {
        again = false;
        // 開著多個分頁時輪流執行，不重複上傳
        await navigator.locks.request('sync', round);
      }
    })().finally(() => {
      running = undefined;
    });
    return running;
  }

  /** 回到 app 時取得變更；離開時趁還沒被系統暫停，送出最後的進度 */
  const onVisibility = () => void run();
  addEventListener('online', run);
  document.addEventListener('visibilitychange', onVisibility);

  return {
    run,
    /** 使用者按下重試：包含已停止的變更 */
    async retry() {
      await storage.retryChanges();
      await run();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      removeEventListener('online', run);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
