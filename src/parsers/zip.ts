import { ImportError, type Step } from '../import';

const MAX_ENTRIES = 5_000;
const MAX_NAME_BYTES = 1_024;
const MAX_DIRECTORY_BYTES = 5_000_000;
/** 一本書解壓後的總量上限；依實際解出的位元組計算，不相信檔案宣稱的大小 */
const MAX_TOTAL_BYTES = 250_000_000;

/** 找不到完全相同的檔名時的寬鬆比對：大小寫、Unicode 組合方式與網址編碼常不一致 */
function loose(name: string): string {
  let plain = name;
  try {
    plain = decodeURIComponent(name);
  } catch {
    // 檔名本身含有 %
  }
  return plain.normalize('NFC').toLowerCase();
}

interface Entry {
  encrypted: boolean;
  method: number;
  size: number;
  offset: number;
}

/**
 * 讀取 ZIP。檔名只當作查詢用的鍵，不會寫入檔案系統，所以 ../ 這類路徑沒有作用。
 * ponytail: 不支援 ZIP64 與分割檔；檔案上限 95 MB，用不到。
 */
export async function openZip(file: Blob, step: Step) {
  const view = async (start: number, end: number) => {
    const part = file.slice(start, end);
    if (start < 0 || part.size !== end - start) throw new ImportError('corrupt');
    return new DataView(await part.arrayBuffer());
  };

  // 結尾記錄後面可以有最多 65,535 位元組的註解
  const tail = await view(Math.max(0, file.size - 65_557), file.size);
  let at = tail.byteLength - 22;
  while (at >= 0 && tail.getUint32(at, true) !== 0x06054b50) at--;
  if (at < 0) throw new ImportError('corrupt');
  const size = tail.getUint32(at + 12, true);
  const start = tail.getUint32(at + 16, true);
  if (size > MAX_DIRECTORY_BYTES) throw new ImportError('too_expanded');

  const entries = new Map<string, Entry>();
  const directory = await view(start, start + size);
  for (let i = 0, count = 1; i + 46 <= size; count++) {
    if (directory.getUint32(i, true) !== 0x02014b50) throw new ImportError('corrupt');
    if (count > MAX_ENTRIES) throw new ImportError('too_expanded');
    const nameLength = directory.getUint16(i + 28, true);
    if (nameLength > MAX_NAME_BYTES) throw new ImportError('corrupt');
    const name = new TextDecoder().decode(
      new Uint8Array(directory.buffer, i + 46, Math.min(nameLength, size - i - 46)),
    );
    entries.set(name, {
      encrypted: (directory.getUint16(i + 8, true) & 1) === 1,
      method: directory.getUint16(i + 10, true),
      size: directory.getUint32(i + 20, true),
      offset: directory.getUint32(i + 42, true),
    });
    i += 46 + nameLength + directory.getUint16(i + 30, true) + directory.getUint16(i + 32, true);
  }

  const similar = new Map([...entries].map(([name, entry]) => [loose(name), entry]));

  let remaining = MAX_TOTAL_BYTES;

  /** 沒有這個檔案時回傳 undefined；解出超過 limit 或總量上限時立即停止 */
  async function read(name: string, limit: number): Promise<Blob | undefined> {
    if (name.length > MAX_NAME_BYTES) return undefined; // 正規化很長的名稱會非常慢
    const entry = entries.get(name) ?? similar.get(loose(name));
    if (!entry) return undefined;
    if (entry.encrypted) throw new ImportError('encrypted');
    const header = await view(entry.offset, entry.offset + 30);
    if (header.getUint32(0, true) !== 0x04034b50) throw new ImportError('corrupt');
    const from = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
    const packed = file.slice(from, from + entry.size);
    if (entry.method !== 0 && entry.method !== 8) throw new ImportError('corrupt');
    const stream =
      entry.method === 0
        ? packed.stream()
        : packed.stream().pipeThrough(new DecompressionStream('deflate-raw'));

    const reader = stream.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return new Blob(chunks);
        total += value.byteLength;
        remaining -= value.byteLength;
        if (total > limit || remaining < 0) throw new ImportError('too_expanded');
        chunks.push(value);
        await step(0);
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  }
  return { read };
}
