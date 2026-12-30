import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

// 獨立於 vite.config.ts：測試不啟動 Workers 模擬環境。
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'node',
          css: true,
          include: ['{src,shared,worker,migrations}/**/*.test.ts'],
          exclude: ['**/*.browser.test.ts'],
        },
      },
      {
        // 在真正的瀏覽器操作整個 app，見各檔案開頭的說明
        test: { name: 'e2e', include: ['dev/*.test.ts'], sequence: { groupOrder: 2 } },
      },
      {
        // 需要真實瀏覽器行為的測試，使用電腦上已安裝的 Chrome
        test: {
          name: 'browser',
          sequence: { groupOrder: 1 }, // 等 node 測試跑完，避免互搶資源而逾時
          include: ['src/**/*.browser.test.ts'],
          browser: {
            enabled: true,
            headless: true,
            screenshotFailures: false,
            provider: playwright({ launchOptions: { channel: 'chrome' } }),
            instances: [{ browser: 'chromium', viewport: { width: 390, height: 844 } }],
          },
        },
      },
    ],
  },
});
