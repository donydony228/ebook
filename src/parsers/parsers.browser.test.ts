import { expect, test } from 'vitest';
import { importBook } from '../import';
import { createStorage } from '../storage';
import { parsers } from './index';

test('從檔案匯入到書庫，大檔案解析時畫面不凍結', async () => {
  const storage = createStorage('parsers-browser');
  const line = `　　${'很久以前，有一個人住在這裡。'.repeat(8)}\n`;
  const chapter = (n: number) => `第${n}章 開始\n${line.repeat(100)}`;
  const text = Array.from({ length: 300 }, (_, i) => chapter(i + 1)).join(''); // 約 10 MB
  let longest = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 0);
  const book = await importBook(new File([text], '長篇.txt'), { storage, parsers });
  clearInterval(timer);
  expect(book).toMatchObject({ title: '長篇', format: 'txt' });
  const content = await storage.getContent(book.id);
  expect(content?.toc).toHaveLength(300);
  expect(longest).toBeLessThan(500);

  const note = await importBook(new File(['# 筆記\n\n**重點**'], 'a.md'), { storage, parsers });
  expect(note).toMatchObject({ title: 'a', format: 'md' });
});
