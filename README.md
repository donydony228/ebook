# 電子書

單人使用的電子書閱讀器：在電腦匯入 PDF、EPUB、TXT、Markdown，同步到 iPhone 離線閱讀。

## 開始開發

需要 Node 22.12 以上。

```bash
npm install
echo "ACCESS_KEY=$(openssl rand -hex 32)" > .dev.vars
npm run dev
```

提交前執行 `npm run check`。目錄與其他指令見 [專案地圖](ai/context/project-map.md)。

## 存取金鑰

網址是公開的，只有持有 `ACCESS_KEY` 的裝置能存取書籍。

| 環境 | 存放位置 |
|---|---|
| 本機 | `.dev.vars`，不進 git，由上方指令產生，不可與正式金鑰相同 |
| 正式 | Cloudflare Worker secret，另外自行存一份在密碼管理器 |

**不要這樣做：**

- 把正式金鑰寫進 `.dev.vars`、`cloudflare.config.ts`、程式碼或 GitHub。
- 用 `VITE_` 開頭的名稱存放金鑰；Vite 會把這類變數打包進公開的前端程式。
- 把金鑰直接寫在指令參數裡；它會留在 shell 紀錄。

### 更換正式金鑰

第一次設定見 [部署](DEPLOY.md)。

1. 產生 256 位元的隨機金鑰並複製到剪貼簿，**先貼進密碼管理器存好**，再做下一步：

   ```bash
   openssl rand -hex 32 | pbcopy
   ```

2. 執行下列指令，類型選 `secret_text`，再從密碼管理器複製金鑰貼上：

   ```bash
   npx cf workers secrets update ACCESS_KEY --worker ebook
   ```

3. 在每台裝置重新輸入新金鑰。

懷疑金鑰外洩或裝置遺失時，立刻執行以上步驟更換。所有裝置都會登出，無法只登出其中一台。

**更換後不要回滾到更換前的版本**，舊金鑰會重新生效。做法見 [部署的回滾步驟](DEPLOY.md#回滾)。

金鑰至少要 32 字元。未設定或過短時，除了 `/api/health`，其他 API 都回 500。
