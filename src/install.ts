import { h, notice } from './ui';

const KEY = 'install-guide';

/** 在 iPhone 的瀏覽器開啟時，於 place 最上方說明如何加入主畫面；已安裝或關閉過就不顯示 */
export function startInstallGuide(place: HTMLElement) {
  if (!/iPhone|iPod/.test(navigator.userAgent)) return;
  const installed =
    matchMedia('(display-mode: standalone)').matches ||
    ('standalone' in navigator && navigator.standalone === true); // 只有 Safari 有
  if (installed) return;
  try {
    if (localStorage.getItem(KEY)) return;
  } catch {
    // 瀏覽器不允許存取，每次都顯示
  }
  place.prepend(
    notice({
      title: '加入主畫面，像 app 一樣使用',
      body: h(
        'ol',
        {},
        h('li', {}, '點瀏覽器的分享按鈕；沒看到的話，先點「⋯」。'),
        h('li', {}, '選「加入主畫面」，再點「加入」。'),
        h('li', {}, '從主畫面開啟，輸入一次金鑰。書要在那裡重新下載，才能離線閱讀。'),
      ),
      onClose: () => {
        try {
          localStorage.setItem(KEY, 'closed');
        } catch {
          // 同上
        }
      },
    }),
  );
}
