import { expect, test } from 'vitest';
import type { Block } from '../shared/book';
import { latestWriter, progressScale, remoteProgress } from './progress';

const p = (n: number): Block => ({
  type: 'paragraph',
  spans: [{ text: '字'.repeat(n - 1) }, { text: '尾', bold: true }],
});
const image: Block = { type: 'image', imageId: '1', alt: '' };
const at = (chapter: number, block: number, offset = 0) =>
  ({ kind: 'text', chapter, block, offset }) as const;

test('依字數計算全書比例，隨位置遞增', () => {
  const { fractionOf: scale, positionAt } = progressScale({
    chapters: [
      { title: '', blocks: [p(49), image, p(48)] }, // 50 + 1 + 49
      { title: '', blocks: [] },
      { title: '', blocks: [p(99)] }, // 100
    ],
    toc: [],
  });
  expect(scale(at(0, 0))).toBe(0);
  expect(scale(at(0, 0, 20))).toBe(0.1);
  expect(scale(at(0, 1))).toBe(0.25);
  expect(scale(at(0, 2))).toBe(0.255);
  expect(scale(at(1, 0))).toBe(0.5);
  expect(scale(at(2, 0, 50))).toBe(0.75);

  // 反向換算
  expect(positionAt(0)).toEqual(at(0, 0));
  expect(positionAt(0.1)).toEqual(at(0, 0, 20));
  expect(positionAt(0.25)).toEqual(at(0, 1)); // 圖片
  expect(positionAt(0.5)).toEqual(at(2, 0)); // 略過沒有內容的章節
  expect(positionAt(0.75)).toEqual(at(2, 0, 50));
  expect(positionAt(1)).toEqual(at(2, 0, 98)); // 最後一個字，不超出

  const empty = progressScale({ chapters: [], toc: [] });
  expect(empty.fractionOf(at(0, 0))).toBe(0);
  expect(empty.positionAt(1)).toMatchObject({ chapter: 0, block: 0 });
  const blankEnd = progressScale({
    chapters: [
      { title: '', blocks: [p(9)] },
      { title: '', blocks: [] },
    ],
    toc: [],
  });
  expect(blankEnd.positionAt(1)).toMatchObject({ chapter: 1, block: 0 });
});

test('寫入途中只保留最新的值，失敗後仍可繼續', async () => {
  const written: number[] = [];
  const finish: Array<(ok: boolean) => void> = [];
  let errors = 0;
  const save = latestWriter(
    (value: number) => {
      written.push(value);
      return new Promise<void>((resolve, reject) => {
        finish.push((ok) => (ok ? resolve() : reject(new Error())));
      });
    },
    () => errors++,
  );
  const tick = () => new Promise((r) => setTimeout(r));
  let saved = false;
  save(1);
  save(2);
  save(3);
  save(4).then(() => {
    saved = true;
  });
  expect(written).toEqual([1]); // 第一筆立即寫入
  finish[0]?.(false);
  await tick();
  expect(written).toEqual([1, 4]);
  expect(saved).toBe(false); // 最新的值還沒寫完
  finish[1]?.(true);
  await tick();
  expect(saved).toBe(true);
  save(5);
  expect(written).toEqual([1, 4, 5]);
  expect(errors).toBe(1);
});

test('只回報其他裝置較新的進度，且同一筆只回報一次', () => {
  const from = (offset: number, readAt: number) => ({
    bookId: 'a',
    position: at(0, 0, offset),
    fraction: 0,
    readAt,
  });
  const remote = remoteProgress(100);
  expect(remote.isNewer(from(1, 100))).toBe(false); // 開書時已知
  remote.moved(at(0, 0, 5));
  remote.moved(at(0, 0, 6));
  expect(remote.isNewer(from(5, 200))).toBe(false); // 自己送出的
  expect(remote.isNewer(from(9, 150))).toBe(true); // 其他裝置的，即使剛才已經翻頁
  expect(remote.isNewer(from(9, 150))).toBe(false);
  expect(remote.isNewer(from(8, 120))).toBe(false);

  // 離開期間其他裝置讀到自己走過的位置，也要回報
  remote.resumed(300);
  expect(remote.isNewer(from(6, 300))).toBe(false);
  expect(remote.isNewer(from(5, 400))).toBe(true);
  // 原頁與重排的位置不混淆
  remote.moved({ kind: 'page', page: 3 });
  expect(remote.isNewer({ ...from(0, 500), position: { kind: 'page', page: 3 } })).toBe(false);
  expect(remote.isNewer({ ...from(0, 500), position: at(3, 0, 0) })).toBe(true);
});
