import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'ebook',
    compatibilityDate: '2026-12-01',
    entrypoint: 'worker/index.ts',
    // 舊版本可能保留更換前的 ACCESS_KEY，不可讓它們有自己的公開網址
    previewUrls: false,
    env: {
      // 只宣告名稱；值的設定方式見 README「存取金鑰」
      ACCESS_KEY: bindings.secret(),
      // 首次部署建立後補上 id，見 DEPLOY.md
      DB: bindings.d1({ name: 'ebook' }),
      BOOKS: bindings.r2({ name: 'ebook-books' }),
    },
    assets: {
      notFoundHandling: 'single-page-application',
      // API 一律進 Worker，否則瀏覽器直接開啟 /api/* 會拿到 index.html
      runWorkerFirst: ['/api/*'],
    },
  },
});
