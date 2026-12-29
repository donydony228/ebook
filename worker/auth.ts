// 單人存取金鑰驗證。cookie 是以 ACCESS_KEY 簽章的到期時間，伺服器不保存 session；
// 更換 ACCESS_KEY 後，所有舊 cookie 的簽章都會失效。

const COOKIE = '__Host-session';
const DAY = 86_400;
/** 瀏覽器允許的 cookie 上限是 400 天；使用中的裝置會自動延長 */
const LIFETIME = 400 * DAY;
const RENEW_AFTER = 30 * DAY;
/** `openssl rand -hex 32` 產生 64 字元；過短的金鑰可能被猜中 */
const MIN_KEY_LENGTH = 32;

const encode = (text: string) => new TextEncoder().encode(text);
const now = () => Math.floor(Date.now() / 1000);

/** 沒有設定、過短或類型錯誤時拋錯，讓整個 API 停用，而不是變成沒有保護 */
function signingKey(secret: string | undefined): Promise<CryptoKey> {
  // 設成非文字類型的 secret 沒有 length，只比長度會放行
  if (typeof secret !== 'string' || secret.length < MIN_KEY_LENGTH)
    throw new Error('ACCESS_KEY 未設定或過短');
  return crypto.subtle.importKey('raw', encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

const payload = (expires: number | string) => encode(`session:${expires}`);

/** 比較兩者的 HMAC。verify 以固定時間比較，且不洩漏長度。 */
export async function isAccessKey(secret: string | undefined, submitted: string) {
  const key = await signingKey(secret);
  const expected = await crypto.subtle.sign('HMAC', key, encode(secret as string));
  return crypto.subtle.verify('HMAC', key, expected, encode(submitted));
}

export async function sessionCookie(secret: string | undefined): Promise<string> {
  const expires = now() + LIFETIME;
  const signature = await crypto.subtle.sign('HMAC', await signingKey(secret), payload(expires));
  const hex = Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
  return `${COOKIE}=${expires}.${hex}; Path=/; Max-Age=${LIFETIME}; HttpOnly; Secure; SameSite=Strict`;
}

/** renew：這個 cookie 已使用一段時間，應換發新的 */
export async function checkSession(
  secret: string | undefined,
  cookies: string | null,
): Promise<{ ok: boolean; renew: boolean }> {
  const key = await signingKey(secret);
  const match = cookies?.match(/(?:^|;\s*)__Host-session=(\d{10})\.([0-9a-f]{64})(?:;|$)/);
  if (!match) return { ok: false, renew: false };
  const [, expires = '', hex = ''] = match;
  const signature = Uint8Array.from(hex.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
  const valid = await crypto.subtle.verify('HMAC', key, signature, payload(expires));
  const left = Number(expires) - now();
  const ok = valid && left > 0;
  return { ok, renew: ok && left < LIFETIME - RENEW_AFTER };
}
