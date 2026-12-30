import { afterEach, expect, test, vi } from 'vitest';
import worker from './index';

const KEY = 'a1'.repeat(32);
const ORIGIN = 'https://ebook.test';
const DAY = 86_400_000;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const call = (
  path: string,
  {
    method = 'GET',
    headers = {},
    body,
    key = KEY,
  }: { method?: string; headers?: Record<string, string>; body?: string; key?: string } = {},
) =>
  worker.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { ...(method !== 'GET' && { Origin: ORIGIN }), ...headers },
      ...(body !== undefined && { body }),
    }),
    { ACCESS_KEY: key } as Parameters<typeof worker.fetch>[1],
  );

const unlock = (body: string, options: { headers?: Record<string, string>; key?: string } = {}) =>
  call('/api/unlock', {
    method: 'POST',
    body,
    ...options,
    headers: { 'Content-Length': `${new TextEncoder().encode(body).length}`, ...options.headers },
  });

/** 解鎖並回傳瀏覽器會送回的 Cookie 標頭 */
async function login(key = KEY) {
  const res = await unlock(JSON.stringify({ key }), { key });
  expect(res.status).toBe(204);
  return (res.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '';
}
/** 通過驗證後，未知路徑是 404；沒有通過則是 401 */
const status = async (cookie: string, key = KEY) =>
  (await call('/api/anything', { headers: { Cookie: cookie }, key })).status;

test('health 不需要解鎖，且只接受讀取', async () => {
  const res = await call('/api/health');
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  expect((await call('/api/health', { method: 'POST' })).status).toBe(405);
});

test('其他路徑預設都需要解鎖', async () => {
  for (const path of [
    '/api',
    '/api/',
    '/api/usage',
    '/api/changes?since=0',
    '/api/health/',
    '/api/health/x',
    '/api/Health',
    '/api/%68ealth',
    '/api/unlock/x',
    '//api/health',
    '/api/x/../usage',
  ]) {
    const res = await call(path);
    expect([path, res.status]).toEqual([path, 401]);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  }
  for (const method of ['PUT', 'PATCH', 'DELETE', 'POST', 'OPTIONS'])
    expect((await call('/api/books/x', { method })).status).toBe(401);
});

test('正確金鑰換得安全的長效 cookie', async () => {
  const res = await unlock(JSON.stringify({ key: KEY }));
  expect(res.status).toBe(204);
  const cookie = res.headers.get('Set-Cookie') ?? '';
  expect(cookie).toMatch(
    /^__Host-session=\d{10}\.[0-9a-f]{64}; Path=\/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict$/,
  );
  expect(cookie).not.toContain(KEY);
  const pair = cookie.split(';')[0] ?? '';
  expect(await status(pair)).toBe(404);
  expect(await status(`other=1; ${pair}; last=2`)).toBe(404);
});

test('錯誤金鑰一律 401，且不發 cookie', async () => {
  for (const key of ['', 'wrong', KEY.slice(0, -1), `${KEY}0`, KEY.toUpperCase(), `${KEY}\0`]) {
    const res = await unlock(JSON.stringify({ key }));
    expect([key, res.status]).toEqual([key, 401]);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  }
});

test('解鎖請求格式不符時拒絕', async () => {
  for (const body of ['', 'not json', 'null', '[]', '{}', '{"key":1}', '{"key":null}'])
    expect([body, (await unlock(body)).status]).toEqual([body, 400]);
  expect((await unlock('{}', { headers: { 'Content-Length': '1025' } })).status).toBe(413);
  expect((await unlock('{}', { headers: { 'Content-Length': 'x' } })).status).toBe(413);
  expect((await call('/api/unlock', { method: 'POST', body: '{}' })).status).toBe(411);
  expect((await call('/api/unlock')).status).toBe(405);
});

test('缺少、格式錯誤或竄改的 cookie 一律 401', async () => {
  const good = await login();
  const [name, value = ''] = good.split('=');
  const [expires = '', signature = ''] = value.split('.');
  const flipped = (signature.startsWith('0') ? '1' : '0') + signature.slice(1);
  for (const cookie of [
    '',
    `${name}=`,
    `${name}=${expires}`,
    `${name}=${expires}.`,
    `${name}=${expires}.${flipped}`,
    `${name}=${Number(expires) + 1}.${signature}`,
    `${name}=${expires}.${signature}0`,
    `${name}=${expires}.${signature.toUpperCase()}G`,
    `session=${value}`,
    `x${good}`,
  ])
    expect([cookie, await status(cookie)]).toEqual([cookie, 401]);
});

test('到期後失效', async () => {
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 1) });
  const cookie = await login();
  vi.advanceTimersByTime(400 * DAY - 1000);
  expect(await status(cookie)).toBe(404);
  vi.advanceTimersByTime(1000);
  expect(await status(cookie)).toBe(401);
});

test('使用中的裝置自動延長，剛解鎖時不重發', async () => {
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 1) });
  const cookie = await login();
  const visit = () => call('/api/anything', { headers: { Cookie: cookie } });
  vi.advanceTimersByTime(29 * DAY);
  expect((await visit()).headers.get('Set-Cookie')).toBeNull();
  vi.advanceTimersByTime(2 * DAY);
  const renewed = (await visit()).headers.get('Set-Cookie')?.split(';')[0] ?? '';
  expect(renewed).not.toBe(cookie);
  vi.advanceTimersByTime(380 * DAY);
  expect(await status(cookie)).toBe(401);
  expect(await status(renewed)).toBe(404);
});

test('更換金鑰後，舊 cookie 與舊金鑰都失效', async () => {
  const cookie = await login();
  const next = 'b2'.repeat(32);
  expect(await status(cookie, next)).toBe(401);
  expect((await unlock(JSON.stringify({ key: KEY }), { key: next })).status).toBe(401);
});

test('拒絕非同源的寫入，即使已解鎖', async () => {
  const Cookie = await login();
  for (const Origin of [
    'https://evil.test',
    'null',
    '',
    'http://ebook.test',
    `${ORIGIN}.evil.test`,
  ])
    for (const path of ['/api/books/x', '/api/unlock', '/api/health']) {
      const res = await call(path, { method: 'DELETE', headers: { Origin, Cookie } });
      expect([Origin, path, res.status]).toEqual([Origin, path, 403]);
    }
  expect((await call('/api/anything', { method: 'DELETE', headers: { Cookie } })).status).toBe(404);
});

test('ACCESS_KEY 未設定、過短或不是文字時，整個 API 停用', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const key of ['', 'k'.repeat(31), undefined, {}] as string[]) {
    // 直接組請求；key 的預設值會蓋掉 undefined
    const send = (path: string, init: RequestInit = {}) =>
      worker.fetch(new Request(`${ORIGIN}${path}`, init), { ACCESS_KEY: key } as Parameters<
        typeof worker.fetch
      >[1]);
    expect((await send('/api/usage')).status).toBe(500);
    const body = JSON.stringify({ key: String(key) });
    const res = await send('/api/unlock', {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Length': `${body.length}` },
      body,
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal' });
    expect((await send('/api/health')).status).toBe(200);
  }
  expect((await call('/api/usage', { key: 'k'.repeat(32) })).status).toBe(401);
});

test('所有回應都禁止快取，解鎖過程不寫紀錄', async () => {
  const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  const Cookie = await login();
  await unlock(JSON.stringify({ key: 'wrong' }));
  for (const res of [
    await call('/api/health'),
    await call('/api/usage'),
    await call('/api/anything', { headers: { Cookie } }),
  ])
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

test('所有寫入方法沒有 Origin 或來源不符時一律 403', async () => {
  const Cookie = await login();
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
    for (const path of ['/api/unlock', '/api/books/x'])
      for (const origin of [{}, { Origin: 'https://evil.test' }] as Record<string, string>[]) {
        // 不用 call()，它會自動補上 Origin
        const res = await worker.fetch(
          new Request(`${ORIGIN}${path}`, { method, headers: { Cookie, ...origin } }),
          { ACCESS_KEY: KEY } as Parameters<typeof worker.fetch>[1],
        );
        expect([method, path, res.status]).toEqual([method, path, 403]);
      }
});

test('GET 與 HEAD 讀取書籍路徑也要解鎖', async () => {
  for (const method of ['GET', 'HEAD'])
    for (const path of ['/api/books', '/api/books/x', '/api/books/x/files'])
      expect((await call(path, { method })).status).toBe(401);
});

test('內部錯誤只記錄類型，不記錄訊息', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(crypto.subtle, 'importKey').mockRejectedValue(new Error(KEY));
  expect((await call('/api/usage')).status).toBe(500);
  expect(log).toHaveBeenCalled();
  expect(log.mock.calls.flat().map(String).join()).not.toContain(KEY);
});

test('解鎖內文恰好 1024 bytes 仍可接受', async () => {
  expect((await unlock(JSON.stringify({ key: KEY }).padEnd(1024))).status).toBe(204);
});
