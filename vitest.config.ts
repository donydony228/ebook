import { defineConfig } from 'vitest/config';

// 獨立於 vite.config.ts：單元測試在 Node 執行，不啟動 Workers 模擬環境。
export default defineConfig({
  test: { css: true, include: ['{src,shared,worker,migrations}/**/*.test.ts'] },
});
