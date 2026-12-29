# 部署

推送到 `main` 後，GitHub Actions 會先跑完整檢查，通過才更新資料庫結構並部署。流程定義在 `.github/workflows/deploy.yml`。

金鑰與 token 只輸入到 Cloudflare、GitHub 或密碼管理器，不要貼到對話、issue 或程式碼。儲存庫是公開的，Actions 的紀錄也是。

## 首次設定

只需做一次。第 1 到 4 步在自己的電腦執行，會建立雲端資源。

### 1. 登入並啟用 R2

先在 Cloudflare 後台的 R2 頁面啟用服務，再登入：

```bash
npx cf auth login
```

### 2. 產生金鑰並首次部署

產生 256 位元的隨機金鑰，並複製到剪貼簿。金鑰存在暫存檔，這個檔名不會進 git：

```bash
(umask 077; printf 'ACCESS_KEY=%s\n' "$(openssl rand -hex 32)" > .env.first-deploy)
cut -d= -f2 .env.first-deploy | tr -d '\n' | pbcopy
```

**先把剪貼簿的金鑰貼進密碼管理器並儲存**，它應該是 64 個英數字元。確認存好後再部署，成功後會自動刪除暫存檔：

```bash
npx cf deploy --secrets-file .env.first-deploy && rm .env.first-deploy
```

這會建立 Worker `ebook`、D1 資料庫 `ebook` 與 R2 bucket `ebook-books`，並顯示正式網址。

如果建立資源時回 500，稍後重跑部署指令即可，金鑰不變。資料庫仍建立失敗時，改用 `npx cf d1 create --name ebook`，完成第 3 步後再部署。

### 3. 記錄資料庫 id 並建立資料表

```bash
npx cf d1 list --name ebook --fields uuid,name
```

把 `uuid` 填進 `cloudflare.config.ts`：`bindings.d1({ name: 'ebook', id: '…' })`。這個 id 不是密鑰，可以提交。接著執行：

```bash
npx cf d1 migrations apply <資料庫 id>
```

### 4. 確認 R2 沒有公開

```bash
npx cf r2 buckets domains managed get ebook-books
npx cf r2 buckets domains custom list --bucket-name ebook-books
```

第一個的 `enabled` 必須是 `false`，第二個必須沒有任何網域。

### 5. 建立部署用的 API token

在 Cloudflare 後台的「Account API tokens」建立，只給這兩項權限：

| 權限 | 範圍 | 用途 |
|---|---|---|
| Workers `Editor` | 只選 `ebook` 這個 Worker | 部署新版本 |
| D1 編輯 | 這個帳號 | 更新資料庫結構 |

不要給 R2 權限，也不要使用 Global API Key。

> 這仍是高權限 token：能部署程式的人，就能透過 Worker 讀寫或刪除書籍。懷疑外洩時，立刻在 Cloudflare 後台撤銷，再更換 `ACCESS_KEY`。

### 6. 設定 GitHub

在儲存庫的 Settings：

1. **Environments**：新增 `production`，部署分支限制為只有 `main`。
2. 在 `production` 環境新增三個 secret：
   - `CLOUDFLARE_API_TOKEN`：上一步的 token。
   - `CLOUDFLARE_ACCOUNT_ID`：Cloudflare 帳號 ID。
   - `APP_URL`：第 2 步顯示的正式網址，以 `https://` 開頭。
3. **Secrets and variables → Actions → Variables**：新增儲存庫變數 `DEPLOY_ENABLED`，值為 `true`。沒有這個變數時，只會檢查，不會部署。
4. **Pages**：停用舊版網站。

之後推送到 `main` 就會自動部署。

## 部署後的檢查

每次部署會自動確認：首頁與 `/api/health` 正常，未解鎖時 `/api/usage` 回 401。手動執行：

```bash
APP_URL=https://正式網址 bash .github/smoke.sh
```

`/api/usage` 回 500 代表 `ACCESS_KEY` 未設定或過短。只看 `/api/health` 不夠，金鑰設定錯誤時它仍會正常。

## 回滾

### 一般情況：還原程式碼

```bash
git revert <出問題的 commit>
git push
```

優先用這個方法。它會重新測試，並沿用目前的 `ACCESS_KEY`。

### 緊急情況：從後台切回舊版本

Workers & Pages → `ebook` → Deployments → 選擇版本 → Rollback。

- **如果提示 secret 已變更，請取消。** 那個版本使用更換前的金鑰，回滾會讓舊金鑰重新生效。改用 `git revert`。
- 回滾後仍要還原程式碼，否則下次推送會再次部署有問題的版本。

### 資料庫

回滾程式不會還原資料庫。資料庫結構在新程式上線前更新，所以每個 migration 都必須讓上一版程式仍可運作：先新增欄位，之後的版本才移除舊欄位。

資料損壞時，D1 可以還原到過去 7 天內的任一時間（免費方案）：

```bash
npx cf d1 time-travel restore <資料庫 id> --timestamp 2026-12-29T12:00:00Z
```

還原會覆蓋目前的資料，也不會還原 R2 裡已刪除的書檔。
