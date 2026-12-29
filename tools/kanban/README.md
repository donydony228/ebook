# 治理看板

以 git 為同步機制的本地 Kanban 小工具，零依賴（只用 Node 內建模組），用來把 [`ai/process/kanban.md`](../../ai/process/kanban.md) 定義的 AI 協作治理流程視覺化：每張任務卡從 Backlog 一路推進到 Done 的過程中，會經過哪些欄位、需要哪些 Readiness 檢查與驗證證據，都在這個看板上一目了然。

**看板分頁**（水平車道，Backlog → Blocked → Ready → Implementing → Verify → Done）：

![看板分頁截圖](docs/board-screenshot.png)

**藍圖分頁**（Epic → User Story → Task 的完成度總覽，資料來自 [`epics.json`](epics.json)）：

![藍圖分頁截圖](docs/roadmap-screenshot.png)

## 這是什麼、為什麼需要它

治理套件（Probare）要求每個非小型變更都要經過「規格 → 架構 → 任務卡 → 實作 → 驗證 → 審查 → 完成」的關卡流程；人工核准集中在前置一次性拆解關卡與高風險卡（詳見下方「done 關卡」與 `ai/process/review-gates.md`）。光靠文件很難追蹤「現在有哪些任務卡在哪個關卡、卡在誰手上、是不是超過 WIP 上限」，這個看板就是那個流程的即時視覺化 + 輕量資料庫：每張卡是一個 git tracked 的 JSON 檔，拖曳、勾選、留言都會即時寫回檔案，靠 `git commit` / `git push` 同步給團隊或其他 agent，不需要額外的資料庫或帳號系統。

原本 1:1 對應 `ai/process/kanban.md` 的 12 個治理階段，後改為 6 欄的精簡流程：`backlog`（Backlog 待辦）→ `blocked`（Blocked）→ `ready`（Ready 就緒）→ `implementing`（Implementing 進行中）→ `verify`（Verify 驗證中）→ `done`（Done 完成）。`ai/process/kanban.md` 本身未變，仍是完整的 12 階段治理政策；本工具是該政策的一種簡化實作，不要求逐欄對應（`ai/process/kanban.md` 也明講這一點）。

版面沿用 Mockup 階段選定的 **Variant A（控制塔）** 風格：水平車道逐一對應每個階段。另外兩個候選版面（階段分組、稽核清單表格）保留在 [`mockups/index.html`](mockups/index.html) 供參考，詳見 [`mockup-decision.md`](mockup-decision.md)（該文件與種子資料仍反映舊的 12 階段命名，僅供追溯選型過程，不代表目前欄位）。這些選型紀錄只存在 Probare 原始 repo；`scripts/install-into-project.sh` 安裝到其他專案時不會複製，所以在你的專案裡看不到這幾個檔案是正常的。

頁面右上角有三個分頁：

- **看板**：6 車道控制塔（上述 Variant A）。頂部有**現場狀態列**（進行中／驗證中／阻塞／就緒可領）。
- **現場**：專給 vibe coding 掃狀態——誰在 implementing、verify 有哪些 reviewers、blocked 原因、ready 佇列，以及新 session 接手指引。
- **藍圖**：功能模組（Epic）→ 用戶需求（User Story）→ 任務（Task）的階層檢視，每個 Epic／User Story 都會即時算出完成度（`stage === "done"` 的卡片數 / 總卡片數）。資料來自 [`epics.json`](epics.json)，任務卡透過 `epic` / `userStory` 兩個欄位對應回去；卡片若指定了 Epic 但沒指定對應的 User Story，會落在該 Epic 底下的「（未分類任務）」桶，不會憑空消失。

### 新 session 怎麼接手

1. 讀自動產生的 [`NOW.md`](NOW.md)（或 `status.json`），協定見 `ai/process/session-handoff.md`。
2. claim 一張 ready → implementing（寫 `agent` + `progressNote`）。
3. 驗證階段用 `join-verify` 讓 Grok／Codex 等多 agent 同時進 `reviewers[]`。

`epics.json` 與 `cards/` 預設是空的模板狀態。開始一個新專案時，走 `ai/skills/project-kickoff.md` 的流程：先確認技術棧，再逐層讓人工勾選 Epic、User Story，最後把拆好的 Task 一張張寫成 `cards/` 底下的 JSON 檔（或透過本機 server 的 `POST /api/cards`）。這一輪就是核准模型裡的前置一次性人工關卡；核准後的卡由 agent 自行推進，只有高風險卡會再停一次。

## 啟動

```bash
node tools/kanban/server.mjs
# 或
npm run kanban
```

瀏覽器開 <http://127.0.0.1:4430>（server 只 bind 127.0.0.1，port 4430 被占用時會直接報錯，不自動換 port；若啟動失敗，先用 `lsof -i :4430` 找出佔用的程序）。

## 怎麼操作

- **新增卡片**：點任一車道底部的「+ 新增卡片」，輸入標題即可（id 由 server 自動配號）。
- **移動卡片**：直接把卡片拖到別的車道（跨欄即改變 `stage`），同欄內拖曳可調整 `order`。
- **編輯詳情**：點卡片本體開啟詳情面板，可改 owner／risk／agent／Readiness 勾選／Review Gates 勾選／留言等所有欄位。
- **看整體進度**：切到右上角「藍圖」分頁，依 Epic → User Story 檢視完成度（需先在 [`epics.json`](epics.json) 定義 Epic／User Story）。
- 所有操作都是即時寫回 `cards/*.json`，沒有「儲存」按鈕；要復原就用 `git checkout` 還原檔案再重新整理頁面。

## 資料與同步

- 資料來源就是 [`cards/`](cards/) 目錄，**一張卡一個 JSON 檔**，git tracked。
- 看板上的所有操作（拖曳、勾選 Readiness/Gates、編輯欄位、新增、刪除、留言）即時寫回對應 JSON 檔。
- 同步 = git：`git commit` / `git push` 就是存檔與分享，多人協作靠 git 合併。
- 也可以直接改 JSON 檔（或 `git checkout` 還原），重新整理頁面即生效。
- 新卡片的預設 owner 與留言作者取自本機 `git config user.name`（server 啟動時讀一次，經 `GET /api/config` 提供給前端）；沒設定時 owner 留空、留言作者顯示「匿名」。

## WIP 上限

`implementing`（Implementing 進行中）上限 3、`verify`（Verify 驗證中）上限 5，沿用 `ai/process/kanban.md` 對 Agent Working / Needs Review 的建議值。車道張數超過上限時，車道標頭的計數 badge 會變紅。上限只在 `index.html` 的 `WIP_CAPS` 裡（純前端視覺化，server 不做強制）。

## Card JSON schema

| 欄位 | 型別 | 說明 |
| --- | --- | --- |
| `id` | string | 專案代碼前綴 + 流水號（`server.mjs` 的 `ID_PREFIX`，預設是 `TASK-`，請依專案自訂），新增時由 server 配號 |
| `title` | string | 標題（非空） |
| `content` | string | 補充說明（純文字，不支援 markdown） |
| `stage` | string | `backlog` / `blocked` / `ready` / `implementing` / `verify` / `done` 之一 |
| `risk` | string | `low` / `medium` / `high` |
| `owner` | string | 人工負責人 |
| `agent` | string | **實作中**的主 AI agent；`implementing` 時應有值 |
| `reviewers` | array | **驗證／審查** agent 名稱陣列，可多人（如 `["Codex","Grok"]`） |
| `progressNote` | string | 進行中做到哪、下個 session 從哪接 |
| `blockedReason` | string | `blocked` 時的卡關原因 |
| `claimedAt` | string | 領取時間（ISO），claim API 自動填 |
| `approvalRequired` | boolean | 設為 `true` 時，即使 `risk` 不是 `high`，進 `done` 前一樣需要人工核准（見下方「done 關卡」） |
| `createdAt` | string | 建立日期 `YYYY-MM-DD`，新增時由 server 填當天 |
| `epic` | string | 對應 `epics.json` 裡某個 Epic 的 `name`，留空代表未分類 |
| `userStory` | string | 對應該 Epic 底下某個 User Story 的 `name`，留空代表未分類 |
| `dependsOn` | array | 前置任務卡片 id 陣列（字串），預設 `[]`；要推進到 `ready`／`implementing`／`verify`／`done` 前，陣列裡列出的卡片都必須是 `done`，見下方「dependsOn 硬防呆」 |
| `order` | number | 欄內排序，整數、欄內從 1 起 |
| `readiness` | object | 對應 `ai/templates/kanban-card.md` 的 7 項 Readiness，各為 boolean |
| `gates` | object | 6 個 Review Gates（product/ui/architecture/security/test/code_review），各為 boolean |
| `links` | object | 6 種關聯文件路徑（featureSpec/screenSpec/mockupDecision/taskCard/verificationReport/pr），字串、可留空 |
| `refs` | array | repo 相對路徑（string 陣列，唯讀顯示） |
| `evidence` | object | `{ commands: string[], findings: string[], residual: string }` |
| `comments` | array | 留言 `{ name, time, text }` |

檔案以 2 空格縮排 + 結尾換行寫入，減少 git diff 噪音。

## API（server.mjs）

舊專案更新工具：在 Probare 來源目錄執行 `bash scripts/install-into-project.sh /path/to/project --update-tools`。只更新 server、CLI、測試、UI 與 README，舊工具先備份到目標 tools/kanban-backup.*；卡片、Epic、快照、config 與 context 不改。若有自訂 ID_PREFIX 或其他工具修改，啟動前從備份重新套用。此選項不更新流程文件；一般安裝模式會更新共用 ai/process 與 skills，並保留既有 AGENTS/CLAUDE/context。全新安裝只建立空看板，不複製來源專案的卡片。

Agent 操作優先使用 `node tools/kanban/cli.mjs --help`。CLI 支援 status、show、create、update、claim、verify、release、evidence、done 與 import；需要已啟動的本機 server。update --file 接受局部 JSON（物件合併、陣列取代），或用 --note 更新進度。版本衝突回錯誤，不自動重試覆蓋。

create 輸入單卡資料；import 輸入帶明確 id 的卡片陣列，更新既有卡必須帶最新 updatedAt；使用既有 bulk PUT 驗證與寫入。create/import 不是 PATCH。預設輸出簡短摘要，--full 才輸出完整回應。不要為每次操作生成新的 MJS。

`GET /api/cards/:id` 可讀單卡，不存在回 404。

| Method | Path | 說明 |
| --- | --- | --- |
| `GET` | `/api/config` | 看板設定（目前只有 `owner`：本機 `git config user.name`，作為新卡 owner 與留言作者的預設值） |
| `GET` | `/api/status` | 現場快照（implementing/verify/blocked/ready、nextClaim、計數）；並重寫 `NOW.md` / `status.json` |
| `GET` | `/api/epics` | 讀取 [`epics.json`](epics.json)（Epic → User Story 定義，唯讀，沒有寫入 API，要改就直接編輯檔案） |
| `GET` | `/api/cards` | 全部卡片（陣列） |
| `PUT` | `/api/cards/:id` | 覆寫單卡（body 為完整 card）。把 `stage` 推成 `done` 需通過「done 關卡」，見下方 |
| `PUT` | `/api/cards` | bulk 覆寫（body 為陣列，拖曳排序用）。同樣受「done 關卡」限制，且是全有全無 |
| `POST` | `/api/cards` | 新增卡（server 配下一個流水號） |
| `DELETE` | `/api/cards/:id` | 刪卡（刪檔） |
| `POST` | `/api/cards/:id/claim` | 領卡：`{"agent","note","force?"}` → implementing |
| `POST` | `/api/cards/:id/release` | 釋放：`{"agent","note?","force?"}` → ready，清 agent。`agent` 與目前持有者不符時回 403，需 `force` |
| `POST` | `/api/cards/:id/join-verify` | 加入驗證：`{"agent","note?","finding?"}` → reviewers + findings |

非法 id / stage / risk 格式一律回 400；PUT/POST body 缺少物件型欄位時由 server 補預設值。
Body 出現卡片 schema 以外的欄位一律回 400 —— 寧可寫入失敗，也不要成功回應卻把欄位丟掉。

### 並發保護

看板預設是多個 agent 同時操作，因此寫入有三層防護：

**1. 樂觀鎖（版本比對）**

每張卡有 `updatedAt` 版本戳記，由 server 在每次寫入時蓋上，且保證嚴格遞增
（同一毫秒內的兩次寫入不會產生相同戳記）。

- `PUT /api/cards/:id`、`PUT /api/cards`：body 帶的 `updatedAt` 與磁碟不符 → **409**，
  回應含 `conflict: true` 與伺服器目前版本的卡片，本次修改**完全不寫入**。
- bulk 是全有全無：任一張版本過期，整批都不寫入；同一批出現重複 id 回 **400**。
- `claim` / `release` / `join-verify`：body 可選帶 `expectedUpdatedAt`；
  帶了才比對（不帶則沿用既有 curl 工作流，向下相容）。看板前端一律會帶。

舊卡沒有 `updatedAt` 欄位時視為未納管版本，首次寫入放行並補上戳記。

**2. 跨 process 互斥鎖**

單一 server process 內，每個 handler 從讀檔到寫檔之間沒有 `await`，Node 不會切換請求，
本來就沒有 TOCTOU。`tools/kanban/.write-lock/` 這把鎖是為了**同時開兩個 server**、
或其他遵守相同鎖協定的 writer。一般文字編輯器／直接 patch JSON 不參與此鎖，不受保護。逾時（5 秒）回 **503**；
持鎖 process 崩潰留下的孤兒鎖超過 15 秒會被自動回收。

**3. 原子寫檔**

卡片、`status.json`、`NOW.md` 都是先寫暫存檔並 `fsync`，再 `rename` 覆蓋。
讀者只會看到完整的舊檔或完整的新檔，不會讀到寫到一半的 JSON。
bulk 更是兩階段：所有內容都落到暫存檔後才一起 rename。

### 壞卡隔離

單張卡片 JSON 損毀或不符 schema 時，**不會讓整個看板讀不出來**。該卡會被排除，
並列在 `GET /api/status` 的 `broken[]` 與 `NOW.md` 的警示區塊裡。
被排除的卡仍佔用它的 id（新卡編號由檔名推導），不會被重新配發而覆蓋掉。

### dependsOn 硬防呆

`PUT /api/cards/:id`、`PUT /api/cards`（bulk）、`POST /api/cards` 對 `dependsOn` 一律做以下檢查，違反時回 400、不寫入檔案：

- **格式**：必須是字串陣列，且每個元素要符合 id 格式 `^{ID_PREFIX}-\d{3,}$`。
- **自我依賴**：不可包含卡片自己的 id。
- **存在性**：陣列裡的每個 id 都必須是目前真的存在的卡片（含這次請求裡一起送進來的其他卡）。
- **循環依賴**：以 `dependsOn` 建圖做 DFS，偵測到循環（例如 `A -> B -> A`）就拒絕，錯誤訊息會列出循環路徑。
- **推進阻擋**：若這次要把 `stage` 改成 `ready`／`implementing`／`verify`／`done` 之一，`dependsOn` 列出的卡片必須全部是 `done`，否則回 400 並列出還沒完成的卡片 id 與標題。移動到 `backlog`／`blocked` 不受此限制。

刪除卡片不會自動清除其他卡對它的 `dependsOn` 參照；看板 UI 讀到參照不存在的 id 時會顯示警示，但不會擋任何操作。

### done 關卡

設計取向是「**前置一次人工拆解核准之後，只有高風險的卡才停下來等人決策**」，其餘由 agent 自動推進。因此 `PUT /api/cards/:id` 與 `PUT /api/cards`（bulk）只在**這次寫入才讓 `stage` 變成 `done`** 時做兩項檢查，任一不滿足回 **400**、完全不寫入：

- **必須有驗證證據**：`evidence.commands` 或 `evidence.findings` 至少一個是非空陣列，或 `links.verificationReport` 是非空字串。補法：把實際跑過的指令寫進 `evidence.commands`、用 `POST /api/cards/:id/join-verify` 的 `finding` 追加 `evidence.findings`，或把驗證報告路徑填進 `links.verificationReport`。
- **高風險需人工核准**：`risk === "high"` 或 `approvalRequired === true` 的卡，`readiness.human_approval_recorded` 必須是 `true`。這一格只能由人工確認後勾選，agent 不該自己代打。

其餘情況不受影響：

- **低／中風險且沒標 `approvalRequired` 的卡**只需要驗證證據，不需要人工核准那一格。
- `ready`／`implementing`／`verify`／`blocked`／`backlog` 之間的移動**不加任何限制**（`dependsOn` 的既有規則照舊）。
- 只擋「進入 `done`」的那一次轉換，**不追溯**：已經是 `done` 的卡（包含手改 JSON 塞進來、原本就不滿足條件的）再次寫入（例如只改 `progressNote`）不會被擋下。
- `claim` / `release` / `join-verify` 不會把卡推到 `done`，不受此關卡影響。

### 風險等級降級防護

`risk` 決定一張卡進 `done` 前會不會停下來等人，因此它是**人工決策**（agent 列出具體風險、人工選等級，見 `ai/skills/project-kickoff.md` 步驟 5a）。server 據此保護那個決策：

- **調高不受限**：`low → medium`、`medium → high` 一律放行。實作中發現風險被低估時應主動調高，不該有阻力。
- **調降需人工核准**：`high → medium`、`high → low`、`medium → low` 回 **400**，除非該卡的 `readiness.human_approval_recorded` 已是 `true`。調降等於撤掉那個停等點，不能由 agent 自行決定。
- 適用 `PUT /api/cards/:id` 與 `PUT /api/cards`（bulk 同樣全有全無）。新建卡片（`POST`）不受限，因為還沒有前一版可比。

## 已知限制（v1）

- 沒有帳號系統，身分只取自本機 git 設定或 claim 時自行填的 agent 名，無法區分同名使用者、也沒有權限控管。
- `content` / 留言不支援 markdown 渲染，純文字顯示。
- 沒有多人即時協作（沒有 WebSocket）；多 agent 靠改 JSON / API + 重新整理（或讀 `NOW.md`）。
- 手機版尚未特別優化（多欄橫向捲動在小螢幕會更明顯），對應 `screen-spec.md` 的 Mobile 狀態尚待處理。
