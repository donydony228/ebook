import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { startInstallGuide } from './install';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15';
beforeEach(() => {
  localStorage.clear();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
});
afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'standalone');
  document.body.replaceChildren();
});
const guide = () => {
  document.body.replaceChildren();
  startInstallGuide(document.body);
  return document.querySelector('.notice');
};

test('只在 iPhone 瀏覽器顯示步驟，並提醒要再解鎖一次', () => {
  expect(guide()?.textContent).toContain('輸入一次金鑰');
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh)');
  expect(guide()).toBeNull();
});

test('關閉後不再顯示', () => {
  guide()?.querySelector('button')?.click();
  expect(document.querySelector('.notice')).toBeNull();
  expect(guide()).toBeNull();
});

test('從主畫面開啟時不顯示', () => {
  Object.defineProperty(navigator, 'standalone', { value: false, configurable: true });
  expect(guide()).not.toBeNull();
  Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
  expect(guide()).toBeNull();
  Reflect.deleteProperty(navigator, 'standalone');
  const real = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query.includes('standalone') ? ({ matches: true } as MediaQueryList) : real(query),
  );
  expect(guide()).toBeNull();
});
