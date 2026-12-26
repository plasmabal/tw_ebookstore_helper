// 執行 run.js 傳來的指令。只接受下列固定指令，不執行任意程式碼。
// 擴充功能頁面與 --simulate（Node）共用。
function createAgent(chrome, current, old, old052) {
  const { sync, local } = chrome.storage;
  const changes = [];
  chrome.storage.onChanged.addListener((items, area) => {
    if (area === 'sync') changes.push({ at: Date.now(), keys: Object.keys(items) });
  });

  return {
    get: async () => ({ sync: await sync.get(null), local: await local.get(null) }),
    set: ({ area, items }) => chrome.storage[area].set(items),
    clear: async () => { await sync.clear(); await local.clear(); },
    clearLocal: () => local.clear(),
    // 新版（teh-books.js）
    update: (change) => current.updateBooks(change ? () => change : undefined),
    // 新版：開啟頁面時的完整搬移（書籍、名單與設定）
    open: async () => { await current.migrateStorage(); },
    // 0.5.2：執行該版本的原始程式（見 v052.js）
    old052Wishlist: (ids) => old052.openWishlist(ids),
    old052Revisit: (ids) => old052.revisitWishlist(ids),
    old052Save: (book) => old052.save(book),
    old052Options: () => old052.openOptions(),
    // 0.6.0：開啟頁面時的搬移，以及整份讀取後寫回單一備註
    oldOpen: async () => { await old.migrateLocalToSync(); },
    oldEdit: ({ id, note }) => old.withSyncLock(async () => {
      const { wishlistRemarks = {} } = await old.readSync(['wishlistRemarks']);
      await old.writeSync({ wishlistRemarks: { ...wishlistRemarks, [id]: note } });
    }),
    takeChanges: () => changes.splice(0),
    // 將這個 Chrome 的連線導向不存在的 proxy，模擬離線（127.0.0.1 除外，才能繼續收指令）
    offline: (isOffline) => (isOffline
      ? chrome.proxy.settings.set({ value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 9 }, bypassList: ['127.0.0.1'] } } })
      : chrome.proxy.settings.clear({}))
  };
}
if (typeof module !== 'undefined') module.exports = { createAgent };
