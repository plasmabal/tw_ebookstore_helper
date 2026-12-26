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
  const BOOK_KEYS = window.TEH.LEGACY_BOOK_KEYS; // readBooks 沿用舊格式的三個物件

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
    // 名稱與別名都用來比對。防禦：跳過 name 或別名非字串的異常條目，避免單筆壞資料癱瘓整個 content script
    const getNames = (list) => (list || [])
      .filter(item => item && typeof item.name === 'string')
      .flatMap(item => [item.name, ...(Array.isArray(item.aliases) ? item.aliases : [])])
      .filter(name => typeof name === 'string')
      .map(name => name.trim());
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

  function showErrorToast(message, duration = 5000) {
    document.querySelector('.teh-toast')?.remove();
    const toast = document.createElement('div');
    toast.className = 'teh-toast';
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), duration);
  }

  function saveErrorMessage(error) {
    if (!window.TEH.isQuotaError(error)) return '⚠️ 備註儲存失敗，請稍後再試';
    return error.reason === 'item'
      ? '⚠️ 備註儲存失敗：這本書的備註與標籤過長（合計上限 8 KB，約 2,700 個中文字），請縮短後再試'
      : '⚠️ 備註儲存失敗：同步空間已滿（最多 490 本書，所有資料合計 100 KB），請先刪除部分備註或名單';
  }

  /**
   * 刪除書籍並保留其獨有標籤；空間不足而無法保留標籤時只刪除書籍，否則空間已滿時會無法清理。
   * isAutomatic：非使用者要求的刪除，若只是常用標籤過長，保留書籍與標籤，留待下次處理。
   */
  async function removeBooks(buildChanges, isAutomatic = false) {
    try {
      await window.TEH.updateBooks(buildChanges);
    } catch (e) {
      if (!window.TEH.isQuotaError(e) || (isAutomatic && e.reason === 'item')) throw e;
      await window.TEH.updateBooks(data => ({ books: buildChanges(data).books }));
    }
  }

  async function saveWishlistData(bookId, note, tags, callback, preserveOrphanTags = false) {
    if (!chrome.runtime?.id) {
      showErrorToast('⚠️ 尚未儲存：擴充功能已更新，請先複製輸入的內容，重新整理頁面後再試');
      return;
    }
    const trimmedNote = (note || '').trim();
    const cleanTags = (tags || []).filter(t => t.trim());
    const isRemoval = !trimmedNote && cleanTags.length === 0;
    let saved = null;

    const buildChanges = (data) => {
      const oldTags = data.wishlistTags[bookId] || [];
      const [remarks, allTags, removedAt] = BOOK_KEYS.map(key => ({ ...data[key] }));
      [remarks, allTags, removedAt].forEach(map => delete map[bookId]); // 編輯過的書籍不沿用先前的離開時間
      if (trimmedNote) remarks[bookId] = trimmedNote;
      if (cleanTags.length) allTags[bookId] = cleanTags;
      saved = { wishlistRemarks: remarks, wishlistTags: allTags, wishlistRemovedAt: removedAt };

      const before = data.wishlistTagTemplates || [];
      let templates = before.filter(t => !cleanTags.includes(t));
      if (preserveOrphanTags) templates = window.TEH.logic.promoteOrphanTags(oldTags, allTags, templates).templates;
      const isChanged = templates.length !== before.length || templates.some(t => !before.includes(t));
      return {
        books: { [bookId]: isRemoval ? null : { n: trimmedNote || null, t: cleanTags.length ? cleanTags : null, r: null } },
        other: isChanged ? { wishlistTagTemplates: templates } : {}
      };
    };

    try {
      await (isRemoval ? removeBooks(buildChanges) : window.TEH.updateBooks(buildChanges));
    } catch (e) {
      console.warn('[TEH] failed to save wishlist data:', e);
      showErrorToast(saveErrorMessage(e));
      return;
    }

    // 寫入成功後才更新 cache，避免寫入失敗時 UI 顯示「已儲存」假象；常用標籤由變更通知更新
    updateCache(saved);
    if (callback) callback();
  }

  /** 重新加入待購清單時取消「離開清單」標記，避免沿用舊時間而到期 */
  async function clearRemovedMark(bookId) {
    if (!chrome.runtime?.id) return;
    try {
      await window.TEH.updateBooks(data => (data.wishlistRemovedAt[bookId] ? { books: { [bookId]: { r: null } } } : null));
    } catch (e) {
      console.warn('[TEH] failed to clear removed mark:', e);
    }
  }

  /** 依目前清單中的 bookId 標記離開清單的書籍；expire 為 true 時一併清除逾期資料 */
  async function reconcileRemovedBooks(currentIds, expire) {
    if (!chrome.runtime?.id) return;
    const plan = (data) => window.TEH.logic.reconcileRemovedBooks(data, currentIds, Date.now());
    try {
      // 分開寫入並先刪除：空間已滿時，標記失敗不影響清理
      if (expire) await removeBooks(data => plan(data).removals, true);
      await window.TEH.updateBooks(data => plan(data).marks);
    } catch (e) {
      console.warn('[TEH] wishlist reconcile failed:', e);
    }
  }

  // 首次搬移後提示一次。只在看得到備註的頁面顯示，停留一段時間才算看過，否則換頁後會再顯示
  const NOTICE_SEEN_MS = 5000;
  let isNoticeShown = false;

  async function showMigrationNotice() {
    const hasNotes = window.location.hostname === 'readmoo.com'
      && (window.location.hash === '#wishlist' || /\/book\/\d+/.test(window.location.pathname));
    if (isNoticeShown || !hasNotes || document.hidden || !chrome.runtime?.id) return;
    if (!await window.TEH.hasMigrationNotice() || isNoticeShown) return;
    isNoticeShown = true;
    showErrorToast('ℹ️ 讀墨待購清單的備註格式已更新。其他裝置更新擴充功能前會看不到備註，請先更新再編輯。', 15000);
    setTimeout(() => window.TEH.dismissMigrationNotice().catch(() => {}), NOTICE_SEEN_MS);
  }

  // 重新讀取完整資料；已不存在的 key 視為清空
  async function refreshCache(run) {
    try {
      const [lists, { data: books }] = await Promise.all([window.TEH.readSync(SYNC_KEYS), window.TEH.readBooks()]);
      updateCache(Object.fromEntries([
        ...SYNC_KEYS.map(key => [key, lists[key]]), ...BOOK_KEYS.map(key => [key, books[key]])
      ]));
    } catch (e) {
      console.warn('[TEH] failed to load storage:', e);
      return;
    }
    run(true);
    showMigrationNotice().catch(e => console.warn('[TEH] failed to show notice:', e));
  }

  // 依序執行，避免較慢的舊結果蓋掉較新的內容；執行期間的多次變更合併為一次
  function createRefresher(run) {
    let isRunning = false;
    let isStale = false;
    return async () => {
      isStale = true;
      if (isRunning) return;
      isRunning = true;
      try {
        while (isStale) {
          isStale = false;
          await refreshCache(run);
        }
      } finally {
        isRunning = false;
      }
    };
  }

  function initStorage(run) {
    if (!chrome.runtime?.id) return;
    const refresh = createRefresher(run);

    window.TEH.migrateStorage()
      .catch(e => console.warn('[TEH] storage migration failed:', e))
      .then(refresh);

    window.TEH.onDataChanged(SYNC_KEYS, refresh);
    window.TEH.onBooksChanged(refresh);
    const retryNotice = () => showMigrationNotice().catch(() => {});
    document.addEventListener('visibilitychange', retryNotice);
    window.addEventListener('hashchange', retryNotice);
  }

  window.TEH.storage = { initStorage, saveWishlistData, reconcileRemovedBooks, clearRemovedMark, updateCache, showErrorToast };
})();
