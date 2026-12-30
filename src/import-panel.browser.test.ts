import './styles/tokens.css';
import './styles/base.css';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { Parser } from './import';
import { importPanel } from './import-panel';
import { parsers } from './parsers';
import { createStorage } from './storage';

const storage = createStorage('import-panel');
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('.queue li')].map((li) => li.dataset.state);
const heading = () => document.querySelector('.queue h2')?.textContent;
const file = (name: string, text = '內容') => new File([text], name);

function dropFiles(files: File[], target: Element = document.body) {
  const dataTransfer = new DataTransfer();
  for (const f of files) dataTransfer.items.add(f);
  for (const type of ['dragover', 'drop']) {
    const event = new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true); // 否則瀏覽器會離開頁面
  }
}

// 面板與頁面同壽命，視窗上的監聽不會移除，所以整份測試共用一個
let txt: Parser | undefined;
const onImported = vi.fn();
const panel = importPanel({
  storage,
  parsers: {
    ...parsers,
    txt: async () => txt ?? ((await parsers.txt?.()) as Parser),
  },
  onImported,
});
beforeEach(async () => {
  txt = undefined;
  onImported.mockClear();
  document.body.replaceChildren(panel.el);
  for (const { book } of await storage.listBooks()) await storage.deleteBook(book.id);
});
afterEach(async () => {
  await vi.waitFor(() => expect(heading() ?? '').not.toContain('匯入中'));
});

/** 停在解析途中，直到放行或取消 */
function holdParser() {
  const releases: Array<() => void> = [];
  let active = 0;
  let most = 0;
  txt = async (_file, step) => {
    most = Math.max(most, ++active);
    try {
      await step(0.4);
      let open = false;
      releases.push(() => {
        open = true;
      });
      while (!open) {
        await new Promise((r) => setTimeout(r, 5));
        await step(0.4);
      }
    } finally {
      active--;
    }
    return {
      reflowable: true,
      content: {
        chapters: [{ title: '', blocks: [{ type: 'paragraph', spans: [{ text: 'x' }] }] }],
        toc: [],
      },
    };
  };
  return { releases, most: () => most };
}

test('一次匯入 10 本：逐本處理，失敗的不影響其他本，原因可閱讀', async () => {
  const names = ['一.txt', '二.md', '三.exe', '四.txt', '五.pdf', '六.md', '空.txt', '八.txt'];
  dropFiles([
    ...names.map((n) => file(n, { '空.txt': '', '五.pdf': '%PDF-1.7' }[n])),
    file('九.md'),
    file('十.txt'),
  ]);
  expect(heading()).toBe('匯入中　1／10');
  await vi.waitFor(() => expect(heading()).toBe('已匯入 7、失敗 3'), { timeout: 10_000 });
  expect(rows().filter((s) => s === 'failed')).toHaveLength(3);
  expect(document.body.textContent).toContain('不支援這種檔案');
  expect(document.body.textContent).toContain('檔案裡沒有可閱讀的內容');
  expect(await storage.listBooks()).toHaveLength(7);
  expect(onImported).toHaveBeenCalledTimes(7);
});

test('同時只解析一本，途中加入的檔案接在後面', async () => {
  const held = holdParser();
  dropFiles([file('一.txt'), file('二.txt')]);
  await vi.waitFor(() => expect(held.releases).toHaveLength(1));
  expect(rows()).toEqual(['running', 'waiting']);
  expect(document.querySelector('[role=progressbar]')?.ariaValueNow).toBe('40');
  dropFiles([file('三.txt')]);
  expect(rows()).toEqual(['running', 'waiting', 'waiting']);
  for (const n of [1, 2, 3]) {
    await vi.waitFor(() => expect(held.releases).toHaveLength(n));
    held.releases[n - 1]?.();
  }
  await vi.waitFor(() => expect(heading()).toBe('已匯入 3'));
  expect(held.most()).toBe(1);
  // 下一批會取代已完成的清單
  txt = undefined;
  dropFiles([file('四.txt')]);
  expect(rows()).toHaveLength(1);
});

test('可用鍵盤選檔與取消，取消的書不留資料，焦點不遺失', async () => {
  const held = holdParser();
  const input = document.querySelector('input') as HTMLInputElement;
  const picker = vi.spyOn(input, 'click').mockImplementation(() => {});
  await userEvent.keyboard('{Tab}');
  expect(document.activeElement?.className).toBe('drop');
  await userEvent.keyboard('{Enter}');
  expect(picker).toHaveBeenCalledOnce();
  picker.mockRestore();

  await userEvent.upload(input, [file('一.txt'), file('二.txt'), file('三.txt')]);
  await vi.waitFor(() => expect(held.releases).toHaveLength(1));
  await userEvent.keyboard('{Tab}{Tab}');
  expect(document.activeElement).toHaveAccessibleName('取消匯入 二.txt');
  await userEvent.keyboard('{Enter}');
  expect(rows()).toEqual(['running', 'cancelled', 'waiting']);
  expect(document.activeElement?.tagName).toBe('LI');
  await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
  expect(document.activeElement).toHaveAccessibleName('取消匯入 一.txt');
  await userEvent.keyboard('{Enter}');
  await vi.waitFor(() => expect(held.releases).toHaveLength(2));
  held.releases[1]?.();
  await vi.waitFor(() => expect(heading()).toBe('已匯入 1、取消 2'));
  expect((await storage.listBooks()).map((b) => b.book.title)).toEqual(['三']);
});

test('匯入途中離開頁面會先詢問，結束後不再詢問', async () => {
  const leave = () => !dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const held = holdParser();
  dropFiles([file('一.txt')]);
  await vi.waitFor(() => expect(held.releases).toHaveLength(1));
  expect(leave()).toBe(true);
  held.releases[0]?.();
  await vi.waitFor(() => expect(heading()).toBe('已匯入 1'));
  expect(leave()).toBe(false);
});

test('檔名只當文字，也會朗讀結果；拖曳的不是檔案時不處理', async () => {
  dropFiles([file('<img src=x>.exe')]);
  await vi.waitFor(() =>
    expect(document.querySelector('[role=status]')?.textContent).toContain(
      '<img src=x>.exe 匯入失敗',
    ),
  );
  expect(document.querySelector('img')).toBeNull();
  const event = new DragEvent('drop', { dataTransfer: new DataTransfer(), cancelable: true });
  dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
});
