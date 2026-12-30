import { MAX_FILE_BYTES, MAX_FILES_PER_BOOK } from '../../shared/api';
import type { Block, Chapter, TocEntry } from '../../shared/book';
import { ImportError, type Parser, utf16Encoding } from '../import';
import { coverScale, drawCover } from './cover';
import { parseXhtml, parseXml, readXhtml, resolve } from './epub-text';
import { MAX_CHAPTER_CHARS, textOf } from './lines';
import { openZip } from './zip';

const MAX_TEXT_BYTES = 10_000_000;
/** 與 PDF 相同；避免很小的檔案展開成巨大的圖 */
const MAX_IMAGE_PIXELS = 50_000_000;
const MAX_TOC_ENTRIES = 5_000;
/** 書籍清單的項目數；多於 ZIP 檔案數上限的必定無效 */
const MAX_ITEMS = 10_000;
const MAX_AUTHORS = 20;
/** 全書的區塊、圖片與文字片段總數 */
const MAX_NODES = 250_000;
/** 同上，單一章節。閱讀器一次排版一章，太多會卡住 */
const MAX_CHAPTER_NODES = 4_000;
/** 只用來混淆字體的演算法，不影響內文 */
const FONT_OBFUSCATION = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'];

const all = (root: Document | Element | undefined, name: string) => [
  ...(root?.getElementsByTagNameNS('*', name) ?? []),
];
const children = (root: Element, name: string) =>
  [...root.children].filter((el) => el.localName === name);
const text = (el: Element | undefined) =>
  (el?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);

async function decode(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const declared = head.match(/encoding=["']([\w-]+)["']/)?.[1];
  // 位元組比宣告可靠：有 UTF-8 標記，或宣告 UTF-16 卻不是，都以 UTF-8 解碼
  const label = head.startsWith('ï»¿')
    ? 'utf-8'
    : (utf16Encoding(bytes.subarray(0, 4096)) ??
      (declared && /^utf-?16/i.test(declared) ? 'utf-8' : declared));
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes); // 不認得的編碼名稱
  }
}

/** 依內容判斷格式。SVG 可夾帶腳本，因此不收 */
async function imageType(blob: Blob): Promise<string | undefined> {
  const head = new TextDecoder('latin1').decode(await blob.slice(0, 12).arrayBuffer());
  if (head.slice(1, 4) === 'PNG') return 'image/png';
  if (head.startsWith('ÿØÿ')) return 'image/jpeg';
  if (head.startsWith('GIF8')) return 'image/gif';
  if (/^RIFF[\s\S]{4}WEBP/.test(head)) return 'image/webp';
  return undefined;
}

/** 載入圖片但不解碼，藉此確認尺寸。use 結束後釋放 */
async function withImage<T>(blob: Blob, use: (image: HTMLImageElement) => T | Promise<T>) {
  const image = new Image();
  const url = URL.createObjectURL(blob);
  try {
    const loaded = await new Promise<boolean>((done) => {
      image.onload = () => done(true);
      image.onerror = () => done(false);
      image.src = url;
    });
    const pixels = image.naturalWidth * image.naturalHeight;
    return loaded && pixels > 0 && pixels <= MAX_IMAGE_PIXELS ? await use(image) : undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 目錄項目；index 是全書區塊的順序 */
interface Mark {
  title: string;
  depth: number;
  index: number;
}

export const parseEpub: Parser = async (file, step) => {
  const zip = await openZip(file, step);
  const readText = async (path: string) => {
    const blob = await zip.read(path, MAX_TEXT_BYTES);
    return blob && decode(blob);
  };
  const readXml = async (path: string) => {
    const source = await readText(path);
    return source === undefined ? undefined : parseXml(source);
  };

  const encryption = await readText('META-INF/encryption.xml');
  const rules = encryption === undefined ? undefined : parseXml(encryption);
  if (encryption !== undefined && !rules) throw new ImportError('corrupt');
  for (const data of all(rules, 'EncryptedData')) {
    const algorithm = all(data, 'EncryptionMethod')[0]?.getAttribute('Algorithm') ?? '';
    if (!FONT_OBFUSCATION.includes(algorithm)) throw new ImportError('encrypted');
  }

  // ---- 書籍資訊與檔案清單 ----

  const container = await readXml('META-INF/container.xml');
  const opfPath = all(container, 'rootfile')[0]?.getAttribute('full-path') ?? '';
  const opf = await readXml(opfPath);
  if (!opf) throw new ImportError('corrupt');
  const locate = (href: string | null) => resolve(opfPath, href)?.path ?? '';
  const manifest = new Map(
    all(opf, 'item')
      .slice(0, MAX_ITEMS)
      .map((el) => [
        el.getAttribute('id') ?? '',
        {
          path: locate(el.getAttribute('href')),
          type: el.getAttribute('media-type') ?? '',
          properties: (el.getAttribute('properties') ?? '').split(/\s+/),
        },
      ]),
  );
  const items = [...manifest.values()];
  const metadata = all(opf, 'metadata')[0];
  const metas = all(metadata, 'meta');
  const roles = new Map(
    metas
      .filter((m) => m.getAttribute('property') === 'role')
      .map((m) => [m.getAttribute('refines'), text(m)]),
  );
  /** 譯者、繪者等不列為作者 */
  const isAuthor = (el: Element) => {
    const role = el.getAttribute('opf:role') ?? roles.get(`#${el.getAttribute('id')}`);
    return !role || role === 'aut';
  };

  // ---- 內文 ----

  const nav = items.find((i) => i.properties.includes('nav'));
  const spine = new Set(
    all(opf, 'itemref')
      .slice(0, MAX_ITEMS)
      .flatMap((el) => manifest.get(el.getAttribute('idref') ?? '') ?? []),
  );
  const blocks: Block[] = [];
  /** text 是第一個有文字的區塊 */
  interface Part {
    start: number;
    text: number;
    anchors: Map<string, number>;
  }
  const documents = new Map<string, Part>();
  let found = 0;
  let nodes = 0;
  let position = 0;
  for (const { path, type } of spine) {
    await step((0.6 * position++) / spine.size);
    if (documents.has(path)) continue;
    let part: ReturnType<typeof readXhtml> = { blocks: [], anchors: new Map(), used: 1 };
    if (/^image\/(?!svg)/.test(type)) {
      part.blocks.push({ type: 'image', imageId: path, alt: '' });
      found++;
    } else {
      const source = await readText(path);
      if (source !== undefined) {
        part = readXhtml(source, path, MAX_NODES - nodes);
        found++;
      } else part.blocks.push({ type: 'paragraph', spans: [{ text: '［缺少內容］' }] });
    }
    nodes += part.used;
    // app 有自己的目錄；目錄檔除了「目錄」兩字之外沒有內容時略過
    if (path === nav?.path && part.blocks.every((b) => b.type === 'heading')) continue;
    const start = blocks.length;
    const first = part.blocks.findIndex((b) => 'spans' in b);
    documents.set(path, { start, text: start + Math.max(0, first), anchors: part.anchors });
    for (const block of part.blocks) blocks.push(block);
  }
  if (found === 0) throw new ImportError('corrupt');

  // ---- 圖片 ----

  const load = async (path: string): Promise<Blob | undefined> => {
    const raw = path ? await zip.read(path, MAX_FILE_BYTES) : undefined;
    const type = raw && (await imageType(raw));
    const blob = type ? new Blob([raw], { type }) : undefined;
    return blob && withImage(blob, () => blob);
  };
  const images = new Map<string, Blob>();
  /** 書內路徑對應的 imageId；undefined 代表不能用 */
  const ids = new Map<string, string | undefined>([['', undefined]]);
  for (const [i, block] of blocks.entries()) {
    if (block.type !== 'image') continue;
    await step(0.6 + (0.4 * i) / blocks.length);
    if (!ids.has(block.imageId)) {
      const blob = await load(block.imageId);
      const id = `${images.size}`;
      if (blob) images.set(id, blob);
      if (images.size + 3 > MAX_FILES_PER_BOOK) throw new ImportError('too_many_images');
      ids.set(block.imageId, blob && id);
    }
    const id = ids.get(block.imageId);
    blocks[i] =
      id === undefined
        ? {
            type: 'paragraph',
            spans: [{ text: block.alt ? `［圖片：${block.alt}］` : '［圖片］' }],
          }
        : { ...block, imageId: id };
  }

  const coverId = metas.find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
  const coverPath =
    items.find((i) => i.properties.includes('cover-image'))?.path ??
    manifest.get(coverId ?? '')?.path ??
    '';
  // 沒有標明封面時，第一頁通常就是
  const first = blocks[0]?.type === 'image' ? images.get(blocks[0].imageId) : undefined;
  const coverImage = (await load(coverPath)) ?? first;
  const cover =
    coverImage &&
    (await withImage(coverImage, (image) => {
      const { naturalWidth: width, naturalHeight: height } = image;
      const scale = Math.min(1, coverScale(width, height));
      return drawCover(width * scale, height * scale, (canvas) => {
        const context = canvas.getContext('2d');
        if (!context) return;
        context.fillStyle = '#fff'; // JPEG 沒有透明
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
      });
    }));

  // ---- 目錄 ----

  const indexOf = (base: string, href: string | null): number | undefined => {
    const target = resolve(base, href);
    const document = target && documents.get(target.path);
    if (!document) return undefined;
    const index = document.start + (document.anchors.get(target.fragment) ?? 0);
    // 標題前只有裝飾圖時，從檔案開頭算起
    return Math.min(index <= document.text ? document.start : index, blocks.length - 1);
  };
  let left = MAX_TOC_ENTRIES;
  const take = (list: Element[]) => {
    const taken = list.slice(0, Math.max(0, left));
    left -= taken.length;
    return taken;
  };
  /** 沒有連結的上層項目，指向第一個子項目 */
  const entry = (title: string, depth: number, own: number | undefined, inner: Mark[]): Mark[] => {
    const index = own ?? inner[0]?.index;
    return title && index !== undefined ? [{ title, depth, index }, ...inner] : inner;
  };
  const readNav = (list: Element, base: string, depth = 0): Mark[] =>
    take(children(list, 'li')).flatMap((li) => {
      const label = [...li.children].find((el) => el.localName === 'a' || el.localName === 'span');
      const inner = children(li, 'ol').flatMap((ol) => readNav(ol, base, depth + 1));
      return entry(text(label), depth, indexOf(base, label?.getAttribute('href') ?? null), inner);
    });
  const readNcx = (parent: Element, base: string, depth = 0): Mark[] =>
    take(children(parent, 'navPoint')).flatMap((point) => {
      const title = text(children(point, 'navLabel')[0]);
      const src = children(point, 'content')[0]?.getAttribute('src') ?? null;
      return entry(title, depth, indexOf(base, src), readNcx(point, base, depth + 1));
    });

  let marks: Mark[] = [];
  if (blocks.length > 0) {
    if (nav) {
      const source = await readText(nav.path);
      const navs = source === undefined ? [] : all(parseXhtml(source), 'nav');
      const toc = navs.find((el) => el.getAttribute('epub:type')?.includes('toc')) ?? navs[0];
      if (toc) marks = children(toc, 'ol').flatMap((ol) => readNav(ol, nav.path));
    }
    const ncx =
      manifest.get(all(opf, 'spine')[0]?.getAttribute('toc') ?? '') ??
      items.find((i) => i.type === 'application/x-dtbncx+xml');
    if (!marks.length && ncx) {
      const map = all(await readXml(ncx.path), 'navMap')[0];
      if (map) marks = readNcx(map, ncx.path);
    }
    if (!marks.length) {
      const headings = blocks.flatMap((block, index) =>
        block.type === 'heading' ? [{ title: textOf(block), depth: block.level, index }] : [],
      );
      const top = headings.reduce((min, { depth }) => Math.min(min, depth), 6);
      marks = headings.slice(0, MAX_TOC_ENTRIES).map((m) => ({ ...m, depth: m.depth - top }));
    }
  }

  // ---- 切分章節：每個檔案開頭，以及目錄的主要層級 ----

  const counts = [0, 1, 2, 3, 4, 5].map((d) => marks.filter((m) => m.depth === d).length);
  const main = Math.max(
    0,
    counts.findIndex((n) => n > 1),
  );
  const cuts = new Set([
    ...[...documents.values()].map((d) => d.start),
    ...marks.filter((m) => m.depth <= main).map((m) => m.index),
  ]);
  const ordered = marks.toSorted((a, b) => a.index - b.index);
  const chapters: Chapter[] = [];
  const targets: TocEntry['target'][] = [];
  let title = '';
  let size = 0;
  let chapterNodes = 0;
  for (const [index, block] of blocks.entries()) {
    for (; ordered[0] && ordered[0].index <= index; ordered.shift()) title = ordered[0].title;
    const full = size > MAX_CHAPTER_CHARS || chapterNodes >= MAX_CHAPTER_NODES;
    if (index === 0 || cuts.has(index) || full) {
      chapters.push({ title, blocks: [] });
      size = 0;
      chapterNodes = 0;
    }
    const chapter = chapters.at(-1) as Chapter;
    targets.push({
      kind: 'text',
      chapter: chapters.length - 1,
      block: chapter.blocks.length,
      offset: 0,
    });
    chapter.blocks.push(block);
    size += textOf(block).length;
    chapterNodes += 1 + ('spans' in block ? block.spans.length : 0);
  }

  return {
    title: text(all(metadata, 'title')[0]),
    author: all(metadata, 'creator')
      .slice(0, MAX_AUTHORS)
      .filter(isAuthor)
      .map(text)
      .filter(Boolean)
      .join('、'),
    reflowable: true,
    content: {
      chapters,
      toc: marks.map((m) => ({
        title: m.title,
        depth: m.depth,
        target: targets[m.index] as TocEntry['target'],
      })),
    },
    ...(cover && { cover }),
    images,
  };
};
