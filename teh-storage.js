window.TEH = window.TEH || {};

window.TEH.state = {
  cachedLists: {
    black: { publisher: [], author: [] },
    white: { publisher: [], author: [] },
    wishlistRemarks: {},
    wishlistTags: {},
    wishlistTagPool: [],
    wishlistTagTemplates: [],
    wishlistRemovedAt: {}
  },
  activeTagFilters: new Set(),
  wishlistEmptyMsg: null
};

(function() {
  // key 清單定義於 teh-constants.js（單一來源）
  const SYNC_KEYS = window.TEH.SYNC_KEYS;
  const WISHLIST_KEYS = ['wishlistRemarks', 'wishlistTags', 'wishlistTagTemplates', 'wishlistRemovedAt'];

  const state = window.TEH.state;
  const cachedLists = state.cachedLists;

  // 篩選列使用的標籤；不含已離開清單、僅暫時保留資料的書籍
  function rebuildTagPool() {
    const pool = new Set();
    Object.entries(cachedLists.wishlistTags).forEach(([bookId, tags]) => {
      if (bookId in cachedLists.wishlistRemovedAt) return;
      (tags || []).forEach(t => pool.add(t));
    });
    cachedLists.wishlistTagPool = [...pool].sort((a, b) => a.localeCompare(b, 'zh-TW'));
    state.activeTagFilters.forEach(tag => {
      if (!cachedLists.wishlistTagPool.includes(tag)) state.activeTagFilters.delete(tag);
    });
  }

  function updateCache(res) {
    // 防禦：跳過 name 非字串的異常條目，避免單筆壞資料癱瘓整個 content script
    const getNames = (list) => (list || [])
      .filter(item => item && typeof item.name === 'string')
      .map(item => item.name.trim());
    if ('publisherBlacklist' in res) cachedLists.black.publisher = getNames(res.publisherBlacklist);
    if ('authorBlacklist'    in res) cachedLists.black.author    = getNames(res.authorBlacklist);
    if ('publisherWhitelist' in res) cachedLists.white.publisher = getNames(res.publisherWhitelist);
    if ('authorWhitelist'    in res) cachedLists.white.author    = getNames(res.authorWhitelist);
    if ('wishlistRemarks'    in res) cachedLists.wishlistRemarks = res.wishlistRemarks || {};
    if ('wishlistTags'       in res) cachedLists.wishlistTags      = res.wishlistTags || {};
    if ('wishlistRemovedAt'  in res) cachedLists.wishlistRemovedAt = res.wishlistRemovedAt || {};
    if ('wishlistTags' in res || 'wishlistRemovedAt' in res) rebuildTagPool();
    if ('wishlistTagTemplates' in res) {
      cachedLists.wishlistTagTemplates = (res.wishlistTagTemplates || []).slice();
    }
  }

  function showErrorToast(message) {
    document.querySelector('.teh-toast')?.remove();
    const toast = document.createElement('div');
    toast.className = 'teh-toast';
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 5000);
  }

  // 排隊執行：連續操作多本書時，後一次才會讀到前一次寫入的結果
  function saveWishlistData(bookId, note, tags, callback, preserveOrphanTags = false) {
    if (!chrome.runtime?.id) {
      showErrorToast('⚠️ 尚未儲存：擴充功能已更新，請先複製輸入的內容，重新整理頁面後再試');
      return;
    }
    return window.TEH.withSyncLock(() => writeWishlistData(bookId, note, tags, callback, preserveOrphanTags));
  }

  async function writeWishlistData(bookId, note, tags, callback, preserveOrphanTags) {
    let res;
    try {
      res = await window.TEH.readSync(WISHLIST_KEYS);
    } catch (e) {
      showErrorToast('⚠️ 備註儲存失敗：無法讀取同步儲存空間');
      return;
    }

    let remarks = { ...res.wishlistRemarks };
    let allTags = { ...res.wishlistTags };
    let removedAt = { ...res.wishlistRemovedAt };

    const trimmedNote = note ? note.trim() : '';
    if (trimmedNote) remarks[bookId] = trimmedNote;
    else delete remarks[bookId];

    const oldTagsForBook = allTags[bookId] || [];
    const cleanTags = (tags || []).filter(t => t.trim());
    if (cleanTags.length) allTags[bookId] = cleanTags;
    else delete allTags[bookId];

    let templates = [...(res.wishlistTagTemplates || [])];
    let templatesChanged = false;

    if (cleanTags.length > 0) {
      const before = templates.length;
      templates = templates.filter(t => !cleanTags.includes(t));
      if (templates.length !== before) templatesChanged = true;
    }

    if (preserveOrphanTags && oldTagsForBook.length > 0) {
      const result = window.TEH.logic.promoteOrphanTags(oldTagsForBook, allTags, templates);
      if (result.changed) { templates = result.templates; templatesChanged = true; }
    }

    // 剛編輯或移除的書籍不再沿用先前的「離開清單」時間
    let removedAtChanged = bookId in removedAt;
    delete removedAt[bookId];

    const evicted = await evictIfFull(bookId, remarks, allTags, removedAt);
    if (evicted) {
      ({ wishlistRemarks: remarks, wishlistTags: allTags, wishlistRemovedAt: removedAt } = evicted.data);
      removedAtChanged = true;
      const promoted = window.TEH.logic.promoteOrphanTags(evicted.evictedTags, allTags, templates);
      if (promoted.changed && window.TEH.fitsSyncItem('wishlistTagTemplates', promoted.templates)) {
        templates = promoted.templates;
        templatesChanged = true;
      }
    }

    const updates = { wishlistRemarks: remarks, wishlistTags: allTags };
    if (templatesChanged) updates.wishlistTagTemplates = templates;
    if (removedAtChanged) updates.wishlistRemovedAt = removedAt;

    // 寫入成功後才更新 cache，避免寫入失敗時 UI 顯示「已儲存」假象
    try {
      await window.TEH.writeSync(updates);
    } catch (e) {
      showErrorToast(window.TEH.isQuotaError(e)
        ? '⚠️ 備註儲存失敗：資料量超過同步儲存空間上限，請刪減部分備註或標籤'
        : '⚠️ 備註儲存失敗，請稍後再試');
      return;
    }

    updateCache(updates);
    if (evicted) showErrorToast(`ℹ️ 同步空間不足，已清除 ${evicted.count} 本最早離開待購清單的書籍備註與標籤`);

    if (callback) callback();
  }

  // 備註或標籤放不下時，騰出已離開清單的書籍所占的空間；仍有舊資料留在 local 時不處理
  async function evictIfFull(bookId, remarks, tags, removedAt) {
    const leftovers = await window.TEH.getLeftovers(['wishlistRemarks', 'wishlistTags']);
    if (Object.keys(leftovers).length > 0) return null;
    return window.TEH.logic.evictRemovedBooks(
      { wishlistRemarks: remarks, wishlistTags: tags, wishlistRemovedAt: removedAt },
      new Set([bookId, ...window.TEH.wishlist.getCurrentIds()]),
      window.TEH.fitsSyncItem
    );
  }

  /** 重新加入待購清單時取消「離開清單」標記，避免沿用舊時間而到期 */
  async function clearRemovedMark(bookId) {
    if (!chrome.runtime?.id) return;
    try {
      await window.TEH.withSyncLock(async () => {
        const { wishlistRemovedAt = {} } = await window.TEH.readSync(['wishlistRemovedAt']);
        if (!(bookId in wishlistRemovedAt)) return;
        delete wishlistRemovedAt[bookId];
        await window.TEH.writeSync({ wishlistRemovedAt });
      });
    } catch (e) {
      console.warn('[TEH] failed to clear removed mark:', e);
    }
  }

  /** 依目前清單中的 bookId 標記離開清單的書籍；expire 為 true 時一併清除逾期資料 */
  async function reconcileRemovedBooks(currentIds, expire) {
    if (!chrome.runtime?.id) return;
    try {
      await window.TEH.withSyncLock(async () => {
        const data = await window.TEH.readSync(WISHLIST_KEYS);
        const updates = window.TEH.logic.reconcileRemovedBooks(data, currentIds, Date.now(), expire);
        if (!updates) return;
        // 先刪除逾期資料再寫入標記：標記過多而寫入失敗時，仍能釋出空間
        const { wishlistRemovedAt, ...removals } = updates;
        if (Object.keys(removals).length) await window.TEH.writeSync(removals);
        if (wishlistRemovedAt) await window.TEH.writeSync({ wishlistRemovedAt });
      });
    } catch (e) {
      console.warn('[TEH] wishlist reconcile failed:', e);
    }
  }

  // 重新讀取完整資料；已不存在的 key 視為清空
  async function refreshCache(run) {
    try {
      const data = await window.TEH.readSync(SYNC_KEYS);
      updateCache(Object.fromEntries(SYNC_KEYS.map(key => [key, data[key]])));
    } catch (e) {
      console.warn('[TEH] failed to load storage:', e);
      return;
    }
    run(true);
  }

  function initStorage(run) {
    if (!chrome.runtime?.id) return;

    window.TEH.migrateLocalToSync()
      .catch(e => console.warn('[TEH] local→sync migration failed:', e))
      .then(() => refreshCache(run));

    window.TEH.onDataChanged(SYNC_KEYS, () => refreshCache(run));
  }

  window.TEH.storage = { initStorage, saveWishlistData, reconcileRemovedBooks, clearRemovedMark, updateCache, showErrorToast };
})();
