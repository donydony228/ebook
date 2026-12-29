# 審查關卡（Review Gates）

人工決策權集中在**一次前置關卡**：專案啟動時核准完整拆解。之後由 agent 自動推進，只有高風險卡再停一次。

## 核准模型

- **前置一次性人工關卡**：專案啟動時，人工看完 Epic → User Story → Task 的完整拆解並核准。核准後的任務卡就是「已核准範圍」。這是預設情況下唯一的人工決策點。
- **風險等級由人工選定**：`risk` 決定一張卡會不會停，因此不能由 agent 自評。agent 逐項核對高風險清單、寫出具體風險並提出建議等級，人工選定（見 `ai/skills/project-kickoff.md` 步驟 5a）。agent 可自行調高等級；**調降必須回人工重新選定**，否則等於繞過人工當初的決策。
- **之後由 agent 推進**：`risk` 為 `low` 或 `medium`、且 `approvalRequired` 不為 `true` 的卡，架構、安全性、驗證、合併關卡一律由 agent 核准，`claim → implement → verify → done` 不停下來等人。
- **高風險再停一次**：`risk: high` 或 `approvalRequired: true` 的卡，進入 `done` 前必須有人工決策，並把 `readiness.human_approval_recorded` 設為 `true`。
- **證據無例外**：任何卡進入 `done` 前，`evidence.commands` 或 `evidence.findings` 至少一項非空，或 `links.verificationReport` 非空。Nothing ships without evidence。
- **超出已核准範圍就停**：實作發現需要動到任務卡允許範圍以外的目標、非目標或驗收標準時，停下來請人工重新核准，不得自行擴張範圍。

看板 server 在「這次寫入會讓 `stage` 變成 `done`」時強制檢查上述證據與高風險核准兩項，不符合回 400；其他 stage 轉換不受此限制。

## 前置產品關卡（一次性）

檢查項目：

- 這個問題值得解決嗎？
- 非目標是否清楚？
- 使用者流程與驗收標準是否完整？
- 邊界案例是否涵蓋？
- Epic → User Story → Task 的拆解是否可直接交給 agent 執行？

核准者：

- 人工產品負責人，在 `project-kickoff` 拆解時一次核准。
- 核准後，單張卡不再回到本關卡；只有「超出已核准範圍」才重新送人工核准。

## UI Mockup 關卡（前置，一次性）

檢查項目：

- 是否有多個變體？
- 是否涵蓋預設、空狀態、載入中、錯誤與行動裝置版狀態？
- 變體是否以 `ai/context/design-system.md` 既有的 design token 與元件組成（Epic 0 的風格方向階段除外）？
- 新做的元件是否依既有風格製作、並已登記回元件庫 inventory？
- 選定的變體是否符合產品意圖？
- 視覺驗收標準是否清楚？

核准者：

- 風格方向與設計系統：人工產品負責人或設計師，在 Epic 0 五階段中一次選定。
- 已定案方向內的後續畫面實作：ux 審查 agent 對照 `ai/context/design-system.md` 與 `ai/checklists/design-review-checklist.md` 核准，不重複停等人工。
- 需要偏離已定案方向、或新增未拆解過的畫面時，視為超出已核准範圍，須人工選定。

## 架構關卡

檢查項目：

- 計畫是否遵循既有模式？
- 是否避免不必要的抽象？
- 資料契約是否清楚？
- 遷移與回滾風險是否已被理解？

核准者：

- 架構 agent 核准即可放行。
- `risk: high` 或 `approvalRequired: true` 的卡，另需人工決策並記錄 `readiness.human_approval_recorded`。

## 安全性關卡

檢查項目：

- 輸入驗證。
- 身分驗證與授權。
- 密鑰處理。
- 注入風險。
- 檔案與網路邊界。
- 敏感資料的記錄行為。
- 依賴套件與供應鏈風險。

核准者：

- 安全性審查 agent 核准即可放行。
- `risk: high` 或 `approvalRequired: true` 的卡，另需人工決策並記錄 `readiness.human_approval_recorded`。

## 驗證關卡

檢查項目：

- 是否有針對預期行為的測試。
- 回歸風險是否已涵蓋。
- CI 相關指令是否通過。
- UI 螢幕截圖是否已審查（如適用）。

核准者：

- 測試工程 agent 核准即可放行；不需人工參與。
- 看板：把自己列入該卡 `reviewers[]`（`join-verify`），發現寫入 `evidence.findings`；**鼓勵第二個 agent 加入**，不要只靠實作者自評（見 `ai/process/session-handoff.md`、`test-verification` skill）。

## 合併關卡

檢查項目：

- Diff 夠小。
- 摘要清楚。
- 已附上證據：`evidence.commands` 或 `evidence.findings` 非空，或 `links.verificationReport` 非空。
- 審查發現已解決或已記錄。
- `risk: high` 或 `approvalRequired: true` 時，`readiness.human_approval_recorded` 為 `true`；其餘卡不需人工驗收紀錄。

核准者：

- 實作 agent 與 `reviewers[]` 共同確認上述項目後即可 → `done`。
