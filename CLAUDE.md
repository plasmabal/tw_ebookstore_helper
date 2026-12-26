# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 知識庫文件（修改前必讀）

為了確保專案的一致性與高品質，請在進行任何程式碼修改或測試前，務必優先閱讀並遵循以下文件：

1. **核心開發規範**：`GEMINI.md` — DOM 解析策略、UI/UX 原則、Git 流程、XSS 防範要求。
2. **功能規格**：`docs/FEATURES.md` — 每項功能的預期行為，**修改或重構前務必對照**，避免誤刪功能。**有功能新增、變更或移除時，必須同步更新此文件，確保內容隨時反映現實狀況。**
   **Commit 前亦須檢查 `CHANGES.md` 是否需要更新**，凡使用者可感知的功能異動（新增、變更、修正）都應記錄於 `[Upcoming Version]` 區段。
3. **自動化測試知識庫**：`docs/Extension_Testing_Patterns.md` — 測試的執行、撰寫方式與設計原因。**新增或修改測試前必讀**。
4. **執行測試 (Skill)**：若需執行測試，請參考 `.cursor/rules/run_test.mdc`。
5. **Code Review (Skill)**：使用 `/project-code-review` 指令審查目前 staged 變更，輸出繁體中文 markdown 報告（含安全性、正確性、Chrome Extension 特有問題）。
6. **Commit (Skill)**：使用 `/project-commit` 指令取代手動 `git commit`。會自動依序確認 CHANGES.md（使用者可感知的變動）、docs/FEATURES.md（功能規格變動）、unit test 完整性，三項通過後才執行 commit。
7. **Release (Skill)**：使用 `/project-release` 指令執行完整 release 流程（更新版號、CHANGES.md、build、commit、push、建立 GitHub Release），並顯示 Chrome Web Store 上傳提醒與設定檢查清單。

## 常用指令

```bash
npm test                                        # 日常測試（離線、不搶 focus，約 15 秒）
npm run test:extension                          # 真擴充功能 smoke test（離線，會搶 focus）
npm run test:e2e                                # 真站 E2E 測試（需網路，會搶 focus，按需手動跑）
npm run test:all                                # 執行全部測試
npm test -- --testPathPatterns=wishlist         # 只跑檔名符合的日常測試
npm run build                                   # 打包 extension（產出 zip）
npm run build:dev                               # 產生供本機 Chrome 載入的開發版目錄
```

**測試分流**：
- `npm test`：`logic.test.js`、`tests/logic/` 與 `tests/headless/`，使用 headless shell 與模擬的 `chrome` API，日常開發使用此指令。
- `npm run test:extension`：`tests/extension/`，只驗證 headless 測不到的項目（manifest 注入、isolated world、跨分頁同步、真實 storage 行為）。修改 `manifest.json` 或 `tests/headless/fakeChrome.js` 後、以及 release 前執行。
- `npm run test:e2e`：`content.test.js`、`books.test.js`（skip）、`kobo.test.js`、`readmoo_prices.test.js`，需連線真實網站，慢且脆，用來偵測網站改版。博客來測試因 Cloudflare WAF 全部 skip，其標記邏輯改由 `tests/headless/blacklist.test.js` 驗證。
- **`test:extension`、`test:e2e`、`test:all` 會搶走使用者的 focus，agent 執行前須先詢問。**
- **GitHub Actions**（`.github/workflows/test.yml`）：push 到 `main` 與 PR 時，自動執行 `npm test`、`test:extension`（虛擬螢幕）與打包。不跑 `test:e2e`（需連真實網站）。repo 為公開，執行紀錄任何人都看得到，測試只能使用假資料。

## 本機開發環境注意事項

**不要讓 Chrome 直接載入專案目錄。** 本機試用一律執行 `npm run build:dev`，產生只含必要檔案的 `~/ChromeExtensions/tw_ebookstore_helper-dev`，再於 `chrome://extensions` 載入或重新載入「(DEV)」版本。開發版的 ID 與商店版不同，資料各自獨立，需以備份檔匯入。

- 請使用者試用會影響資料的改動前，先請使用者從設定頁匯出備份。
- **完成一批修改並 commit 後，提醒使用者 push**（push 前仍須經使用者同意），避免 commit 只存在本機。
- **`chrome://extensions` 卡在「正在重新載入...」時，先不要重開 Chrome**：先把整個目錄（含 `.git`）備份到其他位置，再繼續處理。

> 2026-12-25 事件：擴充功能卡在重新載入，Chrome 更新並重開約 40 秒後，整個專案目錄從磁碟消失（不在垃圾桶），9 個未 push 的 commit 紀錄與 2 個 stash 遺失，程式碼靠暫存副本重建。懷疑與 Chrome 有關但未證實，類似的舊回報見 https://issues.chromium.org/issues/40229414 。
>
> 2026-12-26 再次卡在重新載入：`content.js` 是新版，`teh-storage.js` 卻未執行。以商店版 0.5.2 的 manifest（只列 `sites.js`、`content.js`）搭配新版檔案可重現完全相同的錯誤；當時開發版以 `manifest.json` 的 `key` 與商店版共用 ID，版號也相同，懷疑兩者混淆但未證實，因此改為上述的獨立開發版。

## 架構概覽

這是一個 Manifest V3 Chrome Extension，**無 bundler、無 framework**，所有 JS 直接載入。

```
manifest.json          # 宣告 content scripts、permissions、options page
sites.js               # 各平台 site config（偵測、選擇器、getPriceInfo）→ 定義 window.TEH
teh-sync.js            # content script 與 options page 共用的 sync 儲存邏輯（名單與設定）
teh-books.js           # 待購清單備註與標籤的儲存（每本書一個 key），兩端共用
teh-lists.js           # 黑白名單的共用規則（比對名稱與別名、重複檢查、寫入），兩端共用
teh-list-panel.js      # 書籍頁上直接管理名單的按鈕與視窗
content.js             # 主要 content script，注入所有 UI 功能
management.js/html     # Options page（黑白名單 CRUD、Tag 管理、備份還原）
popup.js/html          # 點擊 extension icon 的小視窗
```

**資料流**：`chrome.storage.sync` ↔ `content.js` cachedLists ↔ DOM 注入  
**跨頁同步**：`chrome.storage.onChanged` 讓已開啟的分頁即時更新  
**跨裝置同步**：所有資料存於 `chrome.storage.sync`，同一 Chrome 帳號的多台裝置自動同步

**Storage schema（v0.2.0）**：
- `publisherBlacklist / authorBlacklist / publisherWhitelist / authorWhitelist`：`[{ name, aliases[]?, note, tags[] }]`（沒有別名時省略 `aliases`）
- `wb_<bookId>`：`{ n: 備註, t: 標籤[], r: 離開待購清單的時間（ms） }`，沒有的欄位省略；離開滿 30 天才清除
- `wishlistRemarks / wishlistTags / wishlistRemovedAt`：0.6.0 以前的格式，搬移後保留 `{}`，不可移除（舊版裝置會把「沒有該 key」視為從未搬移）
- `wishlistTagTemplates`：`string[]`
- `schemaVersion`：`"0.2.0"`
- `localToSyncMigrated`（`chrome.storage.local`）：一次性遷移標記，標示該裝置已完成 local → sync 搬移；`localToSyncMigratedKeys` 為搬移未完成時已搬完的 key

**讀寫名單與設定一律使用 `teh-sync.js` 的 `readSync`／`writeSync`，並包在 `withSyncLock` 內；待購清單的備註與標籤一律使用 `teh-books.js` 的 `readBooks`／`updateBooks`**（已自行排隊，不可再包 `withSyncLock`）。不要直接呼叫 `chrome.storage.sync`：放不進 sync 的舊資料仍留在 local，直接寫入會造成遺失。頁面載入時的搬移一律呼叫 `migrateStorage`

## 測試注意事項

- Extension ID 依載入路徑而異，不可寫死；真擴充功能測試一律使用 `global.EXTENSION_ID`（由 `tests/setup.js` 動態取得）
- Headless 測試用 `tests/headless/harness.js` 的 `openSite`／`openManagement` 開頁面，會執行真正的 `sites.js` 與 manifest 列出的所有 content scripts，**不要**另外複製一份 mock
- 等待結果時用 `waitForSelector`、`waitUntil`、`waitForSync`，不要用固定秒數；只有驗證「某事不應發生」時才用 `settle()`

### Headless 模式調查結論（2026-06-13，Chrome 148 / Puppeteer 24.x / macOS）

三種方案都已實測，均無法同時滿足「不搶前景焦點」+ 「可載入 MV3 Extension」：

| 方案 | 結果 |
|---|---|
| `headless: true`（new headless） | 每次 `newPage` + `goto` 都把 "Google Chrome for Testing" 拉到前景，整個測試期間持續搶焦點 |
| `headless: 'shell'`（chrome-headless-shell） | 不搶焦點，但 `chrome.management` 不存在，無法載入 Extension，測試直接失敗 |
| `headless: true` + `LSUIElement=true`（修改 Info.plist） | 瀏覽器無法啟動（launch error: Code null） |

**結論**：在 macOS 上執行載入 MV3 Extension 的測試必然會短暫佔用前景，`tests/setup.js` 維持 `headless: false`。因此日常測試改用 `headless: 'shell'` 搭配模擬的 `chrome` API（不載入 Extension），只有 `test:extension` 與 `test:e2e` 會搶 focus。
