/** 離線開啟：用正式打包的檔案，關掉伺服器後重新啟動瀏覽器 */
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BrowserContext, chromium, type Page, webkit } from 'playwright';
import { build, preview } from 'vite';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { makeEpub, xhtml } from '../src/parsers/epub-sample';
import { makePdf, typeset } from '../src/parsers/pdf-sample';
import { serviceWorker } from '../sw/plugin';
import { startServer } from './test-server';

const folder = (name: string) => mkdtempSync(join(tmpdir(), `offline-${name}-`));
const cleanups: (() => Promise<unknown>)[] = [];
let outDir: string;
let api: { origin: string; cookie: string };

beforeAll(async () => {
  outDir = folder('build');
  vi.stubEnv('NODE_ENV', 'production'); // 否則不是正式版，不會註冊 service worker
  await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [serviceWorker()],
    build: { outDir },
  });
  vi.unstubAllEnvs();
  const { mf, cookie } = await startServer();
  cleanups.push(() => mf.dispose());
  api = { origin: (await mf.ready).origin, cookie };
}, 60_000);
afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
}, 30_000);

/** pages：指定路徑改回傳這段 HTML */
async function serve(pages: Record<string, string> = {}) {
  const server = await preview({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'override',
        configurePreviewServer({ middlewares }) {
          middlewares.use((req, res, next) => {
            const page = pages[req.url ?? ''];
            if (page === undefined) return next();
            res.setHeader('Content-Type', 'text/html').end(page);
          });
        },
      },
    ],
    build: { outDir },
    preview: {
      port: 0,
      proxy: {
        '/api': {
          target: api.origin,
          changeOrigin: true,
          headers: { Origin: api.origin, Cookie: api.cookie },
        },
      },
    },
  });
  return { url: server.resolvedUrls?.local[0] ?? '', close: () => server.close() };
}
/** 快取裡的所有網址 */
const cached = (page: Page) =>
  page.evaluate(async () => {
    const found: string[] = [];
    for (const name of await caches.keys())
      for (const request of await (await caches.open(name)).keys())
        found.push(new URL(request.url).pathname);
    return found;
  });
const ready = (page: Page) =>
  page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated', null, {
    timeout: 10_000,
  });
const tile = (page: Page, title: string) =>
  page.locator('.tile:visible, .shelf__hero:visible').filter({ hasText: title });

const text = (name: string) =>
  Array.from({ length: 40 }, (_, i) => `${name} 第 ${i + 1} 段，山高水長。`);
const browsers = [
  { name: 'Chrome', type: chromium, options: { channel: 'chrome' } },
  { name: 'WebKit', type: webkit, options: {} },
];

test.for(browsers)(
  '$name：關掉伺服器並重新啟動後，讀得完已下載的書',
  {
    timeout: 90_000,
  },
  async ({ name, type, options }, { skip }) => {
    skip(name === 'WebKit' && !existsSync(webkit.executablePath()), '沒有安裝 WebKit');
    const profile = folder(name);
    const errors: string[] = [];
    let context: BrowserContext | undefined;
    const open = async (url: string) => {
      context = await type.launchPersistentContext(profile, {
        ...options,
        viewport: { width: 390, height: 844 },
      });
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(url);
      return page;
    };
    try {
      const site = await serve();
      let page = await open(site.url);
      const files: [string, Blob][] = [
        [`${name} 純文字.txt`, new Blob([text('純文字').join('\n\n')])],
        [
          'a.epub',
          await makeEpub(
            {
              '1.xhtml': xhtml(
                text('電子書')
                  .map((p) => `<p>${p}</p>`)
                  .join(''),
              ),
            },
            { metadata: `<dc:title>${name} 電子書</dc:title>` },
          ),
        ],
        // 沒有內嵌字體，原頁模式需要額外的對照表；用英文字母，沒有中文字體的 CI 也畫得出來
        [
          'b.pdf',
          makePdf({
            pages: typeset(text('文件')),
            info: { title: `${name} 文件` },
            big5: { hex: '4142434445464748' },
          }),
        ],
      ];
      await page.locator('input[type=file]').setInputFiles(
        await Promise.all(
          files.map(async ([name, blob]) => ({
            name,
            mimeType: blob.type,
            buffer: Buffer.from(await blob.arrayBuffer()),
          })),
        ),
      );
      // 指定書名：雲端可能已有前一個瀏覽器匯入的書
      for (const title of ['純文字', '電子書', '文件'])
        await tile(page, `${name} ${title}`).waitFor({ timeout: 20_000 });
      await page.locator('.sync--synced').waitFor();
      await ready(page);
      const paths = await cached(page);
      expect(paths).toContain('/');
      expect(paths.length).toBeGreaterThan(170);
      expect(paths.filter((path) => path.startsWith('/api'))).toEqual([]);

      await context?.close();
      await site.close();
      await expect(fetch(site.url)).rejects.toThrow(); // 伺服器真的關了

      page = await open(site.url);
      await page.locator('.sync--offline').waitFor();
      for (const [title, last] of [
        ['純文字', '純文字 第 40 段'],
        ['電子書', '電子書 第 40 段'],
      ] as const) {
        await tile(page, `${name} ${title}`).click();
        await page.locator('.reader').waitFor();
        await page.keyboard.press('End');
        await expect.poll(() => page.locator('.reader').innerText()).toContain(last);
        await page.goBack();
      }
      // 原頁模式另外需要 PDF.js、它的 worker 與中文對照表
      await tile(page, `${name} 文件`).click();
      await page.locator('.reader').waitFor();
      await page
        .getByRole('button', { name: '原頁模式', includeHidden: true })
        .dispatchEvent('click');
      const inked = () =>
        page.evaluate(() => {
          const canvas = document.querySelector<HTMLCanvasElement>('.reader canvas');
          const pixels = canvas?.width
            ? canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data
            : undefined;
          return pixels?.some((value, i) => i % 4 === 0 && value < 100 && pixels[i + 3] === 255);
        });
      await expect.poll(inked, { timeout: 10_000 }).toBe(true);
      await page.goBack();

      // 前一個瀏覽器匯入的書，這裡還沒下載
      const other = tile(page, '未下載').first();
      if (await other.count()) {
        await other.click();
        await page.locator('.toast', { hasText: '目前無法連線。連線後再點一次' }).waitFor();
      }
      expect(errors).toEqual([]);
    } finally {
      await context?.close();
    }
  },
);

test('檔案缺漏或版本不一致時不啟用，頁面仍可使用', { timeout: 30_000 }, async () => {
  const html = readFileSync(join(outDir, 'index.html'), 'utf8');
  const asset = readdirSync(join(outDir, 'assets')).find((name) => name.endsWith('.bcmap'));
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    for (const pages of [
      { [`/assets/${asset}`]: html }, // Cloudflare 找不到檔案時會回首頁
      { '/': html.replace('</head>', '<link href="/assets/newer.css"></head>') },
    ]) {
      const site = await serve(pages);
      const page = await browser.newPage();
      await page.goto(site.url);
      const state = await page.evaluate(async () => {
        const { installing, active } = await navigator.serviceWorker.register('/sw.js');
        if (!installing) return active?.state ?? 'redundant'; // 已經結束
        return new Promise((resolve) => {
          installing.addEventListener('statechange', () => resolve(installing.state));
        });
      });
      expect(state).toBe('redundant');
      expect(await page.locator('h1').textContent()).toBe('書庫');
      await page.close();
      await site.close();
    }
  } finally {
    await browser.close();
  }
});
