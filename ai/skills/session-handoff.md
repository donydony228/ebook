# Session 接手（新 session / context 清空）

**任何 agent 在新對話、清掉 context、或不知道現在該做什麼時使用。**  
完整協定正本：`ai/process/session-handoff.md`。現場快照：`tools/kanban/NOW.md`。

## 步驟

先依 `ai/process/lean-work.md` 判斷是否需要領卡；查詢與小修不要被下列完整流程帶入建卡。已讀且未變的協定不重讀。

1. 讀 `tools/kanban/NOW.md`（沒有則讀 `tools/kanban/status.json` 或 `tools/kanban/cards/*.json`）。
2. 掃四塊現場：
   - **implementing**：誰在做、`progressNote` 寫到哪
   - **verify**：是否可 `join-verify` 加入 `reviewers`
   - **blocked**：`blockedReason` 是否可解
   - **ready**：`nextClaim` 或 order 最小的可領卡
3. 決定角色（擇一，不要同時 claim 多張）：
   - **實作**：對 ready 卡 claim → `implementing`（寫 `agent` + `progressNote`）
   - **接手**：implementing 的 progressNote 寫明可接手，或使用者要求 force claim
   - **驗證**：對 verify（或剛做完的 implementing）`join-verify`，追加 findings
   - **清障**：解 blocked 或把 backlog 推到 ready（補 content／dependsOn）
4. 讀該卡 `content`、`links.taskCard`、相關 `ai/artifacts/`，必要時再讀 `ai/context/project-map.md`。
5. 開始改 code 前，確認看板狀態已更新（不要只在聊天裡說「我開始做了」）。
6. Session 結束前更新 `progressNote`；做不完就 release 或 blocked。

## API 速查（server：`npm run kanban` → 127.0.0.1:4420）

```bash
curl -s http://127.0.0.1:4420/api/status
curl -s -X POST http://127.0.0.1:4420/api/cards/TASK-001/claim \
  -H 'Content-Type: application/json' \
  -d '{"agent":"Grok","note":"本 session 要做的事"}'
curl -s -X POST http://127.0.0.1:4420/api/cards/TASK-001/join-verify \
  -H 'Content-Type: application/json' \
  -d '{"agent":"Codex","finding":"發現…"}'
curl -s -X POST http://127.0.0.1:4420/api/cards/TASK-001/release \
  -H 'Content-Type: application/json' \
  -d '{"agent":"Claude","note":"已完成 A；B 留給下個 session"}'
```

## 輸出

- 已選定的卡片 id 與角色（實作／驗證／清障）。
- 看板欄位已更新（stage / agent / reviewers / progressNote）。
- 若無法開工：寫明卡在 blocked／缺 ready 的原因。
