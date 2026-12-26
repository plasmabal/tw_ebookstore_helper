// 集中定義 storage key 清單。content scripts（manifest）與 options page（management.html）
// 皆載入此檔，讓 key 集合維持單一來源。
window.TEH = window.TEH || {};

// 黑白名單四個 key
window.TEH.LIST_KEYS = [
  'publisherBlacklist', 'authorBlacklist',
  'publisherWhitelist', 'authorWhitelist'
];

// content script 以 readSync 讀取的 key；待購清單的備註與標籤另由 teh-books.js 處理
window.TEH.SYNC_KEYS = [...window.TEH.LIST_KEYS, 'wishlistTagTemplates'];

// 0.6.0 以前存放所有書籍資料的 key，只有 teh-books.js 可以讀寫
window.TEH.LEGACY_BOOK_KEYS = ['wishlistRemarks', 'wishlistTags', 'wishlistRemovedAt'];

// local→sync 一次性遷移用的完整 key 集合
window.TEH.MIGRATE_KEYS = [
  ...window.TEH.SYNC_KEYS,
  'schemaVersion', 'readmooAutoClosePreviewDialog'
];
