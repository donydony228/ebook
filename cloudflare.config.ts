import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'ebook',
    compatibilityDate: '2026-12-01',
    entrypoint: 'worker/index.ts',
    assets: {
      notFoundHandling: 'single-page-application',
      // API 一律進 Worker，否則瀏覽器直接開啟 /api/* 會拿到 index.html
      runWorkerFirst: ['/api/*'],
    },
  },
});
