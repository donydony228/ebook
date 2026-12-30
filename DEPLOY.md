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

這仍是高權限 token：能部署程式的人，就能透過 Worker 讀寫或刪除書籍。外洩時的處理順序見下方「token 外洩」。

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

「確認是 main 的最新版本」失敗，代表已有更新的提交，由那次執行負責部署，不需處理。

## token 外洩

順序很重要。撤銷 token 不會移除已經部署的惡意程式，若先換金鑰，新金鑰會被它讀走。

1. 在 Cloudflare 後台撤銷 token。
2. 確認 `main` 與 `package-lock.json` 沒有異常，再從自己的電腦執行 `npx cf deploy`，蓋掉線上的程式。
3. 在後台確認最新的部署是自己的，並重做第 4 步的 R2 檢查。
4. 依 [README](README.md#更換正式金鑰) 更換 `ACCESS_KEY`。
5. 建立新 token，更新 GitHub secret。

## 回滾

### 一般情況：還原程式碼

```bash
git revert <出問題的 commit>
git push
```

優先用這個方法。它會重新測試，並沿用目前的 `ACCESS_KEY`。

commit 含有 `migrations/` 的檔案時，必須保留那些檔案。資料庫已經套用過，且只依檔名判斷，刪掉後再用同名檔案會被略過：

```bash
git revert -n <出問題的 commit> && git checkout HEAD -- migrations && git commit
git push
```

### 緊急情況：從後台切回舊版本

Workers & Pages → `ebook` → Deployments → 選擇版本 → Rollback。

- **不要回滾到更換金鑰之前的版本**，不論畫面有沒有警告。那個版本使用舊金鑰，回滾會讓它重新生效。改用 `git revert`。
- 裝置會先使用快取的版本，下載完成後，關閉所有視窗再開啟才會換成回滾的版本。
- 回滾後仍要還原程式碼，否則下次推送會再次部署有問題的版本。

### 資料庫

回滾程式不會還原資料庫。資料庫結構在新程式上線前更新，所以每個 migration 都必須讓上一版程式仍可運作：先部署不再使用舊欄位的程式，**確認那次部署成功後**，才推送移除欄位的 migration。

資料損壞時，D1 可以還原到過去 7 天內的任一時間（免費方案）。還原會覆蓋目前的資料，結構也會回到當時：

1. 還原，並記下輸出的 bookmark，可用來取消這次還原：

   ```bash
   npx cf d1 time-travel restore <資料庫 id> --timestamp 2026-12-29T12:00:00Z
   ```

2. 補上還原點之後的結構更新：

   ```bash
   npx cf d1 migrations apply <資料庫 id>
   ```

3. 把同步序號往前跳，否則已同步過的裝置會漏掉之後的變更：

   ```bash
   npx cf d1 query <資料庫 id> --sql "UPDATE sync_state SET seq = seq + 1000000"
   ```

4. 校正雲端用量。R2 不會跟著還原，還原點之後上傳的檔案仍佔空間，卻沒有計入，可能因此超出免費額度。先查詢目前的紀錄，再與 Cloudflare 後台 R2 → `ebook-books` 顯示的大小比較：

   ```bash
   npx cf d1 query <資料庫 id> --sql "SELECT used_bytes FROM storage_usage"
   ```

   後台的數字可能延遲更新，等穩定後再比較。後台較大時，補上差額（位元組）：

   ```bash
   npx cf d1 query <資料庫 id> --sql "INSERT INTO stored_files (book_id, sha256, size) VALUES ('restore-<日期>', 'adjustment', <差額>)"
   ```

還原點之後新增的書不會自動重新上傳，需在有這本書的裝置重新匯入。重新匯入的書是新的一本，不含原本的閱讀進度；確認上傳後再刪除舊的那本。還原點之後刪除的書可能重新出現，但 R2 裡的書檔已經不在，需要再刪一次。
