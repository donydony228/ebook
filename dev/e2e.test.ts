/**
 * 雙裝置同步：電腦用 Chrome，手機用 WebKit（沒有安裝時改用手機尺寸的 Chrome），各有獨立的書庫。
 * 預設連本機的 Worker。設定 E2E_URL 與 E2E_PROFILE（已解鎖的 Chrome 設定檔資料夾）則改連正式環境。
 * 只操作自己匯入的書，結束時從雲端刪除。
 */
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BrowserContext, chromium, type Page, webkit } from 'playwright';
import { createServer } from 'vite';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Book, BookContent, Progress } from '../shared/book';
import { makeEpub, xhtml } from '../src/parsers/epub-sample';
import { makePdf, typeset } from '../src/parsers/pdf-sample';
import { startServer } from './test-server';

const { E2E_URL, E2E_PROFILE } = process.env;
const tag = `同步測試 ${Date.now()}`;
const titles = ['TXT', 'EPUB', 'PDF'].map((format) => `${tag} ${format}`);
const text = (format: string) =>
  Array.from(
    { length: 80 },
    (_, i) => `${format} 第 ${i + 1} 段。${'山高水長，日月如梭。'.repeat(8)}`,
  );

const cleanups: (() => Promise<unknown>)[] = [];
let pc: Page;
let phone: Page;
const errors: string[] = [];

/** 不經過 app，直接讀取裝置端書庫裡的測試書 */
interface Item {
  book: Book;
  content?: BookContent;
  progress?: Progress;
}
async function library(page: Page): Promise<Record<string, Item>> {
  const items = await page.evaluate(async (tag) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('ebook');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const all = <T>(name: string) =>
      new Promise<T[]>((resolve, reject) => {
        const request = db.transaction(name).objectStore(name).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const contents = await all<BookContent & { bookId: string }>('content');
    const progress = await all<Progress>('progress');
    const books = (await all<Book>('books')).filter((book) => book.title.startsWith(tag));
    db.close();
    return books.map((book) => ({
      book,
      content: contents.find((c) => c.bookId === book.id),
      progress: progress.find((p) => p.bookId === book.id),
    }));
  }, tag);
  return Object.fromEntries(items.map((item) => [item.book.title, item as Item]));
}
const find = async (page: Page, title: string) => (await library(page))[title];
const fraction = async (page: Page, title: string) => (await find(page, title))?.progress?.fraction;

const eventually = <T>(read: () => Promise<T>) =>
  expect.poll(read, { timeout: 30_000, interval: 200 });
/** 等同切回 app，會立即同步 */
const resume = (page: Page) =>
  page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));
const status = (page: Page) => page.locator('.sync').textContent();
/** 手機上最近讀的書只出現在「繼續閱讀」 */
const tile = (page: Page, title: string) =>
  page.locator('.tile:visible, .shelf__hero:visible').filter({ hasText: title });

async function read(page: Page, title: string, pages: number) {
  await tile(page, title).click();
  await page.locator('.reader').waitFor();
  for (let i = 0; i < pages; i++) {
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(50);
  }
  await page.goBack();
  await tile(page, title).waitFor();
}
async function menu(page: Page, title: string, action: string) {
  await page
    .locator('.shelf__more:visible')
    .and(page.getByLabel(`更多：${title}`))
    .click();
  await page.getByRole('button', { name: action }).click();
}
async function remove(page: Page, title: string, answer = '永久刪除') {
  await menu(page, title, '刪除書籍');
  await page.getByRole('heading', { name: `刪除《${title}》？` }).waitFor();
  await page.getByRole('button', { name: answer }).click();
}
/** 上傳與下載書籍的檔案 */
const FILES = '**/api/books/*/files/*';
const usage = (page: Page) =>
  page.evaluate(async () => (await (await fetch('/api/usage')).json()).usedBytes as number);

beforeAll(async () => {
  let url = E2E_URL;
  if (!url) {
    const { mf, cookie } = await startServer();
    cleanups.push(() => mf.dispose());
    const { origin } = await mf.ready;
    const site = await createServer({
      configFile: false,
      logLevel: 'silent',
      cacheDir: mkdtempSync(join(tmpdir(), 'e2e-vite-')),
      server: {
        port: 0,
        proxy: {
          '/api': {
            target: origin,
            changeOrigin: true,
            headers: { Origin: origin, Cookie: cookie },
          },
        },
      },
    });
    cleanups.push(() => site.close());
    await site.listen();
    url = site.resolvedUrls?.local[0] ?? '';
  }
  const start = async (kind: 'pc' | 'phone', cookies?: BrowserContext) => {
    const profile = kind === 'pc' && E2E_PROFILE;
    const safari = kind === 'phone' && existsSync(webkit.executablePath());
    const context = await (safari ? webkit : chromium).launchPersistentContext(
      profile || mkdtempSync(join(tmpdir(), 'e2e-')), // WebKit 的無痕模式不能存檔案
      {
        // WebKit 的請求經過 service worker 時，page.route 攔不到
        ...(safari ? { serviceWorkers: 'block' as const } : { channel: 'chrome' }),
        ...(kind === 'pc'
          ? { viewport: { width: 1280, height: 800 } }
          : { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }),
      },
    );
    cleanups.push(() => context.close());
    if (cookies) await context.addCookies(await cookies.cookies());
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`${kind}: ${error.message}`));
    await page.goto(url);
    await page.locator('.sync--synced').waitFor();
    return page;
  };
  pc = await start('pc');
  phone = await start('phone', E2E_URL ? pc.context() : undefined);
}, 120_000);

afterAll(async () => {
  // 測試中途失敗時，也不在雲端留下測試書
  if (E2E_URL && pc)
    for (const { book } of Object.values(await library(pc)))
      await pc.evaluate((id) => fetch(`/api/books/${id}`, { method: 'DELETE' }), book.id);
  for (const cleanup of cleanups.reverse()) await cleanup();
}, 60_000);

test('匯入、下載、進度、斷線補傳、修改與刪除，在兩台裝置一致', { timeout: 180_000 }, async () => {
  const [TXT, EPUB, PDF] = titles as [string, string, string];
  const before = await usage(pc);

  // 電腦匯入三類格式，手機看得到但還沒下載
  const epub = await makeEpub(
    {
      '1.xhtml': xhtml(
        text('EPUB')
          .map((p) => `<p>${p}</p>`)
          .join(''),
      ),
    },
    { metadata: `<dc:title>${EPUB}</dc:title>` },
  );
  const pdf = makePdf({ pages: typeset(text('PDF')), info: { title: PDF } });
  const files: [string, string, Blob][] = [
    [`${TXT}.txt`, 'text/plain', new Blob([text('TXT').join('\n\n')])],
    ['book.epub', 'application/epub+zip', epub],
    ['book.pdf', 'application/pdf', pdf],
  ];
  await pc.route(FILES, (route) => route.abort());
  await pc.locator('input[type=file]').setInputFiles(
    await Promise.all(
      files.map(async ([name, mimeType, blob]) => ({
        name,
        mimeType,
        buffer: Buffer.from(await blob.arrayBuffer()),
      })),
    ),
  );
  await eventually(async () => Object.keys(await library(pc)).sort()).toEqual([...titles].sort());
  // 還沒上傳完成時不能移除下載，這是唯一一份
  await menu(pc, TXT, '移除下載');
  await pc.locator('.toast', { hasText: '還沒上傳到雲端' }).waitFor();
  expect((await find(pc, TXT))?.content).toBeDefined();
  await pc.unroute(FILES);
  await pc.locator('.sync').click();
  await pc.getByRole('button', { name: /^(再試一次|立即同步)$/ }).click();
  await pc.getByRole('button', { name: '關閉' }).click();
  await eventually(() => status(pc)).toBe('已同步');
  await resume(phone);
  await eventually(async () => Object.keys(await library(phone)).sort()).toEqual(
    [...titles].sort(),
  );
  for (const title of titles) expect(await tile(phone, title).textContent()).toContain('未下載');

  // 手機下載後，內容與電腦解析的完全相同，也真的顯示在畫面上
  for (const title of titles) {
    await tile(phone, title).click();
    await phone.locator('.reader').waitFor();
    await eventually(() => phone.locator('.reader').innerText()).toContain('第 1 段。山高水長');
    await phone.goBack();
    const [a, b] = [await find(pc, title), await find(phone, title)];
    expect(b?.content?.chapters.flatMap((c) => c.blocks)).toHaveLength(80);
    expect(b?.content).toEqual(a?.content);
    expect(b?.book).toEqual(a?.book);
  }

  // 進度：手機到電腦，再由電腦到手機
  await read(phone, EPUB, 5);
  const first = await fraction(phone, EPUB);
  expect(first).toBeGreaterThan(0);
  await eventually(() => status(phone)).toBe('已同步');
  await resume(pc);
  await eventually(() => fraction(pc, EPUB)).toBe(first);
  // 寫入較慢時，關書後也要送出最後一頁
  await pc.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      const until = performance.now() + 300;
      const wait = () => {
        if (performance.now() < until) this.count().onsuccess = wait;
      };
      if (this.name === 'progress') wait();
      return request;
    };
  });
  await read(pc, EPUB, 3);
  await pc.waitForTimeout(1000); // 等最後一頁寫入

  const second = await fraction(pc, EPUB);
  expect(second).toBeGreaterThan(first ?? 1);
  await eventually(() => status(pc)).toBe('已同步');
  await resume(phone);
  await eventually(() => fraction(phone, EPUB)).toBe(second);

  // 移除下載：書與進度都還在，重新下載後從原位置繼續
  await menu(phone, EPUB, '移除下載');
  await tile(phone, EPUB).filter({ hasText: '未下載' }).waitFor();
  expect(await find(phone, EPUB)).toMatchObject({ progress: { fraction: second } });
  expect((await find(phone, EPUB))?.content).toBeUndefined();
  // 下載途中取消，再試時中斷，最後完成
  let arrived = 0;
  await phone.route(FILES, () => void arrived++); // 不回應
  await menu(phone, EPUB, '下載到這台裝置');
  await eventually(async () => arrived).toBeGreaterThan(0);
  await menu(phone, EPUB, '取消下載');
  await tile(phone, EPUB).filter({ hasText: '未下載' }).waitFor();
  await phone.unroute(FILES);
  await phone.route(FILES, (route) => route.abort());
  await menu(phone, EPUB, '下載到這台裝置');
  await phone.locator('.toast', { hasText: '從中斷處繼續下載' }).waitFor();
  expect((await find(phone, EPUB))?.content).toBeUndefined();
  await phone.unroute(FILES);
  await menu(phone, EPUB, '下載到這台裝置');
  await eventually(async () => (await find(phone, EPUB))?.content).toEqual(
    (await find(pc, EPUB))?.content,
  );
  expect(await phone.locator('.reader').count()).toBe(0); // 只下載，不開啟
  expect(await fraction(phone, EPUB)).toBe(second);

  // 手機離線閱讀，恢復連線後自動補傳
  await phone.context().setOffline(true);
  await read(phone, PDF, 4);
  await eventually(() => status(phone)).toBe('離線');
  const offline = await fraction(phone, PDF);
  expect(offline).toBeGreaterThan(0);
  await resume(pc);
  await phone.context().setOffline(false);
  await eventually(() => status(phone)).toBe('已同步');
  await resume(pc);
  await eventually(() => fraction(pc, PDF)).toBe(offline);

  // 離線修改書名，之後同步
  const renamed = `${tag} 改名`;
  await phone.context().setOffline(true); // 離線也能修改
  await phone.getByRole('button', { name: `更多：${TXT}` }).click();
  await phone.getByRole('button', { name: '編輯書籍資訊' }).click();
  await phone.getByLabel('書名').fill(renamed);
  await phone.getByRole('button', { name: '儲存' }).click();
  await tile(phone, renamed).waitFor();
  await phone.context().setOffline(false);
  await eventually(() => status(phone)).toBe('已同步');
  for (const page of [pc, phone]) {
    await resume(page);
    await tile(page, renamed).waitFor();
  }

  // 取消刪除，什麼都不變
  const unchanged = await library(pc);
  await remove(pc, EPUB, '取消');
  expect(await library(pc)).toEqual(unchanged);

  // 電腦離線刪除：先從本機移除，連線後手機正在閱讀的這本也會關閉
  await tile(phone, EPUB).click();
  await phone.locator('.reader').waitFor();
  await pc.context().setOffline(true);
  await remove(pc, EPUB);
  await tile(pc, EPUB).waitFor({ state: 'detached' });
  await pc.locator('.toast', { hasText: '連線後會從雲端和其他裝置移除' }).waitFor();
  await eventually(() => status(pc)).toBe('離線');
  await resume(phone);
  expect(await find(phone, EPUB)).toBeDefined();
  await pc.context().setOffline(false);
  await eventually(() => status(pc)).toBe('已同步');
  await resume(phone);
  await phone.locator('.reader').waitFor({ state: 'detached' });
  for (const title of [renamed, PDF]) await remove(phone, title);
  await eventually(() => usage(pc)).toBe(before); // 立即送出，雲端檔案也清掉了
  for (const page of [phone, pc]) {
    await resume(page);
    await eventually(() => library(page)).toEqual({});
    await eventually(() => status(page)).toBe('已同步');
  }
  expect(errors).toEqual([]);
});
