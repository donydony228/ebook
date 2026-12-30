import '../styles/tokens.css';
import '../styles/base.css';
import { afterEach, expect, test, vi } from 'vitest';
import type { Block } from '../../shared/book';
import { ImportError, importBook } from '../import';
import { importPanel } from '../import-panel';
import { reader } from '../reader';
import { createStorage } from '../storage';
import { parseEpub } from './epub';
import { makeEpub, makeZip, xhtml } from './epub-sample';
import { parseXml, readXhtml, resolve } from './epub-text';
import { parsers } from './index';
import { makePdf, typeset } from './pdf-sample';

const step = async () => {};
const parse = async (...args: Parameters<typeof makeEpub>) =>
  parseEpub(await makeEpub(...args), step);
const fails = async (file: Blob, code: string) => {
  const error = await parseEpub(file, step).catch((e) => e);
  expect(error).toBeInstanceOf(ImportError);
  expect(error.code).toBe(code);
};
const show = (block: Block) =>
  block.type === 'image'
    ? `image:${block.imageId}`
    : block.type === 'divider'
      ? 'divider'
      : `${block.type === 'heading' ? `h${block.level}` : block.type}:${block.type === 'listItem' ? `${'-'.repeat(block.depth)}${block.marker} ` : ''}${block.spans.map((s) => `${s.bold ? '*' : ''}${s.italic ? '_' : ''}${s.text}`).join('|')}`;
const blocksOf = (body: string) => readXhtml(xhtml(body), 'a/b.xhtml').blocks.map(show);

async function png(width = 4, height = 6): Promise<Uint8Array<ArrayBuffer>> {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')?.fillRect(0, 0, 2, 2);
  return new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
}
const nav = (list: string) => xhtml(`<nav epub:type="toc"><h1>目錄</h1>${list}</nav>`);
const NAV = { properties: { 'nav.xhtml': 'properties="nav"' } };

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test('段落、樣式、清單、引用與程式碼', () => {
  expect(
    blocksOf(`<h2>第一<br/>章</h2>
      <p>　　很久以前，
      有<b>一個<i>人</i></b>住在這裡。</p><p>&#160;</p>
      <p>第一行<br/>第二行</p>
      <div>裸露的文字<p>段落</p>後面</div>
      <blockquote><p>引用</p></blockquote><hr/>
      <ol start="3"><li>三</li><li><p>四</p><p>續</p><ul><li>內層</li></ul></li></ol>
      <pre>a  b
  c</pre>
      <table><tr><td>甲</td><td>乙</td></tr><tr><td>丙</td></tr></table>
      <p>Hello
      <em>big</em> world</p><p><ruby>漢<rp>(</rp><rt>ㄏㄢˋ</rt><rp>)</rp></ruby></p><p hidden="">隱藏</p>`),
  ).toEqual([
    'h2:第一 章',
    'paragraph:很久以前，有|*一個|*_人|住在這裡。',
    'paragraph:第一行',
    'paragraph:第二行',
    'paragraph:裸露的文字',
    'paragraph:段落',
    'paragraph:後面',
    'quote:引用',
    'divider',
    'listItem:3. 三',
    'listItem:4. 四',
    'listItem: 續',
    'listItem:-• 內層',
    'code:a  b\n  c',
    'paragraph:甲　乙',
    'paragraph:丙',
    'paragraph:Hello |_big| world',
    'paragraph:漢（ㄏㄢˋ）',
  ]);
});

test('不合格的 XHTML 改以 HTML 規則解析，自行結束的標籤不會吞掉內文', () => {
  const read = (source: string) => readXhtml(source, 'a.xhtml').blocks.map(show);
  expect(
    read(
      '<html><head><title/><script src="x.js"/></head><body><a id="x"/><p>一&nbsp;二</p><p>三<br>四</body></html>',
    ),
  ).toEqual(['paragraph:一\u00a0二', 'paragraph:三', 'paragraph:四']);
  expect(
    read(
      '<!DOCTYPE html [<!ENTITY a "壞"><!ENTITY b "&a;&a;">]><html><body><p>x&b;</p></body></html>',
    ),
  ).toEqual(['paragraph:x&b;']);
});

test('相對路徑、編碼與書外網址', () => {
  expect(resolve('OEBPS/text/a.xhtml', '../圖%20片/1.png#x')).toEqual({
    path: 'OEBPS/圖 片/1.png',
    fragment: 'x',
  });
  expect(resolve('OEBPS/a b#.xhtml', '#n')).toEqual({ path: 'OEBPS/a b#.xhtml', fragment: 'n' });
  expect(resolve('a.xhtml', '../../../../etc/passwd')?.path).toBe('etc/passwd');
  for (const href of [
    'https://example.com/a.png',
    '//example.com/a.png',
    'file:///etc/passwd',
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
    '%ff',
    '',
    null,
  ])
    expect(resolve('a.xhtml', href)).toBeUndefined();
});

test('EPUB 3：書籍資訊、目錄、封面、圖片與章節', async () => {
  const book = await parse(
    {
      'nav.xhtml': nav(
        '<ol><li><span>第一部</span><ol><li><a href="text/1.xhtml">第一章</a></li><li><a href="text/1.xhtml#s2">第二章</a></li></ol></li><li><a href="text/2%20b.xhtml">後記</a></li><li><a href="none.xhtml">失效</a></li></ol>',
      ),
      'text/1.xhtml': xhtml(
        '<h1>第一章</h1><p>一</p><img src="../img/圖.png" alt="小船"/><h1 id="s2">第二章</h1><p>二</p><img src="../img/圖.png"/>',
      ),
      'text/2 b.xhtml': xhtml('<p>完</p>'),
      'img/圖.png': await png(),
    },
    {
      metadata:
        '<dc:title>海邊 &amp; 小鎮</dc:title><dc:creator id="a">王小明</dc:creator><dc:creator id="b">譯者</dc:creator><meta refines="#b" property="role">trl</meta><dc:creator opf:role="aut">李四</dc:creator>',
      properties: { 'nav.xhtml': 'properties="nav"', 'img/圖.png': 'properties="cover-image"' },
    },
  );
  expect(book).toMatchObject({ title: '海邊 & 小鎮', author: '王小明、李四', reflowable: true });
  expect(book.cover?.type).toBe('image/jpeg');
  expect([...(book.images ?? [])].map(([id, b]) => [id, b.type])).toEqual([['0', 'image/png']]);
  expect(book.content.chapters.map((c) => [c.title, c.blocks.map(show)])).toEqual([
    ['第一章', ['h1:第一章', 'paragraph:一', 'image:0', 'h1:第二章', 'paragraph:二', 'image:0']],
    ['後記', ['paragraph:完']],
  ]);
  expect(book.content.toc.map((t) => [t.title, t.depth, t.target])).toEqual([
    ['第一部', 0, { kind: 'text', chapter: 0, block: 0, offset: 0 }],
    ['第一章', 1, { kind: 'text', chapter: 0, block: 0, offset: 0 }],
    ['第二章', 1, { kind: 'text', chapter: 0, block: 3, offset: 0 }],
    ['後記', 0, { kind: 'text', chapter: 1, block: 0, offset: 0 }],
  ]);
});

test('EPUB 2：NCX 目錄與封面；沒有目錄時以標題代替', async () => {
  const point = (title: string, src: string, inner = '') =>
    `<navPoint><navLabel><text>${title}</text></navLabel><content src="${src}"/>${inner}</navPoint>`;
  const files = {
    '1.xhtml': xhtml(
      '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="c.png"/></svg>',
    ),
    '2.xhtml': xhtml('<img src="c.png"/><h1 id="t">序</h1><p>一</p><h2 id="u">小節</h2><p>二</p>'),
    '3.xhtml': xhtml('<h1>正文</h1><p>三</p>'),
    'c.png': await png(),
  };
  const ncx = `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>${point('序', '2.xhtml#t', point('小節', '2.xhtml#u'))}${point('正文', '3.xhtml')}</navMap></ncx>`;
  const book = await parse(
    { ...files, 'toc.ncx': ncx },
    { metadata: '<meta name="cover" content="i3"/>' },
  );
  expect(book.content.chapters.map((c) => [c.title, c.blocks.length])).toEqual([
    ['', 1],
    ['序', 5],
    ['正文', 2],
  ]);
  expect(book.content.toc.map((t) => [t.title, t.depth, t.target])).toEqual([
    ['序', 0, expect.objectContaining({ chapter: 1, block: 0 })],
    ['小節', 1, expect.objectContaining({ chapter: 1, block: 3 })],
    ['正文', 0, expect.objectContaining({ chapter: 2, block: 0 })],
  ]);
  expect(book.cover).toBeDefined();

  const plain = await parse(files);
  expect(plain.content.toc.map((t) => [t.title, t.depth])).toEqual([
    ['序', 0],
    ['小節', 1],
    ['正文', 0],
  ]);
  expect(plain.cover).toBeDefined(); // 第一頁的圖
});

test('書內腳本不執行、外部資源不載入，畫面上也沒有任何原始標記', async () => {
  const events: string[] = [];
  Object.assign(window, { pwned: (from: string) => events.push(from) });
  const attack = `<script>pwned('script')</script><img src="x" onerror="pwned('onerror')" alt="&lt;img src=x onerror=pwned('alt')&gt;"/>
    <img src="https://tracker.invalid/a.png"/><iframe src="https://tracker.invalid/f"></iframe><a href="javascript:pwned('a')">連結</a>
    <svg onload="pwned('svg')"><script>pwned('svgscript')</script><image href="https://tracker.invalid/s.png"/></svg>
    <p onclick="pwned('click')" style="background:url(https://tracker.invalid/bg)">&lt;script&gt;pwned('text')&lt;/script&gt;</p>
    <object data="https://tracker.invalid/o"></object><video src="https://tracker.invalid/v"></video><img src="evil.svg"/><img src="fake.png"/>`;
  const head =
    '<link rel="stylesheet" href="https://tracker.invalid/c.css"/><script src="https://tracker.invalid/j.js"></script><base href="https://tracker.invalid/"/>';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" onload="pwned('file')"><script>pwned('file')</script></svg>`;
  const file = await makeEpub(
    {
      '1.xhtml': xhtml(attack, head),
      // 沒有關閉的 <br> 不是合格的 XML，會走 HTML 規則
      '2.xhtml': `<html><head>${head}</head><body>${attack}<br><style>.pwned{}</style></body></html>`,
      'evil.svg': svg,
      'fake.png': `<html><script>pwned('fake')</script></html>`,
    },
    { metadata: `<dc:title>&lt;img src=x onerror=pwned('title')&gt;</dc:title>` },
  );

  const storage = createStorage('epub-attack');
  const saveBook = vi.spyOn(storage, 'saveBook').mockResolvedValue();
  performance.clearResourceTimings();
  const book = await importBook(new File([file], 'a.epub'), { storage, parsers });
  const content = saveBook.mock.calls[0]?.[1];
  if (!content) throw new Error('沒有內容');
  expect(content.chapters).toHaveLength(2);
  expect(JSON.stringify(content)).not.toMatch(/pwned\('(?:script|svgscript)'\)|\.pwned/);
  expect(Object.keys(saveBook.mock.calls[0]?.[2] ?? {})).toEqual(['original']); // 沒有任何可疑圖片
  const view = reader({ book, content, storage, onClose: () => {} });
  document.body.append(view.el);
  for (let i = 0; i < content.chapters.length; i++) {
    view.goTo({ kind: 'text', chapter: i, block: 0, offset: 0 });
    for (const el of view.el.querySelectorAll('.reader__flow *')) {
      expect(['P', 'B', 'I']).toContain(el.tagName);
      expect(el.getAttributeNames()).toEqual([]);
      (el as HTMLElement).click();
    }
    expect(view.el.querySelector('.reader__flow')?.textContent).toContain(
      "<script>pwned('text')</script>",
    );
  }
  await new Promise((r) => setTimeout(r, 200));
  view.destroy();
  expect(events).toEqual([]);
  expect(
    performance.getEntriesByType('resource').filter((e) => e.name.includes('tracker')),
  ).toEqual([]);
});

test('有 DRM 或密碼時說明原因；只混淆字體的可以匯入', async () => {
  const encryption = (algorithm: string) => ({
    outside: {
      'META-INF/encryption.xml': `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="${algorithm}"/></enc:EncryptedData></encryption>`,
    },
  });
  const files = { '1.xhtml': xhtml('<p>一</p>') };
  await fails(
    await makeEpub(files, encryption('http://www.w3.org/2001/04/xmlenc#aes128-cbc')),
    'encrypted',
  );
  await fails(await makeEpub(files, { zip: { flags: 1 } }), 'encrypted');
  const font = 'http://www.idpf.org/2008/embedding';
  const both = encryption(
    `${font}"/></enc:EncryptedData><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc`,
  );
  await fails(await makeEpub(files, both), 'encrypted');
  const broken = { outside: { 'META-INF/encryption.xml': '<encryption>' } };
  await fails(await makeEpub(files, broken), 'corrupt');
  const book = await parse(files, encryption(font));
  expect(book.content.chapters).toHaveLength(1);
});

test('解壓炸彈：不相信宣稱的大小，超過上限立即停止', async () => {
  const zeros = new Uint8Array(60_000_000).fill(32);
  const bomb = await makeEpub({ '1.xhtml': zeros }, { zip: { claim: 10 } });
  expect(bomb.size).toBeLessThan(200_000);
  const started = performance.now();
  await fails(bomb, 'too_expanded');
  expect(performance.now() - started).toBeLessThan(2000);

  // 每張都不大，但總量超過
  const images = Object.fromEntries(
    Array.from({ length: 5 }, (_, i) => [`${i}.png`, zeros] as const),
  );
  const body = Object.keys(images)
    .map((name) => `<img src="${name}"/>`)
    .join('');
  await fails(await makeEpub({ '1.xhtml': xhtml(body), ...images }), 'too_expanded');

  const many = Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`${i}`, '']));
  await fails(await makeZip(many), 'too_expanded');
  const long = Object.fromEntries(
    Array.from({ length: 100 }, (_, i) => [`${i}${'x'.repeat(60_000)}`, '']),
  );
  await fails(await makeZip(long), 'too_expanded');
});

test('檔案很小、展開後像素過大的圖片不使用', async () => {
  const huge = await png(8000, 8000);
  expect(huge.length).toBeLessThan(2_000_000);
  const book = await parse({
    '1.xhtml': xhtml('<p>一</p><img src="a.png" alt="大圖"/>'),
    'a.png': huge,
  });
  expect(book.images?.size).toBe(0);
  expect(book.content.chapters[0]?.blocks.map(show)).toEqual([
    'paragraph:一',
    'paragraph:［圖片：大圖］',
  ]);
});

test('段落中的圖片不切斷句子，罕用字圖片換成文字', () => {
  expect(
    blocksOf(
      `<p>他姓<img src="g.png" alt="堃"/>，住在海邊<a href="#n"><img src="note.png" alt="註"/></a><img src="n2.png"/>。</p>
      <h1>第一章<img src="c.png"/>海</h1><p><img src="d.png" alt="山"/>圖說</p>`,
    ),
  ).toEqual([
    'paragraph:他姓堃，住在海邊註。',
    'image:a/n2.png',
    'h1:第一章海',
    'image:a/c.png',
    'image:a/d.png',
    'paragraph:圖說',
  ]);
});

test('清單編號、紙本頁碼、程式碼與韓文', () => {
  expect(
    blocksOf(`<ol start="0"><li>零</li><li value="5">五</li><li>六</li></ol>
      <p>前<span epub:type="pagebreak">12</span>後</p><pre>
a &amp;&amp; b<![CDATA[ && c]]></pre><p>안녕
세계</p>`),
  ).toEqual([
    'listItem:0. 零',
    'listItem:5. 五',
    'listItem:6. 六',
    'paragraph:前後',
    'code:a && b && c',
    'paragraph:안녕 세계',
  ]);
});

test('具名實體與沒跳脫的 & 都能讀；書內自訂的實體不展開', async () => {
  const book = await parse(
    {
      'nav.xhtml': nav('<ol><li><a href="1.xhtml">第一章&nbsp;海邊&mdash;上</a><br></li></ol>'),
      '1.xhtml': xhtml('<p>一</p>'),
    },
    { ...NAV, metadata: '<dc:title>A&nbsp;B & C&unknown;</dc:title>' },
  );
  expect(book.title).toBe('A B & C&unknown;');
  expect(book.content.toc.map((t) => t.title)).toEqual(['第一章 海邊—上']);
  // 假的 CDATA 讓 & 不被跳脫
  const hidden = `<!-- <!DOCTYPE x> --><!DOCTYPE html [<!ENTITY a "PWN">]><html xmlns="http://www.w3.org/1999/xhtml"><body><!-- <![CDATA[ --><p>x&a;</p><!-- ]]> --></body></html>`;
  expect(readXhtml(hidden, 'a').blocks.map(show).join()).not.toContain('PWN');
  expect(parseXml(hidden)).toBeUndefined();
  for (const type of [
    'html',
    'html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd"',
  ])
    expect(parseXml(`<?xml version="1.0"?>\n<!DOCTYPE ${type}>\n<html/>`)?.doctype).toBeNull();
  const defaults = `<!-- <!DOCTYPE x> --><!DOCTYPE html [<!ATTLIST img alt CDATA "${'x'.repeat(1_000_000)}">]><html xmlns="http://www.w3.org/1999/xhtml"><body>${'<img/>'.repeat(1000)}</body></html>`;
  expect(parseXml(defaults)).toBeUndefined();
  const started = performance.now();
  readXhtml(defaults, 'a');
  expect(performance.now() - started).toBeLessThan(1000);
  // 註解裡的 DOCTYPE 會讓真正的那個留下來，仍不可展開
  for (const before of ['', '<!-- <!DOCTYPE x> -->']) {
    const source = `${before}<!DOCTYPE html [<!ENTITY a "]壞">]><html><body><p>x&a;</p></body></html>`;
    expect(readXhtml(source, 'a').blocks.map(show).at(-1)).toMatch(/^paragraph:.*x&a;$/);
  }
});

test('編碼以實際位元組為準', async () => {
  const body = (encoding: string) =>
    `<?xml version="1.0" encoding="${encoding}"?><html xmlns="http://www.w3.org/1999/xhtml"><body><p>中文內容</p></body></html>`;
  const utf16 = new Uint8Array(
    new Uint16Array([0xfeff, ...[...body('utf-16')].map((c) => c.charCodeAt(0))]).buffer,
  );
  const book = await parse({
    '1.xhtml': `\ufeff${body('gb2312')}`,
    '2.xhtml': body('utf-16'),
    '3.xhtml': utf16,
    '4.xhtml': body('不存在'),
  });
  expect(book.content.chapters.map((c) => c.blocks.map(show))).toEqual(
    Array(4).fill(['paragraph:中文內容']),
  );
});

test('依 spine 排序；檔名大小寫不同仍找得到，真的缺少時標示出來', async () => {
  const files = {
    'b.xhtml': xhtml('<p>二</p>'),
    'a.xhtml': xhtml('<p>一</p>'),
    'nav.xhtml':
      `${nav('<ol><li><a href="b.xhtml">乙</a></li></ol>').replace('</body>', '')}<p>目錄檔的正文</p></body></html>`.replace(
        '</html><p>',
        '<p>',
      ),
  };
  const book = await parse(files, {
    ...NAV,
    spine: ['a.xhtml', 'nav.xhtml', 'b.xhtml', 'a.xhtml'],
  });
  expect(book.content.chapters.flatMap((c) => c.blocks.map(show))).toEqual([
    'paragraph:一',
    'paragraph:目錄檔的正文',
    'paragraph:二',
  ]);

  const opf = (href: string) =>
    `<package xmlns="http://www.idpf.org/2007/opf"><metadata/><manifest><item id="a" href="${href}" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`;
  const read = async (href: string, more = {}) => {
    const file = await makeEpub(
      {},
      {
        outside: {
          'OEBPS/content.opf': opf(href),
          'OEBPS/text/É 1.xhtml': xhtml('<p>一</p>'),
          ...more,
        },
      },
    );
    return (await parseEpub(file, step)).content.chapters.flatMap((c) => c.blocks.map(show));
  };
  const other = { 'OEBPS/b.xhtml': xhtml('<p>二</p>') };
  expect(await read('Text/E%CC%81%201.xhtml', other)).toEqual(['paragraph:一', 'paragraph:二']);
  expect(await read('none.xhtml', other)).toEqual(['paragraph:［缺少內容］', 'paragraph:二']);
  await expect(read('none.xhtml')).rejects.toMatchObject({ code: 'corrupt' });
});

test('很小的惡意檔不會卡住畫面', async () => {
  const quick = async (file: Blob, code?: string) => {
    const started = performance.now();
    if (code) await fails(file, code);
    else await parseEpub(file, step);
    expect(performance.now() - started).toBeLessThan(3000);
  };
  const rules = '<hr/>'.repeat(150_000);
  const entries = '<li><a href="1.xhtml#end">x</a></li>'.repeat(20_000);
  const people = Array.from(
    { length: 30_000 },
    (_, i) =>
      `<dc:creator id="c${i}">x</dc:creator><meta refines="#c${i}" property="role">trl</meta>`,
  ).join('');
  await quick(await makeEpub({ '1.xhtml': `<a>${'<!DOCTYPE'.repeat(120_000)}` }));
  await quick(await makeEpub({ '1.xhtml': xhtml('<hr/>'.repeat(1_000_000)) }), 'too_expanded');
  await quick(await makeEpub({ '1.xhtml': xhtml(rules), '2.xhtml': xhtml(rules) }), 'too_expanded');
  await quick(await makeEpub({ '1.xhtml': xhtml('<p>一</p>') }, { metadata: people }));
  await quick(
    await makeEpub({ '1.xhtml': xhtml(`<p>${'<b>　</b><i>　</i>'.repeat(50_000)}字</p>`) }),
  );

  await quick(
    await makeEpub({ '1.xhtml': xhtml(`<p>x${'<img src="a"/>'.repeat(500_000)}</p>`) }),
    'too_expanded',
  );
  await quick(
    await makeEpub({
      '1.xhtml': xhtml(`<p>一</p><img src="a${'\u0315\u0300'.repeat(200_000)}"/>`),
    }),
  );
  const styled = '<b>a</b><i>a</i>'.repeat(150_000);
  const mixed = await parse({ '1.xhtml': xhtml(`<p>${styled}</p>`) });
  const [block] = mixed.content.chapters[0]?.blocks ?? [];
  if (!block || !('spans' in block)) throw new Error('沒有內容');
  expect(block.spans).toHaveLength(5000);
  expect(block.spans.reduce((sum, s) => sum + s.text.length, 0)).toBe(300_000);

  const fake = Array.from({ length: 300_000 }, (_, i) => `&zz${i % 1000};`).join('');
  await quick(await makeEpub({ '1.xhtml': xhtml(`<p>${fake}</p>`) }));

  const file = await makeEpub(
    { 'nav.xhtml': nav(`<ol>${entries}</ol>`), '1.xhtml': xhtml(`${rules}<p id="end">完</p>`) },
    NAV,
  );
  const started = performance.now();
  const { content } = await parseEpub(file, step);
  expect(performance.now() - started).toBeLessThan(3000);
  expect(content.toc).toHaveLength(5000);
  expect(Math.max(...content.chapters.map((c) => c.blocks.length))).toBe(4000);
}, 30_000);

test('圖片太多時停止；解壓途中可以取消', async () => {
  const image = await png();
  const images = Object.fromEntries(Array.from({ length: 1998 }, (_, i) => [`${i}.png`, image]));
  const body = Object.keys(images)
    .map((n) => `<img src="${n}"/>`)
    .join('');
  await fails(await makeEpub({ '1.xhtml': xhtml(body), ...images }), 'too_many_images');

  const big = await makeEpub({ '1.xhtml': new Uint8Array(9_000_000).fill(32) });
  let calls = 0;
  const cancelled = new DOMException('取消', 'AbortError');
  const parsing = parseEpub(big, async () => {
    if (++calls === 4) throw cancelled;
  });
  await expect(parsing).rejects.toBe(cancelled);
  expect(calls).toBe(4); // 前三次是書籍資訊與章節開頭，第四次在解壓章節時
}, 20_000);

test('損壞的檔案回報原因', async () => {
  const good = await makeEpub({ '1.xhtml': xhtml('<p>一</p>') });
  await fails(good.slice(0, good.size - 30), 'corrupt');
  await fails(new Blob(['PK\x03\x04']), 'corrupt');
  await fails(await makeZip({ mimetype: 'application/epub+zip' }), 'corrupt');
  const empty = new File([await makeEpub({ '1.xhtml': xhtml('') })], 'a.epub');
  await expect(
    importBook(empty, { storage: createStorage('epub-empty'), parsers }),
  ).rejects.toMatchObject({ code: 'empty' });
});

test('單一長檔案依目錄與長度切開，巢狀很深也能處理', async () => {
  const part = (n: number) =>
    `<h2 id="c${n}">第${n}回</h2>${`<p>${'字'.repeat(1000)}</p>`.repeat(n === 2 ? 70 : 2)}`;
  const book = await parse(
    {
      'nav.xhtml': nav(
        `<ol><li><a href="1.xhtml">書名</a><ol>${[1, 2, 3].map((n) => `<li><a href="1.xhtml#c${n}">第${n}回</a></li>`).join('')}</ol></li></ol>`,
      ),
      '1.xhtml': xhtml([1, 2, 3].map(part).join('')),
    },
    NAV,
  );
  expect(book.content.chapters.map((c) => c.title)).toEqual([
    '第1回',
    '第2回',
    '第2回',
    '第2回',
    '第3回',
  ]);
  const deep = readXhtml(xhtml(`${'<div>'.repeat(200)}深${'</div>'.repeat(200)}`), 'a').blocks;
  expect(deep.map(show)).toEqual(['paragraph:深']);
});

test('四種格式混合一次匯入 10 本，逐本處理，失敗的不影響其他本', async () => {
  const epub = await makeEpub({ '1.xhtml': xhtml('<p>一</p>') });
  const pdf = makePdf({ pages: typeset(['很久以前，有一個人住在海邊的小鎮。'.repeat(4)]) });
  const files = [
    new File([epub], '1.epub'),
    new File([pdf], '2.pdf'),
    new File(['文字'], '3.txt'),
    new File(['# 標題'], '4.md'),
    new File([epub.slice(0, epub.size - 30)], '5.epub'),
    new File(['%PDF-1.7 壞掉'], '6.pdf'),
    new File([epub], '7.epub'),
    new File([pdf], '8.pdf'),
    new File(['文字'], '9.txt'),
    new File([epub], '10.epub'),
  ];
  let running = 0;
  let most = 0;
  const counted = Object.fromEntries(
    Object.entries(parsers).map(([format, load]) => [
      format,
      async () => {
        const parser = await load();
        return async (...args: Parameters<typeof parser>) => {
          most = Math.max(most, ++running);
          return parser(...args).finally(() => running--);
        };
      },
    ]),
  );
  const imported: string[] = [];
  const saveBook = vi.fn(async () => {});
  const panel = importPanel({
    storage: { saveBook },
    parsers: counted,
    onImported: (book) => imported.push(book.format),
  });
  document.body.append(panel.el);
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  const input = panel.el.querySelector('input') as HTMLInputElement;
  input.files = transfer.files;
  input.dispatchEvent(new Event('change'));
  await vi.waitFor(
    () => expect(panel.el.querySelector('h2')?.textContent).toBe('已匯入 8、失敗 2'),
    {
      timeout: 10_000,
    },
  );
  expect(imported).toEqual(['epub', 'pdf', 'txt', 'md', 'epub', 'pdf', 'txt', 'epub']);
  expect(most).toBe(1);
}, 15_000);
