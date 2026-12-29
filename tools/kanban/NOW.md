# 現場狀態（NOW）

> 本檔由 `tools/kanban/server.mjs` 在每次寫入卡片後自動覆寫。
> **任何新 session／清掉 context 的 agent 請先讀這份**，再讀 `ai/process/session-handoff.md`。

更新時間：`2026-12-29T23:23:02.343Z`

## 計數

| backlog | blocked | ready | implementing | verify | done |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 33 | 0 | 0 | 0 | 2 | 10 |

## 進行中（implementing）— 誰正在做什麼

_目前沒有 agent 在實作。_

## 驗證中（verify）— 可多人加入

- **TASK-002** Cloudflare 資源與自動部署 — 實作 agent: `Claude` · reviewers: `Claude, architect, security-reviewer, test-engineer`
  - 備註：三項審查皆為有條件通過，程式與文件的必修項目已修正。剩下：Desmond 把 token 縮小到只限 ebook 並更換金鑰；推送後確認 CI 可部署、舊 cookie 失效、部署後新金鑰仍有效；人工核准。若 CI 因更換金鑰而拒絕部署，才在 deploy.yml 加 --force。
  - 加入方式：`POST /api/cards/TASK-002/join-verify` body `{"agent":"你的名字"}` 或直接改 JSON 的 `reviewers`
- **TASK-012** 前端：裝置解鎖畫面 — 實作 agent: `Claude` · reviewers: `Claude`
  - 備註：已在本機以真實端點驗證解鎖流程。只剩 TASK-002 部署後的 iPhone 檢查。
  - 加入方式：`POST /api/cards/TASK-012/join-verify` body `{"agent":"你的名字"}` 或直接改 JSON 的 `reviewers`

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
