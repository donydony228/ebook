# 測試驗證

在宣告任務完成前使用此流程。看板應對應 `stage=verify`（見 `ai/process/session-handoff.md`）。

## 步驟

1. 確認卡片已在 `verify`（或由 implementing `join-verify` 推進）。把**自己的名字**加入 `reviewers[]`（API：`POST /api/cards/:id/join-verify`），即使你是第二個進來的 Grok／Codex 也一樣——**可多人並行**。
2. 閱讀任務卡中的驗證契約與 `content`／`links.taskCard`。
3. 確定範圍最小但仍有效的檢查項目。
4. 先執行針對性的測試。
5. 於必要時執行 lint／型別檢查（typecheck）／建置。
6. 對於 UI 變更，若工具允許，擷取桌面版與行動裝置版的螢幕截圖。
7. 對照 `ai/checklists/testing-checklist.md` 逐項確認（測試是否會在沒修復前失敗、邊界案例與權限/錯誤路徑是否覆蓋等）；UI 變更另對照 `ai/checklists/design-review-checklist.md`。
8. 把發現寫入看板 `evidence.findings`（建議 `[Agent名] …` 前綴）與 `evidence.commands`；殘留風險寫 `evidence.residual`。
9. 短驗證結果以 evidence 為唯一來源；長報告或附件才以 verification-report 範本產出獨立文件並填 links.verificationReport，不重抄證據。
10. 通過 → stage `done`；退回實作 → `implementing` 並更新 `progressNote`。

## 輸出

- 已執行的指令。
- 通過／失敗摘要。
- 螢幕截圖備註。
- 涵蓋範圍缺口。
- 殘留風險。
- 看板 `reviewers` / `evidence` 已更新。
- 任務是否符合完成定義（definition of done）。
