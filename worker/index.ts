import type { ApiErrorCode, UnlockRequest } from '../shared/api';
import { checkSession, isAccessKey, sessionCookie } from './auth';

interface WorkerEnv {
  ACCESS_KEY: string;
}

const MAX_UNLOCK_BYTES = 1_024;

const fail = (status: number, error: ApiErrorCode, headers: HeadersInit = {}) =>
  Response.json({ error }, { status, headers });

async function unlock(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', { Allow: 'POST' });
  const length = request.headers.get('Content-Length');
  if (!length) return fail(411, 'length_required');
  if (!(Number(length) <= MAX_UNLOCK_BYTES)) return fail(413, 'too_large');
  const body = (await request.json().catch(() => null)) as Partial<UnlockRequest> | null;
  if (typeof body?.key !== 'string') return fail(400, 'invalid');
  if (!(await isAccessKey(env.ACCESS_KEY, body.key))) return fail(401, 'unauthorized');
  return new Response(null, {
    status: 204,
    headers: { 'Set-Cookie': await sessionCookie(env.ACCESS_KEY) },
  });
}

/** 新端點加在這裡；執行到此處的請求都已通過驗證 */
async function protectedRoutes(_request: Request, _env: WorkerEnv): Promise<Response> {
  return fail(404, 'not_found');
}

async function handle(request: Request, env: WorkerEnv): Promise<Response> {
  const { pathname, origin } = new URL(request.url);
  const readOnly = request.method === 'GET' || request.method === 'HEAD';
  // 瀏覽器對所有寫入請求都會附上 Origin；沒有附的也拒絕
  if (!readOnly && request.headers.get('Origin') !== origin) return fail(403, 'forbidden_origin');

  // 不需要解鎖的端點只有這兩個
  if (pathname === '/api/health') {
    if (!readOnly) return fail(405, 'method_not_allowed', { Allow: 'GET, HEAD' });
    return Response.json({ ok: true });
  }
  if (pathname === '/api/unlock') return unlock(request, env);

  const session = await checkSession(env.ACCESS_KEY, request.headers.get('Cookie'));
  if (!session.ok) return fail(401, 'unauthorized');
  const response = await protectedRoutes(request, env);
  if (!session.renew) return response;
  const renewed = new Response(response.body, response);
  renewed.headers.append('Set-Cookie', await sessionCookie(env.ACCESS_KEY));
  return renewed;
}

export default {
  async fetch(request, env) {
    let response: Response;
    try {
      response = await handle(request, env);
    } catch (error) {
      // 只記錄錯誤類型；訊息可能含有請求內容
      console.error('未處理的錯誤', error instanceof Error ? error.name : typeof error);
      response = fail(500, 'internal');
    }
    const result = new Response(response.body, response);
    result.headers.set('Cache-Control', 'private, no-store');
    return result;
  },
} satisfies { fetch(request: Request, env: WorkerEnv): Promise<Response> };
