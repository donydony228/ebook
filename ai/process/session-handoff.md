# Session 接手協定（新 session / context 清空）

任何 agent（Claude、Codex、Grok、其他）在**新對話、清掉 context、或不知道現在該做什麼**時，一律走這份協定。目標：不用靠聊天紀錄，也能從 repo 現場狀態接上工作。

## 為什麼需要

- Agent 沒有跨 session 記憶。
- 多人／多工具可能同時實作與驗證。
- 看板欄位若只有 stage、沒有「誰在做／進度備註」，現場會像空的。

單一真相來源（依序）：

1. `tools/kanban/NOW.md` — 人類可讀的現場快照（server 每次寫卡後覆寫）
2. `tools/kanban/status.json` — 同上，機器可讀
3. `tools/kanban/cards/*.json` — 每張卡的完整內容
4. `tools/kanban/epics.json` — 專案目標結構（Epic → User Story）
5. `ai/context/project-map.md`（若有）— 程式地圖
6. 卡片 `links.taskCard` / `content` / `ai/artifacts/...` — 任務細節

看板 UI：`npm run kanban` → 開「**現場**」分頁，或看頂部狀態列。

## 最短啟動步驟（每次新 session 必做）

先依 `lean-work.md` 分類；查詢不領卡，小修不必建卡。規則已讀且未變時不重讀。server 開啟時可用 CLI status 取得短摘要，再用 show ID 讀指定卡。

```text
1. 讀 tools/kanban/NOW.md
2. 讀 AGENTS.md（操作規則）
3. 看 implementing / verify / blocked / ready
4. 決定角色：實作 | 加入驗證 | 解 blocked | 把 backlog 推到 ready
5. 用 API 或直接改 JSON 更新卡片，再開始改 code
```

沒開 server 時：直接讀 `NOW.md` + `cards/*.json`；改完 JSON 後下次啟動 server 會重算快照。有 server 時優先用 API。

## 欄位語意（現場必填意識）

| 欄位 | 用途 |
| --- | --- |
| `stage` | `backlog` → `blocked` → `ready` → `implementing` → `verify` → `done` |
| `agent` | **實作中**的主 agent（implementing 必有） |
| `reviewers[]` | **驗證／審查**可多人（Grok、Codex…同時列名） |
| `progressNote` | 現在做到哪、下個 session 從哪接 |
| `blockedReason` | stage=`blocked` 時的卡關原因 |
| `claimedAt` | 領取時間（claim API 自動寫） |
| `content` | 這張卡的目標、範圍、驗收（任務本體） |
| `dependsOn` | 前置卡；未完成不能進 ready 之後 |

## 領卡（實作）

規則：

- **一次只 claim 一張** ready 卡。
- 優先：`NOW.md` 的 **nextClaim**，或 epics 較前面 + `order` 較小的 ready。
- 若 implementing 已有其他 agent 且 progressNote **沒寫可接手**，不要搶；除非使用者要求 force。

API（server 開著時）：

```bash
# 領取
curl -s -X POST http://127.0.0.1:4430/api/cards/TASK-001/claim \
  -H 'Content-Type: application/json' \
  -d '{"agent":"Grok","note":"本 session：實作 X，驗證指令 Y"}'

# 強制接手（前一個 session 死掉時）
curl -s -X POST http://127.0.0.1:4430/api/cards/TASK-001/claim \
  -H 'Content-Type: application/json' \
  -d '{"agent":"Codex","force":true,"note":"接手：從 progressNote 第 2 點繼續"}'

# 做不完、釋放回 ready
curl -s -X POST http://127.0.0.1:4430/api/cards/TASK-001/release \
  -H 'Content-Type: application/json' \
  -d '{"agent":"Claude","note":"已完成 A/B；C 未做。下個 session 從 C 開始。"}'

# 釋放他人領取的卡需要 force（agent 不符會回 403）
curl -s -X POST http://127.0.0.1:4430/api/cards/TASK-001/release \
  -H 'Content-Type: application/json' \
  -d '{"agent":"Claude","force":true,"note":"原持有者已離線"}'
```

等同於把卡設成：

- `stage: implementing`
- `agent: <你的名字>`
- `progressNote: <本 session 意圖>`
- `claimedAt: <ISO 時間>`

## 多人驗證（verify）

實作告一段落 → `stage: verify`（可 drag 或 join-verify 從 implementing 推進）。

**Grok、Codex、Claude 可同時加入**，不要互斥：

```bash
curl -s -X POST http://127.0.0.1:4430/api/cards/TASK-001/join-verify \
  -H 'Content-Type: application/json' \
  -d '{"agent":"Codex","finding":"缺 integration test for /login"}'

curl -s -X POST http://127.0.0.1:4430/api/cards/TASK-001/join-verify \
  -H 'Content-Type: application/json' \
  -d '{"agent":"Grok","finding":"XSS 風險：user bio 未 escape"}'
```

效果：

- `reviewers` 陣列追加自己的名字（可多人）
- `evidence.findings` 追加 `[Agent名] …`
- 實作 agent 仍留在 `agent` 欄

通過後再把卡推到 `done`；短證據留在 evidence 即可，長報告才另存文件。

## blocked / ready 怎麼才「有在運作」

| 階段 | 什麼時候用 | 出口 |
| --- | --- | --- |
| `backlog` | 有想法、還沒 ready | 補 content／readiness／dependsOn 後 → ready |
| `blocked` | 外部依賴、缺資訊、被 dependsOn 卡住 | 填 `blockedReason`；解除後 → ready 或 implementing |
| `ready` | **可以立刻被 claim** | claim → implementing |
| `implementing` | 有人正在做 | 做完 → verify；做不完 → release 或 blocked |
| `verify` | 等人／多 agent 檢查 | 通過 → done；退回 → implementing |
| `done` | 驗收完成 | 後續開新卡 |

若 ready／blocked 一直是空的，代表流程沒有在看板落地——agent 必須在改變工作狀態時**同步改 stage**，不能只在聊天裡說「我開始做了」。

## 讀任務內容時看什麼

1. 卡片 `title` + `content`（目標與範圍）
2. `links.taskCard` → `ai/artifacts/<Epic>/task-cards/<id>.md`（若有）
3. `links.featureSpec` / `screenSpec` / `verificationReport`
4. `refs[]`、留言 `comments[]`、`progressNote`

## 現場狀態 API

```bash
curl -s http://127.0.0.1:4430/api/status | jq .
```

回傳 implementing / verify / blocked / ready 列表、`nextClaim`、計數與 handoff 規則。

## 禁止

- 不讀 NOW.md 就開新功能或亂改無關檔案。
- 同時 claim 多張 implementing（個人專案也建議一張，狀態才清楚）。
- 把卡留在 implementing 卻不寫 progressNote（下一個 session 會失憶）。
- verify 只給單一 agent 當「唯一審查者」還自稱做完——應讓第二個 agent 有機會進 reviewers（見 `model-routing.md`）。
