# 現場狀態（NOW）

> 本檔由 `tools/kanban/server.mjs` 在每次寫入卡片後自動覆寫。
> **任何新 session／清掉 context 的 agent 請先讀這份**，再讀 `ai/process/session-handoff.md`。

更新時間：`2026-12-30T08:05:34.214Z`

## 計數

| backlog | blocked | ready | implementing | verify | done |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 21 | 0 | 0 | 0 | 3 | 21 |

## 進行中（implementing）— 誰正在做什麼

_目前沒有 agent 在實作。_

## 驗證中（verify）— 可多人加入

- **TASK-032** 翻頁手勢、點擊與鍵盤 — 實作 agent: `Claude` · reviewers: `Claude`
  - 備註：程式與自動測試完成，等 Desmond 在 iPhone 實機檢查後標為 done。TASK-033 至 037 的按鈕加進 src/reader.ts 的 bar。
  - 加入方式：`POST /api/cards/TASK-032/join-verify` body `{"agent":"你的名字"}` 或直接改 JSON 的 `reviewers`
- **TASK-039** 跟隨系統深色模式 — 實作 agent: `Claude Code` · reviewers: `Claude Code`
  - 備註：程式與自動測試完成，等 Desmond 在 iPhone 實機檢查後標為 done：外觀面板選「跟隨系統」，從控制中心切換深色模式，畫面應立即跟著變；關閉後重開不閃白。
  - 加入方式：`POST /api/cards/TASK-039/join-verify` body `{"agent":"你的名字"}` 或直接改 JSON 的 `reviewers`
- **TASK-040** 字體選擇：黑體與明體 — 實作 agent: `Claude Code` · reviewers: `Claude Code`
  - 備註：程式與自動測試完成，等 Desmond 在 iPhone 確認：外觀面板切換明體／黑體，內文筆畫應有明顯差異。若看起來相同，代表 iPhone 沒有可用的中文明體，須由人工決定是否改為內附字體（會改變本卡非目標）。
  - 加入方式：`POST /api/cards/TASK-040/join-verify` body `{"agent":"你的名字"}` 或直接改 JSON 的 `reviewers`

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
