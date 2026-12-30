import type { Block } from '../../shared/book';
import type { Parser } from '../import';
import { join, readLines, toContent, wrapping } from './lines';

const NUMBER = '[0-9０-９零〇一二三四五六七八九十百千兩两廿卅]{1,9}';
const VOLUME = new RegExp(`^第\\s*${NUMBER}\\s*[卷部集篇]`);
const NUMBERED = new RegExp(`^第\\s*${NUMBER}\\s*[章回節节話话幕折卷部集篇](.*)$`);
const NAMED =
  /^(?:序章|序幕|序言|自序|序|前言|楔子|引子|引言|尾聲|尾声|後記|后记|終章|终章|番外|附錄|附录|跋)(?:$|[\s：:、.．·—-])/;
const ENGLISH =
  /^(?:chapter|part|book)\s+(?:\d{1,4}|[ivxlc]{1,8}|one|two|three|four|five|six|seven|eight|nine|ten)(?:[.:]?$|[.:\s—-].*[^.,;]$)/i;
const SENTENCE_END = /[—_。．.！!？?…」』”"’）)]\s*$/;

/** 回傳標題層級；0 代表不是標題 */
export function headingLevel(line: string, afterBlank: boolean): 0 | 1 | 2 {
  if (line.length > 60) return 0;
  const rest = line.match(NUMBERED)?.[1];
  if (rest !== undefined) {
    // 「第一章 開始！」是標題，「第一回合他就輸了。」不是
    const separated = /^(?:$|[\s：:、.．·—-])/.test(rest);
    if (!separated && (rest.length > 20 || /[，。！？；…]/.test(rest))) return 0;
    return VOLUME.test(line) ? 1 : 2;
  }
  return NAMED.test(line) || (afterBlank && ENGLISH.test(line)) ? 2 : 0;
}

export const parseText: Parser = async (file, step) => {
  const lines = await readLines(file, step);
  const continues = wrapping(lines);
  let blocks: Block[] = [];
  let paragraph = '';
  const flush = () => {
    if (paragraph) blocks.push({ type: 'paragraph', spans: [{ text: paragraph }] });
    paragraph = '';
  };

  for (const [i, line] of lines.entries()) {
    if (i % 500 === 0) await step(0.4 + (0.6 * i) / lines.length);
    const text = line.trim();
    const previous = lines[i - 1] ?? '';
    const level = headingLevel(text, previous.trim() === '');
    // 上一行寫滿時章名也像接續行；上一句已經結束才當成章名
    const newChapter = level > 0 && SENTENCE_END.test(previous);
    if (paragraph && !newChapter && continues(previous, line)) {
      paragraph = join(paragraph, text);
      continue;
    }
    flush();
    if (level) blocks.push({ type: 'heading', level, spans: [{ text }] });
    else paragraph = text;
  }
  flush();

  // 書前的目錄頁也長得像標題：後面緊接另一個標題，且同名標題之後會再出現
  const titleOf = (b: Block | undefined) =>
    b?.type === 'heading' ? (b.spans[0]?.text ?? '') : null;
  const last = new Map(blocks.map((b, i) => [titleOf(b), i]));
  blocks = blocks.map((block, i) => {
    const title = titleOf(block);
    return title !== null && (last.get(title) ?? i) > i && titleOf(blocks[i + 1]) !== null
      ? { type: 'paragraph', spans: [{ text: title }] }
      : block;
  });
  return { reflowable: true, content: toContent(blocks, 2) };
};
