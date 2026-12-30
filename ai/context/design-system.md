# 設計系統（Design System）

由 Epic 0「專案設置」的「UI 設計系統」User Story 分五階段（框架 → 風格 → design token → 元件庫 → 版面）逐步填寫。**這份文件是後續所有功能 Epic 做 UI 時的單一事實來源**：任何前端任務開工前都要先讀它，能用既有 token／元件就必須用；缺的元件要照既有風格補做並登記回這裡（見 `ai/skills/project-kickoff.md` 步驟 6 與 `ai/skills/ui-mockup-gate.md`）。

狀態：S1–S5 已定案。

使用者指定方向（2026-12-29）：UI 儘量參考 Kobo 這類常見的手機閱讀器。S2 風格變體與 S5 版面都以此為前提。

## S1 底層框架

- UI 框架：無，原生 TypeScript 直接操作 DOM
- 元件庫策略：自建，以瀏覽器內建元件為底（`<dialog>`、`<input type="range">`、`<button>` 等），不引入元件套件
- 樣式方案：原生 CSS；風格值一律用 CSS 變數，三種閱讀主題以切換變數達成
- 選定理由：元件少且需貼近 Kobo 類閱讀器的外觀；離線包最小、無額外依賴；內建元件已處理大部分鍵盤與無障礙操作
- 未選方案：自製 + Tailwind（多一套工具，沒有框架時類別字串難整理）；現成 Web Components（離線包較大，需覆寫原有風格）
- 人工核准：Desmond／2026-12-29

## S2 風格方向

- 選定的 style tile：C 書房綠（`ai/artifacts/專案設置/mockups/style-tiles.html`，色值與尺寸以該檔 `.c` 為 S3 的起點）
- 色彩情緒：安靜、柔和；帶綠的淺底、白色卡片、單一深綠強調色；封面保留原色
- 字體個性：介面用黑體，內文與章名預設明體，使用者可改黑體
- 圓角／陰影傾向：封面 8、按鈕與選項 12、卡片 16、面板 24；陰影柔和且只用於浮起的元素，不與邊框疊用
- 密度：舒適；觸控目標至少 44px
- 亮／暗模式：亮色、護眼、暗色三種，九種組合的文字對比皆達 WCAG AA
- 閱讀器操作：內文全螢幕，點中間顯示浮動的上下工具列，外觀設定用底部面板
- 參考產品：Kobo 手機 app 的操作方式與資訊配置，不使用其品牌色與標誌
- 人工核准：Desmond／2026-12-29

## S3 Design Token 清單

實際檔案：`src/styles/tokens.css`，是數值的唯一來源；改值時同步更新本節。展示頁：`ai/artifacts/專案設置/mockups/tokens.html`。

- 元件只使用語意色，不直接使用色票，也不寫孤立的色碼或尺寸。
- 主題以 `<html data-theme="light|sepia|dark">` 切換，未設定時為亮色。
- `src/styles/tokens.test.ts` 會檢查三種主題的文字對比至少 4.5、控制項至少 3。

### Primitive Token

| 類別 | Token 與值 |
|---|---|
| 色票：綠 | `green-50` #eef7f2；`green-100` #d6ecdf；`green-200` #aedbc2；`green-300` #7fcfab；`green-400` #4fae85；`green-500` #328f69；`green-600` #277a5a；`green-700` #1f6b4f；`green-800` #17513c；`green-900` #0f3728；`green-950` #0b1f16 |
| 色票：中性 | `neutral-0` #ffffff；`neutral-50` #f0f4f1；`neutral-100` #e3eae6；`neutral-200` #cdd7d1；`neutral-300` #b0bdb6；`neutral-400` #9dada5；`neutral-500` #718179；`neutral-600` #52625a；`neutral-700` #3a4842；`neutral-800` #2a3631；`neutral-850` #1b2521；`neutral-900` #17231e；`neutral-950` #101714 |
| 色票：米黃 | `sand-50` #fbf5e8；`sand-100` #f1e7d4；`sand-200` #e8dcc5；`sand-300` #d6c6a8；`sand-500` #85745a；`sand-600` #625440；`sand-900` #332a1c |
| 色票：紅、琥珀 | `red-300` #ff9d90；`red-700` #a32a20；`red-950` #2a0c08；`amber-300` #f0c060；`amber-800` #744c06 |
| 字體 | `font-ui` system-ui, -apple-system, "PingFang TC", "Microsoft JhengHei", "微軟正黑體", sans-serif；`font-serif` "Songti TC", "Noto Serif TC", "PMingLiU", "新細明體", serif |
| 字級 | `text-caption` 0.75rem；`text-sub` 0.8125rem；`text-label` 0.875rem；`text-body` 1rem；`text-subtitle` 1.125rem；`text-title` 1.5rem；`text-display` 1.875rem |
| 字重、行高 | `weight-regular` 400；`weight-medium` 500；`weight-semibold` 600；`weight-bold` 700；`leading-tight` 1.3；`leading-ui` 1.5 |
| 內文預設 | `reading-font` var(--font-serif)；`reading-size` 20px；`reading-leading` 1.7；`reading-margin` 28px |
| 間距 | `space-4` 4px；`space-8` 8px；`space-12` 12px；`space-16` 16px；`space-20` 20px；`space-24` 24px；`space-32` 32px；`space-40` 40px；`space-48` 48px；`space-64` 64px；`space-page` var(--space-20)；`tap-size` 44px |
| 安全區域 | `safe-top` env(safe-area-inset-top, 0px)；`safe-bottom` env(safe-area-inset-bottom, 0px)；`safe-left`、`safe-right` 同理，橫放時使用，由 `#app` 統一留白 |
| 圓角 | `radius-cover` 8px；`radius-control` 12px；`radius-card` 16px；`radius-sheet` 24px；`radius-full` 999px |
| 陰影 | `shadow-card` 0 2px 8px rgb(0 0 0 / 0.06)；`shadow-cover` 0 4px 12px rgb(0 0 0 / 0.18)；`shadow-float` 0 4px 16px rgb(0 0 0 / 0.14)；`shadow-sheet` 0 -8px 32px rgb(0 0 0 / 0.16) |
| 層級 | `z-toolbar` 10；`z-sheet` 20；`z-toast` 30 |
| 動效 | `duration-fast` 120ms；`duration-base` 200ms；`ease-out` cubic-bezier(0.2, 0, 0, 1) |

### Semantic Token

| Token | 用途 | 亮色 | 護眼 | 暗色 |
|---|---|---|---|---|
| `color-bg` | 頁面底色 | neutral-50 | sand-100 | neutral-950 |
| `color-surface` | 卡片、面板、工具列 | neutral-0 | sand-50 | neutral-850 |
| `color-muted` | 次要按鈕、未選取的選項 | neutral-100 | sand-200 | neutral-800 |
| `color-text` | 主要文字 | neutral-900 | sand-900 | neutral-100 |
| `color-text-sub` | 次要文字、停用文字 | neutral-600 | sand-600 | neutral-400 |
| `color-track` | 滑桿與進度條軌道（裝飾） | neutral-200 | sand-300 | neutral-700 |
| `color-border` | 輸入框邊線 | neutral-500 | sand-500 | neutral-500 |
| `color-accent` | 主按鈕、已選取、進度 | green-700 | green-700 | green-300 |
| `color-accent-hover` | 強調色滑過 | green-800 | green-800 | green-200 |
| `color-accent-active` | 強調色按下 | green-900 | green-900 | green-100 |
| `color-on-accent` | 強調色上的文字 | neutral-0 | neutral-0 | green-950 |
| `color-danger` | 刪除、錯誤 | red-700 | red-700 | red-300 |
| `color-on-danger` | 危險色上的文字 | neutral-0 | neutral-0 | red-950 |
| `color-warning` | 提醒 | amber-800 | amber-800 | amber-300 |
| `color-focus` | 鍵盤焦點框 | green-600 | green-600 | green-300 |
| `color-scrim` | 面板後方遮罩 | rgb(0 0 0 / 0.4) | rgb(0 0 0 / 0.4) | rgb(0 0 0 / 0.6) |

- 人工核准：Desmond／2026-12-29

## S4 元件庫 Inventory

程式在 `src/ui/index.ts`，樣式在 `src/ui/ui.css`。執行 `npm run dev` 後開啟 `/dev/components.html` 可實際操作；展示頁不會進入正式版本。截圖：`ai/artifacts/專案設置/mockups/components.png`。

- 建立元素一律用 `h()`，字串只會當純文字；不使用 `innerHTML`。
- 新元件要補進 `src/ui/`、展示頁、`src/ui/ui.browser.test.ts` 與下表。

| 元件 | 用法 | 涵蓋狀態 | 用到的 token | 來源階段 |
|---|---|---|---|---|
| 按鈕 | `button` | 預設、滑過、按下、焦點、停用、載入中；主要／次要／危險 | accent、muted、danger、radius-control | S4 |
| 圖示按鈕 | `button({ iconOnly })` | 同按鈕；`label` 作為無障礙名稱 | muted、tap-size | S4 |
| 輸入框 | `textField` | 預設、焦點、停用、錯誤 | border、surface、danger | S4 |
| 下拉選單 | `selectField` | 預設、焦點、停用、錯誤 | border、surface | S4 |
| 滑桿 | `slider` | 預設、焦點、停用 | accent、track | S4 |
| 分段選擇 | `segmented` | 未選、已選、滑過、焦點、停用 | accent、muted | S4 |
| 卡片 | `.card` | 靜態、可點擊（用 `<button>`） | surface、shadow-card、radius-card | S4 |
| 確認對話框 | `confirmDialog` | 一般、危險；預設焦點在取消 | surface、scrim、radius-sheet | S4 |
| 底部面板 | `openSheet` | 開啟、關閉；不加遮罩；內容過長時標題列固定 | surface、shadow-sheet、radius-sheet | S4 |
| 提示訊息 | `toast` | 純文字、附動作、簡短（`brief`：1.5 秒、較小、不擋觸控） | text、bg、shadow-float | S4 |
| 進度條 | `progressBar` | 有數值、進度未知 | accent、track | S4 |
| 說明卡片 | `notice` | 有或沒有動作按鈕；留在畫面上直到關閉 | 沿用卡片；text-sub、text-label | TASK-045 |
| 空狀態／錯誤 | `emptyState` | 空、錯誤、附動作 | text-sub | S4 |
| 匯入面板 | `importPanel`（`src/import-panel.ts`，只用於書庫，不在展示頁） | 拖放區：預設、滑過、按下、焦點、拖曳中；每本：等候、進行、完成、失敗、取消 | border、accent、muted、danger、radius-card | TASK-017 |
| 書架 | `shelf`（`src/shelf.ts`，只用於書庫，不在展示頁） | 載入中、沒有書、錯誤；每本：預設、滑過、按下、焦點、未讀、進度、讀完、未下載、下載中；沒有封面時以書名直排加六種固定配色替代 | radius-cover、shadow-cover、shadow-float、font-serif、各色階 | TASK-026 |
| 搜尋與篩選 | `shelfFilter`（`src/shelf-filter.ts`，只用於書庫，不在展示頁） | 電腦固定顯示；手機收起、展開 | 沿用輸入欄、分段選擇、選單 | TASK-027、028 |
| 編輯書籍 | `editDialog`（`src/book-edit.ts`，只用於書庫，不在展示頁） | 預設、書名空白、圖片無法讀取、儲存中 | 沿用對話框、輸入欄、書架封面 | TASK-029 |
| 同步狀態 | `syncStatus`（`src/sync-status.ts`，只用於書庫，不在展示頁） | 已同步、等待同步、同步中、離線、需要解鎖、同步失敗；每種狀態各有圖示與文字 | text-sub、danger、text-label | TASK-024 |
| 設定 | `settings`（`src/settings.ts`，只用於書庫，不在展示頁） | 按鈕：一般、雲端空間快滿了；面板：取得中、正常、提醒、離線、沒有資料 | warning、text-sub、text-label | TASK-044 |
| 載入佔位 | `.skeleton` | 載入中；減少動態時不閃動。外層標示 `aria-busy` | muted、radius-cover | S5 |

- 人工核准：Desmond／2026-12-29

## S5 各介面版面

| 介面／使用者端 | 選定版型 | Mockup 決策紀錄 | 人工核准 |
|---|---|---|---|
| 手機書庫 | 甲 格狀書架：繼續閱讀卡片加三欄封面 | `ai/artifacts/專案設置/mockup-decision-版面.md` | Desmond／2026-12-29 |
| 手機閱讀 | 乙 只有底部：單一精簡工具列，點內文中間顯示或收起 | 同上 | Desmond／2026-12-29 |
| 電腦書庫與匯入 | 乙 左側欄：搜尋、篩選、拖放區與匯入進度固定在左側 | 同上 | Desmond／2026-12-29 |

執行 `npm run dev` 後開啟 `/dev/layouts.html` 可查看所有變體與狀態。
