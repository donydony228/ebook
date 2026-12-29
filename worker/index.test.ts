import { expect, test } from 'vitest';
import worker from './index';

const call = (path: string, method = 'GET') =>
  worker.fetch(new Request(`https://ebook.test${path}`, { method }));

test('health 回報正常', async () => {
  const res = call('/api/health');
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});

test('health 只接受 GET', () => {
  expect(call('/api/health', 'POST').status).toBe(405);
});

test('未知 API 回傳 JSON 404', async () => {
  const res = call('/api/nope');
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'not_found' });
});
