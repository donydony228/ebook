import {
  AnnotationMode,
  getDocument,
  type PDFDocumentProxy,
  type PDFPageProxy,
  PDFWorker,
  Util,
  VerbosityLevel,
} from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ImportError, type Parser, type Step } from '../import';
import { chapterLevel, toContent } from './lines';
import {
  type Item,
  type Line,
  type Mark,
  normalize,
  removeFurniture,
  toBlocks,
  toLines,
} from './pdf-text';

/** 平均每頁少於這個字數，視為掃描檔 */
const MIN_CHARS_PER_PAGE = 25;
const COVER = { width: 480, height: 960 };

/** 解讀沒有內嵌字體的中文 PDF，以及 JPEG 2000、JBIG2 圖片所需的檔案；用到才下載 */
const RESOURCES = import.meta.glob<string>(
  [
    '/node_modules/pdfjs-dist/cmaps/*.bcmap',
    '/node_modules/pdfjs-dist/wasm/{jbig2,openjpeg,qcms_bg}.wasm',
  ],
  { query: '?url&no-inline', import: 'default', eager: true },
);
class Resources {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const url = Object.entries(RESOURCES).find(([path]) => path.endsWith(`/${filename}`))?.[1];
    const response = url ? await fetch(url) : undefined;
    if (!response?.ok) throw new Error(`無法載入 ${filename}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

/** 每本書用自己的 Worker：異常檔案讓它停不下來時，可以直接終止 */
export async function openPdf(file: Blob, step: Step) {
  const worker = new Worker(workerUrl, { type: 'module' });
  const crashed = new Promise<never>((_, reject) => {
    worker.addEventListener('error', (e) => {
      // 程式碼沒下載成功時，事件不帶訊息
      reject(new ImportError(e.message ? 'corrupt' : 'unavailable', e));
    });
  });
  crashed.catch(() => {});

  /** 等待 Worker 的結果，期間仍能更新畫面與取消 */
  async function wait<T>(work: Promise<T>, fraction = 0): Promise<T> {
    let done = false;
    const finish = () => {
      done = true;
    };
    const settled = work.then(finish, finish);
    while (!done) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 100);
      });
      await Promise.race([settled, tick, crashed]).finally(() => clearTimeout(timer));
      await step(fraction);
    }
    return work;
  }

  try {
    const task = getDocument({
      data: await file.arrayBuffer(),
      worker: PDFWorker.create({ port: worker }),
      BinaryDataFactory: Resources,
      useWorkerFetch: false,
      enableXfa: false,
      maxImageSize: 50_000_000, // 像素；避免一張圖就耗盡記憶體
      verbosity: VerbosityLevel.ERRORS,
    });
    const pdf = await wait(task.promise);
    return { pdf, wait, close: () => worker.terminate() };
  } catch (error) {
    worker.terminate();
    if (error instanceof Error && error.name === 'PasswordException')
      throw new ImportError('encrypted', error);
    throw error;
  }
}

async function readPage(page: PDFPageProxy): Promise<{ lines: Line[]; vertical: boolean }> {
  const { items, styles } = await page.getTextContent();
  const { transform } = page.getViewport({ scale: 1 });
  const across: Item[] = [];
  const down: Item[] = [];
  for (const item of items) {
    if (!('str' in item) || !item.str) continue;
    const [a, b, , , x, y] = Util.transform(transform, item.transform) as number[] as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    if (a <= 0 || Math.abs(b) > a * 0.1) continue; // 斜的浮水印
    const text = normalize(item.str);
    const size = Math.hypot(a, b);
    if (styles[item.fontName]?.vertical) down.push({ text, x: y, y: -x, width: item.height, size });
    else across.push({ text, x, y, width: item.width, size });
  }
  const length = (list: Item[]) => list.reduce((sum, i) => sum + i.text.length, 0);
  const vertical = length(down) > length(across);
  return { lines: toLines(vertical ? down : across), vertical };
}

type Outline = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>;
type Wait = Awaited<ReturnType<typeof openPdf>>['wait'];

/** 展開書籤；指向不存在頁面的項目略過 */
async function readMarks(pdf: PDFDocumentProxy, vertical: boolean[], wait: Wait) {
  const marks: Mark[] = [];
  const walk = async (outline: Outline, depth: number) => {
    for (const { title, dest, items } of outline) {
      const mark = await wait(
        resolve(dest).catch(() => null),
        0.9,
      );
      const name = normalize(title).replace(/\s+/g, ' ').trim();
      if (mark && name) marks.push({ title: name, depth, ...mark });
      await walk(items, depth + 1);
    }
  };
  async function resolve(dest: Outline[number]['dest']) {
    const target = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    if (!target) return null;
    const [ref, kind, ...at] = target;
    const page = typeof ref === 'number' ? ref : await pdf.getPageIndex(ref);
    if (!(page >= 0 && page < pdf.numPages)) return null;
    const top = { XYZ: at[1], FitH: at[0], FitBH: at[0], FitR: at[3] }[String(kind?.name)];
    if (typeof top !== 'number' || vertical[page]) return { page, y: null };
    const viewport = (await pdf.getPage(page + 1)).getViewport({ scale: 1 });
    return { page, y: viewport.convertToViewportPoint(0, top)[1] as number };
  }
  await walk(
    (await wait(
      pdf.getOutline().catch(() => null),
      0.9,
    )) ?? [],
    0,
  );
  return marks;
}

async function renderCover(pdf: PDFDocumentProxy): Promise<Blob | undefined> {
  const page = await pdf.getPage(1);
  const { width, height } = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({
    scale: Math.min(COVER.width / width, COVER.height / height),
  });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  await page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.85),
  );
  canvas.width = 0; // Safari 不會立刻回收畫布記憶體
  return blob ?? undefined;
}

const count = (lines: Line[][], pattern: RegExp) =>
  lines.flat().reduce((sum, l) => sum + (l.text.match(pattern)?.length ?? 0), 0);

/** 轉檔程式常把檔名或預設值當成書名 */
const realTitle = (title: unknown) =>
  typeof title === 'string' &&
  !/^(?:untitled|無標題|microsoft \w+ - .*|.*\.(?:docx?|indd|pdf|qxd|tex|rtf|odt))$/i.test(
    title.trim(),
  )
    ? normalize(title)
    : '';

export const parsePdf: Parser = async (file, step) => {
  const { pdf, wait, close } = await openPdf(file, step);
  try {
    const { numPages: pageCount } = pdf;
    const pages: Line[][] = [];
    const vertical: boolean[] = [];
    for (let n = 1; n <= pageCount; n++) {
      const read = async () => {
        const page = await pdf.getPage(n);
        const result = await readPage(page);
        page.cleanup();
        return result;
      };
      // 單一頁面損壞時略過，其他頁仍可閱讀
      const page = await wait(
        read().catch(() => ({ lines: [], vertical: false })),
        (0.9 * n) / pageCount,
      );
      pages.push(page.lines);
      vertical.push(page.vertical);
    }
    const marks = await readMarks(pdf, vertical, wait);
    const cover = await wait(
      renderCover(pdf).catch(() => undefined),
      0.95,
    );
    const info = (
      await wait(
        pdf.getMetadata().catch(() => null),
        0.95,
      )
    )?.info as Record<string, unknown> | undefined;

    const body = removeFurniture(pages);
    // 缺少字碼對照的檔案抽出來是亂碼，與掃描檔一樣只能看原頁。
    // ponytail: 只認得出落在冷門文字區的亂碼；剛好變成英數或漢字的無法分辨
    const readable = count(body, /[\p{L}\p{N}]/gu);
    const odd = count(body, /[\p{Co}\p{Cn}\ufffd\u0180-\u036f\u0530-\u1dff]/gu);
    const reflowable = readable >= pageCount * MIN_CHARS_PER_PAGE && odd < readable * 0.2;
    const blocks = reflowable ? toBlocks(body, marks) : [];
    return {
      title: realTitle(info?.Title),
      ...(typeof info?.Author === 'string' && { author: normalize(info.Author) }),
      reflowable,
      pageCount,
      content: reflowable
        ? toContent(blocks, marks.length ? chapterLevel(blocks) : 2)
        : {
            chapters: [],
            toc: marks.map(({ title, depth, page }) => ({
              title,
              depth,
              target: { kind: 'page', page },
            })),
          },
      ...(cover && { cover }),
    };
  } finally {
    close();
  }
};
