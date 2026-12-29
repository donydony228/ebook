# 完成定義（Definition of Done）

任務只有在「實作」與「驗證證據」兩者都存在時，才算完成。

## 必要證據

- 變更的檔案。
- 行為變更摘要。
- 執行過的指令。
- 測試輸出摘要。
- Lint／型別檢查（typecheck）／建置輸出（如適用）。
- UI 變更的螢幕截圖或視覺比對。
- UI 變更的設計系統對照：列出重用的 token 與元件；若新做了元件，確認已依既有 token／風格製作並登記回 `ai/context/design-system.md` 的元件庫 inventory。
- 高風險變更的安全性備註。
- 已知限制。
- 後續任務。

## 看板（若專案有使用 `tools/kanban/`）

依 lean-work 分類不需建卡的小修，以實際修改與驗證摘要交付；下列卡片狀態要求適用於有卡片追蹤的工作。

- 卡片 stage 為 `done`，且曾經過 `verify`。
- **證據（所有卡都必要）**：`evidence.commands` 或 `evidence.findings` 至少一項非空，或 `links.verificationReport` 非空。看板 server 在寫入 `done` 時強制檢查，不符合回 400。
- **人工核准（只有高風險）**：`risk` 為 `high` 或 `approvalRequired` 為 `true` 的卡，`readiness.human_approval_recorded` 必須為 `true`（同樣由 server 強制）。其餘卡不需人工核准，agent 備妥證據即可直接標 `done`。
- 建議 `reviewers` 至少有一位**不是**主實作 `agent` 的名稱（多 agent 或第二工具 join-verify）；個人單機可記錄自審 + 自測指令輸出代替，但不得空白就標 done。

## 不算完成

以下情況不得標記為完成：

- 測試被跳過卻沒有說明原因。
- 驗證只是「看起來沒問題」。
- UI 變更了卻沒有做螢幕截圖審查。
- UI 使用了硬寫的一次性色彩／間距，而非 `design-system.md` 的 token；或新做的元件沒有登記回元件庫 inventory。
- 驗收標準沒有被檢查過。
- 實作變更了不相關的檔案。
- 發現的風險沒有負責人或後續處理。
- 看板仍停在 `implementing`／`ready` 卻宣稱完成，或 `progressNote`／證據全空。
- 進 `done` 時 `evidence.commands`、`evidence.findings` 與 `links.verificationReport` 全空。
- `risk: high` 或 `approvalRequired: true` 的卡，`readiness.human_approval_recorded` 尚未為 `true` 就標完成。
- 變更超出已核准任務卡的範圍，卻沒有回到人工重新核准（見 `ai/process/review-gates.md`）。
