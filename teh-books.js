// 待購清單備註與標籤的儲存：每本書一個 key（wb_<bookId>）。
// 設計與取捨見 plans/storage-capacity.md；下方的「§」皆指該文件的章節。
//
// 所有變更都走 updateBooks，其他檔案不直接接觸 wb_ key。
window.TEH = window.TEH || {};

(function() {
  const { local, sync } = chrome.storage;

  const PREFIX = 'wb_';
  const LEGACY_KEYS = window.TEH.LEGACY_BOOK_KEYS;
  const LOCAL_MERGED_FLAG = 'wishlistLocalMerged'; // local 的舊資料已處理，之後不再讀取
  const UNSYNCED_KEY = 'wishlistUnsynced';         // local 的舊資料中放不進 sync 的書
  const SNAPSHOT_KEY = 'wishlistBeforeV3';         // 搬移前的原始內容，供出錯時救回

  const NOTICE_KEY = 'wishlistMigrationNotice';    // 首次搬移後為 true，向使用者提示後改為 false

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

  /** 訊息含 quota，可由 isQuotaError 辨識；reason 為 'item'（單一 key 過長）或 'total'（空間已滿） */
  const quotaError = (reason, key) => Object.assign(new Error(`Wishlist quota exceeded: ${reason}`), { reason, key });

  /** 不含預留空間。同步進來的資料可能讓 sync 超過上限，此時 Chrome 拒絕任何 set，只有 remove 可用 */
  function exceedsChrome(data) {
    const keys = Object.keys(data);
    return keys.length > MAX_KEYS || keys.reduce((sum, key) => sum + itemBytes(key, data[key]), 0) > MAX_BYTES;
  }

  /** 拒絕會超過上限的新增；縮短與標記離開不受預留空間限制，否則空間已滿時無法清理 */
  function assertFits(before, after, changedKeys) {
    changedKeys.forEach(key => {
      const size = reservedBytes(key, after[key]);
      const isGrowing = !(key in before) || size > reservedBytes(key, before[key]);
      if (itemBytes(key, after[key]) > MAX_ITEM_BYTES || (size > MAX_ITEM_BYTES && isGrowing)) throw quotaError('item', key);
    });
    const [prev, next] = [usageOf(before), usageOf(after)];
    const limits = { keys: MAX_KEYS, books: MAX_BOOKS, bytes: MAX_BYTES };
    if (Object.keys(limits).some(unit => next[unit] > limits[unit] && next[unit] > prev[unit])) throw quotaError('total');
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

  /** 檢查呼叫端傳入的變更；undefined 視為未列出，其他型別錯誤直接拋錯，避免無聲清掉備註 */
  function checkPatch(id, patch) {
    if (patch === null) return null;
    const fields = isMap(patch) && Object.entries({ n: patch.n, t: patch.t, r: patch.r }).filter(([, value]) => value !== undefined);
    const types = { n: v => typeof v === 'string', t: Array.isArray, r: v => typeof v === 'number' };
    if (!fields || fields.some(([field, value]) => value !== null && !types[field](value))) throw new TypeError(`Invalid patch for book ${id}`);
    return Object.fromEntries(fields);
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

  /**
   * 舊 key 只保留 keep 中的書；rewritten 為就地修改的書（Map<bookId, record>）。
   * 寫入 wb_ 時舊 key 必須存在：0.6.0 會把「沒有該 key」視為從未搬移（§ 5）
   */
  function legacyUpdates(syncData, keep, usesBooks, rewritten = new Map()) {
    const updates = {};
    LEGACY_KEYS.forEach((key, index) => {
      const field = ['n', 't', 'r'][index];
      const rest = Object.fromEntries([
        ...Object.entries(isMap(syncData[key]) ? syncData[key] : {}).filter(([id]) => keep.has(id) && !rewritten.has(id)),
        ...[...rewritten].filter(([, record]) => field in record).map(([id, record]) => [id, record[field]])
      ]);
      if (key in syncData ? !same(rest, syncData[key]) : usesBooks) updates[key] = rest;
    });
    return updates;
  }

  /** local 中等待 migrateLocalToSync 搬移的名單與設定；書籍先搬移，須替它們保留空間 */
  function pendingListUsage({ syncData, localData }) {
    const { MIGRATE_KEYS, SYNC_KEYS } = window.TEH;
    const done = [].concat(localData.localToSyncMigratedKeys || []);
    const isPending = (key) => (localData.localToSyncMigrated
      ? SYNC_KEYS.includes(key) && syncData[key] === undefined : !done.includes(key));
    const pending = MIGRATE_KEYS.filter(key => localData[key] !== undefined && isPending(key)
      && itemBytes(key, localData[key]) <= MAX_ITEM_BYTES);
    return {
      keys: pending.filter(key => !(key in syncData)).length,
      books: 0,
      bytes: pending.reduce((sum, key) => sum + itemBytes(key, localData[key]), 0)
    };
  }

  const addUsage = (a, b) => ({ keys: a.keys + b.keys, books: a.books + b.books, bytes: a.bytes + b.bytes });

  /** 計算要搬移的書（§ 5）。全部放得下時一次搬完，否則依序挑選放得下的，其餘留在原處 */
  function planMigration({ syncData, localData, remote, legacy, leftovers, books }) {
    const reserved = pendingListUsage({ syncData, localData });
    const removedAt = (id) => books.get(id).r || Infinity; // 仍在清單中的優先，其次是較晚離開的
    const candidates = [...new Set([...legacy.keys(), ...leftovers.keys()])]
      .filter(id => fitsItem(id, books.get(id)))
      .sort((a, b) => (removedAt(a) === removedAt(b) ? (a < b ? -1 : 1) : removedAt(b) - removedAt(a)));

    const updatesFor = (moved) => {
      const items = Object.fromEntries([...moved].filter(id => !same(books.get(id), remote.get(id)))
        .map(id => [bookKey(id), books.get(id)]));
      const keep = new Set([...legacy.keys()].filter(id => !moved.has(id)));
      return { ...items, ...legacyUpdates(syncData, keep, remote.size + moved.size > 0) };
    };
    const pick = () => {
      // 舊 key 釋出的空間不計逗號，略為低估，因此選出的一定放得下
      const freedBytes = (id) => LEGACY_KEYS.filter(key => isMap(syncData[key]) && Object.hasOwn(syncData[key], id))
        .reduce((sum, key) => sum + itemBytes(JSON.stringify(id), syncData[key][id]) + 1, 0);
      const usage = addUsage(usageOf({ ...syncData, ...legacyUpdates(syncData, new Set(legacy.keys()), true) }), reserved);
      const moved = new Set();
      candidates.forEach(id => {
        const key = bookKey(id);
        const added = key in syncData ? 0 : 1;
        const bytes = reservedBytes(key, books.get(id)) - (added ? 0 : reservedBytes(key, syncData[key])) - freedBytes(id);
        const next = addUsage(usage, { keys: added, books: added, bytes });
        if (!fitsTotal(next)) return;
        Object.assign(usage, next);
        moved.add(id);
      });
      return moved;
    };

    let moved = new Set(candidates);
    if (!fitsTotal(addUsage(usageOf({ ...syncData, ...updatesFor(moved) }), reserved))) moved = pick();
    const updates = updatesFor(moved);
    // 超過 Chrome 上限時任何 set 都會失敗；略過整理，才不會擋住之後的刪除
    const syncSet = exceedsChrome({ ...syncData, ...updates }) ? {} : updates;
    const unsynced = new Map([...leftovers].filter(([id]) => !moved.has(id)));
    return { syncSet, unsynced };
  }

  function snapshotUpdate({ syncData, localLegacy, localData }) {
    const pick = (data) => Object.fromEntries(LEGACY_KEYS.filter(key => !isEmpty(data[key])).map(key => [key, data[key]]));
    const data = { sync: pick(syncData), local: pick(localLegacy) };
    if (isEmpty(data.sync) && isEmpty(data.local)) return {};
    const saved = localData[SNAPSHOT_KEY] || {};
    if ([saved.first, saved.last].some(entry => entry && same(entry.data, data))) return {};
    const entry = { at: Date.now(), data };
    return { [SNAPSHOT_KEY]: { ...saved, [saved.first ? 'last' : 'first']: entry } };
  }

  /** 將舊格式與 local 的殘留搬到新格式；沒有需要搬移的內容時不寫入。回傳最新狀態 */
  async function migrate(state) {
    const hasWork = ({ syncSet, unsynced }, { leftovers }) => !isEmpty(syncSet) || unsynced.size < leftovers.size;
    if (isEmpty(state.localLegacy) && !hasWork(planMigration(state), state)) return state;

    // local 的舊資料先整份轉存，搬移途中中斷時，放不下的書才不會被當成已處理
    const staged = isEmpty(state.localLegacy) ? {}
      : { [LOCAL_MERGED_FLAG]: true, [UNSYNCED_KEY]: Object.fromEntries(state.leftovers) };
    const localSet = { ...snapshotUpdate(state), ...staged };
    if (!isEmpty(localSet)) await local.set(localSet);
    // 重新讀取，縮短「讀取舊 key」到「清空舊 key」之間的空檔
    const latest = await load();
    const { syncSet, unsynced } = planMigration(latest);
    if (!isEmpty(syncSet)) await sync.set(syncSet);
    if (Object.keys(syncSet).some(isBookKey) && !(NOTICE_KEY in latest.localData)) {
      await local.set({ [NOTICE_KEY]: true }).catch(() => {}); // 只影響提示，不可讓已完成的搬移被視為失敗
    }
    if (unsynced.size < latest.leftovers.size) await setUnsynced(unsynced);
    return load();
  }

  /** 套用變更；回傳是否就地修改了放不下的書 */
  async function applyChanges(state, patches, other) {
    const { syncData, remote, legacy, leftovers, books } = state;
    if (Object.keys(other).some(key => LEGACY_KEYS.includes(key) || isBookKey(key))) throw new TypeError('Use books to update wishlist data');
    const edits = Object.fromEntries(Object.entries(other).filter(([key, value]) => value !== undefined && !same(value, syncData[key])));
    const removed = [];
    const mirrored = new Map(leftovers);
    const remaining = new Map(leftovers);
    const keep = new Set(legacy.keys());
    const rewritten = new Map();
    let hasInPlace = false;

    Object.entries(patches).map(([id, patch]) => [id, checkPatch(id, patch)]).forEach(([id, patch]) => {
      const current = books.get(id);
      const record = patch && normalize({ ...current, ...patch });
      // 搬移後仍不在 remote 的是放不下的書：不標記離開；其他變更只要沒有加長備註就在原處修改，才不會讓整批失敗
      const isUnmoved = current && !remote.has(id);
      if (patch && !remote.has(id) && Object.keys(patch).every(field => field === 'r') && (patch.r || !current)) return;
      if (isUnmoved && record && (patch.n === undefined || reservedBytes(bookKey(id), record) <= reservedBytes(bookKey(id), current))) {
        if (same(record, current)) return;
        hasInPlace = true;
        if (leftovers.has(id)) {
          [mirrored, remaining].forEach(records => records.set(id, record));
          keep.delete(id); // 兩處各有一部分時，合併到 local
        } else {
          rewritten.set(id, record);
        }
        return;
      }
      if (!record && bookKey(id) in syncData) removed.push(bookKey(id));
      if (record && !same(record, remote.get(id))) edits[bookKey(id)] = record;
      keep.delete(id);
      if (!leftovers.has(id)) return;
      remaining.delete(id);
      if (record) mirrored.set(id, record); else mirrored.delete(id);
    });

    const withoutRemoved = (data) => Object.fromEntries(Object.entries(data).filter(([key]) => !removed.includes(key)));
    const usesBooks = Object.keys(withoutRemoved({ ...syncData, ...edits })).some(isBookKey);
    let syncSet = { ...edits, ...legacyUpdates(syncData, keep, usesBooks, rewritten) };
    const after = withoutRemoved({ ...syncData, ...syncSet });
    assertFits(syncData, after, Object.keys(syncSet));
    if (!isEmpty(syncSet) && exceedsChrome(after)) {
      // 刪除後仍超過上限：set 必定失敗。只是整理舊 key 就略過，讓刪除可以進行；有其他內容則整批拒絕
      if (!isEmpty(edits) || keep.size < legacy.size || rewritten.size) throw quotaError('total');
      syncSet = {};
    }

    const usage = usageOf({ ...syncData, ...syncSet });
    if (removed.length && !isEmpty(syncSet) && (usage.keys > MAX_KEYS || usage.bytes > MAX_BYTES)) {
      await replaceBooks({ syncData, syncSet, removed, leftovers, remaining });
      return hasInPlace;
    }

    // local 的殘留先改成新內容（刪除的先移除），中斷後才不會併回舊內容
    const editsLeftovers = !same([...mirrored], [...leftovers]);
    if (editsLeftovers) await setUnsynced(mirrored);
    let isWritten = false;
    try {
      if (!isEmpty(syncSet)) await sync.set(syncSet);
      isWritten = !isEmpty(syncSet);
      if (removed.length) await sync.remove(removed);
    } catch (error) {
      // 已寫入 sync 的書不可放回舊內容，否則會併回剛清除的欄位；就地修改的保留新內容，沒刪成的書則放回
      const restored = isWritten
        ? new Map([...remaining, ...[...leftovers].filter(([id]) => patches[id] === null)]) : leftovers;
      if (editsLeftovers) await setUnsynced(restored);
      throw error;
    }
    if (remaining.size < mirrored.size) await setUnsynced(remaining);
    return hasInPlace;
  }

  const setUnsynced = (records) => local.set({ [UNSYNCED_KEY]: Object.fromEntries(records) });

  /**
   * 新舊並存會超過上限（例如匯入備份時大量替換），只能先移除舊書再寫入。
   * 新內容先存在 local，中斷時由下次載入的搬移接手（§ 7）。
   */
  async function replaceBooks({ syncData, syncSet, removed, leftovers, remaining }) {
    const incoming = Object.entries(syncSet).filter(([key]) => isBookKey(key));
    // 內容有變更的書也先移除，否則中斷後 sync 的舊內容會優先於 local 的新內容
    const outgoing = [...removed, ...incoming.map(([key]) => key).filter(key => key in syncData)];
    await setUnsynced(new Map([...remaining, ...incoming.map(([key, record]) => [key.slice(PREFIX.length), record])]));
    try {
      await sync.remove(outgoing);
    } catch (error) {
      await setUnsynced(leftovers);
      throw error;
    }
    try {
      await sync.set(syncSet);
    } catch (error) {
      // 放回舊書；連放回都失敗時，新內容仍留在 local
      const restored = await sync.set(Object.fromEntries(outgoing.map(key => [key, syncData[key]]))).then(() => true, () => false);
      if (restored) await setUnsynced(leftovers);
      throw error;
    }
    await setUnsynced(remaining);
  }

  /**
   * 待購清單資料的唯一寫入途徑。
   *
   * @param {function(object): object|null} [buildChanges] 參數為寫入前一刻的最新內容，回傳
   *   books：{ bookId: { n?, t?, r? } | null }，未列出的欄位不變，欄位為 null 代表清除，整本為 null 代表刪除；
   *   other：需要一起寫入的其他 key。
   *   省略時只搬移舊資料。
   * @returns {Promise<void>} 空間不足時 reject 且不更動資料，可用 isQuotaError 與 error.reason 判斷
   */
  function updateBooks(buildChanges) {
    return window.TEH.withSyncLock(async () => {
      const state = await migrate(await load());
      if (!buildChanges) return;
      const { books = {}, other = {} } = buildChanges(toView(state)) || {};
      const hasInPlace = await applyChanges(state, books, other);
      if (!hasInPlace) return;
      // 就地修改後可能已放得下。變更已儲存，搬移失敗時留待下次載入
      await load().then(migrate).catch(e => console.warn('[TEH] wishlist migration failed:', e));
    });
  }

  /** 讀取合併後的內容；unsynced 為放不進同步空間、尚未搬移的舊資料本數 */
  async function readBooks() {
    const state = await load();
    const unsynced = [...state.books.keys()].filter(id => !same(state.books.get(id), state.remote.get(id))).length;
    return { data: toView(state), unsynced };
  }

  /**
   * 頁面載入時搬移所有舊資料。書籍須先處理，順序見 migrateLocalToSync。回傳未能搬移的名單與設定。
   * 書籍寫入失敗時仍搬移名單，否則畫面上的名單可能是空的；之後再拋出書籍的錯誤。
   */
  async function migrateStorage() {
    const failure = await updateBooks().then(() => null, error => ({ error }));
    // local 的舊書籍還沒轉存就搬移名單，會被當成已處理
    if (failure && !isEmpty((await load()).localLegacy)) throw failure.error;
    const pending = await window.TEH.migrateLocalToSync();
    if (failure) throw failure.error;
    return pending;
  }

  /** 書籍資料變更時呼叫 callback，請以 readBooks 重新讀取；舊版裝置寫入的內容會立即併入 */
  function onBooksChanged(callback) {
    chrome.storage.onChanged.addListener((changes, namespace) => {
      const isWatched = namespace === 'sync' ? (key) => isBookKey(key) || LEGACY_KEYS.includes(key)
        : (key) => namespace === 'local' && (key === UNSYNCED_KEY || (key === NOTICE_KEY && changes[key].newValue));
      if (!Object.keys(changes).some(isWatched)) return;
      if (namespace === 'sync' && LEGACY_KEYS.some(key => !isEmpty(changes[key]?.newValue))) {
        updateBooks().catch(e => console.warn('[TEH] wishlist migration failed:', e));
      }
      callback();
    });
  }

  /** 首次搬移的提示是否還沒讓使用者看到；確定看到後呼叫 dismissMigrationNotice */
  const hasMigrationNotice = async () => (await local.get(NOTICE_KEY))[NOTICE_KEY] === true;
  const dismissMigrationNotice = () => local.set({ [NOTICE_KEY]: false });

  Object.assign(window.TEH, {
    updateBooks, readBooks, migrateStorage, onBooksChanged,
    hasMigrationNotice, dismissMigrationNotice
  });
})();
