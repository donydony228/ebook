# Agent 指令

本專案使用 Probare。請遵循
`ai/process/lean-work.md` 的工作分類，再依需要使用 `ai/process/workflow.md`。以下完整建卡流程適用於非小型實作；查詢、小修與既有任務依精簡入口處理。

## 操作規則

- 不得根據模糊的需求實作非小型（non-trivial）變更。
- 從情境探索（context discovery）與任務專屬的情境包（context pack）開始。
- 實作前使用 `ai/process/definition-of-ready.md`。
- 宣告完成前使用 `ai/process/definition-of-done.md`。
- UI 變更需要畫面規格與 mockup 決策紀錄（以 `ai/templates/screen-spec.md`、`ai/templates/mockup-decision.md` 為範本，產出到 `ai/artifacts/<Epic>/`），並先對照 `ai/context/design-system.md`：重用既有 design token 與元件，缺的元件照既有風格補做並登記回元件庫 inventory。
- 範本（`ai/templates/`）唯讀；所有填寫完成的產出物依 `ai/artifacts/README.md` 的慣例存放。
- 任何 mockup 或前端視覺實作，套用 `ai/skills/design-craft.md` 的設計工藝紀律，交付前對照 `ai/checklists/design-review-checklist.md`。
- Epic 0 的 UI 設計系統須依五階段（框架 → 風格 → design token → 元件庫 → 版面）分關卡展開，不得一步到位直接畫版面（見 `ai/skills/project-kickoff.md` 步驟 2a）。
- 核准節奏是「一次前置、之後放行」：人工在專案啟動時一次核准 Epic → User Story → Task 的完整拆解，核准後的任務卡即「已核准範圍」。
- `risk` 由人工選定，不是 agent 自評：agent 逐項核對高風險清單、寫出具體風險並提出建議，人工選定等級（見 `ai/skills/project-kickoff.md` 步驟 5a）。agent 可自行調高等級，**調降必須回人工重新選定**。
- `risk` 為 `low` 或 `medium`、且 `approvalRequired` 不為 `true` 的卡：agent 自行 `claim → implement → verify → done`，不停下來等人。
- `risk: high` 或 `approvalRequired: true` 的卡：進 `done` 前必須有人工決策，並把 `readiness.human_approval_recorded` 設為 `true`。
- 任何卡進 `done` 前都要有驗證證據：`evidence.commands` 或 `evidence.findings` 至少一項非空，或 `links.verificationReport` 非空。看板 server 會強制檢查，不符合回 400。
- 需要動到已核准任務卡範圍以外的目標、非目標或驗收標準時，停下來請人工重新核准，不得自行擴張範圍。
- 高風險變更需要架構、安全性與測試審查關卡（review gate），由對應 agent 執行。
- 優先採用既有專案模式，而非新增抽象層。
- 將變更範圍限制在已核准的任務卡（task card）內。
- 不得在未告知的情況下變更不相關的檔案。
- 提供驗證證據：指令、輸出結果、UI 的螢幕截圖，以及已知的殘留風險。

## 新 session / context 清空時（必做）

跨 session 沒有記憶。任何 agent 一進來先接現場，不要靠聊天紀錄：

1. 跑 `session-handoff` skill（正本 `ai/skills/session-handoff.md`），或直接讀 `tools/kanban/NOW.md` + `ai/process/session-handoff.md`。
2. 確認領卡、多人驗證、blocked/ready 規則。
3. 看 **implementing**（誰正在做）、**verify**（可加入 reviewers）、**blocked**（卡關原因）、**ready**（可領）。
4. 決定：claim 一張 ready、接手可釋放的 implementing、或 `join-verify` 加入驗證。
5. 更新卡片的 `agent` / `reviewers` / `progressNote` / `stage` 後再改程式。

現場 API（看板 server 開著時）：`GET http://127.0.0.1:4420/api/status`；
領卡 `POST /api/cards/:id/claim`；加入驗證 `POST /api/cards/:id/join-verify`。

## 必要流程

若是全新專案、還沒有 Epic/User Story 待辦清單，先執行 `project-kickoff` 流程，
把專案拆解成 Epic → User Story → Task 並建立看板卡片，再對每張任務卡套用下方流程。

1. 若 `ai/context/project-map.md` 存在，先閱讀它。
2. 若專案情境缺失或過時，執行 project-search 工作流程。
3. 對於新功能，建立或更新功能規格書。
4. 對於 UI 工作，產出多個 mockup 變體；風格方向由人工在前置關卡一次選定，已定案方向內的後續畫面對照 `ai/context/design-system.md` 由 agent 自行推進。
5. 產出 AI-ready 的任務卡。
6. 一次 claim 並實作一張 `ready` 任務卡（寫入 agent + progressNote；stage → implementing）。
7. 實作告一段落 → `verify`；可請多個 agent（Grok / Codex / …）加入 `reviewers` 與 findings。
8. 執行審查關卡（`risk` 為 `low`／`medium` 時由 agent 核准，不停等人工）。
9. 彙整證據寫入 `evidence`。`risk: high` 或 `approvalRequired: true` 的卡先請人工決策並記錄 `readiness.human_approval_recorded = true`，其餘卡由 agent 直接 → `done`。
10. 做不完就 `release` 回 ready 或標 `blocked` + `blockedReason`，progressNote 寫清下個 session 從哪接。

## 審查準則

審查程式碼時，優先關注：

- 功能性錯誤與回歸問題。
- 安全性與隱私風險。
- 身分驗證（auth）、權限、密鑰（secret）、檔案、網路與金流邊界。
- 資料驗證與錯誤處理。
- 可維護性、重複程式碼與架構偏移（architectural drift）。
- 缺失的測試或薄弱的驗證。

發現的問題應盡可能包含檔案與行號參照。
