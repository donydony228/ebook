// 只供測試：產生 EPUB。
type Files = Record<string, string | Uint8Array<ArrayBuffer>>;

async function deflate(data: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** claim 可謊報解壓後的大小；flags 為 1 代表有密碼 */
export async function makeZip(files: Files, options: { claim?: number; flags?: number } = {}) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const directory: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  const add = (list: Uint8Array<ArrayBuffer>[], ...items: Uint8Array<ArrayBuffer>[]) => {
    list.push(...items);
    return items.reduce((sum, i) => sum + i.length, 0);
  };
  const record = (...fields: [size: 2 | 4, value: number][]) => {
    const view = new DataView(new ArrayBuffer(fields.reduce((sum, [n]) => sum + n, 0)));
    let at = 0;
    for (const [n, value] of fields) {
      if (n === 2) view.setUint16(at, value, true);
      else view.setUint32(at, value, true);
      at += n;
    }
    return new Uint8Array(view.buffer);
  };
  let directorySize = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    const stored = name === 'mimetype';
    const packed = stored ? data : await deflate(data);
    const title = new TextEncoder().encode(name);
    const common: [2 | 4, number][] = [
      [2, 20],
      [2, options.flags ?? 0],
      [2, stored ? 0 : 8],
      [4, 0],
      [4, 0],
      [4, packed.length],
      [4, options.claim ?? data.length],
      [2, title.length],
      [2, 0],
    ];
    directorySize += add(
      directory,
      record([4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]),
      title,
    );
    offset += add(parts, record([4, 0x04034b50], ...common), title, packed);
  }
  const count = Object.keys(files).length;
  const end = record(
    [4, 0x06054b50],
    [2, 0],
    [2, 0],
    [2, count],
    [2, count],
    [4, directorySize],
    [4, offset],
    [2, 0],
  );
  return new Blob([...parts, ...directory, end]);
}

export const xhtml = (body: string, head = '') =>
  `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>標題</title>${head}</head><body>${body}</body></html>`;

/** files 的路徑相對於 OEBPS/；沒有指定 spine 時，所有 .xhtml 依序列入閱讀順序 */
export function makeEpub(
  files: Files,
  options: {
    metadata?: string;
    /** 附加在 manifest 項目上的屬性 */
    properties?: Record<string, string>;
    spine?: string[];
    outside?: Files;
    zip?: Parameters<typeof makeZip>[1];
  } = {},
) {
  const names = Object.keys(files);
  const type = (name: string) =>
    name.endsWith('.ncx') ? 'application/x-dtbncx+xml' : 'application/xhtml+xml';
  const items = names.map(
    (name, i) =>
      `<item id="i${i}" href="${name.split('/').map(encodeURIComponent).join('/')}" media-type="${type(name)}" ${options.properties?.[name] ?? ''}/>`,
  );
  const spine = options.spine ?? names.filter((name) => name.endsWith('.xhtml'));
  const refs = spine.map((name) => `<itemref idref="i${names.indexOf(name)}"/>`);
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">${options.metadata ?? '<dc:title>書名</dc:title>'}</metadata><manifest>${items.join('')}</manifest><spine>${refs.join('')}</spine></package>`;
  return makeZip(
    {
      mimetype: 'application/epub+zip',
      'META-INF/container.xml':
        '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
      'OEBPS/content.opf': opf,
      ...Object.fromEntries(names.map((name) => [`OEBPS/${name}`, files[name] ?? ''])),
      ...options.outside,
    },
    options.zip,
  );
}
