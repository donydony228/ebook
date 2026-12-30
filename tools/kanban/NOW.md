# 現場狀態（NOW）

> 本檔由 `tools/kanban/server.mjs` 在每次寫入卡片後自動覆寫。
> **任何新 session／清掉 context 的 agent 請先讀這份**，再讀 `ai/process/session-handoff.md`。

更新時間：`2026-12-30T08:27:24.774Z`

## 計數

| backlog | blocked | ready | implementing | verify | done |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 19 | 0 | 0 | 0 | 1 | 25 |

## 進行中（implementing）— 誰正在做什麼

_目前沒有 agent 在實作。_

## 驗證中（verify）— 可多人加入

- **TASK-035** PDF 原頁模式與縮放 — 實作 agent: `Claude Code` · reviewers: `Claude Code`
  - 備註：程式與自動驗證完成，等 Desmond 在 iPhone 檢查：雙指縮放、拖曳不翻頁、點兩下、掃描檔、連續翻頁。通過後即可標為 done。
  - 加入方式：`POST /api/cards/TASK-035/join-verify` body `{"agent":"你的名字"}` 或直接改 JSON 的 `reviewers`

## 阻塞（blocked）

_無_

## 就緒可領（ready）

_沒有 ready 卡。請從 backlog 推進，或先解 blocked / 補齊 dependsOn。_

## 建議下一張（nextClaim）

_無建議。_

## 新 session 最短路徑

1. 新 session 或 context 清空後：先讀 NOW.md，再決定領卡或加入驗證。
2. 一次只 claim 一張 ready → implementing，寫入 agent + progressNote + claimedAt。
3. verify 可多人：把自己加入 reviewers[]，在 evidence.findings 追加發現。
4. 卡住時 stage=blocked 且必填 blockedReason；解除後回到 ready 或 implementing。
5. 不要重做 implementing 上已有其他 agent 的卡，除非 progressNote 寫明可接手。

詳見 `ai/process/session-handoff.md`。
