# 專案地圖

狀態：已填寫（TASK-001，2026-12-29）。

## 產品

- 名稱：電子書（ebook）
- 使用者：只有擁有者本人
- 核心工作流程：電腦匯入 PDF／EPUB／TXT／Markdown → 雲端同步 → iPhone 離線閱讀
- 決策背景：見 `ai/context/decisions.md`

## 技術棧

- 前端：Vite + 原生 TypeScript，不用前端框架
- 後端：Cloudflare Workers，與前端同網域，API 路徑為 `/api/*`
- 資料庫：D1、R2（TASK-002、TASK-005 建立）；裝置端用 IndexedDB（`src/storage.ts`）
- 身分驗證：單人存取金鑰（TASK-006）；設定與更換步驟見 `README.md`
- 測試：Vitest，在 Node 執行
- Lint 與格式：Biome
- 部署：推送 `main` 後由 GitHub Actions 檢查並部署到 Cloudflare；首次設定與回滾見 `DEPLOY.md`

## 重要目錄

| 路徑 | 用途 | 備註 |
|---|---|---|
| `src/` | 前端程式 | 入口 `src/main.ts`，頁面為根目錄 `index.html` |
| `shared/` | 前後端共用型別 | 書籍模型 `shared/book.ts`、API 契約 `shared/api.ts` |
| `migrations/` | D1 結構 | 只新增檔案，不改已發布的項目 |
| `src/styles/tokens.css` | 色彩、字級、間距等設計數值 | 規則見 `ai/context/design-system.md` |
| `src/ui/` | 共用元件 | 清單見 `ai/context/design-system.md` 的 S4 |
| `dev/` | 只供開發的展示頁 | 不進正式版本 |
| `src/api.ts`、`src/unlock.ts` | API 呼叫與解鎖對話框 | 畫面規格見 `ai/artifacts/專案設置/screen-spec-解鎖.md` |
| `src/import.ts` | 匯入流程與解析器介面 | 匯入時傳入 `src/parsers/index.ts` 的 `parsers` |
| `src/import-panel.ts` | 拖放區與逐本匯入進度 | 畫面規格見 `ai/artifacts/專案設置/screen-spec-匯入.md` |
| `src/shelf.ts` | 書架：排序、封面、進度與下載狀態 | 畫面規格見 `ai/artifacts/專案設置/screen-spec-書庫.md` |
| `src/parsers/` | 各格式解析器，用到才載入；`lines.ts` 是 TXT 與 Markdown 共用的編碼判斷、換行合併與章節切分 | `pdf.ts` 負責 PDF.js，`pdf-text.ts` 依位置重組段落，`epub.ts` 負責 EPUB 的書籍資訊、目錄與圖片，`epub-text.ts` 把 XHTML 轉為內容區塊，`zip.ts` 解壓；`*-sample.ts` 產生測試用檔案 |
| `src/reader.ts` | 閱讀畫面的外殼：工具列、滑桿、手勢與模式切換 | 規則見 `ai/artifacts/專案設置/screen-spec-閱讀.md` |
| `src/text-pages.ts` | 重排分頁與上下捲動，以及頁面與閱讀位置的換算；定義兩種模式共用的 `Pages` | 同上 |
| `src/pdf-pages.ts` | PDF 原頁的繪製與縮放，以及頁碼與重排位置互換 | 同上；進入原頁才載入 PDF.js |
| `src/auto-scroll.ts` | 自動播放：依速度往下捲、讓位給手指、保持螢幕恆亮 | 同上；只用於上下捲動 |
| `src/toc.ts` | 目錄面板與目前章節的判斷 | 規則見同一份畫面規格 |
| `src/appearance.ts` | 閱讀外觀面板，以及本機設定的讀取、套用與保存 | 主題另由 `index.html` 內嵌程式提早套用 |
| `src/progress.ts` | 全書百分比與閱讀位置的寫入順序 | 百分比只依字數計算，各裝置一致 |
| `src/sync.ts` | 送出佇列、重試與拉取雲端變更 | 各種變更的送出函式在 `src/transfer.ts` |
| `src/shelf-filter.ts` | 書庫的搜尋、閱讀狀態與排序 | 同上 |
| `src/book-edit.ts` | 編輯書名、作者與封面 | 同上；縮圖在 `src/parsers/cover.ts` |
| `src/update.ts` | 註冊 service worker、新版提示與更新 | 換版規則見 `architecture-map.md`；測試為 `dev/update.test.ts` |
| `src/install.ts`、`public/` | iPhone 加入主畫面的說明；app 名稱與圖示 | 圖示的來源是 `public/icon.svg`，改動後要重新輸出三個 PNG |
| `src/settings.ts` | 設定面板：雲端與裝置用量、各書大小、額度提醒 | 畫面規格見 `ai/artifacts/專案設置/screen-spec-設定.md` |
| `src/sync-status.ts` | 書庫的同步狀態、失敗原因與重試 | 畫面規格見 `ai/artifacts/專案設置/screen-spec-書庫.md` |
| `src/transfer.ts` | 上傳與下載整本書，送出修改、刪除與進度 | 整合測試使用 `dev/test-server.ts` |
| `src/storage.ts` | 裝置端書庫（IndexedDB）與變更佇列 | 改結構時在 `MIGRATIONS` 後面新增一項，不改既有項目 |
| `sw/` | service worker：讓 app 離線也能開啟 | `sw/plugin.ts` 在打包時填入檔案清單；開發模式不啟用 |
| `dev/*.test.ts` | 在真正的瀏覽器操作整個 app | 雙裝置同步 `e2e.test.ts`、離線開啟 `offline.test.ts`、版本更新 `update.test.ts`；沒有安裝 WebKit 時改用或只用 Chrome |
| `worker/` | API | 入口 `worker/index.ts`；有獨立的 tsconfig，不能使用 DOM |
| `.github/workflows/deploy.yml`、`.github/smoke.sh` | 自動檢查、部署與部署後檢查 | |
| `cloudflare.config.ts` | Worker 設定 | 外掛 2.x 不讀 `wrangler.jsonc` |
| `.cloudflare/` | build 產物與產生的型別 | 不進 git；前端產物不在 `dist/` |
| `tools/kanban/` | 治理看板 | http://127.0.0.1:4430 |
| `ai/` | 流程、情境與產出物 | |

測試檔與原始碼放在一起：`*.test.ts` 在 Node 執行；`*.browser.test.ts` 用電腦上已安裝的 Chrome 執行。

## 常用指令

| 指令 | 用途 | 備註 |
|---|---|---|
| `npm run dev` | 同時啟動頁面與 API | |
| `npm run check` | lint、型別、測試、build | 完成任務前必跑 |
| `npm run format` | 自動修正格式 | |
| `npm run preview` | 預覽 build 結果 | 先跑 `npm run build`；不可與 `dev` 同時啟動，兩者共用本機資料庫會互鎖 |
| `npm run kanban` | 啟動看板 | |

舊版程式只作參考：`git show fa1ea57:<路徑>`。
