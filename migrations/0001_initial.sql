-- 每次寫入都把 sync_state.seq 加一並記到該列，裝置以此增量同步，不依賴裝置時鐘。
CREATE TABLE sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  seq INTEGER NOT NULL
) STRICT;
INSERT INTO sync_state (id, seq) VALUES (1, 0);

-- 只有檔案全部上傳完成的書才會出現在這裡
CREATE TABLE books (
  id TEXT PRIMARY KEY,
  format TEXT NOT NULL CHECK (format IN ('pdf', 'epub', 'txt', 'md')),
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  reflowable INTEGER NOT NULL CHECK (reflowable IN (0, 1)),
  page_count INTEGER,
  added_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- FileEntry[] 的 JSON；檔案本體在 R2 的 books/<id>/<sha256>
  files TEXT NOT NULL CHECK (json_valid(files)),
  cover_sha256 TEXT,
  total_bytes INTEGER NOT NULL,
  seq INTEGER NOT NULL
) STRICT;
CREATE INDEX books_seq ON books (seq);

CREATE TABLE progress (
  book_id TEXT PRIMARY KEY REFERENCES books (id) ON DELETE CASCADE,
  position TEXT NOT NULL CHECK (json_valid(position)),
  fraction REAL NOT NULL CHECK (fraction BETWEEN 0 AND 1),
  read_at INTEGER NOT NULL,
  seq INTEGER NOT NULL
) STRICT;
CREATE INDEX progress_seq ON progress (seq);

-- 刪除標記：只留 id，讓離線裝置得知刪除，也避免舊裝置把書重新上傳
CREATE TABLE deleted_books (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL
) STRICT;
CREATE INDEX deleted_books_seq ON deleted_books (seq);
