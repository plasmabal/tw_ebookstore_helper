// 待購清單備註與標籤的儲存：每本書一個 key（wb_<bookId>）。
// 設計與取捨見 plans/storage-capacity.md；下方的「§」皆指該文件的章節。
//
// 所有變更都走 updateBooks，其他檔案不直接接觸 wb_ key。
window.TEH = window.TEH || {};

(function() {
  const { local, sync } = chrome.storage;

  const PREFIX = 'wb_';
  const LEGACY_KEYS = ['wishlistRemarks', 'wishlistTags', 'wishlistRemovedAt'];
  const LOCAL_MERGED_FLAG = 'wishlistLocalMerged'; // local 的舊資料已轉成本機副本
  const SNAPSHOT_KEY = 'wishlistBeforeV3';         // 搬移前的原始內容，供出錯時救回

  // chrome.storage.sync 的限制
  const MAX_ITEM_BYTES = 8192;
  const HARD_LIMIT = { keys: 512, bytes: 102400 };
  // wb_ 可使用的空間；其餘保留給名單與設定（§ 2）
  const BOOK_LIMIT = { keys: 490, bytes: 60000 };
  // 本機的書補搬回 sync 的門檻，保留緩衝以免多台裝置同時補搬而超過上限
  const REFILL_LIMIT = { keys: 470, bytes: 57000 };
  const MARGIN_BYTES = 500;
  const CONFIRM_AFTER_MS = 10 * 60 * 1000;

  const isMap = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const isEmpty = (map) => !isMap(map) || Object.keys(map).length === 0;
  const same = (a, b) => canonical(a) === canonical(b);
  const bookKey = (id) => PREFIX + id;

  // Chrome 儲存後會重排 key，比較前先固定順序
  function canonical(value) {
    return JSON.stringify(value, (_, v) => (isMap(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
  }

  /** key 在 sync 中占用的大小 */
  function itemBytes(key, value) {
    const json = JSON.stringify(value).replace(/[<\u2028\u2029]/g, '\\u0000');
    return new TextEncoder().encode(key + json).length;
  }

  /** 書籍占用的大小；一律預留離開時間 r，並為大整數可能多出的 .0 保留 2 bytes */
  const bookBytes = (id, record) => itemBytes(bookKey(id), { ...record, r: 9999999999999 }) + 2;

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

  /** 合併同一本書的兩份內容，備註不同時兩份都保留（§ 7） */
  function mergeRecords(current, incoming) {
    if (!current || !incoming) return current || incoming || null;
    return normalize({
      n: mergeNotes(current.n, incoming.n),
      t: [...new Set([...(current.t || []), ...(incoming.t || [])])],
      // 任一份仍在清單中就不算離開
      r: current.r && incoming.r ? Math.max(current.r, incoming.r) : undefined
    });
  }

  /** 將舊格式的三個物件轉為 { bookId: record } */
  function fromLegacy({ wishlistRemarks, wishlistTags, wishlistRemovedAt }) {
    const remarks = isMap(wishlistRemarks) ? wishlistRemarks : {};
    const tags = isMap(wishlistTags) ? wishlistTags : {};
    const removedAt = isMap(wishlistRemovedAt) ? wishlistRemovedAt : {};
    const books = {};
    new Set([...Object.keys(remarks), ...Object.keys(tags)]).forEach(id => {
      const record = normalize({ n: remarks[id], t: tags[id], r: removedAt[id] });
      if (record) books[id] = record;
    });
    return books;
  }

  /** local 中尚未處理的舊資料（0.6.0 以前沒搬完的） */
  function pendingLocalLegacy(syncData, localData) {
    if (localData[LOCAL_MERGED_FLAG]) return {};
    const hasBooks = Object.keys(syncData).some(key => key.startsWith(PREFIX));
    const done = localData.localToSyncMigratedKeys || [];
    return Object.fromEntries(LEGACY_KEYS.filter(key => {
      if (isEmpty(localData[key])) return false;
      if (!localData.localToSyncMigrated) return !done.includes(key);
      // 0.5.x 搬移失敗仍會標記完成；sync 完全沒有該 key 才代表從未搬移成功
      return !hasBooks && syncData[key] === undefined;
    }).map(key => [key, localData[key]]));
  }

  const pickBooks = (data) => Object.fromEntries(Object.entries(data)
    .filter(([key]) => key.startsWith(PREFIX))
    .map(([key, value]) => [key.slice(PREFIX.length), value]));

  /**
   * 讀取所有來源並合併。
   * books：每本書的最終內容；remote：sync 的有效紀錄；tombs：值為 {} 的標記；copies：本機副本
   */
  async function load() {
    const [syncData, localData] = [await sync.get(null), await local.get(null)];
    const remote = {};
    const tombs = new Set();
    Object.entries(pickBooks(syncData)).forEach(([id, value]) => {
      const record = normalize(value);
      if (record) remote[id] = record;
      else tombs.add(id);
    });
    const copies = {};
    Object.entries(pickBooks(localData)).forEach(([id, value]) => {
      const record = normalize(value);
      if (record) copies[id] = { record, pendingSince: value.p };
    });

    const books = { ...remote };
    Object.entries(copies).forEach(([id, { record, pendingSince }]) => {
      if (pendingSince === undefined) books[id] = mergeRecords(remote[id], record);
      else if (!remote[id] && !tombs.has(id)) books[id] = record; // 寫入後被同步還原，需重新寫入
    });

    const syncLegacy = Object.fromEntries(LEGACY_KEYS.filter(key => key in syncData).map(key => [key, syncData[key]]));
    Object.entries(fromLegacy(syncLegacy)).forEach(([id, record]) => {
      books[id] = mergeRecords(books[id], record);
    });

    const localLegacy = pendingLocalLegacy(syncData, localData);
    const legacyIds = [];
    Object.entries(fromLegacy(localLegacy)).forEach(([id, record]) => {
      // 本機殘留較舊，同一欄位以其他來源為準
      books[id] = books[id] ? { ...record, ...books[id] } : record;
      if (!books[id].r || !record.r) delete books[id].r;
      legacyIds.push(id);
    });

    return { syncData, localData, remote, tombs, copies, books, syncLegacy, localLegacy, legacyIds };
  }

  const usageOf = (data) => ({
    keys: Object.keys(data).length,
    bytes: Object.entries(data).reduce((sum, [key, value]) => sum + itemBytes(key, value), 0)
  });

  const exceeds = (usage, limit) => usage.keys > limit.keys || usage.bytes > limit.bytes;

  // 需要空間時移出 sync 的順序：最早離開清單的優先，其次是這次新增的，最後才是原本就在 sync 的
  function evictionOrder(ids, books, isNew) {
    const rank = (id) => (books[id].r ? 0 : isNew(id) ? 1 : 2);
    return [...ids].sort((a, b) => rank(a) - rank(b)
      || (books[a].r || 0) - (books[b].r || 0)
      || (a < b ? -1 : 1));
  }

  /**
   * 決定哪些書放在 sync（§ 5）。其餘的書留在本機，不會因空間不足而刪除。
   *
   * @param {object} books       所有書的最終內容
   * @param {object} state       load() 的結果
   * @param {Set<string>} edited 這次有變更的 bookId
   * @param {number} otherBytes  sync 中其他 key 占用的大小
   * @returns {Set<string>}      放在 sync 的 bookId
   */
  function allocate(books, state, edited, otherBytes) {
    const limit = {
      keys: BOOK_LIMIT.keys,
      bytes: Math.min(BOOK_LIMIT.bytes, HARD_LIMIT.bytes - MARGIN_BYTES - otherBytes)
    };
    const fitsItem = (id) => bookBytes(id, books[id]) <= MAX_ITEM_BYTES;
    const isOverflow = (id) => !state.remote[id] && state.copies[id] && state.copies[id].pendingSince === undefined;

    const placed = new Set(Object.keys(books).filter(id => fitsItem(id) && !isOverflow(id)));
    const usage = { keys: placed.size, bytes: 0 };
    placed.forEach(id => { usage.bytes += bookBytes(id, books[id]); });

    const isNew = (id) => !state.remote[id] || edited.has(id);
    for (const id of evictionOrder(placed, books, isNew)) {
      if (!exceeds(usage, limit)) break;
      placed.delete(id);
      usage.keys -= 1;
      usage.bytes -= bookBytes(id, books[id]);
    }

    const refill = { keys: REFILL_LIMIT.keys, bytes: Math.min(REFILL_LIMIT.bytes, limit.bytes) };
    const waiting = Object.keys(books).filter(id => fitsItem(id) && isOverflow(id));
    // 仍在清單中的優先補搬，其次是較晚離開的
    evictionOrder(waiting, books, () => true).reverse().forEach(id => {
      const next = { keys: usage.keys + 1, bytes: usage.bytes + bookBytes(id, books[id]) };
      if (exceeds(next, refill)) return;
      placed.add(id);
      Object.assign(usage, next);
    });
    return placed;
  }

  const withoutBooks = (data) => Object.fromEntries(Object.entries(data).filter(([key]) => !key.startsWith(PREFIX)));
  const dropSync = async (ids) => { if (ids.length) await sync.remove(ids.map(bookKey)); };
  const dropLocal = async (ids) => { if (ids.length) await local.remove(ids.map(bookKey)); };

  /** 以 0.6.0 之前的三個物件呈現，供畫面與 updateBooks 的 callback 使用 */
  function toView({ syncData, books }) {
    const view = { ...withoutBooks(syncData), wishlistRemarks: {}, wishlistTags: {}, wishlistRemovedAt: {} };
    Object.entries(books).forEach(([id, { n, t, r }]) => {
      if (n) view.wishlistRemarks[id] = n;
      if (t) view.wishlistTags[id] = [...t];
      if (r) view.wishlistRemovedAt[id] = r;
    });
    return view;
  }

  function applyPatches(books, patches) {
    const next = { ...books };
    Object.entries(patches).forEach(([id, patch]) => {
      const record = patch === null ? null : normalize({ ...next[id], ...patch });
      if (record) next[id] = record;
      else delete next[id];
    });
    return next;
  }

  function snapshotUpdate({ syncLegacy, localLegacy, localData }, now) {
    const sources = [['sync', syncLegacy], ['local', localLegacy]]
      .filter(([, data]) => !isEmpty(data.wishlistRemarks) || !isEmpty(data.wishlistTags));
    if (sources.length === 0) return {};
    const data = Object.fromEntries(sources);
    const saved = localData[SNAPSHOT_KEY] || {};
    if ([saved.first, saved.last].some(entry => entry && same(entry.data, data))) return {};
    return { [SNAPSHOT_KEY]: { ...saved, [saved.first ? 'last' : 'first']: { at: now, data } } };
  }

  /** 比較目前與目標狀態，列出需要的寫入 */
  function plan(state, books, edited, other, now) {
    const { syncData, localData, remote, tombs, copies, syncLegacy, localLegacy, legacyIds } = state;
    const nextOther = { ...withoutBooks(syncData), ...other };
    const placed = allocate(books, state, edited, usageOf(nextOther).bytes);

    const steps = {
      localSet: snapshotUpdate(state, now), // 寫入 sync 前
      localRemove: [],
      syncSet: { ...other },
      surplus: [],                          // 要從 sync 清空的書
      finishSet: {},                        // 寫入 sync 後
      finishRemove: [],
      placed
    };

    new Set([...Object.keys(remote), ...Object.keys(copies), ...Object.keys(books)]).forEach(id => {
      const record = books[id];
      const copy = copies[id];
      const isOverflow = copy && copy.pendingSince === undefined;

      if (record && placed.has(id)) {
        if (!same(record, remote[id])) steps.syncSet[bookKey(id)] = record;
        if (isOverflow || legacyIds.includes(id)) {
          steps.finishSet[bookKey(id)] = { ...record, p: now };
        } else if (copy) {
          const confirmed = now - copy.pendingSince >= CONFIRM_AFTER_MS && remote[id];
          if (confirmed) steps.finishRemove.push(id);
          else if (!remote[id] || !same(record, copy.record)) steps.finishSet[bookKey(id)] = { ...record, p: now };
        }
        return;
      }
      if (record) {
        if (!isOverflow || !same(record, copy.record)) steps.localSet[bookKey(id)] = record;
      } else if (isOverflow) {
        steps.localRemove.push(id); // 必須早於寫入 {}，否則中斷後會復活（§ 4）
      } else if (copy) {
        steps.finishRemove.push(id);
      }
      if (remote[id]) steps.surplus.push(id);
    });
    steps.surplus.forEach(id => { steps.syncSet[bookKey(id)] = {}; });

    // 舊 key 必須保留為 {}：0.6.0 會把「沒有該 key」視為從未搬移，寫回過期資料（§ 6）
    const usesBooks = placed.size > 0 || tombs.size > 0 || steps.surplus.length > 0;
    LEGACY_KEYS.forEach(key => {
      if (key in syncLegacy ? !isEmpty(syncLegacy[key]) : usesBooks) steps.syncSet[key] = {};
    });

    if (!isEmpty(localLegacy)) steps.finishSet[LOCAL_MERGED_FLAG] = true;
    // 沒有要寫入 sync 時不清理標記，避免只因載入頁面就寫入；超過上限時例外，必須騰出空間
    const cleansTombs = !isEmpty(steps.syncSet) || exceeds(usageOf(syncData), HARD_LIMIT);
    steps.staleTombs = cleansTombs ? [...tombs].filter(id => !(bookKey(id) in steps.syncSet)) : [];

    const after = { ...syncData, ...steps.syncSet };
    steps.staleTombs.forEach(id => delete after[bookKey(id)]);
    const usage = usageOf(after);
    steps.needsRemovalFirst = exceeds({ keys: usage.keys, bytes: usage.bytes + MARGIN_BYTES }, HARD_LIMIT);
    steps.touchedLocal = [...Object.keys(steps.localSet), ...steps.localRemove.map(bookKey)]
      .map(key => [key, localData[key]]);
    return steps;
  }

  async function execute(steps, now) {
    const setLocal = async (items) => { if (!isEmpty(items)) await local.set(items); };
    let reversible = true;

    await setLocal(steps.localSet);
    await dropLocal(steps.localRemove);
    try {
      await dropLocal(steps.finishRemove.filter(id => steps.staleTombs.includes(id)));
      await dropSync(steps.staleTombs);

      const items = { ...steps.syncSet };
      if (steps.needsRemovalFirst) {
        // 新舊合計超過上限（大量替換，或其他裝置同步進來的資料過多），無法在同一次 set 完成：
        // 先在本機留一份，再移除要清空的書（§ 5、§ 8）
        const incoming = Object.entries(items).filter(([key, value]) => key.startsWith(PREFIX) && !isEmpty(value));
        await setLocal(Object.fromEntries(incoming.map(([key, value]) => [key, { ...value, p: now }])));
        reversible = false;
        await dropSync(steps.surplus);
        steps.surplus.forEach(id => delete items[bookKey(id)]);
      }
      if (!isEmpty(items)) await sync.set(items);
    } catch (error) {
      if (reversible) await restoreLocal(steps.touchedLocal);
      throw error;
    }

    await setLocal(steps.finishSet);
    await dropLocal(steps.finishRemove);
  }

  async function restoreLocal(entries) {
    const previous = entries.filter(([, value]) => value !== undefined);
    const added = entries.filter(([, value]) => value === undefined).map(([key]) => key);
    if (previous.length) await local.set(Object.fromEntries(previous));
    if (added.length) await local.remove(added);
  }

  /**
   * 所有待購清單資料的唯一寫入途徑。
   *
   * @param {function(object): object|null} [buildChanges] 參數為寫入前一刻的最新內容，回傳
   *   books：{ bookId: { n?, t?, r? } | null }，未列出的欄位不變，null 代表刪除；
   *   other：需要一起寫入的其他 key。
   *   省略時只做整理：搬移舊資料、補搬本機的書、清除已確認的副本。
   * @returns {Promise<{ localOnly: string[] }>} 這次變更中，因空間不足只存在本機的 bookId
   */
  function updateBooks(buildChanges = () => null) {
    return window.TEH.withSyncLock(async () => {
      const state = await load();
      const { books: patches = {}, other = {} } = buildChanges(toView(state)) || {};
      const books = applyPatches(state.books, patches);
      const now = Date.now();
      const steps = plan(state, books, new Set(Object.keys(patches)), other, now);
      await execute(steps, now);
      return { localOnly: Object.keys(patches).filter(id => books[id] && !steps.placed.has(id)) };
    });
  }

  /** 讀取合併後的內容；localOnly 為只存在這台裝置的本數 */
  async function readBooks() {
    const state = await load();
    const localOnly = Object.keys(state.books)
      .filter(id => !state.remote[id] && state.copies[id] && state.copies[id].pendingSince === undefined).length;
    return { data: toView(state), localOnly };
  }

  /**
   * 名單或設定因總量不足而寫入失敗時，先呼叫此函式再重試；回傳是否有騰出空間。
   * 其他裝置同步進來的資料不受配額限制，可能使總量超過上限，此時任何 set 都會失敗。
   */
  async function recoverQuota() {
    if (!exceeds(usageOf(await sync.get(null)), HARD_LIMIT)) return false;
    await updateBooks();
    return true;
  }

  Object.assign(window.TEH, { updateBooks, readBooks, recoverQuota });
})();
