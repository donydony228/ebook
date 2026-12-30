// XHTML 轉為內容區塊。只取出文字與圖片位置，原始標記不會進入畫面。
import type { Block, Span } from '../../shared/book';
import { ImportError } from '../import';

const names = (list: string) => new Set(list.split(' '));
const SKIP = names(
  'annotation annotation-xml audio button canvas embed head iframe input nav rp script select style template textarea title video',
);
const BLOCKS = names(
  'address article aside blockquote body caption center dd details div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr html li main ol p pre section summary table tbody tfoot thead tr ul',
);

/** 書內檔案的路徑；指向書外的網址回傳 undefined */
export function resolve(
  base: string,
  href: string | null,
): { path: string; fragment: string } | undefined {
  if (!href) return undefined;
  try {
    const root = `http://epub.invalid/${base.split('/').map(encodeURIComponent).join('/')}`;
    const url = new URL(href, root);
    if (url.origin !== 'http://epub.invalid') return undefined;
    return {
      path: decodeURIComponent(url.pathname.slice(1)),
      fragment: decodeURIComponent(url.hash.slice(1)),
    };
  } catch {
    return undefined;
  }
}

/** 移除 DOCTYPE。只在第一次出現的位置嘗試，否則重複的標記會讓比對時間以平方成長 */
function strip(source: string): string {
  const text = source.replace(/^[^<]+/, '');
  const at = text.search(/<!DOCTYPE/i);
  if (at < 0) return text;
  // 不用 sticky 旗標指定位置：WebKit 的 replace 不會照做
  return text.slice(0, at) + text.slice(at).replace(/^<!DOCTYPE[^>[]*(?:\[[^\]]*\]\s*)?>/i, '');
}

/**
 * XML 只認得五種具名實體；其餘轉成 HTML 對應的字，不認得的視為文字。
 * CDATA 裡的 & 是一般文字，維持原樣。
 */
function fixEntities(source: string): string {
  const known = new Map<string, string>();
  const decode = (name: string) => {
    const literal = `&amp;${name};`;
    // 不認得的也要記住並計數，否則大量假的實體會拖慢解析
    if (!known.has(name) && known.size < 300) {
      const { textContent } = new DOMParser().parseFromString(`&${name};`, 'text/html').body;
      const found = textContent && !textContent.startsWith(`&${name}`);
      known.set(
        name,
        found ? [...textContent].map((c) => `&#${c.codePointAt(0)};`).join('') : literal,
      );
    }
    return known.get(name) ?? literal;
  };
  const fix = (text: string) =>
    text.replace(
      /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)(?:([a-zA-Z]\w{1,31});)?/g,
      (_, name?: string) => (name ? decode(name) : '&amp;'),
    );
  let result = '';
  let at = 0;
  for (;;) {
    const start = source.indexOf('<![CDATA[', at);
    const end = start < 0 ? -1 : source.indexOf(']]>', start);
    if (end < 0) return result + fix(source.slice(at));
    result += fix(source.slice(at, start)) + source.slice(start, end + 3);
    at = end + 3;
  }
}

/** 不合格時回傳 undefined */
export function parseXml(source: string): Document | undefined {
  const stripped = strip(source);
  // 自訂實體與預設屬性可讓很小的檔案展開成數億字；DOCTYPE 藏在註解後面時，strip 移除不了
  if (stripped.includes('<!DOCTYPE')) return undefined;
  const text = fixEntities(stripped);
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  return doc.getElementsByTagName('parsererror').length ? undefined : doc;
}

/**
 * DOMParser 產生的文件不會執行腳本，也不會載入圖片或樣式。
 * 不合格的 XHTML 很常見，改以 HTML 規則解析；它不認得自行結束的標籤，須先展開。
 */
export function parseXhtml(source: string): Document {
  const expand = () =>
    strip(source).replace(
      /<(?!(?:area|base|br|col|embed|hr|image|img|input|link|meta|param|source|track|wbr)\b)([a-z][\w:-]*)((?:\s[^<>]*)?)\/>/gi,
      '<$1$2></$1>',
    );
  return parseXml(source) ?? new DOMParser().parseFromString(expand(), 'text/html');
}

const integer = (value: string | null) =>
  value && /^-?\d{1,6}$/.test(value.trim()) ? Number(value) : undefined;

/** 單一段落的文字片段數 */
const MAX_SPANS = 5_000;

type Kind =
  | { type: 'paragraph' | 'quote' | 'code' }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6 }
  | { type: 'listItem'; marker: string; depth: number };
interface Context {
  kind: Kind;
  style: Omit<Span, 'text'>;
  /** 目前清單；ordered 為下一個編號 */
  list: { depth: number; ordered: number | undefined };
}

/**
 * imageId 暫時是書內路徑，空字串代表無法取得；anchors 是各個 id 之後的第一個區塊。
 * used 是區塊、圖片與文字片段的總數；超過 limit 時停止，避免很小的檔案展開成大量元素。
 */
export function readXhtml(source: string, path: string, limit = Number.POSITIVE_INFINITY) {
  const blocks: Block[] = [];
  const anchors = new Map<string, number>();
  let spans: Span[] = [];
  let kind: Kind = { type: 'paragraph' };
  let hasText = false;
  let endsWithSpace = true;
  /** 段落中的圖片，等整段結束才放入，句子才不會被切斷 */
  let waiting: Block[] = [];

  let used = 0;
  function count() {
    if (++used > limit) throw new ImportError('too_expanded');
  }
  function push(block: Block) {
    count();
    blocks.push(block);
  }

  function flush() {
    if (hasText) {
      const first = spans[0];
      if (kind.type === 'code') {
        if (first) first.text = first.text.replace(/^\n/, ''); // HTML 規定略過 <pre> 後的第一個換行
      } else {
        let from = 0;
        let to = spans.length;
        for (let s = spans[from]; s; s = spans[++from]) {
          s.text = s.text.trimStart();
          if (s.text) break;
        }
        for (let s = spans[to - 1]; s; s = spans[--to - 1]) {
          s.text = s.text.trimEnd();
          if (s.text) break;
        }
        spans = spans.slice(from, to);
      }
      push({ ...kind, spans });
      if (kind.type === 'listItem') kind.marker = ''; // 同一項的後續段落不重複編號
    }
    for (const block of waiting) blocks.push(block); // 放入 waiting 時已經計數
    spans = [];
    waiting = [];
    hasText = false;
    endsWithSpace = true;
  }

  function add(raw: string, context: Context) {
    let text = raw;
    if (spans.length === 0) kind = context.kind;
    if (kind.type !== 'code') {
      text = text
        // 中文斷行不留空格；韓文以空格分詞，不在此列
        .replace(
          /(?<=[\u2e80-\u9fff\uf900-\uffef])[ \t\r]*\n\s*(?=[\u2e80-\u9fff\uf900-\uffef])/g,
          '',
        )
        .replace(/[ \t\r\n\f]+/g, ' ');
      if (endsWithSpace) text = text.replace(/^ /, '');
    }
    if (!text) return;
    endsWithSpace = text.endsWith(' ');
    hasText ||= /\S/.test(text);
    const last = spans.at(-1);
    const { bold, italic } = context.style;
    const same = last?.bold === bold && last?.italic === italic;
    // 片段太多時捨棄樣式、保留文字
    if (last && (same || spans.length >= MAX_SPANS)) last.text += text;
    else {
      count();
      spans.push({ text, ...context.style });
    }
  }

  function image(href: string | null, description: string | null, context: Context) {
    const alt = (description ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
    // 以圖片代替的罕用字，替代文字就是那個字
    if (hasText && /^(?![圖图])\p{Script=Han}$/u.test(alt)) return add(alt, context);
    const block: Block = { type: 'image', imageId: resolve(path, href)?.path ?? '', alt };
    if (hasText) {
      count();
      waiting.push(block);
    } else {
      flush();
      push(block);
    }
  }

  function visit(el: Element, context: Context) {
    const name = el.localName;
    if (SKIP.has(name) || el.hasAttribute('hidden')) return;
    const block = BLOCKS.has(name);
    if (block) flush();
    for (const id of [el.getAttribute('id'), name === 'a' ? el.getAttribute('name') : null])
      if (id && !anchors.has(id)) anchors.set(id, blocks.length);
    // 紙本頁碼會混進句子裡
    if (/\bpagebreak\b/.test(el.getAttribute('epub:type') ?? '')) return;

    const next = { ...context };
    const level = name.match(/^h([1-6])$/)?.[1];
    if (level) next.kind = { type: 'heading', level: Number(level) as 1 | 2 | 3 | 4 | 5 | 6 };
    else if (name === 'blockquote') next.kind = { type: 'quote' };
    else if (name === 'pre') next.kind = { type: 'code' };
    else if (name === 'b' || name === 'strong') next.style = { ...context.style, bold: true };
    else if (name === 'i' || name === 'em' || name === 'cite')
      next.style = { ...context.style, italic: true };
    else if (name === 'ul' || name === 'ol') {
      const start = integer(el.getAttribute('start')) ?? 1;
      next.list = { depth: context.list.depth + 1, ordered: name === 'ol' ? start : undefined };
    } else if (name === 'li') {
      const { list } = context;
      if (list.ordered !== undefined)
        list.ordered = integer(el.getAttribute('value')) ?? list.ordered;
      const marker = list.ordered === undefined ? '•' : `${list.ordered++}.`;
      next.kind = { type: 'listItem', marker, depth: Math.max(0, list.depth) };
    } else if ((name === 'td' || name === 'th') && hasText) add('　', context);
    else if (name === 'hr') push({ type: 'divider' });
    else if (name === 'br') {
      if (context.kind.type === 'code') add('\n', context);
      else if (context.kind.type === 'heading') add(' ', context);
      else flush(); // 許多中文書用 <br> 分段
    } else if (name === 'img') image(el.getAttribute('src'), el.getAttribute('alt'), context);
    else if (name === 'svg') {
      // 封面常包在 SVG 裡；其餘向量圖不支援
      for (const inner of el.getElementsByTagNameNS('*', 'image'))
        image(inner.getAttribute('xlink:href') ?? inner.getAttribute('href'), null, context);
      return;
    }

    if (name === 'rt') add('（', context);
    for (const child of el.childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE) visit(child as Element, next);
      else if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE)
        add(child.nodeValue ?? '', next);
    }
    if (name === 'rt') add('）', context);
    if (block) flush();
  }

  const doc = parseXhtml(source);
  const body = doc.getElementsByTagNameNS('*', 'body')[0] ?? doc.documentElement;
  visit(body, {
    kind: { type: 'paragraph' },
    style: {},
    list: { depth: -1, ordered: undefined },
  });
  flush();
  return { blocks, anchors, used };
}
