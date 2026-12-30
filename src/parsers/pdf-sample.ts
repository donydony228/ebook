// 測試用：產生最小的 PDF，精確控制每個字的位置。不會進入正式版本。

export interface Text {
  text: string;
  x: number;
  /** 由頁面下緣往上 */
  y: number;
  size?: number;
}
interface Bookmark {
  title: string;
  page: number;
  top?: number;
  children?: Bookmark[];
}

export const PAGE = { width: 400, height: 600 };

const hex = (text: string) =>
  [...Array(text.length).keys()]
    .map((i) => text.charCodeAt(i).toString(16).padStart(4, '0'))
    .join('');

const scramble = (text: string) =>
  text.replace(/./g, (c) => String.fromCharCode(0x600 + (c.charCodeAt(0) % 0x700)));

export function makePdf(options: {
  pages: Text[][];
  outline?: Bookmark[];
  info?: { title?: string; author?: string };
  vertical?: boolean;
  /** 字碼只是字體內的編號，又不附對照，抽不出正確文字 */
  unmapped?: boolean;
  /** 改用沒有內嵌、需要 Adobe 對照表的 Big5 字體 */
  big5?: { hex: string };
  encrypted?: boolean;
}): Blob {
  const objects: string[] = [];
  const add = (body = '') => objects.push(body);
  const stream = (data: string) => `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;
  const catalog = add();
  const tree = add();
  const descriptor = add(
    '<< /Type /FontDescriptor /FontName /Sample /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>',
  );
  const big5 = options.big5 !== undefined;
  const descendant = add(
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Sample /CIDSystemInfo << /Registry (Adobe) /Ordering (${big5 ? 'CNS1' : 'Identity'}) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /DW 1000 ${big5 ? '' : '/W [32 126 500]'} >>`,
  );
  const map = add(
    stream(
      '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def\n1 begincodespacerange <0000> <ffff> endcodespacerange\n1 beginbfrange <0000> <ffff> <0000> endbfrange\nendcmap end end',
    ),
  );
  const encoding = big5 ? 'ETen-B5-H' : options.vertical ? 'Identity-V' : 'Identity-H';
  const font = add(
    `<< /Type /Font /Subtype /Type0 /BaseFont /Sample /Encoding /${encoding} /DescendantFonts [${descendant} 0 R] ${options.unmapped || big5 ? '' : `/ToUnicode ${map} 0 R`} >>`,
  );
  const pages = options.pages.map((texts) => {
    const content = add(
      stream(
        texts
          .map(
            ({ text, x, y, size = 10 }) =>
              `BT /F ${size} Tf ${x} ${y} Td <${options.big5?.hex ?? hex(options.unmapped ? scramble(text) : text)}> Tj ET`,
          )
          .join('\n'),
      ),
    );
    return add(
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources << /Font << /F ${font} 0 R >> >> /Contents ${content} 0 R >>`,
    );
  });
  objects[tree - 1] =
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((p) => `${p} 0 R`).join(' ')}] >>`;

  /** 回傳第一個與最後一個子項目 */
  const bookmarks = (list: Bookmark[], parent: number): string => {
    const ids = list.map(() => add());
    list.forEach((b, i) => {
      const top = b.top === undefined ? 'null' : b.top;
      objects[(ids[i] as number) - 1] =
        `<< /Title <feff${hex(b.title)}> /Parent ${parent} 0 R /Dest [${pages[b.page] ?? 9999} 0 R /XYZ 0 ${top} 0]` +
        (ids[i - 1] ? ` /Prev ${ids[i - 1]} 0 R` : '') +
        (ids[i + 1] ? ` /Next ${ids[i + 1]} 0 R` : '') +
        (b.children ? bookmarks(b.children, ids[i] as number) : '') +
        ' >>';
    });
    return ` /First ${ids[0]} 0 R /Last ${ids.at(-1)} 0 R /Count ${list.length}`;
  };
  let root = `/Type /Catalog /Pages ${tree} 0 R`;
  if (options.outline) {
    const outline = add();
    objects[outline - 1] = `<< /Type /Outlines${bookmarks(options.outline, outline)} >>`;
    root += ` /Outlines ${outline} 0 R`;
  }
  objects[catalog - 1] = `<< ${root} >>`;
  const { title = '', author = '' } = options.info ?? {};
  const info = add(`<< /Title <feff${hex(title)}> /Author <feff${hex(author)}> >>`);
  const secret = '00'.repeat(32);
  const encrypt = options.encrypted
    ? add(`<< /Filter /Standard /V 2 /R 3 /Length 128 /P -4 /O <${secret}> /U <${secret}> >>`)
    : 0;

  let out = '%PDF-1.7\n';
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const start = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) out += `${String(at).padStart(10, '0')} 00000 n \n`;
  out += `trailer << /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R`;
  if (encrypt) out += ` /Encrypt ${encrypt} 0 R /ID [<${'ab'.repeat(16)}> <${'ab'.repeat(16)}>]`;
  out += ` >>\nstartxref\n${start}\n%%EOF`;
  return new Blob([out], { type: 'application/pdf' });
}

/** 依固定行寬排版：首行縮排兩字，每行 30 個全形字寬，由上往下 */
export function typeset(
  paragraphs: string[],
  options: { indent?: number; perPage?: number; top?: number } = {},
): Text[][] {
  const { indent = 2, perPage = 30, top = 560 } = options;
  const units = 30;
  const lines: { text: string; x: number }[] = [];
  const width = (s: string) => [...s].reduce((sum, c) => sum + (c < '\u007f' ? 0.5 : 1), 0);
  for (const paragraph of paragraphs) {
    let line = '';
    let start = indent;
    const end = () => {
      lines.push({ text: line.trimEnd(), x: 50 + start * 10 });
      line = '';
      start = 0;
    };
    // 中文逐字、西文逐詞換行
    for (const word of paragraph.match(/[\x21-\x7e]+ ?|[^\x21-\x7e]/g) ?? []) {
      if (width(line + word.trimEnd()) > units - start) end();
      line += word;
    }
    end();
  }
  const pages: Text[][] = [];
  lines.forEach((line, i) => {
    if (i % perPage === 0) pages.push([]);
    pages.at(-1)?.push({ ...line, y: top - (i % perPage) * 16 });
  });
  return pages;
}
