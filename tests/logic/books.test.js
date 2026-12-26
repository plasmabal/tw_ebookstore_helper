const { createDevice, createLocks, openPage, readAll } = require('./booksHarness');

const EMPTY_LEGACY = { wishlistRemarks: {}, wishlistTags: {}, wishlistRemovedAt: {} };
const NOW = 1782712345678; // 非整數的時間戳，在 Chrome 中占用最長（18 bytes）

let now;
beforeEach(() => { now = NOW; jest.spyOn(Date, 'now').mockImplementation(() => now); });
afterEach(() => { jest.restoreAllMocks(); });

const remarksOf = async (chrome) => (await openPage(chrome).readBooks()).data.wishlistRemarks;
const setNote = (id, n) => () => ({ books: { [id]: { n } } });
const range = (count, build) => Object.fromEntries(Array.from({ length: count }, (_, i) => build(i)));
const id15 = (i) => String(210000000000000 + i);
const booksIn = (area) => Object.keys(area).filter(k => k.startsWith('wb_'));
const failOn = (failing, message = 'MAX_WRITE_OPERATIONS_PER_MINUTE quota') => ({
  beforeWrite: (_, method) => { if (method === failing) throw new Error(message); }
});
// 把一台裝置的 sync 完整同步到另一台
const syncTo = async (from, to) => {
  const [source, target] = [await from.storage.sync.get(null), await to.storage.sync.get(null)];
  to.storage.sync.applyRemote(source, Object.keys(target).filter(k => !(k in source)));
};

describe('updateBooks：欄位更新', () => {
  test('新增、只改標籤、清除欄位、刪除', async () => {
    const chrome = createDevice();
    const { updateBooks } = openPage(chrome);
    await updateBooks(() => ({ books: { 1: { n: '備註', t: ['a'], r: 5 }, 2: { t: ['b'] } } }));
    await updateBooks(() => ({ books: { 1: { t: ['新'] } } }));
    expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, wb_1: { n: '備註', t: ['新'], r: 5 }, wb_2: { t: ['b'] } });

    await updateBooks(() => ({ books: { 1: { r: null, t: [] }, 2: { t: [] } } }));
    expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, wb_1: { n: '備註' } });
  });

  test('刪除時移除 key；只有離開時間的書不建立紀錄；刪除不存在的書不寫入', async () => {
    const chrome = createDevice({ sync: { ...EMPTY_LEGACY, wb_1: { n: 'a' }, wb_2: { n: 'b' } } });
    await openPage(chrome).updateBooks(() => ({ books: { 1: null, 9: { r: 5 } } }));
    expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, wb_2: { n: 'b' } });
    const beforeWrite = jest.fn();
    await openPage(chrome, { beforeWrite }).updateBooks(() => ({ books: { 1: null } }));
    expect(beforeWrite).not.toHaveBeenCalled();
  });

  test('與 Object.prototype 同名的 bookId 可正常存取', async () => {
    const chrome = createDevice();
    const ids = ['__proto__', 'constructor', 'toString'];
    await openPage(chrome).updateBooks(() => ({ books: Object.fromEntries(ids.map(id => [id, { n: id }])) }));
    await openPage(chrome).updateBooks(() => ({ books: Object.fromEntries(ids.map(id => [id, { t: ['t'] }])) }));
    const { data } = await openPage(chrome).readBooks();
    expect(Object.entries(data.wishlistRemarks).sort()).toEqual(ids.map(id => [id, id]).sort());
    await openPage(chrome).updateBooks(() => ({ books: Object.fromEntries(ids.map(id => [id, null])) }));
    expect(booksIn((await readAll(chrome)).sync)).toEqual([]);
  });

  test('undefined 視為未列出；型別錯誤或 other 帶入書籍資料時拋錯，不更動資料', async () => {
    const chrome = createDevice({ sync: { ...EMPTY_LEGACY, wb_1: { n: '備註', t: ['a'], r: 5 } } });
    const before = await readAll(chrome);
    await openPage(chrome).updateBooks(() => ({ books: { 1: { n: undefined, t: undefined, r: undefined } }, other: { wishlistTagTemplates: undefined } }));
    expect(await readAll(chrome)).toEqual(before);
    for (const change of [
      { books: { 1: { n: 123 } } }, { books: { 1: { t: 'a' } } }, { books: { 1: { r: '5' } } }, { books: { 1: undefined } }, { books: { 1: '備註' } },
      { other: { wishlistRemarks: { 1: 'x' } } }, { other: { wb_1: { n: 'x' } } }
    ]) {
      await expect(openPage(chrome).updateBooks(() => change)).rejects.toThrow(TypeError);
      expect(await readAll(chrome)).toEqual(before);
    }
  });

  test('other 與書籍在同一次 set 寫入，callback 可讀到其他 key', async () => {
    const chrome = createDevice({ sync: { wishlistTagTemplates: ['舊'] } });
    const writes = [];
    const { updateBooks } = openPage(chrome, { beforeWrite: (_, method, arg) => writes.push([method, Object.keys(arg).sort()]) });
    await updateBooks((state) => ({ books: { 1: { n: 'a' } }, other: { wishlistTagTemplates: [...state.wishlistTagTemplates, '新'] } }));
    expect(writes).toEqual([['sync.set', ['wb_1', 'wishlistRemarks', 'wishlistRemovedAt', 'wishlistTagTemplates', 'wishlistTags']]]);
    expect((await readAll(chrome)).sync.wishlistTagTemplates).toEqual(['舊', '新']);
  });

  test('刪除時先寫入其他變更再移除，中斷後不會只刪了書而遺失其標籤', async () => {
    const chrome = createDevice({ sync: { ...EMPTY_LEGACY, wb_1: { t: ['a'] } } });
    const writes = [];
    await openPage(chrome, { beforeWrite: (_, method) => { writes.push(method); } })
      .updateBooks(() => ({ books: { 1: null }, other: { wishlistTagTemplates: ['a'] } }));
    expect(writes).toEqual(['sync.set', 'sync.remove']);
  });

  test('沒有變更時不寫入；全新帳號不寫入 {}', async () => {
    const chrome = createDevice();
    const beforeWrite = jest.fn();
    await openPage(chrome, { beforeWrite }).updateBooks();
    await openPage(chrome).updateBooks(setNote('1', 'a'));
    await openPage(chrome, { beforeWrite }).updateBooks((state) => ({ books: { 1: { n: 'a' } }, other: { wishlistTagTemplates: state.wishlistTagTemplates } }));
    await chrome.storage.sync.set({ wishlistTagTemplates: ['t'] });
    await openPage(chrome, { beforeWrite }).updateBooks(() => ({ other: { wishlistTagTemplates: ['t'] } }));
    expect(beforeWrite).not.toHaveBeenCalled();
  });

  test('同網域兩頁同時修改同一本書的不同欄位，都會保留', async () => {
    const chrome = createDevice();
    const locks = createLocks();
    const [a, b] = [openPage(chrome, { locks }), openPage(chrome, { locks })];
    await Promise.all([a.updateBooks(setNote('1', '備註')), b.updateBooks(() => ({ books: { 1: { t: ['標籤'] }, 2: { n: 'b' } } }))]);
    expect((await readAll(chrome)).sync).toMatchObject({ wb_1: { n: '備註', t: ['標籤'] }, wb_2: { n: 'b' } });
  });

  // 設定頁與書店頁的 Web Locks 不共用
  test.each([
    ['編輯', { sync: { ...EMPTY_LEGACY, wb_1: { n: 'a' }, wb_2: { n: 'b' } } }, setNote('1', '改'), { 1: '改' }],
    ['刪除', { sync: { ...EMPTY_LEGACY, wb_1: { n: 'a' }, wb_2: { n: 'b' } } }, () => ({ books: { 1: null }, other: { wishlistTagTemplates: ['t'] } }), {}],
    ['搬移', { sync: { wishlistRemarks: { 1: 'a' }, wb_2: { n: 'b' } }, local: { wishlistRemarks: { 3: 'c' } } }, undefined, { 1: 'a', 3: 'c' }]
  ])('%s的任一寫入前後，不同網域的頁面修改或刪除其他書，都不受影響', async (_name, seed, change, expected) => {
    for (const [edit, result] of [[setNote('2', '別頁'), { 2: '別頁' }], [() => ({ books: { 2: null } }), {}]]) {
      let steps = 0;
      await openPage(createDevice(seed), { beforeWrite: (order) => { steps = order; } }).updateBooks(change);
      expect(steps).toBeGreaterThan(0);
      for (const hook of ['beforeWrite', 'afterWrite']) {
        for (let step = 1; step <= steps; step++) {
          const chrome = createDevice(seed);
          const other = openPage(chrome);
          await openPage(chrome, { [hook]: (order) => (order === step ? other.updateBooks(edit) : undefined) }).updateBooks(change);
          expect({ hook, step, notes: await remarksOf(chrome) }).toEqual({ hook, step, notes: { ...expected, ...result } });
        }
      }
    }
  });

  test.each(['sync.set', 'local.set'])('%s 失敗時 reject，備註內容不變', async (method) => {
    const chrome = createDevice({ sync: { ...EMPTY_LEGACY, wb_1: { n: 'a' } }, local: { wishlistLocalMerged: true, wishlistUnsynced: { 2: { n: '本機' } } } });
    const full = range(490, i => [`wb_${id15(i)}`, { n: 'x' }]);
    chrome.storage.sync.applyRemote(full, ['wb_1']);
    const before = await remarksOf(chrome);
    await expect(openPage(chrome, failOn(method)).updateBooks(() => ({ books: { [id15(0)]: { n: '' , t: ['t'] }, 2: null }, other: { wishlistTagTemplates: ['a'] } }))).rejects.toThrow('quota');
    expect(await remarksOf(chrome)).toEqual(before);
  });
});

describe('sync.remove 失敗', () => {
  test('已寫入的內容不會被 local 的舊內容併回，未刪除的書維持原狀', async () => {
    const chrome = createDevice({
      sync: { ...EMPTY_LEGACY, ...range(490, i => [`wb_${id15(i)}`, { n: 'x' }]) },
      local: { wishlistLocalMerged: true, wishlistUnsynced: { 1: { n: '舊備註' }, 2: { n: '待刪' }, 3: { n: '無關' } } }
    });
    const change = () => ({ books: { [id15(0)]: null, 1: { n: '', t: ['新標籤'] }, 2: null } });
    await expect(openPage(chrome, failOn('sync.remove')).updateBooks(change)).rejects.toThrow('quota');
    const { data } = await openPage(chrome).readBooks();
    expect(data.wishlistTags).toEqual({ 1: ['新標籤'] });
    expect(data.wishlistRemarks).toEqual({ ...range(490, i => [id15(i), 'x']), 2: '待刪', 3: '無關' });
  });

  test('只有刪除時，內容完全不變', async () => {
    const chrome = createDevice({ sync: { ...EMPTY_LEGACY, wb_1: { n: 'a' } }, local: { wishlistLocalMerged: true, wishlistUnsynced: { 2: { n: 'x'.repeat(8180) } } } });
    const before = await readAll(chrome);
    await expect(openPage(chrome, failOn('sync.remove')).updateBooks(() => ({ books: { 1: null, 2: null } }))).rejects.toThrow('quota');
    expect(await readAll(chrome)).toEqual(before);
  });
});

describe('搬移', () => {
  test('一般資料：同一次 set 寫入新格式並清空舊 key，重複執行不再寫入', async () => {
    const legacy = { wishlistRemarks: { 1: 'a', 2: 'b' }, wishlistTags: { 2: ['t'], 3: ['u'] }, wishlistRemovedAt: { 2: 7, 9: 8 } };
    const chrome = createDevice({ sync: { ...legacy, schemaVersion: '0.2.0' } });
    const writes = [];
    const beforeWrite = (_, method) => writes.push(method);
    await openPage(chrome, { beforeWrite }).updateBooks();
    const after = await readAll(chrome);
    expect(after.sync).toEqual({ ...EMPTY_LEGACY, schemaVersion: '0.2.0', wb_1: { n: 'a' }, wb_2: { n: 'b', t: ['t'], r: 7 }, wb_3: { t: ['u'] } });
    expect(after.local.wishlistBeforeV3.first.data.sync).toEqual(legacy);
    expect(writes).toEqual(['local.set', 'sync.set', 'local.set']); // 副本、搬移、待顯示的提示
    await openPage(chrome, { beforeWrite }).updateBooks();
    expect(writes).toHaveLength(3);
  });

  test('搬移前即可讀到完整內容', async () => {
    const chrome = createDevice({ sync: { wishlistRemarks: { 1: 'a' } }, local: { wishlistTags: { 1: ['本機'] } } });
    expect((await openPage(chrome).readBooks()).data).toMatchObject({ wishlistRemarks: { 1: 'a' }, wishlistTags: { 1: ['本機'] } });
  });

  test('舊版裝置之後寫入的內容依規則併入，不遺失任何一份', async () => {
    const chrome = createDevice({ sync: { ...EMPTY_LEGACY, wb_1: { n: '甲', t: ['a'], r: 5 }, wb_2: { n: '乙 補充' }, wb_3: { n: '丙' }, wb_4: { t: ['x'] } } });
    chrome.storage.sync.applyRemote({
      wishlistRemarks: { 1: '舊', 2: '乙', 3: '丙 補充', 5: '新增' }, wishlistTags: { 1: ['b', 'a'] }, wishlistRemovedAt: { 8: 1 }
    });
    await openPage(chrome).updateBooks();
    expect((await readAll(chrome)).sync).toEqual({
      ...EMPTY_LEGACY, wb_1: { n: '甲\n\n舊', t: ['a', 'b'] }, wb_2: { n: '乙 補充' }, wb_3: { n: '丙 補充' }, wb_4: { t: ['x'] }, wb_5: { n: '新增' }
    });
  });

  test('舊版裝置的內容在搬移途中抵達，也會併入', async () => {
    const chrome = createDevice({ sync: { wishlistRemarks: { 1: 'a' } } });
    await openPage(chrome, { beforeWrite: (order) => {
      if (order === 1) chrome.storage.sync.applyRemote({ wishlistRemarks: { 1: 'a', 2: '途中抵達' } });
    } }).updateBooks();
    expect(await remarksOf(chrome)).toEqual({ 1: 'a', 2: '途中抵達' });
  });

  test('舊資料尚未併入時刪除該書，不會復活', async () => {
    const chrome = createDevice({ sync: { wishlistRemarks: { 1: 'a', 2: 'b' } }, local: { wishlistTags: { 1: ['t'] } } });
    await openPage(chrome).updateBooks(() => ({ books: { 1: null } }));
    await openPage(chrome).updateBooks();
    expect(await remarksOf(chrome)).toEqual({ 2: 'b' });
  });

  test('local 殘留：未完成搬移的併入 sync；已完成的不讀取；從未搬移成功的救回', async () => {
    const stale = { wishlistRemarks: { 1: '本機', 2: '只在本機' } };
    const unfinished = createDevice({ sync: { wishlistRemarks: { 1: '同步' } }, local: stale });
    await openPage(unfinished).updateBooks();
    expect(await remarksOf(unfinished)).toEqual({ 1: '同步', 2: '只在本機' });

    const partly = createDevice({ sync: { wishlistRemarks: { 1: '同步' } }, local: { ...stale, localToSyncMigratedKeys: ['wishlistRemarks'] } });
    await openPage(partly).updateBooks();
    expect(await remarksOf(partly)).toEqual({ 1: '同步' });

    const done = { ...stale, localToSyncMigrated: true };
    for (const sync of [{ ...EMPTY_LEGACY }, { wb_3: { n: 'c' } }]) {
      const chrome = createDevice({ sync, local: done });
      await openPage(chrome).updateBooks();
      expect(await remarksOf(chrome)).toEqual(sync.wb_3 ? { 3: 'c' } : {});
    }
    const lost = createDevice({ sync: { schemaVersion: '0.2.0' }, local: done });
    await openPage(lost).updateBooks();
    expect(await remarksOf(lost)).toEqual(stale.wishlistRemarks);
  });

  test('救回從未搬移成功的 local 時，任一寫入前後中斷，放不下的書都不會消失', async () => {
    const seed = { sync: { schemaVersion: '0.2.0' }, local: { localToSyncMigrated: true, wishlistRemarks: range(492, i => [id15(i), 'a']) } };
    let steps = 0;
    await openPage(createDevice(seed), { beforeWrite: (order) => { steps = order; } }).updateBooks();
    expect(steps).toBeGreaterThan(1);
    for (const hook of ['beforeWrite', 'afterWrite']) {
      for (let step = 1; step <= steps; step++) {
        const chrome = createDevice(seed);
        await new Promise(reached => {
          openPage(chrome, { [hook]: (order) => (order === step ? (reached(), new Promise(() => {})) : undefined) }).updateBooks();
        });
        await openPage(chrome).updateBooks();
        const { data, unsynced } = await openPage(chrome).readBooks();
        expect({ hook, step, unsynced, count: Object.keys(data.wishlistRemarks).length }).toEqual({ hook, step, unsynced: 2, count: 492 });
      }
    }
  });

  test('local 的殘留沒有離開時間時，視為仍在清單中', async () => {
    const chrome = createDevice({
      sync: { ...EMPTY_LEGACY, wb_1: { n: 'a', r: 5 }, wb_2: { n: 'b', r: 5 } },
      local: { wishlistRemarks: { 1: '舊', 2: '舊' }, wishlistRemovedAt: { 2: 3 } }
    });
    await openPage(chrome).updateBooks();
    expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, wb_1: { n: 'a' }, wb_2: { n: 'b', r: 5 } });
  });

  test('搬移前的副本保留第一份與最近一份', async () => {
    const chrome = createDevice({ sync: { wishlistRemarks: { 1: '一' } } });
    for (const text of ['二', '三']) {
      await openPage(chrome).updateBooks();
      chrome.storage.sync.applyRemote({ wishlistRemarks: { 1: text } });
    }
    await openPage(chrome).updateBooks();
    const { first, last } = (await readAll(chrome)).local.wishlistBeforeV3;
    expect([first, last].map(entry => entry.data.sync.wishlistRemarks)).toEqual([{ 1: '一' }, { 1: '三' }]);
  });

  test('sync 或 local 的內容型別不符時不會出錯，也不反覆寫入', async () => {
    const chrome = createDevice({
      sync: { wishlistRemarks: { 1: 5, 2: 'ok', 3: null }, wishlistTags: [], wishlistRemovedAt: 'x', wb_4: 'x', wb_5: null, wb_6: { n: 5, t: [1, '', 'a'], r: 'z' } },
      local: { wishlistTags: 'x', wishlistRemarks: { 7: 'local' }, localToSyncMigratedKeys: 5 }
    });
    await openPage(chrome).updateBooks();
    expect((await openPage(chrome).readBooks()).data).toMatchObject({ wishlistRemarks: { 2: 'ok', 7: 'local' }, wishlistTags: { 6: ['a'] }, wishlistRemovedAt: {} });
    const beforeWrite = jest.fn();
    await openPage(chrome, { beforeWrite }).updateBooks();
    expect(beforeWrite).not.toHaveBeenCalled();
  });

  test('反覆併入同一份舊資料，備註不會變長', async () => {
    const chrome = createDevice({ sync: { ...EMPTY_LEGACY, wb_1: { n: '新' } } });
    for (let i = 0; i < 5; i++) {
      chrome.storage.sync.applyRemote({ wishlistRemarks: { 1: '舊' } });
      await openPage(chrome).updateBooks();
    }
    expect(await remarksOf(chrome)).toEqual({ 1: '新\n\n舊' });
  });

  test('搬移後被同步還原成搬移前的內容，會重新搬移', async () => {
    const chrome = createDevice({ sync: { wishlistRemarks: { 1: 'a' }, wishlistTags: { 1: ['t'] } } });
    const original = (await readAll(chrome)).sync;
    await openPage(chrome).updateBooks();
    chrome.storage.sync.applyRemote(original, ['wb_1', 'wishlistRemovedAt']);
    await openPage(chrome).updateBooks();
    expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, wb_1: { n: 'a', t: ['t'] } });
  });

  test('其他裝置刪除的書，不會被先前搬移它的裝置救回', async () => {
    const [a, b] = [createDevice(), createDevice({ local: { wishlistRemarks: { 1: '甲', 2: '乙' } } })];
    await openPage(b).updateBooks();
    await syncTo(b, a);
    await openPage(a).updateBooks(() => ({ books: { 1: null } }));
    await openPage(a).updateBooks(setNote('2', '乙改'));
    await syncTo(a, b);
    await openPage(b).updateBooks();
    expect(await remarksOf(b)).toEqual({ 2: '乙改' });
  });

  describe('放不下時留在原處', () => {
    const tags = ['標籤標籤一', '標籤標籤二', '標籤標籤三', '標籤標籤四', '標籤標籤五'];
    const big = 'x'.repeat(8100);

    test('單本過長：其他書照常搬移，縮短後即可搬移，不併回舊內容', async () => {
      const chrome = createDevice({ sync: { wishlistRemarks: { 1: big }, wishlistTags: { 1: tags, 2: ['b'] } } });
      await openPage(chrome).updateBooks();
      expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, wishlistRemarks: { 1: big }, wishlistTags: { 1: tags }, wb_2: { t: ['b'] } });
      expect(await openPage(chrome).readBooks()).toMatchObject({ unsynced: 1, data: { wishlistRemarks: { 1: big }, wishlistTags: { 1: tags, 2: ['b'] } } });

      await expect(openPage(chrome).updateBooks(setNote('1', `${big}y`))).rejects.toMatchObject({ reason: 'item' });
      await openPage(chrome).updateBooks(setNote('1', '短'));
      expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, wb_1: { n: '短', t: tags }, wb_2: { t: ['b'] } });
      expect(await openPage(chrome).readBooks()).toMatchObject({ unsynced: 0 });
    });

    test('local 有 600 本：仍在清單中的優先，騰出空間後繼續搬移', async () => {
      const chrome = createDevice({ local: { wishlistRemarks: range(600, i => [id15(i), '1']), wishlistRemovedAt: range(150, i => [id15(599 - i), 1000 + i]) } });
      await openPage(chrome).updateBooks();
      let data = await readAll(chrome);
      expect(booksIn(data.sync)).toHaveLength(490);
      expect(Object.values(data.local.wishlistUnsynced).map(v => v.r).sort()).toEqual(Array.from({ length: 110 }, (_, i) => 1000 + i)); // 最早離開的 110 本
      expect(await openPage(chrome).readBooks()).toMatchObject({ unsynced: 110 });
      expect(Object.keys(await remarksOf(chrome))).toHaveLength(600);

      const beforeWrite = jest.fn();
      await openPage(chrome, { beforeWrite }).updateBooks();
      expect(beforeWrite).not.toHaveBeenCalled();

      await openPage(chrome).updateBooks(() => ({ books: range(200, i => [id15(i), null]) }));
      await openPage(chrome).updateBooks();
      data = await readAll(chrome);
      expect(data.local.wishlistUnsynced).toEqual({});
      expect(booksIn(data.sync)).toHaveLength(400);
    });

    test('放不下的長備註不會擋住其他放得下的書', async () => {
      // z 搬移後會釋出舊 key 的空間，剩餘空間不足 1,000 bytes 時仍放得下
      const chrome = createDevice({
        sync: { wishlistRemarks: { z: 'z'.repeat(1000) }, ...range(33, i => [`wb_${id15(i)}`, { n: 'x'.repeat(3000) }]) },
        local: { wishlistLocalMerged: true, wishlistUnsynced: { a: { n: 'x'.repeat(6000) }, b: { n: '中' } } }
      });
      await openPage(chrome).updateBooks();
      const { sync, local } = await readAll(chrome);
      expect(sync).toMatchObject({ ...EMPTY_LEGACY, wb_z: { n: 'z'.repeat(1000) }, wb_b: { n: '中' } });
      expect(Object.keys(local.wishlistUnsynced)).toEqual(['a']);
    });

    test('標記離開時略過放不下的書，不影響同一批的其他變更；取消標記則直接套用', async () => {
      const chrome = createDevice({
        sync: { ...EMPTY_LEGACY, wishlistRemarks: { 1: '舊 key' }, wishlistRemovedAt: { 1: 5 }, ...range(490, i => [`wb_${id15(i)}`, { n: 'a' }]) },
        local: { wishlistLocalMerged: true, wishlistUnsynced: { 2: { n: '本機', r: 5 }, 3: { n: '本機' } } }
      });
      await openPage(chrome).updateBooks(() => ({ books: { 1: { r: NOW }, 2: { r: NOW }, 3: { r: NOW }, [id15(0)]: { r: NOW } } }));
      expect((await openPage(chrome).readBooks()).data.wishlistRemovedAt).toEqual({ 1: 5, 2: 5, [id15(0)]: NOW });
      await openPage(chrome).updateBooks(() => ({ books: { 1: { r: null }, 2: { r: null }, 3: { r: null } } }));
      const { data, unsynced } = await openPage(chrome).readBooks();
      expect(data.wishlistRemovedAt).toEqual({ [id15(0)]: NOW });
      expect(data.wishlistRemarks).toMatchObject({ 1: '舊 key', 2: '本機', 3: '本機' });
      expect(unsynced).toBe(3);
    });

    test('刪除與編輯留在 local 的書', async () => {
      const chrome = createDevice({
        sync: { ...EMPTY_LEGACY, ...range(490, i => [`wb_${id15(i)}`, { n: 'a' }]) },
        local: { wishlistRemarks: { 1: '一', 2: '二' }, wishlistTags: { 2: ['t'] } }
      });
      await openPage(chrome).updateBooks(() => ({ books: { 1: null } }));
      await expect(openPage(chrome).updateBooks(setNote('2', '加長的備註'))).rejects.toMatchObject({ reason: 'total' });
      expect((await readAll(chrome)).local.wishlistUnsynced).toEqual({ 2: { n: '二', t: ['t'] } });
      await openPage(chrome).updateBooks(() => ({ books: { [id15(0)]: null, 2: { n: '加長的備註', t: [] } } }));
      const { sync, local } = await readAll(chrome);
      expect(sync.wb_2).toEqual({ n: '加長的備註' });
      expect(local.wishlistUnsynced).toEqual({});
    });
  });
});

describe('容量', () => {
  const note = (i, size = 3000) => `${i}:`.padEnd(size, 'x');
  const fill = (count, build) => createDevice({ sync: { ...EMPTY_LEGACY, ...range(count, i => [`wb_${id15(i)}`, build(i)]) } });

  test('490 本、每本 40 個中文字可存下，四份名單共用其餘空間', async () => {
    const chrome = createDevice({ sync: { publisherBlacklist: 'y'.repeat(8000), authorBlacklist: 'y'.repeat(2000) } });
    await openPage(chrome).updateBooks(() => ({ books: range(490, i => [id15(i), { n: '字'.repeat(40) }]) }));
    await openPage(chrome).updateBooks(() => ({ books: range(490, i => [id15(i), { r: NOW }]) }));
    const { data } = await openPage(chrome).readBooks();
    expect(Object.keys(data.wishlistRemarks)).toHaveLength(490);
    expect(Object.keys(data.wishlistRemovedAt)).toHaveLength(490);
  });

  test.each([
    ['本數', 490, { n: '短' }],
    ['總量', 33, { n: note(0) }]
  ])('%s已滿時拒絕新增，資料不變；縮短、標記離開與刪除不受影響', async (_name, count, record) => {
    const chrome = fill(count, () => record);
    const before = await readAll(chrome);
    const error = await openPage(chrome).updateBooks(setNote('1', note(1))).catch(e => e);
    expect(error.reason).toBe('total');
    expect(openPage(chrome).isQuotaError(error)).toBe(true);
    expect(await readAll(chrome)).toEqual(before);

    await openPage(chrome).updateBooks(() => ({ books: range(count, i => [id15(i), { r: NOW }]) }));
    await openPage(chrome).updateBooks(setNote(id15(0), ''));
    await openPage(chrome).updateBooks(() => ({ books: { [id15(1)]: null } }));
    await openPage(chrome).updateBooks(setNote('1', '新'));
    expect(Object.keys(await remarksOf(chrome))).toHaveLength(count - 1);
  });

  test('名單用掉預留空間後，仍可縮短備註', async () => {
    const chrome = fill(400, () => ({ n: 'x'.repeat(180) }));
    const list = 'y'.repeat(8000);
    await chrome.storage.sync.set({ publisherBlacklist: list, authorBlacklist: 'y'.repeat(7000) });
    await expect(openPage(chrome).updateBooks(setNote('1', 'b'))).rejects.toMatchObject({ reason: 'total' });
    await openPage(chrome).updateBooks(setNote(id15(0), '短'));
    expect((await remarksOf(chrome))[id15(0)]).toBe('短');
  });

  test('已存在的過長備註可以縮短，不可加長', async () => {
    const chrome = createDevice({ sync: { ...EMPTY_LEGACY, wb_1: { n: 'x'.repeat(8180) } } });
    await expect(openPage(chrome).updateBooks(setNote('1', 'x'.repeat(8181)))).rejects.toMatchObject({ reason: 'item' });
    await openPage(chrome).updateBooks(setNote('1', 'x'.repeat(8179)));
    expect((await remarksOf(chrome))['1']).toHaveLength(8179);
  });

  test('單本 8KB 的邊界：存得下的一定能再加上離開時間', async () => {
    const chrome = createDevice();
    let largest = 0;
    for (let size = 8130; size <= 8190; size++) {
      const saved = await openPage(chrome).updateBooks(setNote('1', '<'.repeat(20) + 'x'.repeat(size - 120))).then(() => true, e => e.reason);
      if (saved !== true) { expect(saved).toBe('item'); continue; }
      largest = size;
      await openPage(chrome).updateBooks(() => ({ books: { 1: { r: NOW } } }));
      await openPage(chrome).updateBooks(() => ({ books: { 1: null } }));
    }
    expect(largest).toBe(8192 - 'wb_1{"n":"","r":1.782712345678e+12}'.length);
  });

  test('總量的邊界：以 Chrome 的實際占用計算，寫入不會被 Chrome 拒絕', async () => {
    const chrome = fill(300, () => ({ n: '\u2028'.repeat(20) + 'x'.repeat(120), r: NOW }));
    for (const size of [6000, 3000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1]) {
      for (let i = 0; i < 10; i++) {
        const error = await openPage(chrome).updateBooks(setNote(`${size}${i}`, 'x'.repeat(size))).catch(e => e);
        if (error) { expect(error.reason).toBe('total'); break; }
      }
    }
  });

  test('同步進來的資料超過上限時仍可刪除，刪到上限內即可新增', async () => {
    const chrome = createDevice({ sync: { ...EMPTY_LEGACY, wishlistTagTemplates: [] } });
    chrome.storage.sync.applyRemote(range(520, i => [`wb_${id15(i)}`, { n: 'a' }]));
    await expect(openPage(chrome).updateBooks(setNote('1', 'b'))).rejects.toMatchObject({ reason: 'total' });
    await openPage(chrome).updateBooks(() => ({ books: range(40, i => [id15(i), null]), other: { wishlistTagTemplates: ['t'] } }));
    await openPage(chrome).updateBooks(setNote('1', 'b'));
    expect(Object.keys(await remarksOf(chrome))).toHaveLength(481);
  });

  describe('同步進來的資料超過 Chrome 的上限', () => {
    const over = (extra = {}) => {
      const chrome = createDevice({ sync: { ...EMPTY_LEGACY, wishlistTagTemplates: ['很長的標籤一', '很長的標籤二'] } });
      chrome.storage.sync.applyRemote({ ...range(520, i => [`wb_${id15(i)}`, { n: `備註${i}`, t: ['t'] }]), ...extra });
      return chrome;
    };

    test.each([
      ['孤立的離開時間', { wishlistRemovedAt: { 9: 5 } }, []],
      ['空的標籤', { wishlistTags: { 9: [] } }, []],
      ['缺少舊 key', {}, ['wishlistRemovedAt']],
      ['尚未搬移的舊資料', { wishlistRemarks: { 9: '舊' } }, []]
    ])('%s需要整理時，仍可逐步刪除到恢復正常', async (_name, extra, missing) => {
      const chrome = over(extra);
      chrome.storage.sync.applyRemote({}, missing);
      for (let start = 0; start < 60; start += 5) {
        await openPage(chrome).updateBooks(() => ({ books: range(5, i => [id15(start + i), null]) }));
      }
      await openPage(chrome).updateBooks(setNote('1', '新'));
      expect((await readAll(chrome)).sync).toMatchObject({ ...EMPTY_LEGACY, wb_1: { n: '新' } });
    });

    test('刪除後仍超過上限時，連同其他寫入一起拒絕，資料不變', async () => {
      const chrome = over();
      const before = await readAll(chrome);
      const beforeWrite = jest.fn();
      for (const change of [
        { books: { [id15(0)]: null, [id15(1)]: { n: '短' } } },
        { books: { [id15(0)]: null }, other: { wishlistTagTemplates: [] } }
      ]) {
        await expect(openPage(chrome, { beforeWrite }).updateBooks(() => change)).rejects.toMatchObject({ reason: 'total' });
      }
      expect(beforeWrite).not.toHaveBeenCalled();
      expect(await readAll(chrome)).toEqual(before);
    });
  });

  test('超過 490 本但未達 Chrome 上限時，不增加本數的變更仍可寫入', async () => {
    const chrome = fill(491, () => ({ n: 'a', t: ['孤兒'] }));
    await openPage(chrome).updateBooks(() => ({ books: { [id15(0)]: { t: [] } }, other: { wishlistTagTemplates: ['孤兒孤兒孤兒孤兒'] } }));
    expect((await readAll(chrome)).sync.wishlistTagTemplates).toEqual(['孤兒孤兒孤兒孤兒']);
    await expect(openPage(chrome).updateBooks(setNote('1', 'b'))).rejects.toMatchObject({ reason: 'total' });
  });

  test('名單用掉預留空間後，放不下的離開標記以 total 拒絕，資料不變', async () => {
    const chrome = fill(480, () => ({ n: 'x'.repeat(150) }));
    let size = 8000;
    for (let i = 0; size > 0; i++) await chrome.storage.sync.set({ [`list${i}`]: 'y'.repeat(size) }).catch(() => { size -= 500; i--; });
    const before = await readAll(chrome);
    await expect(openPage(chrome).updateBooks(() => ({ books: range(480, i => [id15(i), { r: NOW }]) }))).rejects.toMatchObject({ reason: 'total' });
    expect(await readAll(chrome)).toEqual(before);
    await openPage(chrome).updateBooks(() => ({ books: { [id15(0)]: null } }));
  });

  describe('整批替換', () => {
    const olds = range(400, i => [`wb_${id15(i)}`, { n: `舊${i}` }]);
    const replace = () => ({ books: { ...range(400, i => [id15(i), null]), ...range(400, i => [id15(1000 + i), { n: `新${i}` }]) } });

    test('新舊合計超過上限仍可完成', async () => {
      const chrome = createDevice({ sync: { ...EMPTY_LEGACY, ...olds } });
      await openPage(chrome).updateBooks(replace);
      expect(await remarksOf(chrome)).toEqual(range(400, i => [id15(1000 + i), `新${i}`]));
    });

    test('移除舊書後寫入失敗時放回舊書', async () => {
      const chrome = createDevice({ sync: { ...EMPTY_LEGACY, ...olds } });
      let failed = false;
      const page = openPage(chrome, { beforeWrite: (_, method) => {
        if (method === 'sync.set' && !failed) { failed = true; throw new Error('暫時失敗'); }
      } });
      await expect(page.updateBooks(replace)).rejects.toThrow('暫時失敗');
      await openPage(chrome).updateBooks();
      expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, ...olds });
    });

    test('移除舊書失敗時，資料完全不變', async () => {
      const chrome = createDevice({ sync: { ...EMPTY_LEGACY, ...olds }, local: { wishlistLocalMerged: true, wishlistUnsynced: { 1: { n: 'x'.repeat(8180) } } } });
      const before = await readAll(chrome);
      await expect(openPage(chrome, failOn('sync.remove')).updateBooks(replace)).rejects.toThrow('quota');
      expect(await readAll(chrome)).toEqual(before);
    });

    test('本機另有放不下的書時，替換後與任一步驟中斷後都不會遺失', async () => {
      const long = 'x'.repeat(8180);
      const seed = { sync: { ...EMPTY_LEGACY, ...olds }, local: { wishlistLocalMerged: true, wishlistUnsynced: { 1: { n: long } } } };
      for (const hook of ['beforeWrite', 'afterWrite']) {
        for (let step = 1; step <= 4; step++) {
          const chrome = createDevice(seed);
          await new Promise(reached => {
            openPage(chrome, { [hook]: (order) => (order === step ? (reached(), new Promise(() => {})) : undefined) }).updateBooks(replace);
          });
          expect((await remarksOf(chrome))['1']).toBe(long);
        }
      }
      const chrome = createDevice(seed);
      await openPage(chrome).updateBooks(replace);
      expect((await readAll(chrome)).local.wishlistUnsynced).toEqual({ 1: { n: long } });
    });

    test('保留的書改了內容：寫入與放回都失敗時，不會變回舊內容', async () => {
      const chrome = createDevice({ sync: { ...EMPTY_LEGACY, ...olds, wb_1: { n: '舊', t: ['舊標籤'] } } });
      const change = () => ({ books: { ...replace().books, 1: { n: '新', t: [] } } });
      await expect(openPage(chrome, failOn('sync.set')).updateBooks(change)).rejects.toThrow('quota');
      await openPage(chrome).updateBooks();
      expect((await readAll(chrome)).sync.wb_1).toEqual({ n: '新' });
    });

    test('因總量（而非本數）超過上限時也能完成', async () => {
      const chrome = fill(30, () => ({ n: note(0) }));
      await openPage(chrome).updateBooks(() => ({ books: { ...range(30, i => [id15(i), null]), ...range(30, i => [id15(1000 + i), { n: note(1) }]) } }));
      expect(await remarksOf(chrome)).toEqual(range(30, i => [id15(1000 + i), note(1)]));
    });

    test('其他 key 超過 8KB 時在寫入前拒絕', async () => {
      const chrome = createDevice({ sync: { ...EMPTY_LEGACY, ...olds } });
      const beforeWrite = jest.fn();
      await expect(openPage(chrome, { beforeWrite }).updateBooks(() => ({ ...replace(), other: { publisherBlacklist: 'y'.repeat(8200) } })))
        .rejects.toMatchObject({ reason: 'item', key: 'publisherBlacklist' });
      expect(beforeWrite).not.toHaveBeenCalled();
    });

    test('放回舊書也失敗時，新內容留在本機並於下次載入寫入', async () => {
      const chrome = createDevice({ sync: { ...EMPTY_LEGACY, ...olds } });
      await expect(openPage(chrome, failOn('sync.set')).updateBooks(replace)).rejects.toThrow('quota');
      await openPage(chrome).updateBooks();
      expect(await remarksOf(chrome)).toEqual(range(400, i => [id15(1000 + i), `新${i}`]));
      expect((await readAll(chrome)).local.wishlistUnsynced).toEqual({});
    });

    test('任一寫入前後中斷，新舊內容至少有一份完整，且不影響其他書', async () => {
      const seed = { sync: { ...EMPTY_LEGACY, ...olds, wb_1: { n: '不變' } }, local: { wishlistLocalMerged: true } };
      const methods = [];
      await openPage(createDevice(seed), { beforeWrite: (_, method) => { methods.push(method); } }).updateBooks(replace);
      expect(methods).toEqual(['local.set', 'sync.remove', 'sync.set', 'local.set']);
      for (const hook of ['beforeWrite', 'afterWrite']) {
        for (let step = 1; step <= methods.length; step++) {
          const chrome = createDevice(seed);
          await new Promise(reached => {
            openPage(chrome, { [hook]: (order) => (order === step ? (reached(), new Promise(() => {})) : undefined) }).updateBooks(replace);
          });
          await openPage(chrome).updateBooks();
          const notes = await remarksOf(chrome);
          const count = (prefix) => Object.values(notes).filter(n => n.startsWith(prefix)).length;
          expect({ hook, step, complete: count('舊') === 400 || count('新') === 400, other: notes['1'] }).toEqual({ hook, step, complete: true, other: '不變' });
        }
      }
    });

    test('放不下時在寫入前拒絕', async () => {
      const chrome = createDevice({ sync: { ...EMPTY_LEGACY, ...olds } });
      const beforeWrite = jest.fn();
      await expect(openPage(chrome, { beforeWrite }).updateBooks(() => ({ books: { ...range(400, i => [id15(i), null]), ...range(491, i => [id15(1000 + i), { n: '新' }]) } })))
        .rejects.toMatchObject({ reason: 'total' });
      expect(beforeWrite).not.toHaveBeenCalled();
    });
  });
});

describe('中斷', () => {
  const full = range(490, i => [`wb_${id15(i)}`, { n: 'a' }]);
  const unsynced = { wishlistLocalMerged: true, wishlistUnsynced: { 1: { n: '舊一', t: ['舊標籤'] }, 2: { n: '舊二' } } };
  const scenarios = {
    '搬移（含 local 殘留）': [
      { sync: { wishlistRemarks: { 1: 'a', 2: 'b' } }, local: { wishlistRemarks: { 3: 'c' }, wishlistTags: { 1: ['t'] } } }, undefined
    ],
    '搬移前刪除與清除標籤': [
      { sync: { wishlistRemarks: { 1: 'a', 2: 'b' }, wishlistTags: { 1: ['s'] } }, local: { wishlistRemarks: { 3: 'c' }, wishlistTags: { 1: ['t'] } } },
      () => ({ books: { 2: null, 3: null, 1: { t: [] } } })
    ],
    '編輯留在 local 的書': [
      { sync: { ...EMPTY_LEGACY, ...full }, local: unsynced }, () => ({ books: { [id15(0)]: null, 1: { n: '新', t: [] } } })
    ],
    '刪除留在 local 的書': [
      { sync: { ...EMPTY_LEGACY, ...full }, local: unsynced }, () => ({ books: { 1: null, [id15(0)]: null } })
    ],
    '編輯留在舊 key 的書': [
      { sync: { wishlistRemarks: { 1: 'x'.repeat(8100) }, wishlistTags: { 1: ['標'.repeat(40)] } } }, () => ({ books: { 1: { n: '新', t: [] } } })
    ]
  };
  const contentOf = async (chrome) => {
    const { wishlistRemarks, wishlistTags, wishlistRemovedAt } = (await openPage(chrome).readBooks()).data;
    return JSON.stringify([wishlistRemarks, wishlistTags, wishlistRemovedAt].map(map => Object.entries(map).sort()));
  };

  test.each(Object.entries(scenarios))('%s：任一寫入前後中斷，每本書都是修改前或修改後的內容，且之後不再變動', async (_name, [seed, change]) => {
    const bookStates = async (chrome) => {
      const { data } = await openPage(chrome).readBooks();
      return Object.fromEntries([...new Set([...Object.keys(data.wishlistRemarks), ...Object.keys(data.wishlistTags)])]
        .map(id => [id, JSON.stringify([data.wishlistRemarks[id], data.wishlistTags[id]])]));
    };
    let steps = 0;
    const done = createDevice(seed);
    const before = await bookStates(done);
    await openPage(done, { beforeWrite: (order) => { steps = order; } }).updateBooks(change);
    const after = await bookStates(done);
    expect(steps).toBeGreaterThan(0);

    for (const hook of ['beforeWrite', 'afterWrite']) {
      for (let step = 1; step <= steps; step++) {
        const chrome = createDevice(seed);
        // 分頁關閉：該步驟之後不再執行任何程式，也沒有機會復原
        await new Promise(reached => {
          openPage(chrome, { [hook]: (order) => {
            if (order !== step) return undefined;
            reached();
            return new Promise(() => {});
          } }).updateBooks(change);
        });
        const states = await bookStates(chrome);
        new Set([...Object.keys(before), ...Object.keys(after)]).forEach(id => {
          expect({ hook, step, id, matches: [before[id], after[id]].includes(states[id]) }).toEqual({ hook, step, id, matches: true });
        });
        if (hook === 'afterWrite' && step === steps) expect(states).toEqual(after);

        const content = await contentOf(chrome);
        await openPage(chrome).updateBooks();
        await openPage(chrome).updateBooks();
        expect({ hook, step, content: await contentOf(chrome) }).toEqual({ hook, step, content });
      }
    }
  });
});

describe('隨機操作', () => {
  function random(seed) { // mulberry32
    return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  test.each([1, 2, 3, 4, 5, 6, 7, 8])('結果與簡單的物件一致（seed %i）', async (seed) => {
    const next = random(seed);
    const chrome = createDevice();
    const model = {};
    for (let i = 0; i < 150; i++) {
      const id = String(Math.floor(next() * 40));
      const action = next();
      let patch;
      if (action < 0.55) patch = { n: `${i}`.padEnd(Math.floor(next() * 2400) + 1, 'x') };
      else if (action < 0.7) patch = { t: [`t${i}`] };
      else if (action < 0.85) patch = { r: next() < 0.5 ? now : null };
      else patch = null;
      now += Math.floor(next() * 300000);
      await openPage(chrome).updateBooks(() => ({ books: { [id]: patch } }));

      const merged = patch && { ...model[id], ...patch };
      if (merged && !merged.r) delete merged.r;
      if (merged && (merged.n || merged.t)) model[id] = merged; else delete model[id];
      const { data } = await openPage(chrome).readBooks();
      expect(data.wishlistRemarks).toEqual(Object.fromEntries(Object.entries(model).filter(([, v]) => v.n).map(([k, v]) => [k, v.n])));
      expect(data.wishlistTags).toEqual(Object.fromEntries(Object.entries(model).filter(([, v]) => v.t).map(([k, v]) => [k, v.t])));
      expect(data.wishlistRemovedAt).toEqual(Object.fromEntries(Object.entries(model).filter(([, v]) => v.r).map(([k, v]) => [k, v.r])));
    }
  });
});

describe('放不下的書就地修改', () => {
  const LONG = 'x'.repeat(8100);
  const withoutTag = ({ wishlistTags }) => ({
    books: Object.fromEntries(Object.entries(wishlistTags).map(([id, tags]) => [id, { t: tags.filter(t => t !== '甲') }]))
  });
  // 備註與標籤在舊格式各自放得下，合計超過 8 KB
  const TAGS = ['甲', '乙'.repeat(40)];
  const SOURCES = {
    'sync 的舊 key': () => createDevice({ sync: { wishlistRemarks: { 1: LONG }, wishlistTags: { 1: TAGS }, wb_2: { t: ['甲'], n: '二' } } }),
    'local': () => createDevice({ sync: { ...EMPTY_LEGACY, wb_2: { t: ['甲'], n: '二' } }, local: { wishlistLocalMerged: true, wishlistUnsynced: { 1: { n: LONG, t: TAGS } } } }),
    '兩處各有一部分（標籤在 sync）': () => createDevice({ sync: { wishlistTags: { 1: TAGS }, wb_2: { t: ['甲'], n: '二' } }, local: { wishlistLocalMerged: true, wishlistUnsynced: { 1: { n: LONG } } } }),
    '兩處各有一部分（標籤在 local）': () => createDevice({ sync: { wishlistRemarks: { 1: LONG }, wb_2: { t: ['甲'], n: '二' } }, local: { wishlistLocalMerged: true, wishlistUnsynced: { 1: { t: TAGS } } } })
  };

  test.each(Object.entries(SOURCES))('刪除標籤套用到所有書，重新載入後不變（%s）', async (_name, create) => {
    const chrome = create();
    await openPage(chrome).updateBooks(withoutTag);
    for (let i = 0; i < 2; i++) {
      const { data } = await openPage(chrome).readBooks();
      expect(data.wishlistTags).toEqual({ 1: [TAGS[1]] });
      expect(data.wishlistRemarks).toEqual({ 1: LONG, 2: '二' });
      await openPage(chrome).updateBooks();
    }
  });

  test.each(Object.entries(SOURCES))('任一寫入失敗時，備註都不會消失（%s）', async (_name, create) => {
    for (let failAt = 1; failAt <= 6; failAt++) {
      const chrome = create();
      const page = openPage(chrome, { beforeWrite: (order) => { if (order === failAt) throw new Error('fail'); } });
      await page.updateBooks((data) => ({ books: { ...withoutTag(data).books, 2: null } })).catch(() => {});
      const { data } = await openPage(chrome).readBooks();
      expect(data.wishlistRemarks[1]).toBe(LONG);
      expect(data.wishlistTags[1]).toContain(TAGS[1]);
    }
  });

  test('修改後放得下時立即搬移；加長備註則拒絕且不更動資料', async () => {
    const chrome = SOURCES['sync 的舊 key']();
    await openPage(chrome).updateBooks();
    const before = await readAll(chrome);
    await expect(openPage(chrome).updateBooks(setNote(1, `${LONG}x`))).rejects.toMatchObject({ reason: 'item' });
    expect(await readAll(chrome)).toEqual(before);

    await openPage(chrome).updateBooks(() => ({ books: { 1: { t: [] } } }));
    expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, wb_1: { n: LONG }, wb_2: { t: ['甲'], n: '二' } });
  });

  test('刪除仍在舊 key 的書，或騰出空間並加長其備註後，舊內容不會併回', async () => {
    const chrome = SOURCES['sync 的舊 key']();
    await openPage(chrome).updateBooks(() => ({ books: { 1: null } }));
    expect(await remarksOf(chrome)).toEqual({ 2: '二' });

    const full = createDevice({
      sync: { ...EMPTY_LEGACY, wishlistRemarks: { 1: '一' }, ...range(490, i => [`wb_${id15(i)}`, { n: 'a' }]) }
    });
    await openPage(full).updateBooks(() => ({ books: { [id15(0)]: null, 1: { n: '全新的備註' } } }));
    expect((await remarksOf(full))[1]).toBe('全新的備註');
  });

  test('標籤改成較長的名稱時，放不下的書也一併修改', async () => {
    const chrome = SOURCES.local();
    await openPage(chrome).updateBooks(() => ({ books: { 1: { t: ['甲改名', TAGS[1]] }, 2: { t: ['甲改名'] } } }));
    const { data } = await openPage(chrome).readBooks();
    expect(data.wishlistTags).toEqual({ 1: ['甲改名', TAGS[1]], 2: ['甲改名'] });
    expect(data.wishlistRemarks[1]).toBe(LONG);
  });

  test('超過 490 本而未搬移的書，可縮短備註與刪除標籤', async () => {
    const chrome = createDevice({
      sync: { ...EMPTY_LEGACY, ...range(490, i => [`wb_${id15(i)}`, { n: 'a' }]) },
      local: { wishlistLocalMerged: true, wishlistUnsynced: { 1: { n: '較長的備註', t: ['甲'] } } }
    });
    await openPage(chrome).updateBooks(() => ({ books: { 1: { n: '短', t: null } } }));
    const { data } = await openPage(chrome).readBooks();
    expect([data.wishlistRemarks[1], data.wishlistTags]).toEqual(['短', {}]);
  });
});

describe('migrateStorage', () => {
  const AUTHORS = [{ name: '舊作者', note: '', tags: [] }];
  const failFirst = (failing) => {
    let failed = false;
    return { beforeWrite: (_, method) => { if (method === failing && !failed) { failed = true; throw new Error('fail'); } } };
  };

  test('書籍寫入失敗時仍搬移名單，不提示格式已更新；重試成功後才提示一次', async () => {
    const chrome = createDevice({
      sync: { wishlistRemarks: { 1: '備註' } }, local: { localToSyncMigrated: true, authorBlacklist: AUTHORS }
    });
    const page = openPage(chrome, failFirst('sync.set'));
    await expect(page.migrateStorage()).rejects.toThrow('fail');
    expect((await readAll(chrome)).sync.authorBlacklist).toEqual(AUTHORS);
    expect(await page.takeMigrationNotice()).toBe(false);

    await openPage(chrome).migrateStorage();
    expect(await openPage(chrome).takeMigrationNotice()).toBe(true);
    expect(await openPage(chrome).takeMigrationNotice()).toBe(false);
    // 之後再併入舊版裝置的內容，不重複提示
    chrome.storage.sync.applyRemote({ wishlistRemarks: { 2: '舊版新增' } });
    await openPage(chrome).migrateStorage();
    expect(await remarksOf(chrome)).toEqual({ 1: '備註', 2: '舊版新增' });
    expect(await openPage(chrome).takeMigrationNotice()).toBe(false);
  });

  test('local 的舊備註還沒轉存時不搬移名單，避免被標記為已處理', async () => {
    const chrome = createDevice({ sync: { wishlistRemarks: {} }, local: { authorBlacklist: AUTHORS, wishlistRemarks: { 1: '備註' } } });
    await expect(openPage(chrome, failFirst('local.set')).migrateStorage()).rejects.toThrow('fail');
    expect((await readAll(chrome)).local.localToSyncMigrated).toBeUndefined();
    await openPage(chrome).migrateStorage();
    expect(await remarksOf(chrome)).toEqual({ 1: '備註' });
    expect((await readAll(chrome)).sync.authorBlacklist).toEqual(AUTHORS);
  });

  test('local 有大量備註時，先為名單保留空間；放不下的書仍可讀取', async () => {
    const list = (name) => Array.from({ length: 120 }, (_, i) => ({ name: `${name}${i}`, note: '備註', tags: [] }));
    const lists = { publisherBlacklist: list('甲'), authorBlacklist: list('乙'), authorWhitelist: list('丙') };
    const remarks = range(480, i => [id15(i), '字'.repeat(66)]);
    const chrome = createDevice({ local: { ...lists, wishlistRemarks: remarks } });
    expect(await openPage(chrome).migrateStorage()).toEqual({});
    const { sync } = await readAll(chrome);
    expect(sync).toMatchObject(lists);
    expect(booksIn(sync).length).toBeGreaterThan(300);
    expect(await remarksOf(chrome)).toEqual(remarks);
  });
});
