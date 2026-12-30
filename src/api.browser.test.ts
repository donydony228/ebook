import './styles/tokens.css';
import './styles/base.css';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

const KEY = 'f'.repeat(64);
let api: typeof import('./api').api;
let unlock: typeof import('./api').unlock;
/** 模擬伺服器 */
let server: { unlocked: boolean; online: boolean; broken: boolean };
let calls: string[];

beforeEach(async () => {
  vi.resetModules();
  ({ api, unlock } = await import('./api'));
  server = { unlocked: false, online: true, broken: false };
  calls = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    calls.push(path);
    init.signal?.throwIfAborted();
    if (!server.online) throw new TypeError('Failed to fetch');
    if (server.broken) return new Response('<h1>502</h1>', { status: 502 });
    if (path === '/api/unlock') {
      server.unlocked = JSON.parse(String(init.body)).key === KEY;
      if (server.unlocked) return new Response(null, { status: 204 });
    } else if (path === '/api/missing') {
      return Response.json({ error: 'incomplete', missing: ['a'] }, { status: 409 });
    }
    return server.unlocked
      ? Response.json({ ok: true })
      : Response.json({ error: 'unauthorized' }, { status: 401 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const field = page.getByLabelText('存取金鑰');
const dialogs = () => document.querySelectorAll('dialog').length;
const enter = async (key: string) => {
  await field.fill(key);
  await userEvent.keyboard('{Enter}');
};

test('貼上金鑰後自動重送原請求，並回到原畫面', async () => {
  const origin = document.createElement('button');
  document.body.append(origin);
  origin.focus();
  const result = api('/api/usage');
  await expect.element(field).toHaveFocus();
  await enter(`  ${KEY}\n`);
  expect((await result).ok).toBe(true);
  expect(calls).toEqual(['/api/usage', '/api/unlock', '/api/usage']);
  expect(dialogs()).toBe(0);
  expect(document.activeElement).toBe(origin);

  await api('/api/usage'); // 之後不再詢問
  expect(dialogs()).toBe(0);
});

test('金鑰不留在網址、cookie 或瀏覽器儲存空間', async () => {
  // 其他測試檔可能同時建立資料庫，所以檢查有沒有開啟，而不是有沒有資料庫
  const opened = vi.spyOn(indexedDB, 'open');
  const result = api('/api/usage');
  await enter(KEY);
  await result;
  const kept = [
    location.href,
    document.cookie,
    JSON.stringify(localStorage),
    JSON.stringify(sessionStorage),
    JSON.stringify(history.state),
    document.documentElement.outerHTML,
    calls.join(),
  ];
  expect(kept.join()).not.toContain(KEY);
  expect(opened).not.toHaveBeenCalled();
  opened.mockRestore();
});

test('區分空白、金鑰錯誤、無網路與伺服器錯誤，修正後可繼續', async () => {
  const result = unlock();
  await enter(' ');
  await expect.element(field).toHaveAccessibleDescription('請輸入存取金鑰。');
  expect(calls).toEqual([]);
  await enter('wrong');
  await expect.element(field).toHaveAccessibleDescription(/金鑰不正確/);
  server.online = false;
  await enter(KEY);
  await expect.element(field).toHaveAccessibleDescription(/無法連線/);
  server.online = true;
  server.broken = true;
  await enter(KEY);
  await expect.element(field).toHaveAccessibleDescription(/伺服器暫時無法處理/);
  server.broken = false;
  await enter(KEY);
  expect(await result).toBe(true);
});

test('同時多個請求只問一次', async () => {
  const results = Promise.all([api('/api/usage'), api('/api/changes'), api('/api/books')]);
  await expect.element(field).toBeVisible();
  expect(dialogs()).toBe(1);
  await enter(KEY);
  expect((await results).every((r) => r.ok)).toBe(true);
  expect(calls.filter((c) => c === '/api/unlock')).toHaveLength(1);
});

test('選「稍後」後不再打擾，但可主動解鎖', async () => {
  const first = api('/api/usage').catch((e) => e.code);
  await page.getByRole('button', { name: '稍後' }).click();
  expect(await first).toBe('unauthorized');
  await expect(api('/api/usage')).rejects.toMatchObject({ code: 'unauthorized' });
  expect(dialogs()).toBe(0);

  const manual = unlock();
  await enter(KEY);
  expect(await manual).toBe(true);
  expect((await api('/api/usage')).ok).toBe(true);
});

test('離線時不顯示解鎖畫面', async () => {
  server.online = false;
  await expect(api('/api/usage')).rejects.toMatchObject({ code: 'offline' });
  expect(dialogs()).toBe(0);
});

test('解鎖成功但仍回 401 時停止，不會無限重試', async () => {
  const result = api('/api/usage').catch((e) => e.code);
  await expect.element(field).toBeVisible();
  const original = globalThis.fetch;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const res = await original(path, init);
    server.unlocked = false; // cookie 沒有被保存
    return res;
  });
  await enter(KEY);
  expect(await result).toBe('unauthorized');
  expect(calls).toHaveLength(3);
});

test('保留伺服器錯誤內容；取消與非 JSON 錯誤可分辨', async () => {
  server.unlocked = true;
  await expect(api('/api/missing')).rejects.toMatchObject({
    code: 'incomplete',
    details: { missing: ['a'] },
  });
  await expect(api('/api/usage', { signal: AbortSignal.abort() })).rejects.toMatchObject({
    name: 'AbortError',
  });
  server.broken = true;
  await expect(api('/api/usage')).rejects.toMatchObject({ code: 'internal' });
});
