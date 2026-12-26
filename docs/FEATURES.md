# 功能規格說明 (Feature Specification)

本文件描述各功能的**預期行為**，作為開發、重構或 bug 修正時的對照基準。
修改程式前請先確認改動不會違反此處定義的規格；若需調整規格，應先更新本文件並取得確認。

---

## 1. 黑白名單標記

**適用平台**：Readmoo、博客來、Kobo TW

### 1.1 黑名單

- 符合名單（名稱或別名，見 4.1）的出版社或作者名稱，套用 `teh-blacklisted-text` class（變淡 + 刪除線）
- 若某書籍區塊（如搜尋結果列、書籍詳情頁）含有黑名單的作者或出版社：
  - 書名套用 `teh-blacklisted-title` class（變淡 + 刪除線）
  - 區塊本身套用 `teh-blacklisted-block` class，使其內的 `img`（封面）一併刷淡（opacity 0.25 + grayscale 60%）；hover 時恢復至 opacity 0.6 + grayscale 20%
- 文字比對須先 `.trim()`，避免前後空白導致誤判

### 1.2 白名單（優良名單）

- 符合名單（名稱或別名）的出版社或作者名稱，套用 `teh-whitelisted-text` class（綠色突顯）
- 黑名單優先於白名單：同一元素若同時符合兩者，以黑名單為準

### 1.3 適用頁面類型

| 頁面類型 | Readmoo | 博客來 | Kobo |
|---------|---------|--------|------|
| 書籍詳情頁 | ✅ | ✅ | ✅ |
| 作者/出版社頁 | ✅ | — | ✅（僅作者頁）|
| 列表/搜尋頁 | ✅ | ✅（作者限有連結者）| ✅ |

### 1.4 限制

- 博客來搜尋頁的出版社無連結，無法標記
- Kobo 出版社只在書籍頁標記，以「出版單位」（非「出版商」）比對；搜尋頁與作者頁沒有出版社資料
- Kobo 作者頁（`/author/`）標記列表中的書籍，不標記頁面大標題

---

## 2. 價格試算小幫手

**適用平台**：Readmoo

| 頁面類型 | 呈現方式 |
|---------|---------|
| 書籍詳情頁（`/book/`） | 完整下拉選單 |
| 活動頁大張宣傳卡片（`/campaign/*` `.panel-body`） | 完整下拉選單 |
| 每日特惠書列表（`/campaign/specialoffer/`）| 輕量綠色標籤 |
| 活動頁延伸閱讀列表（`/campaign/*` `.listItem-box`） | 輕量綠色標籤 |
| 待購清單（`/checkout/cart#wishlist`）| 輕量綠色標籤 |

### 2.1 顯示條件

偵測以下任一格式的價格區塊，且未已注入過（`.teh-price-helper-container` 或 `.teh-best-price-hint` 不存在）：

- `.price` 元素，innerText 含 `電子書售價`、`電子書特價` 或 `電子書：`，且內有 `<strong>` 價格
- 活動頁（`/campaign/*`）的 `.listItem-box` 內，`.price` 文字為 `電子書 NT$ N`（目前售價）。首頁等其他列表也是這種寫法，**刻意不顯示**試算
- 活動頁：`.panel-body > DIV`，含「電子書售價」文字節點，價格為純數字文字節點
- 待購清單：`li.cart-list-item` 下的 `.item-price`（以 `aria-label="單價NNN元"` 取價格）；含 `span.text-attention` 且文字為「停止銷售」的書籍略過不注入

注入位置：價格容器內（`info.container`）；活動頁書籍列表為外層的 `.price-info`，避免價格被擠到折扣徽章的下一行。

**呈現判斷**：若 `info.container` 位於 `.listItem-box` 或 `.cart-list-item` 內，顯示輕量標籤；否則顯示完整下拉選單。

**重新計算**：價格或領書適用性改變時（如領書按鈕、獨家優惠說明較晚載入，或書籍改為停止銷售）重建或移除已注入的內容，未變則略過。頁面掃描由 DOM 節點增減觸發，僅屬性改變時不會立即更新。

### 2.2 計算選項

以下四個選項恆顯示：
- **75折**：`price × 0.75`（四捨五入）
- **8折**：`price × 0.80`
- **-50**：`price - 50`（最低為 0）
- **領書額度 N 點**：`ceil(price / 250) × 167`
  - 讀墨以 6 個領書額度 $999 販售，即每點 $999 ÷ 6 ≈ **$167**
  - 一個額度可領 **$250 以內**的書，超過 $250 的書需多點疊加
  - 官方說明：https://readmoo.com/readdict

**例外**：若頁面上的「領書額度兌換」按鈕為 disabled 狀態（套書等不適用品項），**不顯示領書額度選項**。

### 2.3 互動行為

**完整下拉選單**：
- 點擊主按鈕展開下拉選單；點擊頁面其他位置收起
- 下拉選單中，最低價選項標示「(最佳)」
- 主按鈕顯示最佳選項的標籤

**輕量標籤**（列表卡片）：
- 以 `↳ {最佳選項}` 格式顯示於價格下方，不可點擊
- 樣式：淡綠底色、深綠文字小圓角標籤

---

## 3. 待購清單備註與標籤

**適用平台**：Readmoo（書籍詳情頁 + 待購清單頁）

### 3.1 書籍詳情頁（書籍加入流程）

**觸發條件**：
- 使用者點擊「加入待購清單」按鈕（`button[title*="待購清單"]`），且該按鈕當下**不是** active 狀態（即尚未加入）

**行為**：
- 點擊後 500ms 彈出備註輸入浮窗（popover），讓讀墨 API 有時間完成
- 浮窗包含：多行文字備註欄、tag chip 輸入框（支援 autocomplete）、儲存／取消按鈕
- 若此 bookId 已有備註，預填現有內容
- 「取消」：關閉浮窗，不儲存
- 「儲存」：寫入該書的資料（格式與容量見 3.4），**成功後**才關閉浮窗；寫入失敗（單則過長或空間已滿，訊息會分別說明）時顯示錯誤 toast（`.teh-toast`）、保留浮窗與輸入內容，且 cache 不更新；擴充功能更新後的舊分頁無法寫入，會提示重新整理頁面

**從已加入改成移除時**：
- 點擊按鈕時若按鈕為 active（即移除書籍），**不清除**備註與標籤
- 使用者可能只是暫時移除，應保留已輸入的資料供日後重新加入時使用
- 備註清除只發生在待購清單頁的明確移除操作（見 3.2）

**注意**：bookId 一律從 `window.location.pathname` 的 `/book/(\d+)` 取得，確保與待購清單頁使用相同格式。

**浮窗關閉條件**：
- 點擊「取消」或「儲存」
- 點擊浮窗外的頁面區域（outside click）
- **例外**：若外部點擊目標位於 `[role="dialog"]` 內（如讀墨的「成功加入」確認視窗），**不關閉浮窗**

### 3.2 書籍詳情頁（備註與標籤顯示）

**觸發條件**：
- URL 符合 `/book/\d+`
- `cachedLists.wishlistRemarks[bookId]` 或 `cachedLists.wishlistTags[bookId]` 有資料

**行為**：
- 在 `.book-info-text` 末端（`.book-price` 之後）插入 `.teh-book-detail-note` 區塊
- 區塊顯示：標題列「📝 待購備註」+ 右側「編輯」按鈕、備註文字（若有）、tag chip（若有）
- 若備註與標籤皆為空，移除現有區塊
- 重複呼叫時以 `data-teh-hash`（remark + tags 字串）比對，內容相同則略過，避免 MutationObserver 無限觸發
- 點擊「編輯」按鈕：開啟現有的 `showRemarkPopover()`，儲存後自動重新渲染

### 3.3 待購清單頁（備註顯示與編輯）

**觸發條件**：`window.location.hash.includes('#wishlist')`

**注入行為**：
- 對每個 `li.cart-list-item` 注入 `.teh-wishlist-remark-container`
- bookId 從 `.item-cover-link` 的 href（`/book/(\d+)`）取得
- 注入位置：`.item-detail-content` 內的 `.item-contributor-box` 之後
- 已注入過的條目略過

**顯示模式**（預設）：
- 顯示備註文字與 tag chip（純顯示，不可點擊觸發篩選）
- 無備註時欄位空白（容器仍存在）

**編輯模式**（點擊容器後）：
- 若容器已含 textarea，不重複進入編輯模式
- 顯示 textarea（預填現有備註）、tag chip 輸入框
- 「儲存」：寫入 storage，**成功後**回到顯示模式；失敗時顯示錯誤 toast、保留編輯模式與輸入內容
- 「取消」：直接回到顯示模式，不更動資料

**Chip input autocomplete 來源**：所有已儲存書籍的 tag ∪ `wishlistTagTemplates`（已儲存的常用 tag）去重合併後提供建議。

**Tag filter bar**（清單上方狀態條）：

- 進入頁面時自動顯示於 `ul.cart-list-item-list` 上方（`.teh-tag-filter-bar`）
- 第一項為 `清除標籤篩選` 按鈕（`.teh-filter-clear-btn`），外觀與 tag 有所區別
- 其餘項目為清單中書籍的 tag 集合（`.teh-filter-tag`），依 `wishlistTagPool` 順序排列
- 每個 tag / 清除按鈕各有 disabled（預設）與 active（`.teh-filter-tag-active`）兩種狀態
- 點擊 disabled tag → active；點擊 active tag → disabled（toggle）
- 多個 tag active 時，清單以 **AND 交集**篩選——只顯示同時擁有所有 active tag 的書籍
- 篩選結果為零時，顯示 `.teh-wishlist-empty-filter-msg`（「沒有符合篩選條件的書籍」）
- 點擊 `清除標籤篩選` → 全部 tag 回 disabled，`清除標籤篩選` 本身也回 disabled，顯示全部書籍
- `clear 標籤篩選` 按鈕：無 active tag 時為 disabled；有 active tag 時為 active
- storage 更新後重新渲染時，已 active 的 tag 狀態保留（`activeTagFilters` Set 不清空）；若某 active tag 已從 pool 消失，自動移除
- 切換 hash 後回到 `#wishlist`，active 狀態重置（`activeTagFilters.clear()`）

**移除書籍時**：
- 監聽每個條目的 `.btn-remove` 按鈕，點擊時自動清除該 bookId 的備註與標籤
- 備註與標籤的寫入會排隊依序執行（`withSyncLock`），連續移除多本書時每一本都會生效
- 空間已滿而無法保留獨有標籤時，仍會刪除書籍，否則使用者無法清出空間

**離開清單的書籍（保留 30 天）**：
- 書單維持不變達 2 秒後，比對清單中的 bookId 與已儲存的備註／標籤；書單之後若再變動（如較晚載入），會重新比對
- 不在清單中的書籍：於該書的 `r` 欄位記錄時間（ms），備註與標籤**保留**；滿 **30 天**才刪除，其獨有標籤轉存至 `wishlistTagTemplates`
- 刪除逾期資料前，書單需維持不變達 8 秒，避免誤刪較晚載入的書籍
- 空間不足時不會提前清除：拒絕新增並提示，由使用者決定刪除哪些
- 書籍重新出現在清單中，或在詳情頁點擊加入待購清單：取消標記
- 編輯該書備註：取消標記，保留期限重新計算
- 保留期間：書籍詳情頁仍顯示備註；標籤仍出現在 autocomplete，但不列入篩選列；標籤管理頁的本數仍計入
- **防呆**：若掃描到的條目一個 bookId 都取不到（如站方 DOM 改版導致 selector 失效），不標記也不刪除
- 離開時間不納入備份；匯入含有備註或標籤的備份時，會清除所有書的離開時間
- 自動清除時，若常用標籤已滿而無法保留獨有標籤，該書與標籤都保留，下次再試

### 3.4 儲存格式與容量

設計與取捨見 `plans/storage-capacity.md`。讀寫一律透過 `teh-books.js` 的 `readBooks`／`updateBooks`。

- 每本書一個 key：`wb_<bookId>`，內容為 `{ n: 備註, t: [標籤], r: 離開清單的時間 }`，沒有的欄位省略；備註與標籤都沒有時移除 key
- **容量**：每本書 8 KB，最多 490 本，所有資料（含名單與設定）合計 100 KB
- **放不下時不儲存**：既有資料不變、保留輸入內容並提示原因；縮短、刪除與標記離開不受影響
- **舊格式**（0.6.0 以前的 `wishlistRemarks`、`wishlistTags`、`wishlistRemovedAt`）：頁面載入時自動搬移，舊 key 保留 `{}`。搬移前的內容存於 `chrome.storage.local` 的 `wishlistBeforeV3`
- 首次搬移後提示一次（讀墨待購清單與書籍頁為 toast，設定頁為 `#migration-notice`；停留 5 秒才算看過，提早換頁會再次顯示）：其他裝置更新前會看不到備註，請先更新再編輯
- **舊版裝置寫入的內容**：立即併入。備註不同時兩份都保留（舊版的接在後面），標籤取聯集
- **放不下的舊資料**：留在原處，照常顯示、可刪除、可修改標籤，也可縮短備註；有空間後的下一次載入會繼續搬移。設定頁以 `#unsynced-books-notice` 顯示本數

---

## 4. 管理介面

**位置**：Extension popup → 「開啟設定」，或直接開啟 `management.html`

### 4.1 黑白名單 CRUD

四個清單（出版社黑、作者黑、出版社白、作者白）各自支援：
- **新增**：輸入名稱（必填）、別名（選填）、備註（選填）、標籤（選填）→ Enter 或點按鈕；備註欄以 Shift+Enter 換行
- **顯示**：列出所有條目，顯示名稱、別名、備註、tag chip
- **行內編輯**：點鉛筆按鈕進入編輯模式，可修改名稱、別名、備註、標籤；「儲存」或「取消」
- **刪除**：點垃圾桶按鈕直接刪除（無確認對話框）

**與其他分頁／裝置的變更並存**：
- 所有寫入都先重新讀取最新資料再套用該次修改（`updateSync`），不以畫面上的資料整包覆寫；以條目內容或名稱對應，不依賴 index
- 名單在別處變更時自動更新畫面；有條目正在編輯時暫不重繪，結束編輯後補上
- 同時編輯多筆時，儲存、新增或刪除其他條目會重繪清單，但保留編輯中的條目與其未儲存的內容
- 編輯的條目若已在別處刪除，儲存時重新加入，不丟棄編輯內容
- 儲存失敗時保留編輯中的內容

**別名**（`aliases`，選填）：
- 同一筆可填多個名稱，用於各書店寫法不同的情況。名稱或任一別名與網站上的文字**完全相同**即標記，不做部分比對
- 每個別名最多 100 字；逗號視為名稱的一部分，以 Enter 確認。儲存時一併收下尚未確認的文字
- 去除與名稱相同的別名；沒有別名時省略 `aliases` 欄位
- 0.6.0 以前的版本會忽略別名；在舊版編輯並儲存某一筆，該筆的別名會消失

**重複檢查**：新增或編輯時，名稱或別名已被**同一份名單**的其他條目使用（名稱或別名）即不儲存，提示是哪一筆並保留輸入內容。只檢查這次新增的名稱，原本就重複的舊條目仍可編輯。不同名單之間可以重複。

所有寫入操作（新增、編輯、刪除、標籤重命名／刪除）失敗時（如超過 sync 配額）顯示 alert 錯誤訊息，不靜默失敗。

### 4.2 標籤管理（名單標籤）

- 統計所有清單條目使用的 tag 及其出現次數
- **重命名**：行內輸入新名稱 → 確認，批次更新所有含該 tag 的條目
- **刪除**：confirm 對話框確認後，從所有條目移除該 tag
- 操作後即時刷新清單與 tag 管理頁面

### 4.3 標籤管理（待購清單標籤）

- 合併顯示兩個來源的 tag：
  - **有書籍使用的 tag**：從所有書籍的標籤統計本數，依數量降序排列，顯示 `X 本`
  - **已儲存的 template tag**（`wishlistTagTemplates`，目前無書籍）：依字母順序排在下方，顯示 `(0 本)`；與有書籍的 tag 之間加分隔線
- 同一 tag 若同時有書籍使用、又在 `wishlistTagTemplates`，只顯示一次（以有書籍的版本為主）
- **重命名**、**刪除**：同步更新所有含有該標籤的書籍與 `wishlistTagTemplates`；不含該標籤的書籍不寫入。改名失敗時畫面維持原名稱
- 刪除標籤時若已超過 Chrome 的空間上限，先刪除僅有此標籤、沒有備註的書並提示本數

**wishlistTagTemplates 的生命週期**：
- **轉存**：當書籍離開待購清單（使用者點「移除」，或離開清單滿 30 天），若該書的 tag 已無其他書籍使用，自動加入 `wishlistTagTemplates`
- **刻意清空不轉存**：使用者在編輯模式清空某書的標籤並儲存（書仍在清單），不觸發轉存
- **去活化**：某 tag 被加入任何書籍時，自動從 `wishlistTagTemplates` 移除（已有書籍對應，無需保留）

### 4.4 備份與還原

**匯出**：
- 下載 `teh_backup_YYYYMMDD_HHMM.json`（本地時區）
- 包含：四個清單、`wishlistRemarks`、`wishlistTags`、`wishlistTagTemplates`、`schemaVersion`。備註與標籤沿用 0.6.0 以前的格式（`{ bookId: 內容 }`），並包含尚未搬移的書，新舊版的備份檔可互相匯入（舊版仍受備註與標籤各 8 KB 的限制）

**匯入**：
- 接受 JSON 檔（點擊選取或拖曳至 drop zone）
- 驗證格式：各清單須為物件陣列且 `name` 為字串、`note` 為字串（選填）、`aliases` 與 `tags` 為字串陣列（選填）；`wishlistRemarks` 須為 object 且 value 皆為字串；`wishlistTags` 須為 object 且 value 皆為字串陣列；`wishlistTagTemplates` 須為字串陣列。任何值型別不符即拒絕匯入（防止壞資料寫入 sync 後癱瘓 content script）
- 若不含任何有效 key，顯示錯誤
- 驗證通過後顯示 confirm 對話框，確認才覆蓋現有資料
- 備份中有的項目整份覆蓋（不在備份中的書清除該項目），沒有的項目不變
- 舊備份的名單匯入後自動補上 `tags`。放不下時在寫入前中止，不做任何變更
- 成功後顯示 alert

### 4.5 Schema 遷移

- 啟動時自動執行 `runMigrations()`
- 0.1.0 → 0.2.0：為所有清單條目補上 `tags: []`
- 遷移寫入失敗（如超過 sync 配額）時記錄 warning 且**不更新** `schemaVersion`，下次開啟 options 頁自動重試

### 4.6 Local → Sync 一次性遷移

> 以下適用於名單與設定。待購清單的備註與標籤由 `teh-books.js` 處理（見 3.4），且須先搬移，因此頁面一律呼叫 `migrateStorage`，不直接呼叫 `migrateLocalToSync`。

- 所有資料儲存於 `chrome.storage.sync`，以支援跨裝置同步（需登入同一 Chrome 帳號）
- 首次載入（options page 或 content script）時，自動檢查 `chrome.storage.local` 中的舊資料並搬移至 `sync`（兩端共用 `teh-sync.js` 的 `migrateLocalToSync`）
- **逐筆合併**：與 `sync` 已有的資料以名稱／標籤逐筆合併，同一筆以 `sync` 為準。取捨：某筆若已在其他裝置刪除，但本機仍有未搬移的舊資料，會重新出現；寧可多留也不遺失
- **逐 key 寫入**：單一 key 超過配額（單 key 8 KB、總量 100 KB）時，其他 key 照常搬移；已完成的 key 記錄於 `chrome.storage.local` 的 `localToSyncMigratedKeys`
- 全部成功才寫入 `localToSyncMigrated: true`，後續不再讀取舊資料
- **放不下的 key**：舊資料留在 `local`，讀取時與 `sync` 合併（`readSync`），畫面顯示完整內容。寫入時（`writeSync`）若整份已放得下就寫入 `sync` 並完成搬移；否則原本只在 `local` 的條目留在 `local`，其餘（含新增的）寫入 `sync`。options page 顯示 `#local-data-notice` 提示，並暫不執行 schema 遷移
- **修復舊版的失敗搬移**：0.5.x 搬移失敗時仍會標記完成。已標記完成、但 `local` 有資料而 `sync` 完全沒有該 key 時，重新搬移該 key（刪除條目只會寫入空值，不會移除 key，因此不會讓已刪除的資料復活）
- 匯入備份為整份覆蓋，匯入的 key 不再合併 `local` 的舊資料

---

## 5. 跨功能行為

- **即時同步**：`chrome.storage.onChanged` 監聽 `sync` namespace，儲存變更後自動重新渲染頁面上的所有功能；重新讀取依序執行，連續變更合併為一次
- **跨裝置同步**：資料存於 `chrome.storage.sync`，同一 Chrome 帳號下多台裝置自動同步；Edge 等其他 Chromium 瀏覽器同樣支援，但各瀏覽器的帳號體系獨立，無法跨瀏覽器同步
- **MutationObserver**：300ms debounce，SPA 換頁或動態載入後自動重新執行注入
- **Hash 切換**：`hashchange` 事件觸發重新執行，並重新比對待購清單
- **XSS 防護**：所有使用者輸入一律用 `.textContent` 插入，嚴禁 `.innerHTML`
