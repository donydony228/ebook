import type { Block, BookContent, Position, Progress } from '../shared/book';
import type { TextPosition } from './reader';

export const textLength = (block: Block) =>
  'spans' in block ? block.spans.reduce((sum, span) => sum + span.text.length, 0) : 0;

/** 圖片與分隔線也算一個字，只有圖片的書才有進度 */
const weight = (block: Block) => textLength(block) + 1;

/** 以字數換算位置與全書的比例（0 到 1），與字級、螢幕尺寸無關，各裝置結果一致 */
export function progressScale({ chapters }: BookContent) {
  const starts = [0];
  for (const { blocks } of chapters)
    starts.push(blocks.reduce((sum, b) => sum + weight(b), starts.at(-1) ?? 0));
  const total = starts.at(-1) || 1;
  return {
    fractionOf({ chapter, block, offset }: TextPosition): number {
      const before = chapters[chapter]?.blocks.slice(0, block) ?? [];
      return (before.reduce((sum, b) => sum + weight(b), starts[chapter] ?? 0) + offset) / total;
    },
    /** 比例所在的字；1 為全書最後一個字 */
    positionAt(fraction: number): TextPosition {
      const target = Math.round(fraction * total);
      // 沒有內容的章節起點與下一章相同，取後面的；1 則落在最後一章
      const chapter = Math.max(
        0,
        starts.slice(0, chapters.length).findLastIndex((start) => start <= target),
      );
      const blocks = chapters[chapter]?.blocks ?? [];
      let rest = target - (starts[chapter] ?? 0);
      let block = 0;
      for (const b of blocks.slice(0, -1)) {
        if (rest < weight(b)) break;
        rest -= weight(b);
        block++;
      }
      const found = blocks[block];
      const length = found ? textLength(found) : 0;
      return { kind: 'text', chapter, block, offset: Math.min(rest, Math.max(0, length - 1)) };
    },
  };
}

/**
 * 立即寫入最新的值。寫入途中又有新值時只保留最後一個，
 * 快速翻頁後關閉 app 才不會卡在還沒寫完的舊位置。
 * 回傳的 Promise 在最新的值也寫完後才完成。
 */
export function latestWriter<T>(write: (value: T) => Promise<unknown>, onError: () => void) {
  let waiting: { value: T } | undefined;
  let writing: Promise<void> | undefined;
  async function writeAll() {
    while (waiting) {
      const next = waiting.value;
      waiting = undefined;
      await write(next).catch(onError);
    }
    writing = undefined;
  }
  return (value: T): Promise<void> => {
    waiting = { value };
    writing ??= writeAll();
    return writing;
  };
}

/**
 * 閱讀期間判斷雲端送來的進度是否來自其他裝置，且比開始閱讀時更新。
 * 不能只和目前的進度比：剛回到 app 就翻頁時，自己的時間已經比較晚，其他裝置的位置會被忽略。
 * since 為開始閱讀時已知的進度時間。
 */
export function remoteProgress(since: number) {
  const key = (p: Position) =>
    p.kind === 'page' ? `${p.page}` : `${p.chapter}/${p.block}/${p.offset}`;
  /** 自己走過的位置；送出後雲端會再傳回來 */
  const own = new Set<string>();
  return {
    moved(position: Position) {
      own.add(key(position));
    },
    /** 離開後又回到 app，readAt 為目前保存的進度時間 */
    resumed(readAt: number) {
      since = readAt;
      own.clear();
    },
    /** 同一筆進度只會回報一次 */
    isNewer({ position, readAt }: Progress): boolean {
      if (readAt <= since || own.has(key(position))) return false;
      since = readAt;
      return true;
    },
  };
}
