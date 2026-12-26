# 擴充功能自動化測試經驗與架構指南 (Testing Patterns)

這份文件說明本專案的測試怎麼跑、怎麼寫，以及採用目前做法的原因。只想跑或新增測試，看「快速開始」即可；§ 1 之後是背景知識與踩過的雷。

## 快速開始

### 執行

平常只需要 `npm test`（離線、不搶 focus，約 15 秒）。其他指令與測試分組見 § 7。

### 新增測試放哪裡

| 要測的東西 | 位置 |
|---|---|
| 不碰 DOM 的計算 | `tests/logic.test.js` |
| 待購清單的儲存（`teh-books.js`） | `tests/logic/books.test.js`，在 Node 執行，可在任一寫入步驟中斷或插入其他頁面的變更（見 `booksHarness.js`） |
| 書店頁面上的行為 | `tests/headless/`，用 `openSite` |
| 設定頁的行為 | `tests/headless/`，用 `openManagement` |
| 只有真擴充功能才有的行為 | `tests/extension/`（盡量少放，會搶 focus） |
| 網站是否改版 | `tests/*.test.js`（e2e 組） |
| 兩台裝置之間的實際同步 | `tests/sync/`（不屬於 Jest，需登入 Google 帳號，步驟見其 `README.md`） |

### 範例

```js
const { useBrowser, getSync } = require('./harness');

const { openSite, openManagement } = useBrowser();

test('書店頁面：黑名單作者會被標記', async () => {
  const page = await openSite({
    url: 'https://www.kobo.com/tw/zh/ebook/x',   // 決定 sites.js 套用哪個平台；不會真的連線
    html: `<div data-testid="book-metadata-details">
             <h1>書名</h1>
             <a id="author" href="/tw/zh/author/x">某作者</a>
           </div>`,                              // 較大的頁面改用 fixture: 'wishlist.html'
    sync: { authorBlacklist: [{ name: '某作者', note: '', tags: [] }] }  // storage 初始資料
  });
  await page.waitForSelector('#author.teh-blacklisted-text', { timeout: 5000 });
});

test('設定頁：重複的名稱不會寫入', async () => {
  const publisherBlacklist = [{ name: '某出版社', note: '', tags: [] }];
  const page = await openManagement({ sync: { publisherBlacklist } });
  await page.type('#pub-input', '某出版社');
  await page.click('#add-pub');
  expect((await getSync(page)).publisherBlacklist).toEqual(publisherBlacklist);
});
```

### 確認測試真的有效

測試通過不代表它有在檢查東西。本專案曾有測試在 `sites.js` 整個壞掉時仍全數通過。新增測試後：

1. 暫時改壞它要保護的那行程式碼（例如把條件改成 `if (true)`）。
2. 執行 `npm test`，確認新測試**失敗**，且失敗原因符合預期。
3. 還原程式碼，確認測試恢復通過。

修 bug 時順序相反：先寫出會失敗的測試，再修到通過。

## 1. 隔離環境：為何捨棄 puppeteer-core 改用 puppeteer？
*   **問題背景**：最初嘗試使用 `puppeteer-core` 搭配本機 Mac Chrome 的執行檔路徑來跑測試。但在 macOS 上，若使用者原本就已經開啟了 Chrome，新啟動的 Puppeteer session 很容易被合併進既有的 Chrome 執行實例中，導致啟動參數 `--load-extension` 被系統忽略，擴充功能完全無法載入。
*   **解決方案**：全面改用完整的 `puppeteer` 套件。它會在安裝時下載專屬的 Chromium 執行檔。測試時一律透過這個獨立的 Chromium 核心啟動，不僅能確保 100% 的隔離環境 (Isolated Context)，也不會受到使用者日常開啟的分頁與擴充功能干擾，徹底解決了擴充功能載入失敗的問題。

## 2. 真擴充功能的測試資料注入
*   **問題背景**：本專案沒有 Background Service Worker，Puppeteer 無法透過 `browser.targets()` 取得擴充功能的執行環境，也就無法直接呼叫 `chrome.storage`。
*   **解決方案**：導航至 `chrome-extension://${global.EXTENSION_ID}/management.html`，在這個擁有完整權限的頁面中用 `page.evaluate` 寫入 `chrome.storage.sync`（見 `tests/helpers.js` 的 `setStorage`）。Extension ID 由 `tests/setup.js` 動態取得，不可寫死（原因見 § 4）。

## 3. 新網站的 CSS Selector 必須實測，不可推測

新增書商支援時，**所有 CSS selector 必須先開啟真實頁面確認後才能寫進 `sites.js`**，不可依賴 AI 推測或參考舊 stash 的程式碼。

*   **背景**：網站的 DOM 結構往往與「看起來合理」的 class 名稱不同。例如 `search.books.com.tw` 搜尋頁中，`li.item` 看似是書籍卡片，實際上是左側分類過濾標籤；真正的搜尋結果在 `.table-td`。AI 生成的 selector 若未經實測，很容易選錯容器卻毫無報錯。
*   **做法**：使用 Puppeteer 腳本或 agent-browser，在真實頁面上執行 `document.querySelectorAll(selector)` 來確認元素存在與數量，並抽查 `innerText` / `href` 確認是正確的目標節點，再寫入程式碼。

## 4. Puppeteer 與 Chrome 版本相容性問題

### Puppeteer 26（2026-12-26 升級）

- **為何升級**：Puppeteer 24 在 Node 26 上安裝瀏覽器時，解壓縮會中途停止，卻回報成功（exit code 0）。GitHub Actions 因此找不到 Chrome；本機因為早已安裝過而沒有發現。
- **必須用 `npm test` 等指令執行，不可直接 `npx jest`**：Puppeteer 26 只提供 ES Module，Jest 需要 `node --experimental-vm-modules` 才能載入，已寫在 `package.json` 的指令中。直接執行會出現「Must use import to load ES Module」。
- 升級 puppeteer 後，若本機沒有自動下載瀏覽器，執行 `npx puppeteer browsers install`。

以下兩個問題發現於 Puppeteer 24.x + Chrome 148，解法目前仍沿用。

> 發現於 2026-06-09。升級 Puppeteer 至 24.x、Chrome 至 148 後，測試全面失敗。

### 問題一：`--disable-extensions` 預設參數衝突

Puppeteer 24.x 的 `defaultArgs()` 內含 `--disable-extensions`，會蓋掉 `--load-extension`，導致 extension 完全無法載入（所有 `chrome-extension://` 導航回傳 `ERR_BLOCKED_BY_CLIENT`）。

**解法**：`setup.js` 啟動時加 `ignoreDefaultArgs: true`，只保留最少必要參數：

```js
global.browser = await puppeteer.launch({
  headless: false,
  userDataDir: tmpDir,
  ignoreDefaultArgs: true,
  args: [
    '--no-first-run',
    `--disable-extensions-except=${EXTENSION_PATH}`,
    `--load-extension=${EXTENSION_PATH}`,
    'about:blank'
  ]
});
```

### 問題二：Chrome 148 不再用 manifest `key` 決定本機 Extension ID

Chrome 148 在本機載入（`--load-extension`）時，改以目錄路徑計算 extension ID，manifest 的 `key` 欄位不再影響本機 ID（但 CWS 上線版仍使用 key）。因此 ID 因機器路徑不同而異，**不可 hardcode**。

**解法**：啟動後透過 `chrome.management.getAll()` 動態取得 ID，存為 `global.EXTENSION_ID`：

```js
const idPage = await global.browser.newPage();
await idPage.goto('chrome://extensions/', { waitUntil: 'domcontentloaded' });
const extensions = await idPage.evaluate(() =>
  new Promise(resolve => chrome.management.getAll(resolve))
);
await idPage.close();
const ext = extensions.find(e => e.name === 'Taiwan Ebookstore Helper');
global.EXTENSION_ID = ext ? ext.id : null;
```

各測試檔的 describe block 不可在 collection phase 讀取 `global.EXTENSION_ID`（此時 `beforeAll` 尚未執行，值為 `undefined`）。應改用 `let` + describe-level `beforeAll`：

```js
describe('...', () => {
  let EXTENSION_ID;
  let FIXTURE_URL;
  beforeAll(() => {
    EXTENSION_ID = global.EXTENSION_ID;
    FIXTURE_URL = `chrome-extension://${EXTENSION_ID}/tests/fixtures/...`;
  });
  // ...
});
```

### 問題三：`setStorage` 在 goto() 拋錯時不會關閉 setup page

若 extension 載入失敗，`setStorage()` 中的 `await setup.goto(...)` 會拋錯，`setup.close()` 永遠執行不到，每個 test 都會留下一個殭屍 tab，30+ 個 tab 快速累積後 Chrome 崩潰。根本解法是確保 extension 能正確載入（見問題一、二）。

---

## 5. MutationObserver 無限循環陷阱

在 content.js 裡，`injectWishlistRemarks()` 結尾呼叫 `renderDisplay()` 會修改 DOM（`container.innerHTML = ''` + 重建子節點），這會觸發 MutationObserver，再次呼叫 `run()` → `injectWishlistRemarks()` → `renderDisplay()` → 無限循環。

**規則**：任何從 MutationObserver 觸發的 `run()` 路徑，不得重新渲染已存在的 container。應以旗標區分呼叫來源：

- Storage 回呼（`initStorage` / `onChanged`）呼叫 `run(true)` → 允許重新渲染（資料剛到達）
- MutationObserver 呼叫 `run()`（預設 `false`）→ 不重新渲染既有 container

---

## 6. 非同步斷言 (Async Assertions) 與嚴謹的選擇器
*   **問題背景**：
    1.  **時間差 (Flaky Tests)**：擴充功能的 `content.js` 在處理 DOM 變更時，為了效能考量，對 `MutationObserver` 加入了 300ms 的 Debounce 延遲。若 Jest 測試在頁面 `load` 完成後立刻進行斷言，往往會因為擴充功能還沒開始上色而誤判失敗。
    2.  **作用域不精準**：早期測試腳本使用的選擇器（如 `a[href*="/publisher/"]`）過於廣泛，會誤抓到網頁頂部的麵包屑導覽列或其他無關連結。
*   **解決方案**：
    1.  **放棄即時檢查，改用等待機制**：捨棄原先的立刻斷言 (`checkClass`)，全面改用 `waitForClass` 函數。該函數底層封裝了 `page.waitForFunction`，配合 5 秒的超時設定，給予擴充功能足夠的反應時間。只要元素在時間內被掛上正確的 class 標籤（如 `.teh-blacklisted-title`），測試就會立刻通過。
    2.  **落實分層作用域原則**：斷言時使用的選擇器必須與 `sites.js` 中的邏輯完全一致。例如，針對書籍詳情頁的出版社判定，必須限定前綴如 `.book-detail-info a[href*="/publisher/"]`，以確保測試的精確性。

---

## 7. 測試分組與不搶 focus 的 headless 測試

| 組別 | 指令 | 內容 | 搶 focus |
|---|---|---|---|
| `logic` | `npm test` | 純函數與儲存邏輯，不開瀏覽器 | 否 |
| `headless` | `npm test` | `tests/headless/`，頁面行為 | 否 |
| `extension` | `npm run test:extension` | `tests/extension/`，真擴充功能 smoke test | 是 |
| `e2e` | `npm run test:e2e` | 真實網站，偵測網站改版 | 是 |

`headless` 組使用 `chrome-headless-shell`，沒有視窗，但無法載入擴充功能，因此改用以下方式：

- **模擬的 chrome API**（`tests/headless/fakeChrome.js`）：支援 callback／Promise、`lastError`、`onChanged` 與 sync 配額。`tests/storageContract.js` 是模擬與真 Chrome 共用的契約測試，用來確認兩邊行為一致。程式開始使用新的 `chrome` API 時，先在契約測試加上案例，再補進 `fakeChrome.js`，並執行 `npm run test:extension` 確認真 Chrome 也通過。
- **攔截請求**：在 `https://readmoo.com/...`、`https://www.books.com.tw/...` 等網址上回傳 fixture，不會連網，因此可以執行真正的 `sites.js`，也不受 Cloudflare 影響。
- **依 `manifest.json` 的順序載入 content scripts**（`tests/headless/harness.js`）。

**限制**：
- manifest 注入、content script 的 isolated world、真實的 storage 行為、跨分頁同步，須由 `extension` 組驗證。
- fixture 不會隨網站改版更新，selector 是否仍有效須由 `e2e` 組或手動確認。

**撰寫原則**：
- 待購清單的備註與標籤是每本書一個 key：初始資料用 `toBooks()` 產生，讀取用 `getData`、等待用 `waitForData`，不直接拼湊 `wb_` key。只有測試搬移時才使用舊格式。
- 等待具體結果（`waitForSelector`、`waitUntil`、`waitForSync`、`waitForData`），不用固定秒數；只有「某事不應發生」才用 `settle()`。
- 斷言要限定範圍。不要對整頁 `page.content()` 用 `toContain`，隱藏區塊或靜態文字會讓測試永遠通過。
- 新增測試後，依「快速開始」的步驟確認測試真的有效。
