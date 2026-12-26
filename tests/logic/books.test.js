const { createDevice, createLocks, openPage, readAll } = require('./booksHarness');

const EMPTY_LEGACY = { wishlistRemarks: {}, wishlistTags: {}, wishlistRemovedAt: {} };
const MINUTE = 60 * 1000;
const NOW = 1782000000000;

let now;
beforeEach(() => { now = NOW; jest.spyOn(Date, 'now').mockImplementation(() => now); });
afterEach(() => { jest.restoreAllMocks(); });

const remarksOf = async (chrome) => (await openPage(chrome).readBooks()).data.wishlistRemarks;
const setNote = (id, n) => () => ({ books: { [id]: { n } } });
const range = (count, build) => Object.fromEntries(Array.from({ length: count }, (_, i) => build(i)));
const id15 = (i) => String(210000000000000 + i);
const booksIn = (area) => Object.keys(area).filter(k => k.startsWith('wb_') && Object.keys(area[k]).length);

describe('updateBooks：欄位更新', () => {
  test('新增、只改標籤、清除欄位、刪除', async () => {
    const chrome = createDevice();
    const { updateBooks } = openPage(chrome);
    await updateBooks(() => ({ books: { 1: { n: '備註', t: ['a'], r: 5 }, 2: { t: ['b'] } } }));
    await updateBooks(() => ({ books: { 1: { t: ['新'] } } }));
    expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, wb_1: { n: '備註', t: ['新'], r: 5 }, wb_2: { t: ['b'] } });

    await updateBooks(() => ({ books: { 1: { r: null, t: [] }, 2: { t: [] } } }));
    expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, wb_1: { n: '備註' }, wb_2: {} });
  });

  test('刪除後的標記在下一次寫入時清理；只有離開時間的書不建立紀錄', async () => {
    const chrome = createDevice();
    const { updateBooks } = openPage(chrome);
    await updateBooks(setNote('1', 'a'));
    await updateBooks(() => ({ books: { 1: null, 9: { r: 5 } } }));
    expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, wb_1: {} });
    await updateBooks();
    expect((await readAll(chrome)).sync.wb_1).toEqual({});
    await updateBooks(setNote('2', 'b'));
    expect((await readAll(chrome)).sync).toEqual({ ...EMPTY_LEGACY, wb_2: { n: 'b' } });
  });

  test('other 與書籍在同一次 set 寫入，callback 可讀到其他 key', async () => {
    const chrome = createDevice({ sync: { wishlistTagTemplates: ['舊'] } });
    const writes = [];
    const { updateBooks } = openPage(chrome, { beforeWrite: (_, method, arg) => writes.push([method, Object.keys(arg).sort()]) });
    await updateBooks((state) => ({ books: { 1: { n: 'a' } }, other: { wishlistTagTemplates: [...state.wishlistTagTemplates, '新'] } }));
    expect(writes).toEqual([['sync.set', ['wb_1', 'wishlistRemarks', 'wishlistRemovedAt', 'wishlistTagTemplates', 'wishlistTags']]]);
    expect((await readAll(chrome)).sync.wishlistTagTemplates).toEqual(['舊', '新']);
  });

  test('沒有變更時不寫入；全新帳號不寫入 {}', async () => {
    const chrome = createDevice();
    const beforeWrite = jest.fn();
    await openPage(chrome, { beforeWrite }).updateBooks();
    await openPage(chrome).updateBooks(setNote('1', 'a'));
    await openPage(chrome, { beforeWrite }).updateBooks();
    expect(beforeWrite).not.toHaveBeenCalled();
  });

  test('同網域兩頁同時修改同一本書的不同欄位，都會保留', async () => {
    const chrome = createDevice();
    const locks = createLocks();
    const [a, b] = [openPage(chrome, { locks }), openPage(chrome, { locks })];
    await Promise.all([a.updateBooks(setNote('1', '備註')), b.updateBooks(() => ({ books: { 1: { t: ['標籤'] }, 2: { n: 'b' } } }))]);
    expect((await readAll(chrome)).sync).toMatchObject({ wb_1: { n: '備註', t: ['標籤'] }, wb_2: { n: 'b' } });
  });

  test('不同網域的頁面在寫入前一刻修改另一本書，不會被蓋掉', async () => {
    const chrome = createDevice({ sync: { wb_1: { n: 'a' }, ...EMPTY_LEGACY } });
    const other = openPage(chrome);
    let injected = false;
    const page = openPage(chrome, { beforeWrite: async () => {
      if (injected) return;
      injected = true;
      await other.updateBooks(setNote('2', '別頁'));
    } });
    await page.updateBooks(setNote('1', '改'));
    expect(await remarksOf(chrome)).toEqual({ 1: '改', 2: '別頁' });
  });

  test('寫入失敗時 reject，且本機與 sync 都不變', async () => {
    const chrome = createDevice({ sync: { wb_1: { n: 'a' }, ...EMPTY_LEGACY }, local: { wb_2: { n: '本機' } } });
    const before = await readAll(chrome);
    const page = openPage(chrome, { beforeWrite: (_, method) => { if (method === 'sync.set') throw new Error('MAX_WRITE_OPERATIONS_PER_MINUTE quota'); } });
    await expect(page.updateBooks(() => ({ books: { 1: { n: 'x' }, 2: null, 3: { n: 'y'.repeat(9000) } } }))).rejects.toThrow('quota');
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
    expect(writes).toEqual(['local.set', 'sync.set']);
    await openPage(chrome, { beforeWrite }).updateBooks();
    expect(writes).toHaveLength(2);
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

  test('單本超過 8KB 時存在本機，其他書照常搬移', async () => {
    const big = 'x'.repeat(8100);
    const chrome = createDevice({ sync: { wishlistRemarks: { 1: big }, wishlistTags: { 1: ['標籤標籤', '標籤標籤二', '標籤標籤三', '標籤標籤四'], 2: ['b'] } } });
    await openPage(chrome).updateBooks();
    const { sync, local } = await readAll(chrome);
    expect(sync).toEqual({ ...EMPTY_LEGACY, wb_2: { t: ['b'] } });
    expect(local.wb_1.n).toBe(big);
    expect(await openPage(chrome).readBooks()).toMatchObject({ localOnly: 1, data: { wishlistRemarks: { 1: big } } });
  });

  test('600 本：仍在清單中的優先進 sync，其餘留在本機', async () => {
    const chrome = createDevice({ sync: {
      wishlistTags: {},
      wishlistRemarks: {}
    }, local: { wishlistRemarks: range(600, i => [id15(i), '1']), wishlistRemovedAt: range(150, i => [id15(599 - i), 1000 + i]) } });
    await openPage(chrome).updateBooks();
    const { sync, local } = await readAll(chrome);
    expect(booksIn(sync)).toHaveLength(490);
    const localOnly = booksIn(local).filter(k => local[k].p === undefined);
    expect(localOnly).toHaveLength(110);
    expect(localOnly.every(k => local[k].r <= 1109)).toBe(true); // 最早離開的 110 本
    expect(Object.keys(await remarksOf(chrome))).toHaveLength(600);
  });
});

describe('容量', () => {
  const note = (i, size = 3000) => `${i}:`.padEnd(size, 'x');

  test('空間不足時把最早離開的書移到本機，不刪除；有空位時補搬', async () => {
    const chrome = createDevice();
    const page = openPage(chrome);
    await page.updateBooks(() => ({ books: range(19, i => [i, { n: note(i), ...(i < 3 && { r: 10 - i }) }]) }));
    const { localOnly } = await page.updateBooks(setNote('99', note(99)));
    expect(localOnly).toEqual([]);
    let data = await readAll(chrome);
    expect(data.sync.wb_2).toEqual({});
    expect(data.local.wb_2).toEqual({ n: note(2), r: 8 });
    expect(await openPage(chrome).readBooks()).toMatchObject({ localOnly: 1 });
    expect(Object.keys(await remarksOf(chrome))).toHaveLength(20);

    await page.updateBooks(() => ({ books: { 10: null, 11: null } }));
    data = await readAll(chrome);
    expect(data.sync.wb_2).toEqual({ n: note(2), r: 8 });
    expect(data.local.wb_2).toEqual({ n: note(2), r: 8, p: NOW });
  });

  test('全部都在清單中時，新增的書存在本機並回報', async () => {
    const chrome = createDevice();
    const page = openPage(chrome);
    await page.updateBooks(() => ({ books: range(19, i => [i, { n: note(i) }]) }));
    expect(await page.updateBooks(setNote('99', note(99)))).toEqual({ localOnly: ['99'] });
    expect(Object.keys(await remarksOf(chrome))).toHaveLength(20);
    // 編輯與刪除本機的書
    await page.updateBooks(setNote('99', note('改')));
    expect((await remarksOf(chrome))['99']).toBe(note('改'));
    await page.updateBooks(() => ({ books: { 99: null } }));
    expect(await openPage(chrome).readBooks()).toMatchObject({ localOnly: 0 });
  });

  test('備註存滿時，名單與設定仍可寫入，離開清單的時間也能加上', async () => {
    const chrome = createDevice();
    const page = openPage(chrome);
    await page.updateBooks(() => ({ books: range(800, i => [id15(i), { n: 'x'.repeat(60 + (i % 90)) }]) }));
    const ids = booksIn((await readAll(chrome)).sync).map(k => k.slice(3));
    expect(ids.length).toBeGreaterThan(350);
    await page.updateBooks(() => ({ books: Object.fromEntries(ids.map(id => [id, { r: NOW }])) }));
    expect(booksIn((await readAll(chrome)).sync)).toHaveLength(ids.length);
    const list = 'y'.repeat(8100);
    await chrome.storage.sync.set({ publisherBlacklist: list, authorBlacklist: list, publisherWhitelist: list, authorWhitelist: list, wishlistTagTemplates: list });
    await page.updateBooks(setNote(ids[0], 'ok'));
    expect(Object.keys(await remarksOf(chrome))).toHaveLength(800);
  });

  test('接近單本上限的書可以加上離開時間', async () => {
    const chrome = createDevice();
    const page = openPage(chrome);
    for (let size = 8130; size <= 8190; size++) {
      await page.updateBooks(setNote('1', 'x'.repeat(size)));
      await page.updateBooks(() => ({ books: { 1: { r: NOW } } }));
      expect((await remarksOf(chrome))['1']).toHaveLength(size);
      await page.updateBooks(() => ({ books: { 1: null } }));
    }
  });

  test('同步進來的資料使 key 數或總量超過上限時可以復原，不遺失資料', async () => {
    const byKeys = createDevice({ sync: { ...EMPTY_LEGACY, publisherBlacklist: [] } });
    byKeys.storage.sync.applyRemote({ ...range(530, i => [`wb_${id15(i)}`, { n: 'a', ...(i < 60 && { r: i + 1 }) }]), wb_9: {} });
    await expect(byKeys.storage.sync.set({ publisherBlacklist: [1] })).rejects.toThrow(/MAX_ITEMS/);
    expect(await openPage(byKeys).recoverQuota()).toBe(true);
    await byKeys.storage.sync.set({ publisherBlacklist: [1] });
    expect(Object.keys(await remarksOf(byKeys))).toHaveLength(530);

    const byBytes = createDevice({ sync: EMPTY_LEGACY });
    byBytes.storage.sync.applyRemote(range(20, i => [`wb_${i}`, { n: note(i, 6000) }]));
    await openPage(byBytes).updateBooks(setNote('99', '新'));
    expect(Object.keys(await remarksOf(byBytes))).toHaveLength(21);
    expect(await openPage(byBytes).recoverQuota()).toBe(false);
  });

  test('超過上限是因為刪除標記過多時，清除標記即可，且待確認副本不復活', async () => {
    const chrome = createDevice({ sync: EMPTY_LEGACY, local: { wb_1: { n: '已刪除', p: NOW } } });
    chrome.storage.sync.applyRemote({ ...range(480, i => [`wb_${id15(i)}`, { n: 'a' }]), ...range(40, i => [`wb_${i}`, {}]) });
    expect(await openPage(chrome).recoverQuota()).toBe(true);
    expect(Object.keys((await readAll(chrome)).sync)).toHaveLength(483);
    expect(Object.keys(await remarksOf(chrome))).toHaveLength(480);
  });

  test('整批替換 400 本書', async () => {
    const chrome = createDevice();
    const page = openPage(chrome);
    await page.updateBooks(() => ({ books: range(400, i => [id15(i), { n: `舊${i}` }]) }));
    await page.updateBooks(() => ({ books: {
      ...range(400, i => [id15(i), null]), ...range(400, i => [id15(1000 + i), { n: `新${i}` }])
    } }));
    expect(await remarksOf(chrome)).toEqual(range(400, i => [id15(1000 + i), `新${i}`]));
    expect(booksIn((await readAll(chrome)).sync)).toHaveLength(400);
  });

  test('超過上限而移到本機的書，之後寫入失敗也不遺失', async () => {
    const chrome = createDevice({ sync: EMPTY_LEGACY });
    chrome.storage.sync.applyRemote(range(530, i => [`wb_${id15(i)}`, { n: 'a' }]));
    const page = openPage(chrome, { beforeWrite: (_, method) => { if (method === 'sync.set') throw new Error('quota'); } });
    await expect(page.updateBooks(() => ({ other: { wishlistTagTemplates: ['a'] } }))).rejects.toThrow('quota');
    expect(Object.keys(await remarksOf(chrome))).toHaveLength(530);
  });

  test('整批替換時已移除舊書才寫入失敗，新內容仍留在本機', async () => {
    const chrome = createDevice({ sync: { ...EMPTY_LEGACY, ...range(400, i => [`wb_${id15(i)}`, { n: '舊' }]) } });
    const page = openPage(chrome, { beforeWrite: (_, method) => { if (method === 'sync.set') throw new Error('quota'); } });
    await expect(page.updateBooks(() => ({ books: {
      ...range(400, i => [id15(i), null]), ...range(400, i => [id15(1000 + i), { n: '新' }])
    } }))).rejects.toThrow('quota');
    await openPage(chrome).updateBooks();
    expect(await remarksOf(chrome)).toEqual(range(400, i => [id15(1000 + i), '新']));
  });
});

describe('本機副本', () => {
  const reopen = async (chrome) => { await openPage(chrome).updateBooks(); return remarksOf(chrome); };

  test.each([
    ['沒有 key', {}, '本機', '本機'],
    ['{}', { wb_1: {} }, '本機', undefined],
    ['有內容', { wb_1: { n: '同步' } }, '同步\n\n本機', '同步']
  ])('sync 為「%s」時的溢位與待確認副本', async (_name, sync, overflow, pending) => {
    const open = (copy) => createDevice({ sync: { ...EMPTY_LEGACY, ...sync }, local: { wb_1: copy } });
    expect((await reopen(open({ n: '本機' })))['1']).toBe(overflow);
    expect((await reopen(open({ n: '本機', p: NOW })))['1']).toBe(pending);
  });

  test('寫入後被同步還原成舊內容，可從待確認副本救回', async () => {
    const chrome = createDevice({ sync: { wishlistRemarks: { 1: 'a' } }, local: { wishlistRemarks: { 2: '只在本機' } } });
    const original = (await readAll(chrome)).sync;
    await openPage(chrome).updateBooks();
    chrome.storage.sync.applyRemote(original, ['wb_1', 'wb_2', 'wishlistTags', 'wishlistRemovedAt']);
    expect(await reopen(chrome)).toEqual({ 1: 'a', 2: '只在本機' });
  });

  test('待確認期間的編輯也能救回；重新寫入後重新起算 10 分鐘', async () => {
    const chrome = createDevice({ local: { wishlistRemarks: { 1: 'a' } } });
    await openPage(chrome).updateBooks();
    await openPage(chrome).updateBooks(setNote('1', '改'));
    now += 11 * MINUTE;
    chrome.storage.sync.applyRemote({}, ['wb_1']);
    expect(await reopen(chrome)).toEqual({ 1: '改' });
    await reopen(chrome);
    chrome.storage.sync.applyRemote({}, ['wb_1']); // 剛重新寫入又被還原
    expect(await reopen(chrome)).toEqual({ 1: '改' });
  });

  test('待確認副本滿 10 分鐘且 sync 有資料才清除，期間的編輯與刪除不受影響', async () => {
    const chrome = createDevice({ local: { wishlistRemarks: { 1: 'a', 2: 'b', 3: 'c' } } });
    const page = openPage(chrome);
    await page.updateBooks();
    await page.updateBooks(() => ({ books: { 1: { n: '改' }, 2: null } }));
    expect(await reopen(chrome)).toEqual({ 1: '改', 3: 'c' });
    now += 9 * MINUTE;
    await reopen(chrome);
    expect(booksIn((await readAll(chrome)).local)).toEqual(expect.arrayContaining(['wb_1', 'wb_3']));
    now += 2 * MINUTE;
    expect(await reopen(chrome)).toEqual({ 1: '改', 3: 'c' });
    expect(booksIn((await readAll(chrome)).local)).toEqual([]);
  });
});

describe('中斷', () => {
  const big = (label) => `${label}:`.padEnd(3000, 'x');
  const full = range(19, i => [`wb_${i}`, { n: big(i), ...(i < 3 && { r: i + 1 }) }]);
  const scenarios = {
    '搬移（含 local 殘留）': {
      seed: { sync: { wishlistRemarks: { 1: 'a', 2: 'b' } }, local: { wishlistRemarks: { 3: 'c' }, wishlistTags: { 1: ['t'] } } },
      change: () => null, removed: [], kept: { 1: 'a', 2: 'b', 3: 'c' }
    },
    '空間不足而移到本機': {
      seed: { sync: { ...EMPTY_LEGACY, ...full } }, change: setNote('99', big(99)),
      removed: [], kept: range(19, i => [i, big(i)])
    },
    '刪除溢位、待確認與一般的書': {
      seed: {
        sync: { ...EMPTY_LEGACY, wb_1: { n: 'a' }, wb_2: { n: 'b' }, wb_3: {}, wb_5: { n: 'e' }, wb_6: {} },
        local: { wb_6: { n: 'f', p: NOW }, wb_2: { n: 'b', p: NOW }, wb_3: { n: 'c' }, wb_4: { n: 'd' } }
      },
      change: () => ({ books: { 1: null, 2: null, 3: null, 4: null } }), removed: ['1', '2', '3', '4', '6'], kept: { 5: 'e' }
    },
    '整批替換超過 key 上限': {
      seed: { sync: { ...EMPTY_LEGACY, ...range(400, i => [`wb_${id15(i)}`, { n: 'a' }]), wb_5: { n: 'e' } } },
      change: () => ({ books: { ...range(400, i => [id15(i), null]), ...range(400, i => [id15(1000 + i), { n: 'b' }]) } }),
      removed: Array.from({ length: 400 }, (_, i) => id15(i)), kept: { 5: 'e' },
      // 新舊內容至少有一份存在
      check: (notes) => range(400, i => [i, id15(i) in notes || id15(1000 + i) in notes])
    },
    '超過上限的復原': {
      seed: { sync: { ...EMPTY_LEGACY } }, remote: range(530, i => [`wb_${id15(i)}`, { n: 'a' }]),
      change: setNote('5', 'e'), removed: [], kept: range(530, i => [id15(i), 'a'])
    }
  };

  test.each(Object.entries(scenarios))('%s：任一寫入前後中斷，資料不遺失、刪除的不復活', async (_name, { seed, remote, change, removed, kept, check = () => ({}) }) => {
    const methods = [];
    const prepare = () => { const chrome = createDevice(seed); if (remote) chrome.storage.sync.applyRemote(remote); return chrome; };
    await openPage(prepare(), { beforeWrite: (_, method) => { methods.push(method); } }).updateBooks(change);
    const steps = methods.length;
    const commit = methods.lastIndexOf('sync.set') + 1;
    expect(steps).toBeGreaterThan(0);

    for (const hook of ['beforeWrite', 'afterWrite']) {
      for (let step = 1; step <= steps; step++) {
        const chrome = prepare();
        // 分頁關閉：該步驟之後不再執行任何程式，也沒有機會復原
        const page = openPage(chrome, { [hook]: (order) => (order === step ? new Promise(() => {}) : undefined) });
        page.updateBooks(change);
        await new Promise(resolve => setTimeout(resolve, 5));

        const first = await remarksOf(chrome);
        expect(Object.values(check(first))).not.toContain(false);
        // sync 寫入完成後，刪除必須已經生效
        const committed = commit > 0 && (step > commit || (step === commit && hook === 'afterWrite'));
        if (committed) expect({ hook, step, left: removed.filter(id => id in first) }).toEqual({ hook, step, left: [] });
        for (let round = 0; round < 3; round++) {
          await openPage(chrome).updateBooks(round === 1 ? setNote('77', 'z') : undefined);
          now += 11 * MINUTE;
          const later = await remarksOf(chrome);
          expect({ hook, step, ...later }).toMatchObject(kept);
          const revived = removed.filter(id => id in later && !(id in first));
          expect({ hook, step, revived }).toEqual({ hook, step, revived: [] });
        }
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
      if (action < 0.55) patch = { n: `${i}`.padEnd(Math.floor(next() * 5000) + 1, 'x') };
      else if (action < 0.7) patch = { t: [`t${i}`] };
      else if (action < 0.85) patch = { r: next() < 0.5 ? now : null };
      else patch = null;
      now += Math.floor(next() * 5 * MINUTE);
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
