import type { ApiError, ApiErrorCode } from '../shared/api';

export const fail = (
  status: number,
  error: ApiErrorCode,
  { headers = {}, ...details }: { headers?: HeadersInit } & Omit<ApiError, 'error'> = {},
) => Response.json({ error, ...details }, { status, headers });

/** 讀取前先確認大小；不符時回傳錯誤回應 */
export function contentLength(request: Request, max: number): number | Response {
  const header = request.headers.get('Content-Length');
  if (!header) return fail(411, 'length_required');
  const length = /^\d{1,15}$/.test(header) ? Number(header) : Number.POSITIVE_INFINITY;
  return length <= max ? length : fail(413, 'too_large');
}

export async function readJson(request: Request, max: number): Promise<unknown> {
  const length = contentLength(request, max);
  if (length instanceof Response) return length;
  return request.json().catch(() => null);
}
