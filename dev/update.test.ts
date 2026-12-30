/** 版本更新：依序提供兩個正式打包的版本，第二版的資料結構也不同 */
import { existsSync, mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { type BrowserContext, chromium, type Page, webkit } from 'playwright';
import { build } from 'vite';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { serviceWorker } from '../sw/plugin';

const folder = (name: string) => mkdtempSync(join(tmpdir(), `update-${name}-`));
const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
};
const versions: string[] = [];
let current = 0;
const server = createServer(async (req, res) => {
  const path = req.url === '/' ? '/index.html' : (req.url ?? '');
  if (path.startsWith('/api')) return res.writeHead(503).end();
  const body = await readFile(join(versions[current] ?? '', path)).catch(() => undefined);
  const type = TYPES[extname(path)] ?? 'application/octet-stream';
  res.writeHead(body ? 200 : 404, { 'Content-Type': type }).end(body);
});
let url: string;
let context: BrowserContext;
const errors: string[] = [];

/** 第二版標題不同，並多一次資料庫升級 */
const pack = async (next: boolean) => {
  const outDir = folder('build');
  await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'next-version',
        enforce: 'pre',
        transform(code, id) {
          const change = (from: string, to: string) => {
            if (!code.includes(from)) throw new Error(`找不到 ${from}`);
            return code.replace(from, to);
          };
          if (!next) return;
          if (id.endsWith('src/main.ts')) return change("'書庫'", "'書庫二'");
          if (id.endsWith('src/storage.ts'))
            return change(
              "tx.objectStore('sync').delete('cursor'),\n];",
              "tx.objectStore('sync').delete('cursor'),\n  (db) => void (db as any).createObjectStore('extra'),\n];",
            );
        },
      },
      serviceWorker(),
    ],
    build: { outDir },
  });
  return outDir;
};

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'production');
  versions.push(...(await Promise.all([pack(false), pack(true)])));
  vi.unstubAllEnvs();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  url = `http://localhost:${typeof address === 'object' && address?.port}/`;
}, 60_000);
afterAll(async () => {
  await context?.close();
  server.close();
});

const open = async () => {
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  return page;
};
const title = (page: Page) => page.locator('h1').first().textContent();
const notice = (page: Page) => page.getByText('有新版本', { exact: true });
const position = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('ebook');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const saved = await new Promise<{ fraction: number }[]>((resolve) => {
      const request = db.transaction('progress').objectStore('progress').getAll();
      request.onsuccess = () => resolve(request.result);
    });
    const { version } = db;
    db.close();
    return { version, fraction: saved[0]?.fraction };
  });
const check = (page: Page) =>
  page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));

test.for([
  { name: 'Chrome', type: chromium, options: { channel: 'chrome' } },
  { name: 'WebKit', type: webkit, options: {} },
])(
  '$name：閱讀時不打斷，按下更新才換新版，並保留書與位置',
  {
    timeout: 60_000,
  },
  async ({ name, type, options }, { skip }) => {
    skip(name === 'WebKit' && !existsSync(webkit.executablePath()), '沒有安裝 WebKit');
    current = 0;
    context = await type.launchPersistentContext(folder('profile'), {
      ...options,
      viewport: { width: 390, height: 844 },
    });
    const page = await open();
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    expect(await notice(page).count()).toBe(0); // 第一次安裝不是更新
    const buffer = Buffer.from('山高水長，日月如梭。'.repeat(2000));
    await page
      .locator('input[type=file]')
      .setInputFiles([{ name: '紅樓夢.txt', mimeType: 'text/plain', buffer }]);
    const book = page.locator('.tile:visible, .shelf__hero:visible').first();
    await book.click();
    await page.locator('.reader').waitFor();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(50);
    }

    // 閱讀途中有新版：下載好也不重新載入、不顯示
    current = 1;
    await page.evaluate(() => Object.assign(window, { same: true }));
    await check(page);
    const waiting = () =>
      page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting);
    await expect.poll(waiting, { timeout: 8000 }).toBe(true);
    await page.waitForTimeout(500);
    expect(await page.locator('.reader').isVisible()).toBe(true);
    expect(await notice(page).isVisible()).toBe(false);
    await page.goBack();
    await notice(page).waitFor();
    expect(await page.evaluate(() => 'same' in window)).toBe(true);
    const before = await position(page);
    expect(before.fraction).toBeGreaterThan(0);

    // 還有其他分頁時不換
    const other = await open();
    await notice(other).waitFor();
    expect(await title(other)).toBe('書庫');
    await page.getByRole('button', { name: '更新', exact: true }).click();
    await page.locator('.toast', { hasText: '請先關閉其他' }).waitFor();
    expect(await title(page)).toBe('書庫');
    await other.close();

    await page.getByRole('button', { name: '更新', exact: true }).click();
    await page.getByRole('heading', { name: '書庫二' }).waitFor();
    await book.waitFor();
    expect(await notice(page).count()).toBe(0);
    const after = await position(page);
    expect(after).toEqual({ version: before.version + 1, fraction: before.fraction });
    await book.click();
    await page.locator('.reader').waitFor();
    expect((await position(page)).fraction).toBe(before.fraction);
    expect(await page.evaluate(() => caches.keys())).toHaveLength(1); // 舊版已清掉
    await context.close();
    expect(errors).toEqual([]);
  },
);

test('關閉提示後，下次關掉所有視窗再開就是新版', { timeout: 60_000 }, async () => {
  current = 0;
  context = await chromium.launchPersistentContext(folder('profile'), { channel: 'chrome' });
  const page = await open();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  current = 1;
  await check(page);
  await page.getByRole('button', { name: '關閉：有新版本' }).click();
  await check(page);
  await page.waitForTimeout(300);
  expect(await notice(page).count()).toBe(0);
  const blank = await context.newPage();
  await page.close();
  await blank.waitForTimeout(500);
  expect(await title(await open())).toBe('書庫二');
  expect(errors).toEqual([]);
});
