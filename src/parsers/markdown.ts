import type { Block, Span } from '../../shared/book';
import type { Parser } from '../import';
import { join, readLines, toContent, wrapping } from './lines';

// ponytail: 只支援書籍常見語法；表格以等寬文字呈現，註腳與參考式連結照原文顯示。需要完整語法時改用現成套件。
// 每個樣式都限制長度，避免異常檔案讓正則運算過久。
const INLINE = new RegExp(
  [
    /\\(?<escaped>[!-/:-@[-`{-~])/u,
    /(?<ticks>`{1,3})(?<code>[^`][\s\S]{0,999}?)\k<ticks>(?!`)/u,
    /(?<image>!?)\[(?<label>[^\]]{0,999})\]\((?:[^()\s]|\([^()\s]{0,200}\)){0,2000}(?:\s+"[^"]{0,500}")?\)/u,
    /\*{3}(?=\S)(?<both>[\s\S]{0,999}?\S)\*{3}/u,
    /\*{2}(?=\S)(?<bold>[\s\S]{0,999}?\S)\*{2}(?!\*)/u,
    /(?<![\p{L}\p{N}_])__(?=\S)(?<bold2>[\s\S]{0,999}?\S)__(?![\p{L}\p{N}_])/u,
    /(?<!\*)\*(?![*\s])(?<italic>(?:\*\*[^*]{1,300}\*\*|[^*]){1,300}?)(?<!\s)\*(?!\*)/u,
    /(?<![\p{L}\p{N}_])_(?![_\s])(?<italic2>[^_]{0,999}?[^_\s])_(?![\p{L}\p{N}_])/u,
    /~~(?=\S)(?<strike>[\s\S]{0,999}?\S)~~/u,
    /&(?<entity>amp|lt|gt|quot|nbsp);/u,
  ]
    .map((r) => r.source)
    .join('|'),
  'gu',
);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0' };

/** 結果只有純文字；HTML 標記原樣顯示，連結只留文字，圖片只留說明 */
export function inline(text: string, style: Omit<Span, 'text'> = {}): Span[] {
  const spans: Span[] = [];
  const add = (span: Span) => {
    const last = spans.at(-1);
    if (last && last.bold === span.bold && last.italic === span.italic) last.text += span.text;
    else if (span.text) spans.push({ ...span });
  };
  let at = 0;
  for (const match of text.length > 20_000 ? [] : text.matchAll(INLINE)) {
    add({ text: text.slice(at, match.index), ...style });
    at = match.index + match[0].length;
    const g = match.groups ?? {};
    const nested = (inner: string, extra: Omit<Span, 'text'> = {}) =>
      inline(inner, { ...style, ...extra }).forEach(add);
    const bold = g.bold ?? g.bold2;
    const italic = g.italic ?? g.italic2;
    if (g.image) add({ text: g.label ? `［圖片：${g.label}］` : '［圖片］', ...style });
    else if (g.label !== undefined) nested(g.label);
    else if (g.both) nested(g.both, { bold: true, italic: true });
    else if (bold) nested(bold, { bold: true });
    else if (italic) nested(italic, { italic: true });
    else if (g.strike) nested(g.strike);
    else add({ text: g.escaped ?? g.code ?? ENTITIES[g.entity ?? ''] ?? '', ...style });
  }
  add({ text: text.slice(at), ...style });
  return spans;
}

type Open = {
  type: 'paragraph' | 'quote' | 'listItem';
  text: string;
  marker: string;
  depth: number;
};

export const parseMarkdown: Parser = async (file, step) => {
  const lines = await readLines(file, step);
  const continues = wrapping(lines);
  const blocks: Block[] = [];
  const meta: { title?: string; author?: string } = {};
  let open: Open | null = null;
  /** 目前各層清單的縮排 */
  let indents: number[] = [];

  const flush = () => {
    if (open?.text.trim()) {
      const { type, marker, depth } = open;
      const spans = inline(open.text.trim());
      blocks.push(type === 'listItem' ? { type, marker, depth, spans } : { type, spans });
    }
    open = null;
  };
  const heading = (level: number, text: string) => {
    flush();
    indents = [];
    const spans = inline(text.trim());
    if (spans.length)
      blocks.push({ type: 'heading', level: level as 1 | 2 | 3 | 4 | 5 | 6, spans });
  };
  const start = (type: Open['type'], text: string, marker = '', depth = 0) => {
    flush();
    open = { type, text, marker, depth };
  };

  let i = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.slice(1, 100).findIndex((l) => /^(?:---|\.\.\.)\s*$/.test(l));
    const head = lines.slice(1, end + 1);
    // 沒有「名稱: 值」時，只是一條分隔線
    if (end >= 0 && head.some((l) => /^[\w-]+:/.test(l))) {
      for (const line of head) {
        const field = line.match(/^(title|author):\s*(["']?)(.*?)\2\s*$/i);
        if (field?.[1]) meta[field[1].toLowerCase() as 'title' | 'author'] = field[3];
      }
      i = end + 2;
    }
  }

  /** 收集符合條件的連續行，回傳等寬文字區塊 */
  const verbatim = (from: number, belongs: (line: string) => boolean) => {
    let end = from;
    while (end < lines.length && belongs(lines[end] ?? '')) end++;
    flush();
    const text = lines.slice(from, end).join('\n');
    if (text.trim()) blocks.push({ type: 'code', spans: [{ text }] });
    return end;
  };

  for (let steps = 0; i < lines.length; i++) {
    if (steps++ % 200 === 0) await step(0.4 + (0.6 * i) / lines.length);
    const line = lines[i] ?? '';
    const current = open as Open | null;
    const fence = line.match(/^\s*(`{3,}|~{3,})[^`]*$/)?.[1];
    // 標題與分隔線不會太長；略過長行，避免異常檔案讓正則運算過久或堆疊溢位
    const atx = line.length < 1000 && line.match(/^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/);
    // 長段落後面的 --- 多半是分隔線，不是把整段變成標題
    const underline =
      current?.type === 'paragraph' &&
      current.text.length <= 60 &&
      line.match(/^ {0,3}(=+|-{2,})\s*$/);
    const quote = line.match(/^ {0,3}>[\s>]*(.*)$/);
    const item = line.match(/^(\s*)([-*+]|\d{1,9}[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/);

    if (!line.trim()) {
      flush();
    } else if (fence) {
      i = verbatim(
        i + 1,
        (l) => !(l.trim().startsWith(fence) && !l.trim().replaceAll(fence.charAt(0), '')),
      );
    } else if (atx) {
      heading(atx[1]?.length ?? 1, atx[2] ?? '');
    } else if (underline) {
      open = null;
      heading(underline[1]?.startsWith('=') ? 1 : 2, current?.text ?? '');
    } else if (line.length < 1000 && /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      flush();
      blocks.push({ type: 'divider' });
    } else if (/^\s*\|/.test(line)) {
      i = verbatim(i, (l) => /^\s*\|/.test(l)) - 1;
    } else if (quote) {
      const text = quote[1] ?? '';
      if (!text) flush();
      else if (current?.type === 'quote' && continues(lines[i - 1] ?? '', line))
        current.text = join(current.text, text);
      else start('quote', text);
    } else if (item) {
      const indent = (item[1] ?? '').replaceAll('\t', '    ').length;
      indents = [...indents.filter((n) => n < indent), indent];
      const bullet = item[3] ? (item[3] === ' ' ? '☐' : '☑') : '•';
      const marker = /\d/.test(item[2] ?? '') ? (item[2] ?? '') : bullet;
      start('listItem', item[4] ?? '', marker, indents.length - 1);
    } else if (
      current &&
      (current.type === 'listItem' || continues(lines[i - 1] ?? '', line.trimStart()))
    ) {
      current.text = join(current.text, line);
    } else {
      if (!/^\s/.test(line)) indents = [];
      start('paragraph', line);
    }
  }
  flush();

  const count = (level: number) =>
    blocks.filter((b) => b.type === 'heading' && b.level === level).length;
  const levels = [1, 2, 3, 4, 5, 6];
  // 全書只有一個最上層標題時，它是書名，章節在下一層
  const split = levels.find((l) => count(l) > 1) ?? levels.findLast((l) => count(l) > 0) ?? 1;
  const first = blocks[0];
  if (!meta.title && first?.type === 'heading' && first.level < split)
    meta.title = first.spans.map((s) => s.text).join('');
  return { ...meta, reflowable: true, content: toContent(blocks, split) };
};
