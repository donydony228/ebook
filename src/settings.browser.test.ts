import './styles/tokens.css';
import './styles/base.css';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { formatBytes, settings } from './settings';

vi.mock('./unlock', () => ({ requestUnlock: async () => false }));

const GB = 1_000_000_000;
let used: number;
let online: boolean;
let requests: string[];

beforeEach(() => {
  localStorage.clear();
  used = GB;
  online = true;
  requests = [];
  vi.stubGlobal('fetch', async (path: string) => {
    requests.push(path);
    if (!online) throw new TypeError();
    if (path === '/api/usage') return Response.json({ usedBytes: used, limitBytes: 10 * GB });
    // 分成兩頁
    const first = path.endsWith('since=0');
    return Response.json({
      books: [first ? { id: 'a', totalBytes: 1500 } : { id: 'b', totalBytes: 2_340_000 }],
      progress: [],
      deleted: [],
      cursor: first ? 5 : 9,
      more: first,
    });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const create = () => {
  const view = settings({
    storage: {
      listBooks: async () =>
        ['a', 'b', 'c'].map((id) => ({
          book: { id, title: `<b>書${id}</b>` },
          downloaded: id !== 'b',
        })) as never,
    },
  });
  document.body.append(view.el);
  return view;
};
const sheet = () => document.querySelector('dialog')?.textContent.replace(/\s+/g, ' ') ?? '';

test('換算成容易閱讀的單位', () => {
  const values = [0, 999, 1000, 1500, 99_949, 99_950, 999_499, 999_500, 2_340_000, 10 * GB];
  expect(values.map(formatBytes)).toEqual(
    ['0 B', '999 B', '1.0 KB', '1.5 KB', '99.9 KB', '100 KB', '999 KB', '1.0 MB'].concat(
      '2.3 MB',
      '10.0 GB',
    ),
  );
});

test('顯示雲端、裝置與各書大小，由大到小', async () => {
  vi.spyOn(navigator.storage, 'estimate').mockResolvedValue({ usage: 123_000_000 });
  create().el.click();
  await vi.waitFor(() => expect(sheet()).toContain('已使用 1.0 GB，共 10.0 GB'));
  expect(sheet()).toContain('約 123 MB（估計值');
  expect(sheet()).not.toContain('快滿了');
  expect(sheet()).not.toContain('無法');
  const rows = [...document.querySelectorAll('dialog li')].map((li) => li.textContent);
  expect(rows).toEqual(['<b>書b</b>2.3 MB・未下載', '<b>書a</b>1.5 KB', '<b>書c</b>大小未知']);
});

test('達到 80% 才提醒，用量下降後恢復', async () => {
  const now = vi.spyOn(Date, 'now');
  const view = create();
  used = 8 * GB - 1;
  await view.check();
  expect(view.el.ariaLabel).toBe('設定');

  used = 8 * GB;
  await view.check(); // 剛更新過，不再詢問
  expect(requests).toHaveLength(1);
  now.mockReturnValue(Date.now() + 11 * 60_000);
  await view.check();
  expect(view.el.ariaLabel).toBe('設定：雲端空間快滿了');
  view.el.click();
  await vi.waitFor(() => expect(sheet()).toContain('刪除不需要的書可以釋出空間'));

  used = GB;
  document.querySelector('dialog')?.close();
  view.el.click();
  await vi.waitFor(() => expect(view.el.ariaLabel).toBe('設定'));
});

test('離線時顯示上次的數值與時間；從未取得過則說明', async () => {
  online = false;
  create().el.click();
  await vi.waitFor(() => expect(sheet()).toContain('無法取得雲端用量'));
  document.body.replaceChildren();

  online = true;
  create().el.click();
  await vi.waitFor(() => expect(sheet()).toContain('已使用 1.0 GB'));
  document.body.replaceChildren();

  online = false; // 重新開啟 app
  const { at } = JSON.parse(localStorage.getItem('cloud-usage') ?? '{}');
  create().el.click();
  await vi.waitFor(() => expect(sheet()).toContain('目前無法更新'));
  expect(sheet()).toContain('已使用 1.0 GB');
  expect(sheet()).toContain('2.3 MB');
  expect(sheet()).toContain(`${new Date(at).getFullYear()}年`);
});

test('保存的內容損壞時當作沒有', () => {
  for (const saved of ['{', 'null', '3', '{"usedBytes":"9"}']) {
    localStorage.setItem('cloud-usage', saved);
    expect(create().el.ariaLabel).toBe('設定');
  }
});
