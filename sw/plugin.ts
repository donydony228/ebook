import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

/** 打包 service worker 為 /sw.js，並填入這個版本的所有檔案 */
export function serviceWorker(): Plugin {
  return {
    name: 'service-worker',
    apply: 'build',
    enforce: 'post', // 等 index.html 產生後
    applyToEnvironment: ({ name }) => name === 'client',
    buildStart() {
      this.emitFile({
        type: 'chunk',
        id: fileURLToPath(new URL('./index.ts', import.meta.url)),
        fileName: 'sw.js',
      });
    },
    generateBundle(_, bundle) {
      const { 'sw.js': worker, 'index.html': page, ...rest } = bundle;
      if (worker?.type !== 'chunk' || page?.type !== 'asset') throw new Error('缺少 sw.js 或首頁');
      const files = ['/', ...Object.keys(rest).map((name) => `/${name}`)].sort();
      const version = createHash('sha256')
        .update(JSON.stringify(files))
        .update(page.source)
        .digest('hex')
        .slice(0, 16);
      worker.code = worker.code
        .replace('__FILES__', () => JSON.stringify(files))
        .replace('__VERSION__', () => JSON.stringify(version));
    },
  };
}
