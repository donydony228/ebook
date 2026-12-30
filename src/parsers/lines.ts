// TXT 與 Markdown 共用：解碼、斷行與切分章節。
import type { Block, BookContent, Chapter, TocEntry } from '../../shared/book';
import { ImportError, type Step, utf16Encoding } from '../import';

const CHUNK = 512 * 1024;
/** 沒有章節或章節過長時，切成這個字數左右，避免手機一次排版整本書 */
export const MAX_CHAPTER_CHARS = 30_000;

const COMMON = new Set(
  '的一是不了在人有我他這这中大來来上個个國国到說说們们為为子和你地出道也時时年得就那要下以生會会自着著去之過过家學学對对可她里裡後后小麼么心多天而能好都然沒没日於于起還还發发成事只作當当想看文無无開开手十用主行方又如前所本見见經经頭头面公同三已老從从動动兩两長长，。「」：！？',
);

/** 內容不是合法的 UTF-8 時，試著各解碼一段，選出常用字最多、錯誤最少的編碼 */
async function guessEncoding(file: Blob, step: Step): Promise<string> {
  let start = 0;
  for (; start < file.size; start += CHUNK) {
    await step(0);
    const bytes = new Uint8Array(await file.slice(start, start + CHUNK).arrayBuffer());
    const at = bytes.findIndex((b) => b >= 0x80); // 必定是一個字的開頭
    if (at < 0) continue;
    start += at;
    break;
  }
  const sample = await file.slice(start, start + 65_536).arrayBuffer();
  let best = { encoding: 'windows-1252', score: 0 };
  for (const encoding of ['utf-8', 'big5', 'gb18030']) {
    let score = 0;
    for (const char of new TextDecoder(encoding).decode(sample))
      score += COMMON.has(char) ? 1 : char === '\ufffd' ? -5 : 0;
    if (score > best.score) best = { encoding, score };
  }
  return best.encoding;
}

/** 解碼並切成行。進度佔 0 到 0.4 */
export async function readLines(file: Blob, step: Step): Promise<string[]> {
  const read = async (encoding: string, fatal: boolean) => {
    const decoder = new TextDecoder(encoding, { fatal });
    const lines: string[] = [];
    let rest = '';
    for (let at = 0; at < file.size; at += CHUNK) {
      const bytes = await file.slice(at, at + CHUNK).arrayBuffer();
      const parts = (rest + decoder.decode(bytes, { stream: true })).split(
        /\r\n|[\n\f\u2028\u2029]|\r(?!$)/,
      );
      rest = parts.pop() ?? '';
      for (const line of parts) lines.push(line);
      await step((0.4 * at) / file.size);
    }
    lines.push(rest + decoder.decode());
    // biome-ignore lint/suspicious/noControlCharactersInRegex: 清除無法顯示的控制字元
    return lines.map((line) => line.replace(/[\0-\x08\x0b-\x1f\x7f]/g, ''));
  };

  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const utf16 = utf16Encoding(head);
  if (utf16) return read(utf16, false);
  try {
    return await read('utf-8', true);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return read(await guessEncoding(file, step), false);
  }
}

const isWide = (char: string) => char >= '\u2e80';
function width(line: string): number {
  let total = 0;
  for (let i = 0; i < line.length; i++) total += line.charCodeAt(i) >= 0x2e80 ? 2 : 1;
  return total;
}

/**
 * 判斷檔案是否在固定寬度強制換行。是的話，回傳「上一行是否接續到下一行」的判斷；
 * 否則每一行就是一個段落。
 */
export function wrapping(lines: string[]): (previous: string, next: string) => boolean {
  const widths = lines
    .slice(0, 5000)
    .map((line) => width(line.trimEnd()))
    .filter((w) => w > 0)
    .sort((a, b) => a - b);
  const full = widths[Math.floor(widths.length * 0.95)] ?? 0;
  const near = widths.filter((w) => w > full - 16 && w <= full + 4).length;
  const wrapped = widths.length >= 8 && full >= 40 && full <= 100 && near / widths.length >= 0.4;
  return (previous, next) =>
    wrapped && width(previous.trimEnd()) > full - 16 && next.trim() !== '' && !/^\s/.test(next);
}

/** 中文之間直接相連，其他文字補一個空格 */
export function join(a: string, b: string): string {
  const left = a.trimEnd();
  const right = b.trimStart();
  return left && right && !(isWide(left.slice(-1)) && isWide(right.charAt(0)))
    ? `${left} ${right}`
    : left + right;
}

export const textOf = (block: Block) =>
  'spans' in block ? block.spans.map((s) => s.text).join('') : '';

/** 全書只有一個最上層標題時，它是書名，章節在下一層 */
export function chapterLevel(blocks: Block[]): number {
  const count = (level: number) =>
    blocks.filter((b) => b.type === 'heading' && b.level === level).length;
  const levels = [1, 2, 3, 4, 5, 6];
  return levels.find((l) => count(l) > 1) ?? levels.findLast((l) => count(l) > 0) ?? 1;
}

/** 在 splitLevel 以上的標題切開章節；所有標題都列入目錄 */
export function toContent(blocks: Block[], splitLevel: number): BookContent {
  if (blocks.length === 0) throw new ImportError('empty');
  const levels = blocks.flatMap((b) => (b.type === 'heading' ? [b.level] : []));
  const top = Math.min(6, ...new Set(levels));
  const chapters: Chapter[] = [];
  const toc: TocEntry[] = [];
  let size = 0;
  for (const block of blocks) {
    const heading = block.type === 'heading' ? block : null;
    let chapter = chapters.at(-1);
    if (!chapter || (heading && heading.level <= splitLevel)) {
      chapter = { title: heading ? textOf(heading) : '', blocks: [] };
      chapters.push(chapter);
      size = 0;
    } else if (size > MAX_CHAPTER_CHARS) {
      chapter = { title: chapter.title, blocks: [] };
      chapters.push(chapter);
      size = 0;
    }
    if (heading)
      toc.push({
        title: textOf(heading),
        depth: heading.level - top,
        target: {
          kind: 'text',
          chapter: chapters.length - 1,
          block: chapter.blocks.length,
          offset: 0,
        },
      });
    chapter.blocks.push(block);
    size += textOf(block).length;
  }
  return { chapters, toc };
}
