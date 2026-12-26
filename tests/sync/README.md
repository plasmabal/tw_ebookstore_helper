# 兩台裝置的實際同步測試

驗證 `teh-books.js` 在 Chrome 真實同步下的行為（`plans/storage-capacity.md` § 2、§ 6）。模擬環境測不到這部分，修改儲存格式或搬移規則後才需要執行。

使用兩份獨立的 Chrome 資料目錄與專用的測試擴充功能，**只有假資料**，不會讀寫日常使用的 Chrome，也不會動到正式擴充功能的資料。

## 準備（需要人操作）

1. `node tests/sync/run.js --open`：建立測試擴充功能，並開啟兩個全新的 Chrome（會搶 focus）。
2. 在**兩個** Chrome 登入同一個 Google 帳號並開啟同步。建議使用備用帳號；使用日常帳號時，在同步設定選「自訂同步」，只開「擴充功能」。
3. 在兩個 Chrome 的 `chrome://extensions` 開啟「開發人員模式」→「載入未封裝項目」→ 選 `~/ChromeExtensions/teh-synctest/extension`。
4. 確認兩邊的擴充功能 ID 相同，再按「詳細資料」→「擴充功能選項」，保持該分頁開啟。

> 使用日常帳號時，不要在這兩個 Chrome 移除其他擴充功能或更改設定，這些動作會同步到日常的 Chrome。

## 執行

`node tests/sync/run.js`。兩個頁面顯示「裝置 A」、「裝置 B」後自動執行，結果存於 `~/ChromeExtensions/teh-synctest/result.md`。每個步驟都會等待同步穩定，全部約 15～20 分鐘。

第一個情境是連線測試，失敗就會停止。離線以 proxy 設定模擬，不影響其他程式的網路。

只想執行部分情境時加上 `--only=文字`，例如 `node tests/sync/run.js --only=0.5.2`（連線測試一定執行）。

舊版行為：0.6.0 使用該版本的 `teh-sync.js`；0.5.2 沒有獨立的儲存模組，由 `v052.js` 取出 `content.js` 與 `management.js` 的原始程式，只替換畫面函式。

`node tests/sync/run.js --simulate` 不開 Chrome，以簡化的同步模型檢查測試程式本身，修改情境後先執行。

## 清理

關閉兩個測試用 Chrome，再刪除 `~/ChromeExtensions/teh-synctest`。其中的 `profile-A`、`profile-B` 含有 Google 帳號的登入狀態，測試完務必刪除。
