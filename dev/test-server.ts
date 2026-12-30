// 供測試使用：在本機的 workerd 執行真正的 Worker，並接上模擬的 D1 與 R2。
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { build } from 'vite';

export const KEY = 'b2'.repeat(32);
export const ORIGIN = 'https://ebook.test';

export async function startServer() {
  const output = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: {
        entry: fileURLToPath(new URL('../worker/index.ts', import.meta.url)),
        formats: ['es'],
        fileName: 'worker',
      },
    },
  });
  const [bundle] = Array.isArray(output) ? output : [output];
  const chunk = bundle && 'output' in bundle ? bundle.output[0] : undefined;
  if (chunk?.type !== 'chunk') throw new Error('打包失敗');
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: chunk.code,
      compatibilityDate: '2026-12-01',
      bindings: { ACCESS_KEY: KEY },
      d1Databases: ['DB'],
      r2Buckets: ['BOOKS'],
    }),
  );
  const db = await mf.getD1Database('DB');
  const bucket = await mf.getR2Bucket('BOOKS');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    const sql = readFileSync(new URL(file, dir), 'utf8').replace(/^\s*--.*$/gm, '');
    // 觸發器裡也有分號，以行尾的 ); 或 END; 等完整陳述式切開
    for (const statement of sql.split(/;\n(?!END)/).filter((s) => s.trim()))
      await db.prepare(statement).run();
  }
  const body = JSON.stringify({ key: KEY });
  const res = await mf.dispatchFetch(`${ORIGIN}/api/unlock`, {
    method: 'POST',
    body,
    headers: { Origin: ORIGIN },
  });
  const cookie = (res.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '';
  return { mf, db, bucket, cookie };
}

export type Server = Awaited<ReturnType<typeof startServer>>;
