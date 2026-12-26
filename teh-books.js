// 待購清單備註與標籤的儲存：每本書一個 key（wb_<bookId>）。
// 設計與取捨見 plans/storage-capacity.md；下方的「§」皆指該文件的章節。
//
// 所有變更都走 updateBooks，其他檔案不直接接觸 wb_ key。
window.TEH = window.TEH || {};

(function() {
  const { local, sync } = chrome.storage;

  const PREFIX = 'wb_';
  const LEGACY_KEYS = ['wishlistRemarks', 'wishlistTags', 'wishlistRemovedAt'];
  const LOCAL_MERGED_FLAG = 'wishlistLocalMerged'; // local 的舊資料已處理，之後不再讀取
  const UNSYNCED_KEY = 'wishlistUnsynced';         // local 的舊資料中放不進 sync 的書
  const SNAPSHOT_KEY = 'wishlistBeforeV3';         // 搬移前的原始內容，供出錯時救回

  const MAX_ITEM_BYTES = 8192;
  const MAX_BYTES = 102400;
  const MAX_KEYS = 512;
  const MAX_BOOKS = 490; // 其餘 key 留給名單與設定

  const isMap = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const isEmpty = (map) => !isMap(map) || Object.keys(map).length === 0;
  const same = (a, b) => canonical(a) === canonical(b);
  const bookKey = (id) => PREFIX + id;
  const isBookKey = (key) => key.startsWith(PREFIX);

  // Chrome 儲存後會重排 key，比較前先固定順序
  function canonical(value) {
    return JSON.stringify(value, (_, v) => (isMap(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
  }

  // ── 容量（§ 2） ──────────────────────────────────────────

  /** key 在 sync 中占用的大小，依 Chrome 的序列化方式計算 */
  function itemBytes(key, value) {
    // 超過 32 位元的整數會以浮點數儲存，時間戳寫成 1.782712345678e+12，最多比原本多 5 bytes。
    // 實際長度依數值而異，一律以上限計算（引號 2 bytes + 補 3 個字元）
    const json = JSON.stringify(value, (_, v) => (Number.isInteger(v) && Math.abs(v) > 0x7fffffff ? `${v}xxx` : v));
    return new TextEncoder().encode(key + json.replace(/[<\u2028\u2029]/g, '\\u0000')).length;
  }

  /** 書籍一律預留離開時間 r 的空間，否則存滿後無法標記離開，也就無法到期清除 */
  const reservedBytes = (key, value) => itemBytes(key, isBookKey(key) ? { ...value, r: 9999999999999 } : value);

  function usageOf(data) {
    const keys = Object.keys(data);
    return {
      keys: keys.length,
      books: keys.filter(isBookKey).length,
      bytes: keys.reduce((sum, key) => sum + reservedBytes(key, data[key]), 0)
    };
  }

  const fitsItem = (id, record) => reservedBytes(bookKey(id), record) <= MAX_ITEM_BYTES;
  const fitsTotal = ({ keys, books, bytes }) => keys <= MAX_KEYS && books <= MAX_BOOKS && bytes <= MAX_BYTES;

  /** 訊息含 quota，可由 isQuotaError 辨識；reason 為 'item'（單本過長）或 'total'（空間已滿） */
  const quotaError = (reason) => Object.assign(new Error(`Wishlist quota exceeded: ${reason}`), { reason });

  /** 拒絕會超過上限的新增；縮短與刪除一律允許，否則空間已滿時無法清理 */
  function assertFits(before, after) {
    Object.keys(after).filter(isBookKey).forEach(key => {
      const size = reservedBytes(key, after[key]);
      if (size > MAX_ITEM_BYTES && !(key in before && size <= reservedBytes(key, before[key]))) throw quotaError('item');
    });
    const [prev, next] = [usageOf(before), usageOf(after)];
    if (!fitsTotal(next) && ['keys', 'books', 'bytes'].some(unit => next[unit] > prev[unit])) throw quotaError('total');
  }

  // ── 紀錄 ────────────────────────────────────────────────

  /** 整理成標準格式；沒有備註也沒有標籤時回傳 null */
  function normalize(record) {
    if (!isMap(record)) return null;
    const result = {};
    if (typeof record.n === 'string' && record.n) result.n = record.n;
    if (Array.isArray(record.t)) {
      const tags = record.t.filter(tag => typeof tag === 'string' && tag.trim());
      if (tags.length) result.t = tags;
    }
    if (!result.n && !result.t) return null;
    if (typeof record.r === 'number') result.r = record.r;
    return result;
  }

  function mergeNotes(current, incoming) {
    if (!incoming || current?.includes(incoming)) return current;
    if (!current || incoming.includes(current)) return incoming;
    return `${current}\n\n${incoming}`;
  }

  /** 併入舊版裝置寫入的內容；備註不同時兩份都保留（§ 6） */
  function mergeLegacy(current, incoming) {
    if (!current) return incoming;
    return normalize({
      n: mergeNotes(current.n, incoming.n),
      t: [...new Set([...(current.t || []), ...(incoming.t || [])])],
      r: current.r && incoming.r ? Math.max(current.r, incoming.r) : undefined // 任一份仍在清單中就不算離開
    });
  }

  /** 併入 local 的殘留；內容較舊，只補上其他來源沒有的欄位 */
  function mergeLocal(current, incoming) {
    if (!current) return incoming;
    return normalize({ ...incoming, ...current, r: incoming.r && current.r });
  }

  /** 將陣列或物件轉為 Map，避免 bookId 與 Object.prototype 的屬性混淆 */
  function toRecords(entries) {
    return new Map(entries.map(([id, value]) => [id, normalize(value)]).filter(([, record]) => record));
  }

  /** 將舊格式的三個物件轉為 Map<bookId, record> */
  function fromLegacy(data) {
    const [remarks, tags, removedAt] = LEGACY_KEYS.map(key => new Map(Object.entries(isMap(data[key]) ? data[key] : {})));
    return toRecords([...new Set([...remarks.keys(), ...tags.keys()])]
      .map(id => [id, { n: remarks.get(id), t: tags.get(id), r: removedAt.get(id) }]));
  }

  // ── 讀取 ────────────────────────────────────────────────

  /** local 中尚未處理的舊資料（0.6.0 以前沒搬完的） */
  function pendingLocalLegacy(syncData, localData) {
    if (localData[LOCAL_MERGED_FLAG]) return {};
    const hasBooks = Object.keys(syncData).some(isBookKey);
    const done = [].concat(localData.localToSyncMigratedKeys || []);
    return Object.fromEntries(LEGACY_KEYS.filter(key => {
      if (isEmpty(localData[key])) return false;
      if (!localData.localToSyncMigrated) return !done.includes(key);
      // 0.5.x 搬移失敗仍會標記完成；sync 完全沒有該 key 才代表從未搬移成功
      return !hasBooks && syncData[key] === undefined;
    }).map(key => [key, localData[key]]));
  }

  /**
   * 讀取所有來源並合併。
   * remote：新格式；legacy：sync 的舊格式；leftovers：local 的殘留；books：合併後的內容
   */
  async function load() {
    const [syncData, localData] = await Promise.all([sync.get(null), local.get(null)]);
    const remote = toRecords(Object.entries(syncData).filter(([key]) => isBookKey(key))
      .map(([key, value]) => [key.slice(PREFIX.length), value]));
    const legacy = fromLegacy(syncData);
    const localLegacy = pendingLocalLegacy(syncData, localData);
    const leftovers = isEmpty(localLegacy)
      ? toRecords(Object.entries(localData[UNSYNCED_KEY] || {})) : fromLegacy(localLegacy);

    const books = new Map(remote);
    legacy.forEach((record, id) => books.set(id, mergeLegacy(books.get(id), record)));
    leftovers.forEach((record, id) => books.set(id, mergeLocal(books.get(id), record)));
    return { syncData, localData, remote, legacy, localLegacy, leftovers, books };
  }

  /** 以 0.6.0 之前的三個物件呈現，供畫面與 updateBooks 的 callback 使用 */
  function toView({ syncData, books }) {
    const pick = (field) => Object.fromEntries([...books].filter(([, record]) => record[field])
      .map(([id, record]) => [id, record[field]]));
    return {
      ...Object.fromEntries(Object.entries(syncData).filter(([key]) => !isBookKey(key))),
      wishlistRemarks: pick('n'),
      wishlistTags: pick('t'),
      wishlistRemovedAt: pick('r')
    };
  }

  // ── 寫入 ────────────────────────────────────────────────

  /** 舊 key 只保留 keep 中的書。寫入 wb_ 時舊 key 必須存在：0.6.0 會把「沒有該 key」視為從未搬移（§ 5） */
  function legacyUpdates(syncData, keep, usesBooks) {
    const updates = {};
    LEGACY_KEYS.forEach(key => {
      const rest = Object.fromEntries(Object.entries(isMap(syncData[key]) ? syncData[key] : {}).filter(([id]) => keep.has(id)));
      if (key in syncData ? !same(rest, syncData[key]) : usesBooks) updates[key] = rest;
    });
    return updates;
  }

  /**
   * 計算要搬移的書（§ 5）。放不下的留在原處，不影響其他書；全部放得下時一次搬完。
   */
  function planMigration({ syncData, remote, legacy, localLegacy, leftovers, books }) {
    const removedAt = (id) => books.get(id).r || Infinity; // 仍在清單中的優先，其次是較晚離開的
    const candidates = [...new Set([...legacy.keys(), ...leftovers.keys()])]
      .filter(id => fitsItem(id, books.get(id)))
      .sort((a, b) => (removedAt(a) === removedAt(b) ? (a < b ? -1 : 1) : removedAt(b) - removedAt(a)));

    const updatesFor = (count) => {
      const moved = new Set(candidates.slice(0, count));
      const items = Object.fromEntries([...moved].filter(id => !same(books.get(id), remote.get(id)))
        .map(id => [bookKey(id), books.get(id)]));
      const keep = new Set([...legacy.keys()].filter(id => !moved.has(id)));
      return { ...items, ...legacyUpdates(syncData, keep, remote.size + moved.size > 0) };
    };
    const fits = (count) => fitsTotal(usageOf({ ...syncData, ...updatesFor(count) }));

    let count = candidates.length;
    if (!fits(count)) {
      let low = 0; // 以二分法找出放得下的最大數量
      while (low < count) {
        const middle = Math.ceil((low + count) / 2);
        if (fits(middle)) low = middle; else count = middle - 1;
      }
    }
    const moved = new Set(candidates.slice(0, count));
    const syncSet = updatesFor(count);
    const unsynced = [...leftovers].filter(([id]) => !moved.has(id));
    const localSet = isEmpty(localLegacy) && unsynced.length === leftovers.size
      ? {} : { [LOCAL_MERGED_FLAG]: true, [UNSYNCED_KEY]: Object.fromEntries(unsynced) };
    return { syncSet, localSet };
  }

  function snapshotUpdate({ syncData, localLegacy, localData }) {
    const pick = (data) => Object.fromEntries(LEGACY_KEYS.filter(key => !isEmpty(data[key])).map(key => [key, data[key]]));
    const data = { sync: pick(syncData), local: pick(localLegacy) };
    if (isEmpty(data.sync) && isEmpty(data.local)) return {};
    const saved = localData[SNAPSHOT_KEY] || {};
    if ([saved.first, saved.last].some(entry => entry && same(entry.data, data))) return {};
    return { [SNAPSHOT_KEY]: { ...saved, [saved.first ? 'last' : 'first']: { at: Date.now(), data } } };
  }

  /** 將舊格式與 local 的殘留搬到新格式；沒有需要搬移的內容時不寫入。回傳最新狀態 */
  async function migrate(state) {
    const isIdle = ({ syncSet, localSet }) => isEmpty(syncSet) && isEmpty(localSet);
    if (isIdle(planMigration(state))) return state;

    const snapshot = snapshotUpdate(state);
    if (!isEmpty(snapshot)) await local.set(snapshot);
    // 重新讀取，縮短「讀取舊 key」到「清空舊 key」之間的空檔
    const { syncSet, localSet } = planMigration(await load());
    if (!isEmpty(syncSet)) await sync.set(syncSet);
    if (!isEmpty(localSet)) await local.set(localSet);
    return load();
  }

  async function applyChanges(state, patches, other) {
    const { syncData, remote, legacy, leftovers, books } = state;
    const syncSet = Object.fromEntries(Object.entries(other).filter(([key, value]) => !same(value, syncData[key])));
    const removed = [];
    const mirrored = new Map(leftovers);
    const remaining = new Map(leftovers);
    const keep = new Set(legacy.keys());

    Object.entries(patches).forEach(([id, patch]) => {
      const record = patch === null ? null : normalize({ ...books.get(id), ...patch });
      if (!record && bookKey(id) in syncData) removed.push(bookKey(id));
      if (record && !same(record, remote.get(id))) syncSet[bookKey(id)] = record;
      keep.delete(id);
      if (!leftovers.has(id)) return;
      remaining.delete(id);
      if (record) mirrored.set(id, record); else mirrored.delete(id);
    });
    const after = { ...syncData, ...syncSet };
    removed.forEach(key => delete after[key]);
    Object.assign(syncSet, legacyUpdates(syncData, keep, Object.keys(after).some(isBookKey)));
    Object.assign(after, syncSet);
    assertFits(syncData, after);

    const usage = usageOf({ ...syncData, ...syncSet });
    if (removed.length && !isEmpty(syncSet) && (usage.keys > MAX_KEYS || usage.bytes > MAX_BYTES)) {
      await replaceBooks({ syncData, syncSet, removed, leftovers, remaining });
      return;
    }

    // local 的殘留先改成新內容（刪除的先移除），中斷後才不會併回舊內容
    const editsLeftovers = remaining.size < leftovers.size;
    if (editsLeftovers) await setUnsynced(mirrored);
    try {
      if (!isEmpty(syncSet)) await sync.set(syncSet);
      if (removed.length) await sync.remove(removed);
    } catch (error) {
      if (editsLeftovers) await setUnsynced(leftovers);
      throw error;
    }
    if (editsLeftovers && remaining.size < mirrored.size) await setUnsynced(remaining);
  }

  const setUnsynced = (records) => local.set({ [UNSYNCED_KEY]: Object.fromEntries(records) });

  /**
   * 新舊並存會超過上限（例如匯入備份時大量替換），只能先移除舊書再寫入。
   * 新內容先存在 local，中斷時由下次載入的搬移接手（§ 7）。
   */
  async function replaceBooks({ syncData, syncSet, removed, leftovers, remaining }) {
    const incoming = Object.entries(syncSet).filter(([key]) => isBookKey(key))
      .map(([key, record]) => [key.slice(PREFIX.length), record]);
    await setUnsynced(new Map([...remaining, ...incoming]));
    await sync.remove(removed);
    try {
      await sync.set(syncSet);
    } catch (error) {
      // 放回舊書；連放回都失敗時，新內容仍留在 local
      const restored = await sync.set(Object.fromEntries(removed.map(key => [key, syncData[key]]))).then(() => true, () => false);
      if (restored) await setUnsynced(leftovers);
      throw error;
    }
    await setUnsynced(remaining);
  }

  /**
   * 待購清單資料的唯一寫入途徑。
   *
   * @param {function(object): object|null} [buildChanges] 參數為寫入前一刻的最新內容，回傳
   *   books：{ bookId: { n?, t?, r? } | null }，未列出的欄位不變，null 代表刪除；
   *   other：需要一起寫入的其他 key。
   *   省略時只搬移舊資料。
   * @returns {Promise<void>} 空間不足時 reject 且不更動資料，可用 isQuotaError 與 error.reason 判斷
   */
  function updateBooks(buildChanges) {
    return window.TEH.withSyncLock(async () => {
      const state = await migrate(await load());
      if (!buildChanges) return;
      const { books = {}, other = {} } = buildChanges(toView(state)) || {};
      await applyChanges(state, books, other);
    });
  }

  /** 讀取合併後的內容；unsynced 為放不進同步空間、尚未搬移的舊資料本數 */
  async function readBooks() {
    const state = await load();
    const unsynced = [...state.books.keys()].filter(id => !same(state.books.get(id), state.remote.get(id))).length;
    return { data: toView(state), unsynced };
  }

  Object.assign(window.TEH, { updateBooks, readBooks });
})();
