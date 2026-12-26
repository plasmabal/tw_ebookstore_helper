# Kobo TW 開發規範

## 網站概覽

- **域名**：`www.kobo.com`（台灣站路徑：`/tw/zh/...`）
- **偵測**：`host === "kobo.com"`
- **目標**：僅支援台灣站（`/tw/zh/`），其他語系站不在當前範圍內。

## 支援功能

| 功能 | 支援 |
|------|------|
| 黑名單 (作者) | ✅ 書籍頁 / 搜尋頁 / 作者頁 |
| 黑名單 (出版社) | ✅ 書籍頁（見已知限制） |
| 白名單 (作者) | ✅ 書籍頁 / 搜尋頁 / 作者頁 |
| 白名單 (出版社) | ✅ 書籍頁 |
| 書名打叉 (teh-blacklisted-title) | ✅ 書籍頁 / 搜尋頁 / 作者頁 |
| 價格試算 | ❌ 無 getPriceInfo |

## 頁面模式與選擇器

### 書籍詳情頁 (`/tw/zh/ebook/XXXXX`)

容器：`[data-testid="book-metadata-details"]`（2026-12 改版後的結構；舊版的 `.primary-left-container` 已不存在）

```js
selector: '[data-testid="book-metadata-details"]',
elements: (b) => ({
  // 在頁面下方的「關於本書」，位於容器之外
  publishers: Array.from(doc.querySelectorAll('[data-testid="product-detail-book-about-details"] a[href*="fcsearchfield=imprint" i]')),
  authors: Array.from(b.querySelectorAll('a[href*="/author/"]')),
  title: b.querySelector('h1')
})
```

### 搜尋頁 (`/tw/zh/search?query=...`)、作者頁 (`/tw/zh/author/...`)

容器：`[data-ratunit="item"]`。搜尋頁每本書有手機版與桌面版兩張卡片，其中一張隱藏。作者頁截至 2026-12 仍是舊版版面：`li.item-wrapper`、`h2.title a`、`a.contributor-name`。

```js
selector: '[data-ratunit="item"]',
elements: (b) => ({
  publishers: [],
  authors: Array.from(b.querySelectorAll('[data-testid="authors"] a[data-testid="book-attribute-link"], a.contributor-name')),
  title: b.querySelector('a[data-testid="title"], h2.title a')
})
```

## 已知限制

- **出版社只在書籍頁標記**：搜尋頁與作者頁的書籍資料沒有出版社。
- **以「出版單位」比對，不是「出版商」**：例如出版商為「圓神出版事業機構」，出版單位為「圓神」。名單中的名稱須與出版單位完全相同，可能與其他書店的寫法不同，可在同一筆名單加上別名。
- **作者頁的大標題不標記**：文字為「○○ 所著的电子书」，不是單純的作者名稱。
- **`agent-browser` 會被 Cloudflare 擋下**：查看頁面結構請使用 Claude in Chrome。

## 測試 URL

| 用途 | URL |
|------|-----|
| 優良作者 (布蘭登．山德森) - 書籍頁 | https://www.kobo.com/tw/zh/ebook/QNNMWo57eDWTP0YfThPf4w |
| 黑名單作者 (九把刀) - 書籍頁 | https://www.kobo.com/tw/zh/ebook/w3UfB3BDfT2PS3bHS1fYzA |
| 黑名單作者 (九把刀) - 搜尋頁 | https://www.kobo.com/tw/zh/search?query=九把刀 |
