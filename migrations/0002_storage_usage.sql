-- 雲端用量。上傳前先在這裡登記大小，已上傳但尚未登記成書的檔案也計入，才不會超出免費額度。
-- 上傳失敗時保留登記：寧可多算，重送時沿用同一筆。刪除書籍並清除 R2 後才移除。
CREATE TABLE stored_files (
  book_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size > 0),
  -- 第一次登記的時間，用來找出很久沒有登記成書的上傳
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  PRIMARY KEY (book_id, sha256)
) STRICT, WITHOUT ROWID;

-- 總和由觸發器維護；每次上傳都重新加總會用完 D1 的每日讀取額度
CREATE TABLE storage_usage (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  used_bytes INTEGER NOT NULL CHECK (used_bytes >= 0)
) STRICT;
INSERT INTO storage_usage (id, used_bytes) VALUES (1, 0);

CREATE TRIGGER stored_files_insert AFTER INSERT ON stored_files BEGIN
  UPDATE storage_usage SET used_bytes = used_bytes + NEW.size;
END;
CREATE TRIGGER stored_files_update AFTER UPDATE OF size ON stored_files BEGIN
  UPDATE storage_usage SET used_bytes = used_bytes + NEW.size - OLD.size;
END;
CREATE TRIGGER stored_files_delete AFTER DELETE ON stored_files BEGIN
  UPDATE storage_usage SET used_bytes = used_bytes - OLD.size;
END;
