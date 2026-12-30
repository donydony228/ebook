import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, expect, test } from 'vitest';

const dir = new URL('./', import.meta.url);
let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort())
    db.exec(readFileSync(new URL(file, dir), 'utf8'));
});

const addBook = (id: string, files = '[]') =>
  db
    .prepare(
      `INSERT INTO books (id, format, title, author, reflowable, added_at, updated_at, files, total_bytes, seq)
       VALUES (?, 'epub', '書', '', 1, 1, 1, ?, 0, 1)`,
    )
    .run(id, files);
const addProgress = (id: string, fraction = 0.5) =>
  db.prepare(`INSERT INTO progress VALUES (?, '{}', ?, 1, 2)`).run(id, fraction);

test('刪除書籍時一併刪除進度，且不影響其他書', () => {
  for (const id of ['a', 'b']) {
    addBook(id);
    addProgress(id);
  }
  db.exec(`DELETE FROM books WHERE id = 'a'`);
  expect(db.prepare('SELECT book_id FROM progress').all()).toEqual([{ book_id: 'b' }]);
});

test('拒絕不合法的資料', () => {
  expect(() => addBook('a', '不是 JSON')).toThrow();
  expect(() => addProgress('不存在的書')).toThrow();
  addBook('a');
  expect(() => addProgress('a', 1.5)).toThrow();
  expect(() => db.exec('INSERT INTO sync_state VALUES (2, 0)')).toThrow();
});

test('雲端用量隨檔案的新增、改大小與刪除更新', () => {
  const used = () => db.prepare('SELECT used_bytes FROM storage_usage').get()?.used_bytes;
  const add = (book: string, size: number) =>
    db
      .prepare(`INSERT INTO stored_files (book_id, sha256, size) VALUES (?, 'x', ?)`)
      .run(book, size);
  expect(used()).toBe(0);
  add('a', 100);
  add('b', 50);
  expect(used()).toBe(150);
  db.exec(`UPDATE stored_files SET size = 120 WHERE book_id = 'a'`);
  expect(used()).toBe(170);
  db.exec(`DELETE FROM stored_files WHERE book_id = 'a'`);
  expect(used()).toBe(50);
  expect(() => add('c', 0)).toThrow();
});
