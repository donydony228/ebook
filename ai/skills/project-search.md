# 專案搜尋

在規劃或實作非小型（non-trivial）工作之前使用此流程。

## 步驟

1. 先讀 project-map 的狀態與相關入口；若是範本佔位符，直接做精確搜尋，不再展開其他空地圖。architecture-map 與 code-search-guide 僅在相關且有內容時讀取。
2. 確定精確的搜尋詞：符號（symbol）、路由（route）、元件名稱、API 路徑、錯誤訊息。
3. 優先使用 `rg` 及具符號感知能力的工具，例如可用時的 Serena MCP。
4. 只閱讀最小範圍的相關檔案集合。
5. 依照 `ai/process/context-protocol.md` 產出情境包。
6. 僅在發現具持久性價值時，才更新 `ai/context/code-search-guide.md`。

## 輸出

```text
任務：
相關檔案：
既有模式：
假設：
未知事項：
允許變更的檔案：
不得觸碰：
驗證指令：
風險等級：
情境預算備註：
```
