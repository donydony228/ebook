// PDF 只有「某個字畫在某處」，沒有段落。這裡依位置重組成行與段落。
// 不處理多欄與表格：整頁由上而下、由左而右讀。
import type { Block } from '../../shared/book';
import { headingLevel } from './text';

/** 座標已轉成閱讀方向：x 沿著行，y 由第一行往後遞增。直排也一樣 */
export interface Item {
  text: string;
  x: number;
  y: number;
  width: number;
  size: number;
}
export interface Line {
  text: string;
  start: number;
  end: number;
  y: number;
  size: number;
}
/** 書籤。y 為 null 時代表只知道在哪一頁 */
export interface Mark {
  title: string;
  /** 最上層為 0 */
  depth: number;
  page: number;
  y: number | null;
}

const WIDE = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/;
const LATIN_START = /^[^\s\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]+/;
/** 目錄頁的「第一章……12」 */
const LEADER = /(?:[.．·•‧]\s*){3,}\d*\s*$|…+\s*\d+\s*$/;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** 直排專用的標點（如 ︐﹁）還原成一般標點 */
function upright(char: string): string {
  const plain = char.normalize('NFKC').replace('...', '…').replace('..', '‥');
  return /^[!-~]$/.test(plain) ? String.fromCharCode(plain.charCodeAt(0) + 0xfee0) : plain;
}

/** 部首與相容字看起來相同，卻是不同的字碼；換成一般的字才搜尋得到 */
export const normalize = (text: string) =>
  text
    .replace(/[\ufe10-\ufe19\ufe30-\ufe44\ufe47\ufe48]/g, upright)
    .replace(/[\u2e80-\u2fdf\uf900-\ufaff\ufb00-\ufb06]/g, (c) => c.normalize('NFKC'))
    // biome-ignore lint/suspicious/noControlCharactersInRegex: 清除無法顯示的控制字元
    .replace(/[\0-\x1f\x7f]/g, ' ');

/** 依位置排序，不依賴檔案內的先後順序 */
export function toLines(items: Item[]): Line[] {
  const visible = items
    .filter((i) => i.size > 0 && (i.text.trim() || i.width > 0))
    .sort((a, b) => a.y - b.y);
  const rows: { y: number; size: number; items: Item[] }[] = [];
  for (const item of visible) {
    const row = rows.at(-1);
    // 上標與註號和同一行的字略有高低差
    if (row && item.y - row.y <= Math.max(row.size, item.size) * 0.5) {
      row.items.push(item);
      if (item.size > row.size) Object.assign(row, { y: item.y, size: item.size });
    } else rows.push({ y: item.y, size: item.size, items: [item] });
  }
  return rows.flatMap(({ y, size, items }) => {
    items.sort((a, b) => a.x - b.x);
    let text = '';
    const printed = items.filter((i) => i.text.trim());
    const start = printed[0]?.x ?? 0;
    let end = start;
    let blank = false; // 檔案裡有獨立的空格
    for (const item of items) {
      if (!item.text.trim()) {
        blank = true;
        continue;
      }
      const gap = item.x - end;
      const sides = [text.slice(-1), item.text.charAt(0)].filter((c) => WIDE.test(c)).length;
      // 左右對齊會拉開中文字距，所以中文之間要空得夠大才算空格
      if (text && ((blank && sides < 2) || gap > item.size * (sides ? 0.8 : 0.15))) text += ' ';
      blank = false;
      text += item.text;
      end = Math.max(end, item.x + item.width);
    }
    text = text.replace(/\s+/g, ' ').trim();
    return text ? [{ text, start, end, y, size }] : [];
  });
}

/** 移除每頁重複的頁首、頁尾與頁碼，否則會插進跨頁的段落中間 */
export function removeFurniture(pages: Line[][]): Line[][] {
  const edges = (lines: Line[]) => new Set([...lines.slice(0, 2), ...lines.slice(-2)]);
  // 數字隨頁數遞增才是頁碼；「Chapter 3」這種章名不是
  const keys = (line: Line, page: number) => {
    const spot = Math.round(line.y / 3);
    const numbers = [...line.text.matchAll(/\d+/g)].map((m) => Number(m[0]) - page);
    const shape = line.text.replace(/\d+/g, '#');
    return [
      `${spot}|${line.text}`,
      ...(line.text.length < 80 ? numbers.map((n) => `${spot}|${shape}|${n}`) : []),
    ];
  };
  const seen = new Map<string, number>();
  const inside = new Set<string>();
  pages.forEach((lines, page) => {
    const edge = edges(lines);
    for (const line of lines) {
      if (!edge.has(line)) inside.add(line.text);
      else for (const key of new Set(keys(line, page))) seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  });
  return pages.map((lines, page) => {
    const edge = edges(lines);
    return lines.filter(
      (line) =>
        !edge.has(line) ||
        inside.has(line.text) || // 內文也有同樣的一行，寧可多留也不刪掉內容
        keys(line, page).every((key) => (seen.get(key) ?? 0) < 3),
    );
  });
}

function joinLines(a: string, b: string, spaced: boolean): string {
  if (!a) return b;
  const wide = WIDE.test(a.slice(-1));
  if (wide !== WIDE.test(b.charAt(0)))
    return spaced && /[\p{L}\p{N}] [\p{L}\p{N}]$/u.test(`${a.slice(-1)} ${b.charAt(0)}`)
      ? `${a} ${b}`
      : a + b;
  if (wide) return a + b;
  if (/\p{L}[-\u00ad]$/u.test(a) && /^\p{Ll}/u.test(b)) return a.slice(0, -1) + b; // 行尾斷字
  return `${a} ${b}`;
}

const key = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();

/** 書籤對應到這一頁的哪幾行；找不到同名的行時 to 等於 from，代表插在那一行之前 */
function locate(mark: Mark, lines: Line[]): { from: number; to: number } {
  const title = key(mark.title);
  const found: { from: number; to: number }[] = [];
  for (let from = 0; title && from < lines.length; from++) {
    let text = '';
    for (let to = from; to < Math.min(lines.length, from + 4); to++) {
      text += key(lines[to]?.text ?? '');
      // 書籤常省略章號
      if (text.endsWith(title) && text.length - title.length <= 6) {
        found.push({ from, to: to + 1 });
        break;
      }
      if (text.length > title.length + 6) break;
    }
  }
  const { y } = mark;
  if (y === null) return found[0] ?? { from: 0, to: 0 };
  const away = (at: { from: number }) => Math.abs((lines[at.from]?.y ?? 0) - y);
  const nearest = found.sort((a, b) => away(a) - away(b))[0];
  if (nearest) return nearest;
  const at = lines.findIndex((line) => line.y >= y);
  return at < 0 ? { from: lines.length, to: lines.length } : { from: at, to: at };
}

/** 組成段落與標題。有書籤時以書籤為標題，沒有時辨認「第一章」這類章名 */
export function toBlocks(pages: Line[][], marks: Mark[]): Block[] {
  const leftOf = (lines: Line[]) =>
    lines.reduce((min, l) => Math.min(min, l.start), Number.POSITIVE_INFINITY);
  const rightOf = (lines: Line[]) => lines.reduce((max, l) => Math.max(max, l.end), 0);
  const filled = pages.filter((lines) => lines.length > 0);
  const typicalWidth = median(filled.map((lines) => rightOf(lines) - leftOf(lines)));
  // 單數頁與雙數頁的邊界可能不同
  const typicalLeft = [0, 1].map((odd) =>
    median(pages.filter((lines, i) => lines.length > 0 && i % 2 === odd).map(leftOf)),
  );
  // 中英文之間原本是否有空格；換行處看不出來，依其他地方的習慣補上
  const body = pages.flatMap((lines) => lines.map((l) => l.text)).join('\n');
  const together = body.match(/\p{Script=Han}[a-z\d]|[a-z\d]\p{Script=Han}/giu)?.length ?? 0;
  const apart = body.match(/\p{Script=Han} [a-z\d]|[a-z\d] \p{Script=Han}/giu)?.length ?? 0;
  const typicalGap = median(
    pages.flatMap((lines) => lines.slice(1).map((l, i) => l.y - (lines[i]?.y ?? 0))),
  );

  const blocks: Block[] = [];
  let paragraph = '';
  /** 目前段落各行的最右端 */
  let ends: number[] = [];
  let startedOn = 0;
  const flush = () => {
    const level = marks.length || LEADER.test(paragraph) ? 0 : headingLevel(paragraph, true);
    const spans = [{ text: paragraph }];
    if (level) blocks.push({ type: 'heading', level, spans, page: startedOn });
    else if (paragraph) blocks.push({ type: 'paragraph', spans, page: startedOn });
    paragraph = '';
    ends = [];
  };

  let previous: { line: Line; indent: number; edge: number; page: number } | undefined;
  pages.forEach((lines, page) => {
    // 整頁都是縮排的行時，要靠其他頁才知道左界在哪
    const left = Math.min(leftOf(lines), typicalLeft[page % 2] ?? 0);
    const edge = Math.max(rightOf(lines), left + typicalWidth); // 最後一頁可能只有短短幾行
    const headings = marks
      .filter((m) => m.page === page)
      .map((mark) => ({ mark, ...locate(mark, lines) }))
      .sort((a, b) => a.from - b.from);
    let used = 0;
    const addHeadings = (index: number) => {
      while (headings[0] && headings[0].from <= index) {
        const { mark, to } = headings.shift() as (typeof headings)[number];
        flush();
        const level = Math.min(6, mark.depth + 1) as 1;
        blocks.push({ type: 'heading', level, spans: [{ text: mark.title }], page });
        used = Math.max(used, to);
        previous = undefined;
      }
    };

    lines.forEach((line, index) => {
      addHeadings(index);
      if (index < used) return; // 已經是標題
      const indent = line.start - left;
      const nextStart = lines[index + 1]?.start ?? line.start;
      if (previous) {
        const step = line.size * 0.8;
        // 西文不是每行都寫滿：下一個詞放得下卻換行，才是段落結束
        const word = line.text.match(LATIN_START)?.[0].length ?? 0;
        const room = word ? line.size * 0.5 * (Math.min(word, 30) + 1.5) : line.size * 1.5;
        const samePage = previous.page === page;
        // 引文、摘要這類較窄的區塊有自己的右界
        const narrow =
          samePage &&
          Math.abs(line.end - previous.line.end) < line.size * 0.5 &&
          line.end - line.start > typicalWidth * 0.5;
        const margin =
          ends.length > 1 && samePage
            ? Math.max(...ends)
            : narrow
              ? previous.line.end
              : previous.edge;
        if (
          margin - previous.line.end > room ||
          indent > previous.indent + step ||
          (ends.length < 2 && indent > step && line.start > nextStart + step) || // 連續的單行段落
          (samePage && line.y - previous.line.y > typicalGap * 1.5) ||
          Math.abs(line.size - previous.line.size) > line.size * 0.15 ||
          LEADER.test(previous.line.text)
        )
          flush();
      }
      if (!paragraph) startedOn = page;
      paragraph = joinLines(paragraph, line.text, apart > together);
      ends.push(line.end);
      previous = { line, indent, edge, page };
    });
    addHeadings(Number.POSITIVE_INFINITY);
  });
  flush();
  return blocks;
}
