import { expect, test } from 'vitest';
import type { Block } from '../../shared/book';
import { inline, parseMarkdown } from './markdown';
import { parseText } from './text';

const step = async () => {};
const txt = async (data: BlobPart) => (await parseText(new Blob([data]), step)).content;
const md = (data: string) => parseMarkdown(new Blob([data]), step);
const plain = (b: Block) => ('spans' in b ? b.spans.map((s) => s.text).join('') : b.type);
const outline = (c: { chapters: { title: string; blocks: Block[] }[] }) =>
  c.chapters.map((ch) => [ch.title, ...ch.blocks.map(plain)]);

/** 以解碼器反查出編碼表，不需要二進位樣本檔 */
function encode(encoding: string, text: string) {
  const table = new Map<string, number[]>();
  const decoder = new TextDecoder(encoding);
  for (let hi = 0x81; hi < 0xff; hi++)
    for (let lo = 0x40; lo < 0xff; lo++) {
      const char = decoder.decode(new Uint8Array([hi, lo]));
      if (char.length === 1 && !table.has(char)) table.set(char, [hi, lo]);
    }
  return new Uint8Array(
    [...text].flatMap((c) => (c < '\x80' ? [c.charCodeAt(0)] : (table.get(c) ?? [0x3f]))),
  );
}
function utf16(text: string, little: boolean, bom: boolean) {
  const bytes = new Uint8Array((text.length + (bom ? 1 : 0)) * 2);
  const view = new DataView(bytes.buffer);
  [...(bom ? '\ufeff' : ''), ...text].forEach((c, i) => {
    view.setUint16(i * 2, c.charCodeAt(0), little);
  });
  return bytes;
}

const TRAD =
  '第一回　靈根育孕源流出\n　　詩曰：混沌未分天地亂，茫茫渺渺無人見。\n　　「這是甚麼？」他說。';
const SIMP = '第一章　开始\n　　这是一个很长的故事，他说：“我们走吧。”\n　　后来他们都没有回来。';

test('各種編碼都不出現亂碼', async () => {
  const lines = (s: string) => s.split('\n').map((l) => l.trim());
  for (const [name, data, text] of [
    ['UTF-8', TRAD, TRAD],
    ['UTF-8 BOM', `\ufeff${TRAD}`, TRAD],
    ['UTF-16LE BOM', utf16(TRAD, true, true), TRAD],
    ['UTF-16BE BOM', utf16(TRAD, false, true), TRAD],
    ['UTF-16LE', utf16(TRAD, true, false), TRAD],
    ['UTF-16BE', utf16(TRAD, false, false), TRAD],
    ['Big5', encode('big5', TRAD), TRAD],
    ['GB18030', encode('gb18030', SIMP), SIMP],
    ['GB18030 繁體', encode('gb18030', TRAD), TRAD],
  ] as const) {
    const { chapters } = await txt(data as BlobPart);
    expect([name, chapters.flatMap((c) => c.blocks.map(plain))]).toEqual([name, lines(text)]);
  }
});

test('編碼判斷不受開頭大量英文、少數壞字元或西文檔案影響', async () => {
  const front = `${'Project notes\n'.repeat(50_000)}`;
  const late = new Blob([front, encode('big5', TRAD) as BlobPart]);
  const { content } = await parseText(late, step);
  expect(content.chapters.flatMap((c) => c.blocks.map(plain))).toContain('「這是甚麼？」他說。');

  const broken = new Blob([TRAD, new Uint8Array([0xff]), TRAD]);
  const text = (await parseText(broken, step)).content.chapters.flatMap((c) => c.blocks.map(plain));
  expect(text.join()).toContain('詩曰：混沌未分天地亂');

  const western = await txt(new Uint8Array([0x93, 0x48, 0x69, 0x94, 0x20, 0x63, 0x61, 0x66, 0xe9]));
  expect(outline(western)).toEqual([['', '“Hi” café']]);
});

test('跨越讀取分段的字元與換行不會壞掉', async () => {
  const line = `${'字'.repeat(99)}\r\n`;
  const { chapters } = await txt(line.repeat(6000)); // 約 1.8 MB，每段 512 KB
  const blocks = chapters.flatMap((c) => c.blocks);
  expect(blocks).toHaveLength(6000);
  expect(new Set(blocks.map(plain))).toEqual(new Set(['字'.repeat(99)]));
});

test('依常見標題切分章節，目錄位置正確', async () => {
  const content = await txt(
    '作者的話\n\n第一卷 風起\n楔子\n很久以前。\n第一章：相遇\n他來了。\n第2章 別離！\n她走了。\n第十二回合他就輸了。\n第三章他終於回到了那個離開二十多年的海邊故鄉小鎮\n第三章太長了所以他說，這不是標題\n番外 之後\n完。',
  );
  expect(outline(content)).toEqual([
    ['', '作者的話'],
    ['第一卷 風起', '第一卷 風起'],
    ['楔子', '楔子', '很久以前。'],
    ['第一章：相遇', '第一章：相遇', '他來了。'],
    [
      '第2章 別離！',
      '第2章 別離！',
      '她走了。',
      '第十二回合他就輸了。',
      '第三章他終於回到了那個離開二十多年的海邊故鄉小鎮',
      '第三章太長了所以他說，這不是標題',
    ],
    ['番外 之後', '番外 之後', '完。'],
  ]);
  expect(content.toc.map((t) => [t.title, t.depth])).toEqual([
    ['第一卷 風起', 0],
    ['楔子', 1],
    ['第一章：相遇', 1],
    ['第2章 別離！', 1],
    ['番外 之後', 1],
  ]);
  for (const { title, target } of content.toc) {
    if (target.kind !== 'text') throw new Error();
    const block = content.chapters[target.chapter]?.blocks[target.block];
    expect(block && plain(block)).toBe(title);
  }
});

test('書前的目錄頁不會變成一串空章節', async () => {
  const content = await txt('目錄\n第一章 起\n第二章 承\n\n第一章 起\n甲。\n第二章 承\n乙。');
  expect(content.toc.map((t) => t.title)).toEqual(['第一章 起', '第二章 承']);
  expect(outline(content)[0]).toEqual(['', '目錄', '第一章 起', '第二章 承']);
});

test('強制換行的英文會合併成段落，章名仍可辨識', async () => {
  const content = await txt(`CHAPTER I. The Start

It was the best of times, it was the worst of times, it was the age of
wisdom, it was the age of foolishness, it was the epoch of belief, it was
the epoch of incredulity, it was the season of Light.
Part one of the plan was simple, and everyone agreed that it would work.

It was the season of Darkness, it was the spring of hope, it was the
winter of despair, we had everything before us, we had nothing before us,
we were all going direct to Heaven.

"Yes," he said.
"No," she said.
`);
  expect(content.toc.map((t) => t.title)).toEqual(['CHAPTER I. The Start']);
  const blocks = content.chapters[0]?.blocks.map(plain) ?? [];
  expect(blocks.at(-2)).toBe('"Yes," he said.');
  expect(blocks.at(-1)).toBe('"No," she said.');
  expect(blocks.at(-3)).toMatch(/^It was the season of Darkness.*it was the winter.*Heaven\.$/);
});

test('強制換行的中文合併時不加空格，縮排開新段', async () => {
  const row = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十';
  const content = await txt(
    `　　${row}\n${row}\n${row}\n完。\n　　${row}\n${row}\n${row}\n${row}\n完。`,
  );
  expect(outline(content)).toEqual([['', `${row.repeat(3)}完。`, `${row.repeat(4)}完。`]]);
});

test('強制換行的檔案裡，緊接在滿行之後的章名不會被併入上一段', async () => {
  const row = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十';
  const end = `${row.slice(0, -1)}。`;
  const content = await txt(
    `第一回\n${row}\n${row}\n${end}\n第二回　重逢\n${row}\n${row}\n${row}\n第一回 已經說過的事\n${end}`,
  );
  expect(content.toc.map((t) => t.title)).toEqual(['第一回', '第二回　重逢']);
});

test('沒有章節時全書仍可閱讀，過長時切成數段', async () => {
  expect(outline(await txt('只有一行'))).toEqual([['', '只有一行']]);
  const lines = Array.from({ length: 2000 }, (_, i) => `${i}${'字'.repeat(50)}`);
  const content = await txt(lines.join('\n'));
  expect(content.toc).toEqual([]);
  expect(content.chapters.length).toBeGreaterThan(2);
  expect(content.chapters.flatMap((c) => c.blocks.map(plain))).toEqual(lines);
});

test('沒有內容時說明原因', async () => {
  await expect(txt('\n \n　')).rejects.toMatchObject({ code: 'empty' });
  await expect(md('\n\n')).rejects.toMatchObject({ code: 'empty' });
});

test('取消時立刻停止，不會改用其他編碼重試', async () => {
  const stop = new DOMException('', 'AbortError');
  let calls = 0;
  const cancelled = async () => {
    calls++;
    throw stop;
  };
  for (const parse of [parseText, parseMarkdown])
    await expect(parse(new Blob(['x']), cancelled)).rejects.toBe(stop);
  expect(calls).toBe(2);
});

test('Markdown 轉成各種區塊', async () => {
  const { content } = await md(`前言段落

標題一
===

> 引文
> 第二句

- 甲
  接續
  - 乙
- [x] 丙

3. 丁

***

\`\`\`js
const a = 1;

# 不是標題
\`\`\`

| a | b |
|---|---|
| 1 | 2 |
`);
  expect(content.chapters.flatMap((c) => c.blocks)).toEqual([
    { type: 'paragraph', spans: [{ text: '前言段落' }] },
    { type: 'heading', level: 1, spans: [{ text: '標題一' }] },
    { type: 'quote', spans: [{ text: '引文' }] },
    { type: 'quote', spans: [{ text: '第二句' }] },
    { type: 'listItem', marker: '•', depth: 0, spans: [{ text: '甲接續' }] },
    { type: 'listItem', marker: '•', depth: 1, spans: [{ text: '乙' }] },
    { type: 'listItem', marker: '☑', depth: 0, spans: [{ text: '丙' }] },
    { type: 'listItem', marker: '3.', depth: 0, spans: [{ text: '丁' }] },
    { type: 'divider' },
    { type: 'code', spans: [{ text: 'const a = 1;\n\n# 不是標題' }] },
    { type: 'code', spans: [{ text: '| a | b |\n|---|---|\n| 1 | 2 |' }] },
  ]);
});

test('Markdown 章節、書名與目錄', async () => {
  const book = await md('# 書名\n簡介\n## 第一章\n甲\n### 小節\n乙\n## 第二章\n丙');
  expect(book.title).toBe('書名');
  expect(book.content.chapters.map((c) => c.title)).toEqual(['書名', '第一章', '第二章']);
  expect(book.content.toc.map((t) => [t.title, t.depth])).toEqual([
    ['書名', 0],
    ['第一章', 1],
    ['小節', 2],
    ['第二章', 1],
  ]);

  const flat = await md('---\ntitle: "我的 書"\nauthor: 某人\ntags: [a]\n---\n# 一\n甲\n# 二\n乙');
  expect(flat).toMatchObject({ title: '我的 書', author: '某人' });
  expect(outline(flat.content)).toEqual([
    ['一', '一', '甲'],
    ['二', '二', '乙'],
  ]);

  const rule = await md('---\n第一段\n\n---\n第二段');
  expect(outline(rule.content)).toEqual([['', 'divider', '第一段', 'divider', '第二段']]);
  expect(outline((await md('只有文字')).content)).toEqual([['', '只有文字']]);
});

test('行內樣式', () => {
  expect(inline('一**粗*斜*體**二')).toEqual([
    { text: '一' },
    { text: '粗', bold: true },
    { text: '斜', bold: true, italic: true },
    { text: '體', bold: true },
    { text: '二' },
  ]);
  expect(inline('*a **b** c*')).toEqual([
    { text: 'a ', italic: true },
    { text: 'b', italic: true, bold: true },
    { text: ' c', italic: true },
  ]);
  expect(inline('***a*** __b__ _c_')).toEqual([
    { text: 'a', bold: true, italic: true },
    { text: ' ' },
    { text: 'b', bold: true },
    { text: ' ' },
    { text: 'c', italic: true },
  ]);
  for (const [source, expected] of [
    ['**「重點」**後文', '「重點」後文'],
    ['snake_case_name 2 * 3 * 4', 'snake_case_name 2 * 3 * 4'],
    ['\\*不是斜體\\*', '*不是斜體*'],
    ['`**原樣**`', '**原樣**'],
    ['~~刪除~~ A&amp;B', '刪除 A&B'],
    ['[**連結**](https://example.com "x") 後', '連結 後'],
    ['**未關閉', '**未關閉'],
  ] as const)
    expect(
      inline(source)
        .map((s) => s.text)
        .join(''),
    ).toBe(expected);
});

test('內嵌 HTML、腳本連結與圖片都只剩文字', async () => {
  const html = '<script>alert(1)</script><img src=x onerror=alert(1)>';
  const { content } = await md(
    `${html}\n\n[點我](javascript:alert(1))\n\n![封面](https://evil.test/a.png)\n\n&lt;b&gt;`,
  );
  expect(outline(content)).toEqual([['', html, '點我', '［圖片：封面］', '<b>']]);
  expect(JSON.stringify(content)).not.toMatch(/javascript:|evil\.test/);
  const types = new Set(content.chapters.flatMap((c) => c.blocks.map((b) => b.type)));
  expect(types).toEqual(new Set(['paragraph']));
});

test('惡意重複的符號不會讓解析卡住', async () => {
  const start = performance.now();
  for (const s of ['*', '**a', '_a', '[', '![', '`', '~~a', '*a **b** ', '\\', '# ', '> ', '- '])
    await md(`${s.repeat(19_000 / s.length)}\n\n字`);
  await md(`#${' '.repeat(200_000)}x`);
  await md(`${'*'.repeat(3_000_000)}\n\n字`);
  await txt('第'.repeat(3_000_000));
  expect(performance.now() - start).toBeLessThan(5_000);
});
