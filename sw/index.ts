/// <reference lib="webworker" />
// 讓 app 在沒有網路時也能啟動。只處理程式檔案；書籍存在 IndexedDB，/api/* 完全不經過這裡。
/** 由 sw/plugin.ts 在打包時填入 */
declare const __FILES__: string[];
declare const __VERSION__: string;

const sw = self as unknown as ServiceWorkerGlobalScope;
const FILES = __FILES__;
const PREFIX = 'app-';
/** 每個版本用自己的快取，整批下載完成才會啟用，不會混到其他版本 */
const CACHE = PREFIX + __VERSION__;

async function load(path: string): Promise<Response> {
  if (path !== '/') {
    const known = await caches.match(path); // 檔名含雜湊，舊版本下載過的可以沿用
    if (known) return known;
  }
  const response = await fetch(path, path === '/' ? { cache: 'reload' } : {});
  const isPage = response.headers.get('Content-Type')?.startsWith('text/html') ?? false;
  // 檔案不存在時，伺服器會回首頁，不能當成程式存起來
  if (!response.ok || isPage !== (path === '/')) throw new Error(`無法下載 ${path}`);
  if (isPage) {
    // 下載期間又部署了新版時放棄，由新版的 service worker 接手
    const assets = (await response.clone().text()).match(/\/assets\/[^"')\s]+/g) ?? [];
    if (!assets.every((asset) => FILES.includes(asset))) throw new Error('版本不一致');
  }
  return response;
}

sw.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(FILES.map(async (path) => cache.put(path, await load(path))));
    })(),
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
      await sw.clients.claim(); // 第一次開啟的頁面，不必重新載入就能離線使用
    })(),
  );
});

/** 使用者按下「更新」。還有其他視窗時不換：它們可能還要載入舊版的檔案 */
sw.addEventListener('message', (event) => {
  if (event.data !== 'update') return;
  event.waitUntil(
    (async () => {
      const windows = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const ok = windows.length <= 1;
      event.ports[0]?.postMessage(ok ? 'ok' : 'busy');
      if (ok) await sw.skipWaiting();
    })(),
  );
});

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (!FILES.includes(url.pathname)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match(url.pathname)) ?? fetch(request); // 快取可能被系統清除
    })(),
  );
});
