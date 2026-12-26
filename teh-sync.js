// content scripts（manifest）與 options page（management.html）共用的 sync 儲存邏輯。
//
// 舊版資料存於 chrome.storage.local。大多能一次搬到 sync；超過單一 key 上限而放不下的
// 部分留在 local，讀取時與 sync 合併，之後縮減到放得下時才完成搬移。
// 因此讀寫使用者資料一律透過 readSync／writeSync，不要直接使用 chrome.storage.sync。
// 待購清單的備註與標籤除外，一律使用 teh-books.js 的 readBooks／updateBooks。
window.TEH = window.TEH || {};

(function() {
  const { local, sync } = chrome.storage;
  const { SYNC_KEYS, MIGRATE_KEYS, LEGACY_BOOK_KEYS } = window.TEH;
  const MAX_ITEM_BYTES = 8192; // chrome.storage.sync 的 QUOTA_BYTES_PER_ITEM

  const isMap = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const entryId = (entry) => (typeof entry === 'string' ? entry : entry?.name);
  const idsOf = (value) => new Set(Array.isArray(value) ? value.map(entryId) : Object.keys(value || {}));

  /** 逐筆合併；同一筆（bookId、名稱或標籤）兩邊都有時以 sync 為準 */
  function mergeEntries(synced, leftover) {
    if (synced === undefined) return leftover;
    if (leftover === undefined) return synced;
    if (Array.isArray(synced) && Array.isArray(leftover)) {
      const ids = idsOf(synced);
      return [...synced, ...leftover.filter(entry => !ids.has(entryId(entry)))];
    }
    if (isMap(synced) && isMap(leftover)) return { ...leftover, ...synced };
    return synced;
  }

  function filterEntries(value, keep) {
    if (Array.isArray(value)) return value.filter(entry => keep(entryId(entry)));
    return Object.fromEntries(Object.entries(value || {}).filter(([id]) => keep(id)));
  }

  /** 是否放得進 sync 的單一 key（Chrome 序列化時會把 < 轉為 \u003C） */
  function fitsSyncItem(key, value) {
    const json = JSON.stringify(value).replaceAll('<', '\\u003C');
    return new TextEncoder().encode(key + json).length <= MAX_ITEM_BYTES;
  }

  /** 尚未搬移到 sync 的舊資料；{} 代表已全部搬完 */
  async function getLeftovers(keys = MIGRATE_KEYS) {
    const data = await local.get([...MIGRATE_KEYS, 'localToSyncMigrated', 'localToSyncMigratedKeys']);
    if (data.localToSyncMigrated) return {};
    const done = data.localToSyncMigratedKeys || [];
    return Object.fromEntries(MIGRATE_KEYS
      .filter(key => keys.includes(key) && !done.includes(key) && data[key] !== undefined)
      .map(key => [key, data[key]]));
  }

  function rejectBookKeys(keys) {
    if (keys.some(key => LEGACY_BOOK_KEYS.includes(key))) throw new TypeError('Use readBooks/updateBooks for wishlist data');
  }

  async function readSync(keys) {
    rejectBookKeys(keys);
    const [synced, leftovers] = [await sync.get(keys), await getLeftovers(keys)];
    Object.keys(leftovers).forEach(key => { synced[key] = mergeEntries(synced[key], leftovers[key]); });
    return synced;
  }

  /** 標記 key 已完成搬移，之後不再讀取其 local 資料 */
  async function markMigrated(keys) {
    const { localToSyncMigratedKeys: done = [] } = await local.get('localToSyncMigratedKeys');
    await local.set({ localToSyncMigratedKeys: [...new Set([...done, ...keys])] });
  }

  /** 寫入 readSync 讀出後修改的完整內容。需在 withSyncLock 內呼叫；超過配額時 reject 且不更動資料。 */
  async function writeSync(updates) {
    rejectBookKeys(Object.keys(updates));
    const leftovers = await getLeftovers(Object.keys(updates));
    const keys = Object.keys(leftovers);
    if (keys.length === 0) return sync.set(updates);

    const current = await sync.get(keys);
    const syncPart = { ...updates };
    const localPart = {};
    const completed = [];
    keys.forEach(key => {
      if (fitsSyncItem(key, updates[key])) { completed.push(key); return; }
      // 整份仍放不下：原本只在 local 的條目留在 local，其餘（含新增的）寫入 sync
      const syncedIds = idsOf(current[key]);
      const localOnly = [...idsOf(leftovers[key])].filter(id => !syncedIds.has(id));
      const staysLocal = new Set(localOnly);
      localPart[key] = filterEntries(updates[key], id => staysLocal.has(id));
      syncPart[key]  = filterEntries(updates[key], id => !staysLocal.has(id));
    });
    await sync.set(syncPart);
    await local.set(localPart);
    if (completed.length) await markMigrated(completed);
  }

  /**
   * 將 local 的舊資料搬移到 sync，與 sync 已有的資料逐筆合併。
   * 逐 key 寫入，單一 key 放不下時不影響其他 key；全部完成才設定 localToSyncMigrated。
   * 書籍資料也依此標記判斷，須先搬移，因此頁面一律呼叫 teh-books.js 的 migrateStorage。
   *
   * @returns {Promise<object>} 未能搬移的資料（{} 代表搬移已完成）
   */
  const migrateLocalToSync = () => withSyncLock(async () => {
    const { localToSyncMigrated, ...localData } = await local.get([...SYNC_KEYS, 'localToSyncMigrated']);
    const existing = await sync.get(MIGRATE_KEYS);

    if (localToSyncMigrated) {
      // 0.5.x 搬移失敗時仍會標記完成。刪除條目只會寫入空值，不會移除 key，
      // 所以 sync 完全沒有該 key 代表從未搬移成功，需重新搬移。
      const lost = SYNC_KEYS.filter(key => localData[key] !== undefined && existing[key] === undefined);
      if (lost.length === 0) return {};
      await local.set({
        localToSyncMigrated: false,
        // 書籍資料已由 teh-books.js 處理；一併列入，否則過期的內容會被當成尚未搬移
        localToSyncMigratedKeys: [...MIGRATE_KEYS, ...LEGACY_BOOK_KEYS].filter(key => !lost.includes(key))
      });
    }

    const pending = await getLeftovers();
    for (const key of Object.keys(pending)) {
      const merged = mergeEntries(existing[key], pending[key]);
      if (merged !== existing[key]) {
        if (!fitsSyncItem(key, merged)) continue;
        try {
          await sync.set({ [key]: merged });
        } catch (e) {
          console.warn(`[TEH] local→sync migration failed: ${key}`, e);
          continue;
        }
      }
      await markMigrated([key]);
      delete pending[key];
    }

    if (Object.keys(pending).length === 0) await local.set({ localToSyncMigrated: true });
    else console.warn('[TEH] data kept in local (exceeds sync quota):', Object.keys(pending));
    return pending;
  });

  /**
   * 讓「讀取 → 修改 → 寫入」依序執行，避免同時進行時後寫的蓋掉先寫的。
   * 使用 Web Locks，同一網域的多個分頁之間也會排隊；設定頁與書店頁網域不同，彼此不會排隊。
   * 不可巢狀呼叫，否則會互相等待。
   */
  const withSyncLock = (task) => navigator.locks.request('teh-sync-write', task);

  /** 任一 key 的內容變更時呼叫 callback（含仍留在 local 的資料）；請以 readSync 重新讀取 */
  function onDataChanged(keys, callback) {
    chrome.storage.onChanged.addListener((changes, namespace) => {
      const watched = namespace === 'sync' ? keys
        : namespace === 'local' ? [...keys, 'localToSyncMigratedKeys'] : [];
      if (watched.some(key => key in changes)) callback();
    });
  }

  /** 是否為容量不足（寫入頻率超限的訊息也含 quota，需排除） */
  function isQuotaError(error) {
    const message = String(error?.message || error);
    return /quota/i.test(message) && !/MAX_WRITE/i.test(message);
  }

  Object.assign(window.TEH, {
    migrateLocalToSync, getLeftovers, readSync, writeSync, markMigrated,
    withSyncLock, onDataChanged, isQuotaError
  });
})();
