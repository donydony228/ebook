# 就緒定義（Definition of Ready）

任務只有在所有必要欄位都齊備時，才算「AI-ready」。

## 必要條件

- 目標明確具體。
- 使用者或系統行為清楚。
- 範圍有界。
- 已列出相關檔案或搜尋入口。
- 驗收標準可測試。
- 非目標明確列出。
- `risk` 已由人工選定，且卡片上寫有選定所依據的具體風險（agent 列出風險、人工選等級，見 `ai/skills/project-kickoff.md` 步驟 5a）。agent 可自行調高等級，調降必須回人工重新選定。
- 已定義驗證方法。
- 這張卡屬於人工在前置關卡一次核准的拆解範圍內（見 `ai/process/review-gates.md`）；若目標、非目標或驗收標準超出該範圍，先回人工重新核准，不得逕自標 `ready`。
- 若有前置任務（`dependsOn`），前置任務須全部為 `done` 才能把這張卡標記為就緒；有任何一個還沒完成，這張卡只能停在 `backlog` 或 `blocked`。
- 看板卡片的 `content`（或 `links.taskCard` 指向的任務卡）足以讓**新 session、沒有聊天上下文**的 agent 讀懂目標、範圍與驗收，不必靠前一次對話。
- 推到 `ready` 後，預期會被 claim：進入 `implementing` 時要有 `agent` + `progressNote`（見 `ai/process/session-handoff.md`）。

## UI 工作額外要求

- 畫面名稱。
- 目標視窗（viewport）假設。
- 狀態：預設、載入中、空狀態、錯誤、停用、權限不足、行動裝置版。
- 已讀過 `ai/context/design-system.md`，並列出本任務會重用的既有 token 與元件。
- 若需要的元件不在元件庫 inventory 裡，已標記為「需照既有風格補做並登記回 inventory」。
- 已產出 mockup 變體（皆以既有 token／元件組成）。
- 已依 `ai/context/design-system.md` 已定案的風格方向選定一個變體；需要偏離該方向時，視為超出已核准範圍，先回人工選定。
- 已列出視覺驗收標準。
- 需要螢幕截圖驗證。

## 後端或資料工作額外要求

- API 契約。
- 資料模型變更。
- 驗證規則。
- 錯誤處理。
- 身分驗證與權限預期。
- 相關時的遷移與回滾備註。

## 高風險工作額外要求

高風險工作包含：身分驗證、權限、金流、密鑰、檔案處理、網路存取、
資料庫遷移、基礎設施，以及跨服務變更。

這類工作的卡片 `risk` 填 `high`（或把 `approvalRequired` 設為 `true`）。需要：

- 架構審查（架構 agent）。
- 安全性審查（安全性審查 agent）。
- 測試策略審查（測試工程 agent）。
- 進 `done` 前的人工決策，並把 `readiness.human_approval_recorded` 設為 `true`。`risk` 為 `low` 或 `medium` 且 `approvalRequired` 不為 `true` 的卡不適用這一項。
