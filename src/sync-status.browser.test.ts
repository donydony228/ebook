import './styles/tokens.css';
import './styles/base.css';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Change } from './storage';
import { syncStatus } from './sync-status';

const change = (bookId: string, extra: Partial<Change> = {}): Change => ({
  key: `book:${bookId}`,
  kind: 'book',
  bookId,
  version: '1',
  queuedAt: 1,
  attempts: 0,
  retryAt: 0,
  ...extra,
});

let queue: Change[] | Error;
const sync = { run: vi.fn(async () => {}), retry: vi.fn(async () => {}) };
const unlock = vi.fn(async () => true);
let view: ReturnType<typeof syncStatus>;

beforeEach(() => {
  queue = [];
  vi.clearAllMocks();
  view = syncStatus({
    storage: {
      listChanges: async () => {
        if (queue instanceof Error) throw queue;
        return queue;
      },
      listBooks: async () =>
        ['a', 'b'].map((id) => ({ book: { id, title: `<b>書${id}</b>` } })) as never,
    },
    sync,
    unlock,
  });
  document.body.append(view.el);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const shows = (label: string) =>
  vi.waitFor(() => {
    expect(view.el.textContent).toBe(label);
    expect(view.el.ariaLabel).toBe(`同步狀態：${label}`);
    expect(view.el.querySelector('svg')).not.toBeNull();
  });
const sheet = () => document.querySelector<HTMLDialogElement>('dialog');
const action = () => sheet()?.querySelector<HTMLButtonElement>('.btn--primary');
const message = () => sheet()?.querySelector('[role=status]')?.textContent;

test('狀態依同步結果與佇列決定', async () => {
  await shows('同步中');
  view.setState('idle');
  await shows('已同步');
  view.setState('failed');
  await shows('同步失敗');
  view.setState('offline');
  await shows('離線');
  view.setState('locked');
  await shows('需要解鎖');

  queue = [change('a')];
  view.setState('idle');
  await shows('等待同步');
  queue = [change('a', { attempts: 1 })];
  view.setState('idle');
  await shows('同步失敗');
  queue = [];
  view.setState('idle');
  await shows('已同步');
  queue = new Error();
  view.setState('idle');
  await shows('同步失敗');
});

test('裝置斷線時立即顯示離線，不等下一次同步', async () => {
  view.setState('idle');
  await shows('已同步');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  dispatchEvent(new Event('offline'));
  await shows('離線');
});

test('列出每一項失敗的原因，可以重試，內容隨狀態更新', async () => {
  queue = [
    change('a', { error: 'storage_full', attempts: 1 }),
    change('b', { error: 'too_large', attempts: 1 }),
    change('b', { kind: 'progress', attempts: 2 }),
    change('gone', { kind: 'delete', error: 'invalid', attempts: 1 }),
    change('a', { kind: 'edit' }),
  ];
  view.setState('idle');
  await shows('同步失敗');
  view.el.click();
  await vi.waitFor(() =>
    expect([...(sheet()?.querySelectorAll('li') ?? [])].map((li) => li.textContent)).toEqual([
      '<b>書a</b>上傳：雲端空間已滿。刪除一些書後再試一次。',
      '<b>書b</b>上傳：檔案太大，無法上傳到雲端。',
      '<b>書b</b>閱讀進度：暫時無法完成，稍後會自動重試。',
      '已刪除的書刪除：雲端無法處理。請重新載入後再試一次。',
    ]),
  );
  expect(message()).toBe('還有 5 項尚未同步。');
  expect(action()?.textContent).toBe('再試一次');
  action()?.click();
  expect(sync.retry).toHaveBeenCalledOnce();

  queue = [];
  view.setState('idle');
  await vi.waitFor(() => expect(message()).toBe('所有變更都已同步到雲端。'));
  expect(action()?.textContent).toBe('立即同步');
  expect(sheet()?.querySelector('ul')?.checkVisibility()).toBe(false);
  sheet()?.close();
  await vi.waitFor(() => expect(sheet()).toBeNull());
});

test('需要解鎖時先輸入金鑰，選「稍後」就不同步', async () => {
  view.setState('locked');
  await shows('需要解鎖');
  view.el.click();
  await vi.waitFor(() => expect(action()?.textContent).toBe('解鎖'));
  unlock.mockResolvedValueOnce(false);
  action()?.click();
  await vi.waitFor(() => expect(action()?.ariaBusy).toBeNull());
  expect(sync.run).not.toHaveBeenCalled();
  action()?.click();
  await vi.waitFor(() => expect(sync.run).toHaveBeenCalledOnce());
});

test('離線時說明還有幾項，以及仍可閱讀', async () => {
  queue = [change('a')];
  view.setState('offline');
  await shows('離線');
  view.el.click();
  expect(message()).toBe('目前無法連線。已下載的書仍可閱讀；還有 1 項尚未同步，連線後會自動繼續。');
});
