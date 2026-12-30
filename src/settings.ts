import type { ChangesResponse, UsageResponse } from '../shared/api';
import { api } from './api';
import './settings.css';
import type { createStorage } from './storage';
import { button, h, icon, openSheet, progressBar } from './ui';

const KEY = 'cloud-usage';
/** 用量達到這個比例時提醒 */
const WARN = 0.8;
/** 背景更新的最短間隔 */
const FRESH = 10 * 60_000;

/** 上次取得的雲端用量；離線時顯示 */
interface Snapshot extends UsageResponse {
  /** 取得的時間 */
  at: number;
  /** 各書在雲端的大小；還沒開過設定時沒有 */
  sizes?: Record<string, number>;
}

function load(): Snapshot | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    const valid = [saved?.usedBytes, saved?.limitBytes, saved?.at].every(Number.isFinite);
    return valid ? saved : undefined;
  } catch {
    return undefined; // 內容損壞，或瀏覽器不允許存取
  }
}

/** 以 1000 進位，與雲端額度的算法相同 */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  while (value >= 999.5 && units.length > 1) {
    value /= 1000;
    units.shift();
  }
  const digits = units[0] === 'B' || value >= 99.95 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[0]}`;
}

const signal = () => AbortSignal.timeout(30_000);

async function fetchUsage(): Promise<UsageResponse> {
  return (await api('/api/usage', { signal: signal() })).json();
}

/** 裝置沒有記錄各書在雲端的大小，所以從頭讀一次變更紀錄 */
async function fetchSizes(): Promise<Record<string, number>> {
  const sizes: Record<string, number> = {};
  for (let since = 0, more = true; more; ) {
    const response = await api(`/api/changes?since=${since}`, { signal: signal() });
    const page = (await response.json()) as ChangesResponse;
    for (const { id, totalBytes } of page.books) sizes[id] = totalBytes;
    more = page.more && page.cursor > since; // 沒有前進時停止，避免無限迴圈
    since = page.cursor;
  }
  return sizes;
}

/** 設定按鈕與面板。目前只有儲存空間；閱讀外觀在閱讀畫面調整 */
export function settings(options: {
  storage: Pick<ReturnType<typeof createStorage>, 'listBooks'>;
}) {
  let snapshot = load();
  const el = button({ label: '', onClick: open });

  const isFull = () => !!snapshot && snapshot.usedBytes >= snapshot.limitBytes * WARN;

  function render() {
    const label = isFull() ? '雲端空間快滿了' : '設定';
    el.className = `btn settings${isFull() ? ' settings--warning' : ''}`;
    el.replaceChildren(icon(isFull() ? 'warning' : 'settings'), h('span', {}, label));
    el.ariaLabel = isFull() ? `設定：${label}` : label;
  }

  function save(next: Snapshot) {
    snapshot = next;
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // 存不了時，只在這次開啟期間有效
    }
    render();
  }

  function open() {
    const cloud = h('div', { className: 'settings__part' });
    const device = h('p', {}, '計算中');
    const list = h('ul', { className: 'settings__books', attrs: { role: 'list' } });
    let state: 'loading' | 'done' | 'failed' = 'loading';

    const show = async () => {
      const books = await options.storage.listBooks().catch(() => undefined);
      const { usedBytes = 0, limitBytes = 1, at = 0, sizes } = snapshot ?? {};
      const time = new Date(at).toLocaleString('zh-TW', { dateStyle: 'long', timeStyle: 'short' });
      const missing =
        state === 'loading' ? '正在取得雲端用量。' : '無法取得雲端用量。連線後再開啟一次。';
      cloud.replaceChildren(
        ...(snapshot
          ? [
              progressBar('雲端空間', usedBytes / limitBytes).el,
              h('p', {}, `已使用 ${formatBytes(usedBytes)}，共 ${formatBytes(limitBytes)}`),
            ]
          : [h('h4', {}, '雲端空間'), h('p', { className: 'text-sub' }, missing)]),
        ...(isFull()
          ? [
              h(
                'p',
                { className: 'settings__alert' },
                '雲端空間快滿了。刪除不需要的書可以釋出空間。',
              ),
            ]
          : []),
        ...(snapshot && state === 'failed'
          ? [h('p', { className: 'text-sub' }, `目前無法更新，這是 ${time} 的數值。`)]
          : []),
      );
      const size = (id: string) => sizes?.[id] ?? -1;
      list.replaceChildren(
        ...(books ?? [])
          .toSorted((a, b) => size(b.book.id) - size(a.book.id))
          .map(({ book, downloaded }) =>
            h(
              'li',
              {},
              h('span', {}, book.title),
              h(
                'span',
                { className: 'text-sub' },
                size(book.id) < 0 ? '大小未知' : formatBytes(size(book.id)),
                downloaded ? '' : '・未下載',
              ),
            ),
          ),
      );
    };

    openSheet({
      title: '設定',
      content: [
        cloud,
        h('div', { className: 'settings__part' }, h('h4', {}, '這台裝置'), device),
        h('div', { className: 'settings__part' }, h('h4', {}, '各書大小'), list),
      ],
    });
    show();
    Promise.resolve(navigator.storage?.estimate?.())
      .catch(() => undefined)
      .then((estimate) => {
        device.textContent =
          estimate?.usage === undefined
            ? '這個瀏覽器不提供用量。'
            : `約 ${formatBytes(estimate.usage)}（估計值，包含 app 本身）`;
      });
    Promise.all([fetchUsage(), fetchSizes()])
      .then(([usage, sizes]) => {
        save({ ...usage, sizes, at: Date.now() });
        state = 'done';
      })
      .catch(() => {
        state = 'failed';
      })
      .then(show);
  }

  render();
  return {
    el,
    /** 同步完成後呼叫：偶爾更新用量，接近額度時改變按鈕的樣子 */
    async check() {
      if (snapshot && Date.now() - snapshot.at < FRESH) return;
      const usage = await fetchUsage().catch(() => undefined);
      if (usage) save({ ...snapshot, ...usage, at: Date.now() });
    },
  };
}
