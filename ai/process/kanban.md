# AI 看板

這個看板追蹤的是「這項任務對 AI agent 來說是否可以安全執行」，不只是單純的任務狀態。

這個看板的實際可用實作在 `tools/kanban/`（見 `tools/kanban/README.md`）。它是選用的工具，不是這份政策的強制要求——團隊可以用任何工具追蹤同樣的欄位。

核准節奏見 `ai/process/review-gates.md`：人工在專案啟動時一次核准完整拆解，之後 agent 自行推進；只有 `risk: high` 或 `approvalRequired: true` 的卡在進 `done` 前再停一次。

工具實作把下面的治理階段**收成 6 欄**（便於日常 vibe coding 掃一眼）：

```text
backlog → blocked → ready → implementing → verify → done
```

| 工具欄 | 對應政策階段（約） | 現場要看到什麼 |
| --- | --- | --- |
| `backlog` | 收件匣～待任務卡 | 尚未 AI-ready 的卡 |
| `blocked` | 各階段卡住 | **blockedReason** 必填意識 |
| `ready` | AI 就緒 | 可被 claim 的佇列 |
| `implementing` | Agent 執行中 | **agent + progressNote + claimedAt** |
| `verify` | 待驗證 + 待審查 | **reviewers[] 可多人**（Grok/Codex 同時） |
| `done` | 完成 | **證據非空**；高風險另有人工核准紀錄 |

新 session 接手：讀 `tools/kanban/NOW.md` 與 `ai/process/session-handoff.md`。

## 政策階段（供對照）

```text
【前置人工關卡（一次性）：Epic → User Story → Task 拆解核准】
收件匣（Inbox）
-> 待釐清
-> 待 UI Mockup
-> 待架構規劃
-> 待任務卡
-> AI 就緒
-> Agent 執行中
-> 待驗證
-> 待審查
-> 待人工決策（僅 risk: high 或 approvalRequired: true）
-> 完成
```

## 欄位規則

### 前置人工核准（一次性，在看板之外）

專案啟動時，人工看完 Epic → User Story → Task 的完整拆解並核准，核准後的任務卡即「已核准範圍」。

離場條件：

- 人工已核准目標、非目標與驗收標準。
- 拆解結果已建成看板卡片。

之後單張卡不再回到本關卡；只有實作需要動到已核准範圍以外的目標或驗收標準時，才停下來請人工重新核准。

### 收件匣（Inbox）

原始想法。尚未實作。

### 待釐清

問題、使用者、非目標或驗收標準還不清楚。

離場條件：

- 已有功能規格書草稿。
- 阻擋性問題已回答，或假設已記錄。

### 待 UI Mockup

涉及畫面或互動變更時需要。

離場條件：

- 已有畫面規格書。
- 已有 2-3 個 mockup 變體，且變體以 `ai/context/design-system.md` 既有的 token／元件組成（Epic 0 風格方向階段除外）。
- 風格方向已由人工在前置關卡選定；已定案方向內的畫面由 ux 審查 agent 核准。

### 待架構規劃

中高風險工作需要。

離場條件：

- 已列出可能變更的檔案。
- 已描述資料／API 契約。
- 安全性與測試風險已知。

### 待任務卡

計畫的顆粒度還不足以讓 agent 執行。

離場條件：

- 任務卡符合就緒定義。
- 每張卡都有驗證契約。

### AI 就緒（工具：`ready`）

任務可以委派給 agent。

離場條件：

- 允許範圍已明確；`content` 足以讓新 session 讀懂目標。
- 相依的前置任務皆已完成（`dependsOn` 列出的卡片全部是「完成」）；只要有一張還沒完成，這張卡不能進入「Agent 執行中」。
- 離場時用 claim：寫入 `agent`、`progressNote`、`claimedAt`，stage → `implementing`。Agent 可自行 claim，不需等待人工指派。

### Agent 執行中（工具：`implementing`）

Agent 正在實作一張已核准的任務卡。**看板必須看得出誰在做、做到哪。**

在場規則：

- `agent`：主實作者（一個）。
- `progressNote`：本 session 進度與接手線索（context 清空後靠這行接）。
- 同時間建議每位操作者只佔一張；做不完就 release 回 `ready` 或標 `blocked`。

離場條件：

- 已有 diff。
- Agent 已回報變更的檔案並嘗試驗證。
- stage → `verify`，保留 `agent` 作實作者紀錄。

### 待驗證 + 待審查（工具：`verify`）

實作已存在，證據與審查可**多人並行**。

在場規則：

- `reviewers[]`：Grok、Codex、Claude… 可同時加入（`join-verify`）。
- 每人把發現追加到 `evidence.findings`（建議加 `[Agent名]` 前綴）。
- 不得讓同一個 agent 既是唯一實作者又是唯一審查者（見 `model-routing.md`）。

離場條件：

- 已有驗證報告（或 findings 已記錄失敗）：`evidence.commands` 或 `evidence.findings` 至少一項非空，或 `links.verificationReport` 非空。
- 審查關卡通過（`risk` 為 `low`／`medium` 的卡由 agent 核准即可）；通過則 → `done`，退回則 → `implementing`。
- `risk: high` 或 `approvalRequired: true` 的卡，先進入「待人工決策」。

### 待人工決策（僅 `risk: high` 或 `approvalRequired: true`）

只有高風險或明確標記需核准的卡會停在這裡，其餘卡由 `verify` 直接進 `done`。

離場條件：

- 人工已接受、拒絕，或退回前一個欄位。
- 接受時把 `readiness.human_approval_recorded` 設為 `true`。

### 完成

證據齊備、審查通過。後續事項另立新卡。

寫入 `done` 時看板 server 會強制檢查：

- `evidence.commands` 或 `evidence.findings` 至少一項非空，或 `links.verificationReport` 非空；否則回 400。
- 若 `risk === 'high'` 或 `approvalRequired === true`，`readiness.human_approval_recorded` 必須為 `true`；否則回 400。

其他 stage 轉換不受這兩項限制。

## WIP 上限

建議值：

- Agent 執行中：每位操作者 1-3 張。
- 待審查：最多 5 張。
- 待人工決策：最多 5 張。

若審查欄位滿了，就停止建立新的 AI 工作。
