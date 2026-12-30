import { expect, test } from 'vitest';
import type { Block } from '../../shared/book';
import type { ParsedBook } from '../import';
import { parsePdf } from './pdf';
import { makePdf, PAGE, type Text, typeset } from './pdf-sample';

const step = async () => {};
const parse = (options: Parameters<typeof makePdf>[0]) => parsePdf(makePdf(options), step);
const textOf = (b: Block) => ('spans' in b ? b.spans.map((s) => s.text).join('') : b.type);
const texts = (book: ParsedBook) => book.content.chapters.flatMap((c) => c.blocks.map(textOf));

const CHINESE = [
  '很久以前，有一個人住在海邊的小鎮。他每天清晨都會走到碼頭，看著漁船一艘一艘地離開，直到最後一點帆影消失在海平線上，才慢慢走回家。',
  '「今天的風很大。」他說。',
  '「是啊。」老人回答。',
  '他們沒有再說話，只是並肩坐著，聽浪花拍打石階的聲音，像是等待著什麼人，又像只是單純地讓時間過去。海鷗在頭上盤旋，遠方傳來鐘聲，一聲接著一聲，不急也不緩。',
  '冬天來臨的時候，小鎮變得更安靜了。',
];
const ENGLISH = [
  'It was the best of times, it was the worst of times, it was the age of wisdom, it was the age of foolishness, it was the epoch of belief, it was the epoch of incredulity.',
  'There were a king with a large jaw and a queen with a plain face, on the throne of England; there were a king with a large jaw and a queen with a fair face, on the throne of France.',
  'It was the year of Our Lord one thousand seven hundred and seventy-five.',
];
const MIXED = [
  '這個專案使用 TypeScript 撰寫，並以 Vite 建置。為了讓 iPhone 也能離線閱讀，所有內容都先存進 IndexedDB，之後再與 Cloudflare 同步，所以沒有網路時仍可使用。',
  '第二段從這裡開始。',
];

test.each([
  ['中文', CHINESE, 2],
  ['中文，首行不縮排', CHINESE, 0],
  ['英文', ENGLISH, 2],
  ['英文，首行不縮排', ENGLISH, 0],
  ['中英混排', MIXED, 2],
])('%s：段落與順序正確', async (_name, paragraphs, indent) => {
  const book = await parse({ pages: typeset(paragraphs, { indent }) });
  expect(book).toMatchObject({ reflowable: true, pageCount: 1 });
  expect(texts(book)).toEqual(paragraphs);
});

test('跨頁的段落接回同一段；移除頁首與頁碼；記錄來源頁', async () => {
  const paragraphs = Array.from({ length: 12 }, (_, i) => `${i}${CHINESE[i % 5]}`);
  const pages = typeset(paragraphs, { perPage: 5 });
  expect(pages.length).toBeGreaterThan(4);
  const furnished = pages.map((page, i): Text[] => [
    { text: '海邊的小鎮', x: 170, y: 585 },
    ...page,
    { text: `- ${i + 7} -`, x: 190, y: 20 },
  ]);
  const book = await parse({ pages: furnished });
  expect(texts(book)).toEqual(paragraphs);
  const sources = book.content.chapters.flatMap((c) => c.blocks.map((b) => b.page));
  expect(sources[0]).toBe(0);
  expect(sources).toEqual([...sources].sort((a, b) => Number(a) - Number(b)));
});

test('內文剛好每頁重複時不會被當成頁首刪除', async () => {
  const paragraphs = Array.from({ length: 40 }, () => CHINESE).flat();
  const book = await parse({ pages: typeset(paragraphs, { perPage: 11 }) });
  expect(texts(book)).toEqual(paragraphs);
});

test('較窄的區塊仍是同一段；獨立的空格保留在中英文之間', async () => {
  const lines = [
    'The dominant sequence models are based',
    'on complex, recurrent neural networks,',
    'including an encoder.',
  ];
  const [body = []] = typeset(ENGLISH, { top: 400 });
  const book = await parse({
    pages: [
      [
        ...lines.map((text, i) => ({ text, x: 110, y: 560 - i * 16 })),
        { text: '使用', x: 50, y: 440 },
        { text: ' ', x: 70, y: 440 },
        { text: 'Vite', x: 75, y: 440 },
        ...body,
      ],
    ],
  });
  expect(texts(book)).toEqual([lines.join(' '), '使用 Vite', ...ENGLISH]);
});

test('檔案內的順序混亂、逐字輸出時，仍依位置閱讀', async () => {
  const pages = typeset(CHINESE).map((page) =>
    page
      .flatMap(({ text, x, y }) => [...text].map((c, i) => ({ text: c, x: x + i * 10, y })))
      .reverse(),
  );
  expect(texts(await parse({ pages }))).toEqual(CHINESE);
});

test('直排由右至左逐行閱讀', async () => {
  // 每行 20 字，行距 16；首行縮排兩字
  const columns: Text[] = [];
  for (const paragraph of CHINESE) {
    for (let at = 0, first = true; at < paragraph.length; first = false) {
      const length = first ? 18 : 20;
      columns.push({
        text: paragraph.slice(at, at + length),
        x: 370 - columns.length * 16,
        y: 560 - (first ? 20 : 0),
      });
      at += length;
    }
  }
  const book = await parse({ pages: [columns], vertical: true });
  expect(texts(book)).toEqual(CHINESE);
});

test('書籤成為章節與多層目錄，可從頁面中段開始', async () => {
  const [first = []] = typeset(CHINESE.slice(0, 2), { top: 540 });
  const [second = []] = typeset(CHINESE.slice(2, 4), { top: 380 });
  const [third = []] = typeset(CHINESE.slice(3), { top: 540 });
  const book = await parse({
    info: { title: '海邊的小鎮', author: '某人' },
    pages: [
      [
        { text: '第一章　海', x: 160, y: 570, size: 16 },
        ...first,
        { text: '第二章　風', x: 160, y: 410, size: 16 },
        ...second,
      ],
      third,
    ],
    outline: [
      { title: '第一章 海', page: 0, top: 590 },
      { title: '第二章 風', page: 0, top: 430, children: [{ title: '沒有印出來的小節', page: 1 }] },
      { title: '指向不存在的頁', page: 9 },
    ],
  });
  expect(book).toMatchObject({ title: '海邊的小鎮', author: '某人' });
  const { chapters, toc } = book.content;
  expect(chapters.map((c) => [c.title, ...c.blocks.map(textOf)])).toEqual([
    ['第一章 海', '第一章 海', ...CHINESE.slice(0, 2)],
    ['第二章 風', '第二章 風', ...CHINESE.slice(2, 4), '沒有印出來的小節', ...CHINESE.slice(3)],
  ]);
  expect(toc.map((t) => [t.title, t.depth])).toEqual([
    ['第一章 海', 0],
    ['第二章 風', 0],
    ['沒有印出來的小節', 1],
  ]);
});

test('沒有書籤時辨認章名；目錄頁不會被當成章名', async () => {
  const center = (text: string, y: number) => ({ text, x: 150, y, size: 14 });
  const book = await parse({
    pages: [
      [
        { text: '第一章　海............................................1', x: 50, y: 500 },
        { text: '第二章　風............................................2', x: 50, y: 484 },
      ],
      ...[1, 2].map((n) => [
        center(`第${'一二'[n - 1]}章　${'海風'[n - 1]}`, 570),
        ...(typeset(CHINESE, { top: 530 })[0] ?? []),
      ]),
    ],
  });
  const { chapters, toc } = book.content;
  expect(toc.map((t) => t.title)).toEqual(
    ['第一章　海', '第二章　風'].map((t) => t.replace('　', ' ')),
  );
  expect(chapters).toHaveLength(3);
  expect(chapters[0]?.blocks).toHaveLength(2);
});

test('沒有內嵌字體與字碼對照的 Big5 檔案', async () => {
  const text = '一人大小中天山'; // Big5：a440 a448 a46a a470 a4a4 a4d1 a473
  const code = 'a440a448a46aa470a4a4a4d1a473';
  const book = await parse({
    pages: [[{ text: '', x: 50, y: 500 }]],
    big5: { hex: code.repeat(4) },
  });
  expect(texts(book)).toEqual([text.repeat(4)]);
});

test('掃描檔與抽出亂碼的檔案只能看原頁，目錄改指向頁碼', async () => {
  const outline = [{ title: '第二頁', page: 1 }];
  const stamp = [{ text: 'Scanned', x: 10, y: 10 }];
  for (const options of [
    { pages: [stamp, [], stamp], outline },
    { pages: typeset([...CHINESE, ...CHINESE], { perPage: 10 }), unmapped: true, outline },
  ]) {
    const book = await parse(options);
    expect(book.reflowable).toBe(false);
    expect(book.pageCount).toBe(options.pages.length);
    expect(book.content).toEqual({
      chapters: [],
      toc: [{ title: '第二頁', depth: 0, target: { kind: 'page', page: 1 } }],
    });
    expect(book.cover?.size).toBeGreaterThan(0);
  }
});

test('封面為首頁縮圖', async () => {
  const { cover } = await parse({ pages: typeset(CHINESE) });
  const image = await createImageBitmap(cover as Blob);
  expect(cover?.type).toBe('image/jpeg');
  expect(image.width).toBe(480);
  expect(image.height).toBe((480 * PAGE.height) / PAGE.width);
});

test('轉檔程式留下的檔名不當書名', async () => {
  const pages = typeset(CHINESE);
  for (const title of ['Microsoft Word - 稿件.doc', 'Untitled', '海邊.docx', ''])
    expect((await parse({ pages, info: { title } })).title).toBe('');
});

test('加密檔回報原因；損壞檔失敗', async () => {
  await expect(parse({ pages: typeset(CHINESE), encrypted: true })).rejects.toMatchObject({
    code: 'encrypted',
  });
  const whole = makePdf({ pages: typeset(CHINESE) });
  await expect(parsePdf(new Blob(['%PDF-1.7\n', 'x'.repeat(5000)]), step)).rejects.toThrow();
  // 索引位置缺損時，PDF.js 會重建後照常讀取
  const book = await parsePdf(whole.slice(0, whole.size - 12), step);
  expect(texts(book)).toEqual(CHINESE);
});

test('進度遞增；取消時立刻停止', async () => {
  const pages = Array.from({ length: 40 }, () => typeset(CHINESE)[0] ?? []);
  const file = makePdf({ pages });
  const seen: number[] = [];
  await parsePdf(file, async (f) => {
    seen.push(f);
  });
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  expect(new Set(seen).size).toBeGreaterThan(30);
  const stop = new Error('取消');
  let calls = 0;
  await expect(
    parsePdf(file, async () => {
      if (++calls === 5) throw stop;
    }),
  ).rejects.toBe(stop);
  expect(calls).toBe(5);
});

test('一千頁的書不凍結畫面', async () => {
  const [body = []] = typeset([...CHINESE, ...CHINESE]);
  const file = makePdf({ pages: Array.from({ length: 1000 }, () => body) });
  let longest = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 0);
  const start = performance.now();
  const book = await parsePdf(file, step);
  clearInterval(timer);
  console.info(
    `1000 頁 ${Math.round(performance.now() - start)} ms，最長停頓 ${Math.round(longest)} ms`,
  );
  expect(book.pageCount).toBe(1000);
  expect(longest).toBeLessThan(500);
}, 30_000);
