# 架構地圖

狀態：已填寫（TASK-005，2026-12-29）。端點由 TASK-006、019、020 實作。

## 系統總覽

裝置端以 IndexedDB 為主，所有操作先寫本機，再與雲端同步。電腦解析書籍後，上傳原檔與解析結果；手機下載解析結果，不需重新解析。

```text
瀏覽器（解析、閱讀、IndexedDB） ⇄ Worker /api/*（驗證、同步） ⇄ D1（書籍資料、進度、刪除標記）
                                                              ⇄ R2（書檔，不公開）
```

| 內容 | 正本 |
|---|---|
| 書籍與閱讀位置型別 | `shared/book.ts` |
| API 欄位、大小限制、錯誤碼 | `shared/api.ts` |
| D1 結構 | `migrations/` |
| 裝置端結構 | `src/storage.ts` |

## API 契約

除 `health` 與 `unlock` 外，一律需要解鎖。錯誤回應為 `{ error, missing? }`。

| 方法與路徑 | 用途 | 成功 |
|---|---|---|
| `GET /api/health` | 健康檢查 | 200 |
| `POST /api/unlock` | 以存取金鑰換取 cookie；金鑰錯誤回 401 | 204 |
| `PUT /api/books/:id/files/:sha256` | 上傳一個檔案，須帶 `Content-Length` | 204 |
| `GET /api/books/:id/files/:sha256` | 下載一個檔案 | 200 |
| `GET /api/books/:id/files` | 取得這本書的檔案清單 | 200 |
| `PUT /api/books/:id` | 檔案都上傳後，登記書籍 | 200 |
| `PATCH /api/books/:id` | 修改書名、作者或封面 | 200 |
| `DELETE /api/books/:id` | 永久刪除 | 204 |
| `PUT /api/books/:id/progress` | 更新閱讀進度 | 200 |
| `GET /api/changes?since=` | 取得某次之後的所有變更 | 200 |
| `GET /api/usage` | 雲端用量 | 200 |

### 行為規則

- **解鎖**：cookie 是以 `ACCESS_KEY` 簽章的到期時間，伺服器不保存 session。效期 400 天，使用中的裝置每 30 天自動換發。更換 `ACCESS_KEY` 會讓所有裝置失效；無法只登出單一裝置。
- **寫入來源**：GET、HEAD 以外的請求，`Origin` 必須與網址同源，否則回 403。
- **金鑰設定錯誤**：`ACCESS_KEY` 未設定、少於 32 字元或不是文字時，除 `health` 外一律回 500。
- **識別碼**：`:id` 是小寫 UUID，`:sha256` 是 64 位小寫十六進位；格式不符回 400。R2 鍵固定為 `books/<id>/<sha256>`，由伺服器組成。
- **上傳**：先逐一上傳檔案，最後登記書籍。登記時確認每個檔案都在 R2 且大小相符，缺少時回 409。完成登記前，其他裝置看不到這本書。
- **雲端用量**：總用量上限為 `FREE_STORAGE_BYTES`（10 GB），超過時上傳回 507 `storage_full`；單檔過大則回 413 `too_large`。上傳前先在 `stored_files` 登記大小，`storage_usage` 由觸發器維護總和；檢查與登記在同一個陳述式，同時上傳也不會一起超過。上傳失敗時保留登記，重送沿用同一筆，因此只會多算、不會少算（還原 D1 時除外，見 `DEPLOY.md`）。刪除書籍時，依序寫入刪除標記、清除 R2、刪除 `stored_files` 的紀錄；沒有登記成書的 id 也要能刪除，否則中途放棄的上傳會一直佔用額度。
- **下載**：一律以附件回應，並禁止瀏覽器當成網頁執行，因為書檔可能含有腳本。
- **重送**：所有寫入都可安全重送，結果相同。
- **完整性**：上傳時由 R2 核對 SHA-256；下載後由裝置核對。
- **衝突**：書籍資訊比 `updatedAt`，進度比 `readAt`，較新的為準；較舊的寫入不報錯，回應目前的值。晚於伺服器現在時間的時間戳，改用伺服器時間，避免時鐘過快的裝置永遠獲勝。
- **採用回應**：送出成功後，若佇列中該筆的 `version` 沒變，裝置必須以回應的內容與時間戳覆寫本機；已有新修改時則保留本機。覆寫與 `finishChange` 放在同一筆交易，不可用 `applyChanges()`，它會因本機時間較大而略過。否則時鐘不準的裝置會略過其他裝置的修改，一直停在舊的內容。
- **修改用 `PATCH`**：改書名、作者或封面時不可重送 `PUT /api/books/:id`，本機較舊的檔案清單會蓋掉其他裝置剛換的封面。
- **刪除**：先在同一個 D1 交易移除書籍並留下刪除標記，再清除 R2 中該書的所有檔案。R2 清除失敗時回 500；重送 `DELETE` 會繼續清除。已刪除的 id 再寫入一律回 410。更換封面後，舊封面留在 R2 並計入用量，刪除書籍時才清除。
- **增量同步**：每次寫入取得遞增的 `seq`。`changes` 回傳 `seq` 大於 `since` 的書籍、進度與刪除標記；每頁有上限，不得跳過未回傳的 `seq`。進度可能比書先出現在前一頁，而裝置會略過沒有書的進度，所以回傳書籍時一併附上它的進度。
- **快取**：回應一律 `Cache-Control: private, no-store`。

### Story 對應

| Story | 端點 |
|---|---|
| 書籍上傳與下載 | 檔案三個端點、`PUT /api/books/:id`、`changes` |
| 閱讀進度同步 | `PUT .../progress`、`changes` |
| 書籍資料與刪除同步 | `PATCH`、`DELETE`、`changes` |
| 斷線補傳與同步狀態 | 所有寫入可重送、錯誤碼區分可否重試 |
| 儲存空間顯示 | `usage` |

## 平台限制（2026-12-29 查證，Workers 免費方案）

| 限制 | 數值 | 因應 |
|---|---|---|
| 請求大小 | 100 MB | 單檔上限 95 MB，單次串流上傳；要支援更大檔案時改用 R2 分段上傳 |
| 每次請求 CPU | 10 ms | 伺服器不解析書籍，也不自行計算檔案雜湊 |
| 記憶體 | 128 MB | 上傳與下載都用串流，不可整檔讀入 |
| D1 單列／字串 | 2 MB | 每本書最多 2,000 個檔案，清單以 JSON 存放 |
| D1 每次查詢的參數 | 100 個 | 檔案清單不拆成多列寫入 |

來源：[Workers](https://developers.cloudflare.com/workers/platform/limits/)、[R2](https://developers.cloudflare.com/r2/platform/limits/)、[D1](https://developers.cloudflare.com/d1/platform/limits/)

## 邊界

| 邊界 | 輸入 | 輸出 | 風險 |
|---|---|---|---|
| 書檔 → 解析器 | 不可信的檔案 | 純資料內容區塊 | 腳本注入、記憶體耗盡 |
| 瀏覽器 → Worker | 不可信的請求 | JSON 或檔案串流 | 漏驗證會外流或刪除書籍 |
| Worker → R2／D1 | 已驗證的識別碼 | 書檔與資料 | 誤刪、誤設公開 |

## 應遵循的模式

- 新端點加在 `worker/index.ts` 的 `protectedRoutes`（書籍端點在 `worker/books.ts`），執行到該處時已通過驗證；例外只有 `health` 與 `unlock`。
- 每次 D1 寫入與 `seq` 遞增放在同一個 `batch`。
- 發布後的 migration 不修改，只新增檔案。migration 比程式先上線，必須與上一版程式相容。
- 前端一律用 `src/api.ts` 的 `api()` 呼叫 `/api/*`，不直接用 `fetch`；它負責解鎖、重送與錯誤分類。
- 使用者選「稍後」解鎖後，由同步狀態（`src/sync-status.ts`）的「解鎖」按鈕呼叫 `src/api.ts` 的 `unlock()`。
- 本機寫入與佇列在同一筆交易（`src/storage.ts` 的 `enqueue`）；新增會改變書籍或進度的函式時也要這樣做。佇列只記哪本書的什麼變了，送出時才讀最新的值。
- 新的同步種類：在 `ChangeKind` 加一項，並在 `createSync()` 的 `senders` 提供可安全重送的函式，把 `signal` 傳給每個請求。本機寫入後呼叫 `run()`；進度須由呼叫端合併，避免每翻一頁就發出請求。
- 同步規則：先送出再拉取；同一本書先刪除、再上傳、最後才送進度，前一步失敗時後面等待。離線與 401 全部暫停；暫時錯誤從 5 秒起加倍重試，最長一小時；永久錯誤停止並記在 `Change.error`，再次修改或呼叫 `retry()` 才重送；410 移除本機的書。
- 書籍上傳與下載在 `src/transfer.ts`。上傳先登記，再依 409 的 `missing` 逐一補傳；佇列的 `book` 只代表上傳整本；修改書籍資訊用 `storage.editBook()`，排入 `edit` 並以 `PATCH` 送出，換了封面才附上封面。
- 其他裝置更換的封面以 `cover` 排入佇列下載，最後才處理。還沒下載整本的書也會先有封面。
- 閱讀進度：每次翻頁都寫入裝置，每 30 秒合併送出一次，關閉書或離開 app 時立即送出。`saveProgress()` 保證新的時間比已知的進度晚，時鐘較慢的裝置才能接續閱讀。閱讀中收到其他裝置較新的位置時只提示、不跳頁；是否為其他裝置的由 `src/progress.ts` 的 `remoteProgress()` 判斷。
- 離線開啟：service worker 只處理打包出來的程式檔案，整批下載完成才啟用；`/api/*` 完全不經過它，不會進快取。書籍一律讀 IndexedDB。
- 每個版本用自己的快取（`app-<版本>`）。新版在所有分頁關閉後才接手，並刪除舊快取；安裝時若檔案缺漏或首頁與清單不一致就放棄，維持舊版。瀏覽器每次開啟都會檢查 `/sw.js`，所以部署修正或還原後，下次重新開啟就會更新。
- 裝置上有 `content` 即代表整本可離線閱讀（`listBooks()` 的 `downloaded`）。下載時每個檔案核對後先存，`content` 必須最後才寫入。
- 需要整合測試時用 `dev/test-server.ts`，它在本機 workerd 執行真正的 Worker。以瀏覽器測試上傳時須走真實 HTTP（例如 Vite 的 proxy），Playwright 攔截請求會讓 WebKit 遺失檔案內容。Playwright 的 WebKit 須用 `launchPersistentContext`，無痕模式不能把檔案存進 IndexedDB。
- 雲端變更一律經 `applyChanges()` 套用：與進度 `cursor` 同一筆交易，不加入佇列。
- 新格式只需實作 `src/import.ts` 的 `Parser`：頻繁 `await step(進度)`，已知原因拋 `ImportError`。大小、取消、書名與寫入由 `importBook()` 處理，解析器不自行寫入。

- PDF 每本書使用獨立的 Worker，結束、取消或失敗時直接終止，異常檔案不會拖住 app。PDF.js 須維持在 6.2.108 以上（更早的版本可被惡意檔案執行程式）；不啟用 XFA 與 PDF 內的 JavaScript。
- PDF 的內容區塊以 `page` 記錄來源頁。只能看原頁的書 `reflowable` 為 `false`、`chapters` 為空，目錄指向頁碼。
- EPUB 以瀏覽器內建的 `DecompressionStream` 解壓（Safari 16.4 起），不用套件，才能依實際解出的位元組即時停止。上限：解壓總量 250 MB、5,000 個檔案、單一內文檔 10 MB、25 萬個區塊與文字片段、5,000 筆目錄、單張圖 5,000 萬像素。
- EPUB 內文以 `DOMParser` 解析後只取文字與圖片路徑，原始標記不進入畫面；外部資源與 SVG 檔不收。書內自訂的 XML 實體一律當成文字，相關程式不可移除。
- EPUB 已知限制：段落中的圖片移到該段之後；上標、下標與註腳連結只留文字；拼音與假名以括號附在字後；不套用原書樣式。
- 修改解析器的區塊切法，會讓重新匯入的書對不上原有的閱讀位置。

## 應避免的模式

- 把 HTML 存進書籍內容，或以 `innerHTML` 顯示。
- 讓 R2 bucket 或 `r2.dev` 網址公開。
- 只靠裝置時間判斷哪些資料需要同步。
