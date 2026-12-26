// 黑白名單的共用規則，設定頁（management.js）與書籍頁的小視窗（teh-list-panel.js）共用。
// 條目格式：{ name, aliases?, note, tags }
window.TEH = window.TEH || {};

(function() {
  /** 條目的名稱與別名；略過非字串的異常內容 */
  const namesOf = (item) => [item?.name, ...(Array.isArray(item?.aliases) ? item.aliases : [])]
    .filter(name => typeof name === 'string').map(name => name.trim());

  const findByName = (list, name) => (list || []).find(item => namesOf(item).includes(name));

  /** 在最新名單中找出畫面上的條目：優先找內容完全相同的，其次找同名的；找不到回傳 -1 */
  function findItemIndex(list, item) {
    const exact = list.findIndex(i => JSON.stringify(i) === JSON.stringify(item));
    return exact !== -1 ? exact : list.findIndex(i => i.name === item.name);
  }

  /** 名稱或別名已被同一份名單的其他條目使用時拋出錯誤；只檢查這次新增的名稱，原本就重複的舊條目仍可編輯 */
  function assertNoDuplicates(others, item, previous) {
    const existing = previous ? namesOf(previous) : [];
    namesOf(item).filter(name => !existing.includes(name)).forEach(name => {
      const owner = findByName(others, name);
      if (owner) throw new Error(`「${name}」已經在這份名單的「${owner.name}」中。`);
    });
  }

  /** 設定別名；沒有別名時省略 aliases */
  function withAliases({ aliases: _previous, ...item }, aliases) {
    return aliases.length ? { ...item, aliases } : item;
  }

  /**
   * 以最新資料修改 sync：重新讀取後交給 buildUpdates，避免用畫面上的舊資料覆蓋其他分頁或裝置的變更。
   * buildUpdates 回傳要寫入的內容，回傳 null 代表不需寫入。
   */
  const update = (keys, buildUpdates) => window.TEH.withSyncLock(async () => {
    const updates = buildUpdates(await window.TEH.readSync(keys));
    if (updates) await window.TEH.writeSync(updates);
    return updates;
  });

  function errorMessage(error, limits = '每份名單 8 KB，所有資料合計 100 KB') {
    return window.TEH.isQuotaError(error)
      ? `儲存失敗：資料量超過同步儲存空間限制（${limits}），請刪減部分條目或備註後再試。`
      : `儲存失敗：${error.message}`;
  }

  window.TEH.lists = { namesOf, findByName, findItemIndex, assertNoDuplicates, withAliases, update, errorMessage };
})();
