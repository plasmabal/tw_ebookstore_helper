// content scripts（manifest）與 options page（management.html）共用的 sync 儲存邏輯。
window.TEH = window.TEH || {};

/**
 * 將舊版存於 chrome.storage.local 的資料一次性搬移到 sync。
 *
 * - sync 已有的 key 一律保留（可能是其他裝置同步來的較新資料），只補上缺少的 key
 * - 逐 key 寫入，單一 key 超過配額時不影響其他 key
 * - 全部成功才標記 localToSyncMigrated；失敗時 local 資料原封不動，下次載入再重試
 *
 * @returns {Promise<object>} 未能搬移的資料（{} 代表搬移已完成）
 */
window.TEH.migrateLocalToSync = async function() {
  const { local, sync } = chrome.storage;
  const keys = window.TEH.MIGRATE_KEYS;

  const localData = await local.get([...keys, 'localToSyncMigrated']);
  if (localData.localToSyncMigrated) return {};

  const existing = await sync.get(keys);
  const pending = {};
  for (const key of keys) {
    if (localData[key] === undefined || existing[key] !== undefined) continue;
    try {
      await sync.set({ [key]: localData[key] });
    } catch (e) {
      console.warn(`[TEH] local→sync migration failed: ${key}`, e);
      pending[key] = localData[key];
    }
  }

  if (Object.keys(pending).length === 0) await local.set({ localToSyncMigrated: true });
  return pending;
};

/**
 * 讓「讀取 → 修改 → 寫入」依序執行，避免同時進行時後寫的蓋掉先寫的。
 * 使用 Web Locks，同一網域的多個分頁之間也會排隊。
 */
window.TEH.withSyncLock = (task) => navigator.locks.request('teh-sync-write', task);
