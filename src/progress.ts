import type { Block, BookContent } from '../shared/book';
import type { TextPosition } from './reader';

export const textLength = (block: Block) =>
  'spans' in block ? block.spans.reduce((sum, span) => sum + span.text.length, 0) : 0;

/** 圖片與分隔線也算一個字，只有圖片的書才有進度 */
const weight = (block: Block) => textLength(block) + 1;

/** 以字數計算位置在全書的比例（0 到 1），與字級、螢幕尺寸無關，各裝置結果一致 */
export function progressScale({ chapters }: BookContent): (position: TextPosition) => number {
  const starts = [0];
  for (const { blocks } of chapters)
    starts.push(blocks.reduce((sum, b) => sum + weight(b), starts.at(-1) ?? 0));
  const total = starts.at(-1) || 1;
  return ({ chapter, block, offset }) => {
    const before = chapters[chapter]?.blocks.slice(0, block) ?? [];
    return (before.reduce((sum, b) => sum + weight(b), starts[chapter] ?? 0) + offset) / total;
  };
}

/**
 * 立即寫入最新的值。寫入途中又有新值時只保留最後一個，
 * 快速翻頁後關閉 app 才不會卡在還沒寫完的舊位置。
 */
export function latestWriter<T>(write: (value: T) => Promise<unknown>, onError: () => void) {
  let waiting: { value: T } | undefined;
  let writing = false;
  return async (value: T) => {
    waiting = { value };
    if (writing) return;
    writing = true;
    while (waiting) {
      const next = waiting.value;
      waiting = undefined;
      await write(next).catch(onError);
    }
    writing = false;
  };
}
