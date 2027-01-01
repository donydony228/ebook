import { activeAppearance } from './appearance';

/** 切到背景再回來時，不補上中間的距離 */
const MAX_FRAME = 100;

/** 依設定的速度把 view 慢慢往下捲，期間螢幕不變暗。回傳停止函式；捲到末尾時觸發 onEnd。 */
export function autoScroll(
  view: HTMLElement,
  options: { atBottom: () => boolean; onEnd: () => void },
): () => void {
  const flow = view.firstElementChild as HTMLElement;
  const listeners = new AbortController();
  const { signal } = listeners;

  // 手指還在畫面上時讓位。不用 pointer 事件：瀏覽器開始捲動後就會送出 pointercancel
  let held = false;
  const touch = (e: TouchEvent) => {
    held = e.touches.length > 0;
  };
  for (const type of ['touchstart', 'touchend', 'touchcancel'] as const)
    view.addEventListener(type, touch, { passive: true, signal });

  let lock: WakeLockSentinel | undefined;
  navigator.wakeLock
    ?.request('screen')
    .then((granted) => {
      if (signal.aborted) return granted.release();
      lock = granted;
    })
    .catch(() => {}); // 低耗電模式會拒絕，仍可播放

  let at = view.scrollTop;
  let seen = at;
  let last = performance.now();
  let request = requestAnimationFrame(tick);
  function tick(now: number) {
    request = requestAnimationFrame(tick);
    const elapsed = Math.min(MAX_FRAME, Math.max(0, now - last));
    last = now;
    const moved = Math.abs(view.scrollTop - seen) > 0.5; // 使用者或慣性正在捲動
    if (held || moved || getSelection()?.isCollapsed === false) {
      at = view.scrollTop;
    } else {
      const line = Number.parseFloat(getComputedStyle(flow).lineHeight);
      at += (elapsed * activeAppearance().speed * line) / 60_000;
      view.scrollTop = at;
    }
    seen = view.scrollTop;
    // iPhone 的捲動位置只有整數，慢速時會一格一格跳；不足 1px 的部分改用位移補上
    flow.style.translate = `0 ${seen - at}px`;
    if (!held && options.atBottom()) options.onEnd();
  }

  return () => {
    cancelAnimationFrame(request);
    listeners.abort();
    flow.style.translate = '';
    lock?.release().catch(() => {});
  };
}
