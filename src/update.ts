import { button, notice, toast } from './ui';

/**
 * 註冊 service worker，讓 app 能離線開啟；有新版時在 place 最上方顯示提示。
 * 提示只放在書庫，所以閱讀時不會被打斷；沒有按「更新」也會在關閉所有視窗後換成新版。
 */
export async function startUpdates(place: HTMLElement) {
  const workers = navigator.serviceWorker;
  const registration = await workers?.register('/sw.js', { updateViaCache: 'none' });
  if (!registration) return; // 瀏覽器不支援

  function offer() {
    const { waiting } = registration as ServiceWorkerRegistration;
    if (!waiting || !workers.controller) return;
    place.querySelector('.notice--update')?.remove(); // 已有更新的版本
    const el = notice({
      title: '有新版本',
      body: '更新只需要幾秒，書籍和閱讀位置都會保留。',
      action: button({ label: '更新', variant: 'primary', onClick: () => update(waiting) }),
    });
    el.classList.add('notice--update');
    place.prepend(el);
  }

  async function update(waiting: ServiceWorker) {
    // 其他分頁還在用舊版的檔案，換掉會讓它們壞掉
    const { port1, port2 } = new MessageChannel();
    const reply = new Promise<'ok' | 'busy'>((resolve) => {
      port1.onmessage = ({ data }) => resolve(data);
    });
    workers.addEventListener('controllerchange', () => location.reload());
    waiting.postMessage('update', [port2]);
    if ((await reply) === 'ok') return new Promise(() => {}); // 按鈕維持載入中，直到重新載入
    toast('請先關閉其他開著電子書的分頁或視窗，再按一次更新。');
  }

  const watch = () => registration.installing?.addEventListener('statechange', offer);
  registration.addEventListener('updatefound', watch);
  // 主畫面的 app 可能好幾天都不會重新載入，所以切回來時也檢查
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') registration.update().catch(() => {});
  });
  watch(); // 開啟時可能正在安裝，或早已安裝完成
  offer();
}
