import { expect, test } from 'vitest';
import { importBook, type Parser } from './import';
import { createStorage } from './storage';

const busy = (ms: number) => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};
const parser: Parser = async (_file, step) => {
  for (let i = 0; i < 300; i++) {
    busy(2);
    await step(i / 300);
  }
  return {
    reflowable: true,
    content: { chapters: [{ title: '', blocks: [{ type: 'divider' }] }], toc: [] },
  };
};
const start = (signal?: AbortSignal) =>
  importBook(new File(['x'], '長篇.txt'), {
    storage: createStorage('import-browser'),
    parsers: { txt: async () => parser },
    signal,
  });

test('解析大量內容時畫面持續更新', async () => {
  let frames = 0;
  let running = true;
  const count = () => {
    frames++;
    if (running) requestAnimationFrame(count);
  };
  requestAnimationFrame(count);
  await start(); // 至少 600 毫秒的運算；完全沒有讓出時只會有一兩個畫面
  running = false;
  expect(frames).toBeGreaterThan(10);
});

test('解析途中按取消會立刻停止', async () => {
  const controller = new AbortController();
  const cancel = document.createElement('button');
  let clicked = 0;
  cancel.onclick = () => {
    clicked = performance.now();
    controller.abort();
  };
  setTimeout(() => cancel.click(), 100);
  await expect(start(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(performance.now() - clicked).toBeLessThan(100);
});
