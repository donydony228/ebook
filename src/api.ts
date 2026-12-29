import type { ApiError, ApiErrorCode } from '../shared/api';
import { requestUnlock } from './unlock';

/** offline：連不上伺服器，之後可重試 */
export class ApiFailure extends Error {
  constructor(
    readonly code: ApiErrorCode | 'offline',
    readonly details: Partial<ApiError> = {},
  ) {
    super(code);
    this.name = 'ApiFailure';
  }
}

let unlocks = 0;
let postponed = false;

/** 使用者選「稍後」之後，背景請求不再跳出對話框；重新開啟 app 或呼叫 unlock() 才會再問。 */
export async function unlock(): Promise<boolean> {
  const ok = await requestUnlock();
  if (ok) unlocks++;
  postponed = !ok;
  return ok;
}

/**
 * 呼叫 /api/*。需要解鎖時先請使用者輸入金鑰，成功後自動重送一次。
 * 失敗一律丟出 ApiFailure；呼叫端主動取消時丟出原本的 AbortError。
 */
export async function api(path: `/api/${string}`, init: RequestInit = {}): Promise<Response> {
  for (let retried = false; ; retried = true) {
    const before = unlocks;
    let res: Response;
    try {
      res = await fetch(path, init);
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw new ApiFailure('offline');
    }
    if (res.ok) return res;
    // 等待回應期間可能已由其他請求解鎖，此時直接重送
    const canRetry = res.status === 401 && !retried;
    if (canRetry && (before !== unlocks || (!postponed && (await unlock())))) continue;
    if (res.status === 401) throw new ApiFailure('unauthorized');
    const body = (await res.json().catch(() => null)) as Partial<ApiError> | null;
    throw new ApiFailure(body?.error ?? 'internal', body ?? {});
  }
}
