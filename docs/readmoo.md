# Readmoo 讀墨開發規範與技術細節

本文件專門記錄 Readmoo 站點的 DOM 解析策略、可靠選擇器以及回歸測試路徑。

## 1. 網頁 DOM 解析策略
*   **高容錯的選擇器**：Readmoo 的網頁結構與 URL 格式會變動（如 `/search/contributor/` vs `/contributor/`）。在抓取網頁元素時，應優先使用標準的 Schema.org 屬性（如 `[itemprop="author"]`, `[itemprop="publisher"]`），並搭配多種備用選擇器（Fallback Selectors）。
*   **以實測 DOM 為準**：AI 輔助工具可能回傳虛構或過時的類名（如 `.book-header`）。定義選擇器時必須以 Chrome DevTools 實際觀察到的 DOM 結構為準。
*   **資料清理**：在取得 DOM 內的文字進行比對前，必須統一執行 `.trim()` 清除前後空白與換行。

## 2. 可靠選擇器清單 (實測驗證)
*   **書籍詳情資訊容器**：`.book-detail-info`
*   **書籍元數據 (出版日期、定價等)**：`.book-metadata`
*   **書籍標題**：`h1` (位於 `.book-detail-info` 內)
*   **作者/出版社連結**：`[itemprop="author"]`, `[itemprop="publisher"]`
*   **電子書售價/特價區塊**：`.price` (位於 `.book-detail-info` 內)
*   **精確定位關鍵字**：`"電子書售價"`、`"電子書特價"` (透過 `innerText` 比對)

## 3. 價格抓取最佳實踐 (Price Extraction Best Practices)
由於 Readmoo 頁面中存在多處價格標籤（如推薦區），抓取「當前書籍」價格時必須遵循以下路徑：

1.  **鎖定容器**：先定位到 `.book-detail-info`。
2.  **文字過濾**：在容器內尋找 `.price` 元素，並比對其 `innerText` 是否包含目標字串：
    *   `"電子書售價"` -> 對應原價。
    *   `"電子書特價"` -> 對應目前活動價。
3.  **數值提取**：定位該 `.price` 元素下的 `strong` 標籤，取得文字後使用 `replace(/[^\d]/g, '')` 轉為純數字。

> [!TIP]
> 使用 `agent-browser` 驗證時，建議指令：
> `agent-browser eval "() => Array.from(document.querySelectorAll('.book-detail-info .price')).map(el => el.innerText)"`

## 4. 測試與驗證 (Regression Testing)
為了確保後續開發不影響現有功能，應定期使用以下 URL 進行回歸測試：

*   **書籍詳情頁 (價格試算與黑名單)**:
    *   URL: `https://readmoo.com/book/210471110000101`
    *   驗證重點：確認是否正確注入「75折 vs 領書點數」資訊；確認出版社與作者名字是否正確打 X（若在黑名單中）。
*   **出版社頁面 (大標題打 X)**:
    *   URL: `https://readmoo.com/publisher/982` (以「獨步文化」為例)
    *   驗證重點：確認頂部的大大的出版社名稱是否能正確排除「關注」按鈕文字並打上紅 X。
*   **通用書籍列表 (書名變淡)**:
    *   URL: `https://readmoo.com/category/1/2?sort=latest` (新書上市)
    *   驗證重點：確認列表模式 (List) 與網格模式 (Grid) 下，黑名單內的書名是否會變淡且帶有刪除線。
*   **黑名單管理頁面 (Options)**:
    *   URL: 在 Chrome 擴充功能管理介面點擊「選項」或點擊 popup 齒輪。
    *   驗證重點：確認輸入框 Enter 鍵有效；確認新增/刪除操作能立即反映到已開啟的網頁分頁中。

## 5. AI 生成標記（2026-12-31 調查，未實作）
**需求**：在書籍列表的封面左下角，為「主要由 AI 生成」的書加上紅底白字的「AI生成」。

**結論**：列表頁與 API 都沒有這項資訊，只能逐本抓取書籍頁 HTML，代價過高，因此不做。

*   **標記來源**：書籍頁 HTML 的 `#ai-generation-disclosure`，值在 `data-level`，由伺服器寫入；畫面文字由 `w-book-detail.bundle.js` 產生。

    | `data-level` | 顯示文字 |
    |---|---|
    | `none` | 無 AI 生成 |
    | `assisted` | 人類創作，AI 輔助 |
    | `generated` | 主要由 AI 生成 |

*   **舊書也有標記**：2012、2015 年上架的書為 `none`，當時尚無生成式 AI，視為正確即可。
*   **沒有這項資訊的地方**：首頁、搜尋頁、出版社頁的 HTML，以及書籍頁、搜尋頁、出版社頁載入時呼叫的讀墨 API（含 `/api/product/overview`、`/api/search/aggregations/`）。分類頁與作者頁未能確認（見下）。
*   **逐本抓取的代價**：每本壓縮後約 80 KB、1～2 秒，首頁約有 200 本。標記位於 HTML 後段（約 94% 處），提早中斷也省不了流量。
*   **防機器人機制**：以 `fetch` 抓取分類頁時回應 `202` 空內容，標頭為 `x-amzn-waf-action: challenge`；作者頁也回應 `202` 空內容。

**何時重新評估**：讀墨在列表頁顯示標記、在 `.listItem-box` 內加上對應屬性，或 API 開始提供時。檢查方式為在列表頁搜尋 `ai-generation`、`data-level`、`AI 生成`，並檢查 API 回應的欄位。列表中每本書的書號在 `a.product-link` 的 `data-readmoo-id`，封面容器為 `.thumbnail`（`position: relative`，右下角已有 `.rendition` 圖示）。
