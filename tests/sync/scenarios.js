// 兩台裝置的同步情境。a、b 為裝置；資料皆為假資料。
// check(說明, 是否符合)：不符合代表設計文件的假設有誤；note(說明)：只記錄觀察結果。
const EMPTY = { wishlistRemarks: {}, wishlistTags: {}, wishlistRemovedAt: {} };
const books = (data) => Object.fromEntries(Object.entries(data.sync).filter(([k]) => k.startsWith('wb_')).map(([k, v]) => [k.slice(3), v]));
const range = (count, build) => Object.fromEntries(Array.from({ length: count }, (_, i) => build(i)));
const id = (i) => String(210000000000000 + i);
const setNote = (key, n) => ({ books: { [key]: { n } } });

module.exports = [
  ['連線測試：一邊寫入，另一邊收得到', async ({ a, b, until, check, note }) => {
    const start = Date.now();
    await a.update(setNote('1', '測試'));
    const arrived = await until(async () => books(await b.get())['1']?.n === '測試');
    check('B 收到 A 的備註', arrived);
    note(`花費 ${((Date.now() - start) / 1000).toFixed(1)} 秒`);
    return arrived; // 失敗時不繼續其他情境
  }],

  ['同時修改不同的書，兩邊都保留', async ({ a, b, same, check }) => {
    await a.update({ books: { 1: { n: '一' }, 2: { n: '二' } } });
    await same();
    await Promise.all([a.update(setNote('1', 'A 改')), b.update(setNote('2', 'B 改'))]);
    await same();
    const result = books(await a.get());
    check('兩邊的修改都在', result['1']?.n === 'A 改' && result['2']?.n === 'B 改');
  }],

  ['兩邊離線修改同一本書，先連線的為準', async ({ a, b, same, check, note }) => {
    await a.update(setNote('1', '原本'));
    await same();
    await a.offline(true); await b.offline(true);
    await a.update(setNote('1', 'A 改')); await b.update(setNote('1', 'B 改'));
    await a.offline(false);
    await a.settle();
    await b.offline(false);
    check('最後兩邊一致', await same());
    const result = books(await b.get())['1']?.n;
    note(`結果為「${result}」`);
    check('以先送到伺服器的為準', result === 'A 改');
  }],

  ['搬移：舊格式在 A 搬移後，B 收到完整的新格式', async ({ a, b, same, check }) => {
    await a.set({ area: 'sync', items: { ...EMPTY, wishlistRemarks: range(50, i => [id(i), `備註${i}`]), wishlistTags: { [id(0)]: ['標籤'] } } });
    await same();
    await a.update();
    await same();
    const data = await b.get();
    check('50 本都在', Object.keys(books(data)).length === 50 && books(data)[id(0)].t?.[0] === '標籤');
    check('舊 key 為 {}', Object.keys(EMPTY).every(key => JSON.stringify(data.sync[key]) === '{}'));
  }],

  ['搬移後刪除的書，不會因 0.6.0 開啟頁面而重新出現', async ({ a, b, same, check }) => {
    await b.set({ area: 'local', items: { localToSyncMigrated: true, wishlistRemarks: { 1: '過期', 2: '過期' } } });
    await a.set({ area: 'sync', items: { ...EMPTY, wishlistRemarks: { 1: '一', 2: '二' } } });
    await same();
    await a.update({ books: { 2: null } });
    await same();
    await b.oldOpen();
    await b.settle();
    await a.update();
    await same();
    const result = books(await a.get());
    check('只剩書 1，內容不變', JSON.stringify(result) === JSON.stringify({ 1: { n: '一' } }));
  }],

  ['0.6.0 在搬移後新增備註，新版會併入', async ({ a, b, same, check }) => {
    await a.set({ area: 'sync', items: { ...EMPTY, wishlistRemarks: { 1: '一' } } });
    await a.update();
    await same();
    await b.oldEdit({ id: '9', note: '舊版新增' });
    await same();
    await a.update();
    await same();
    const result = books(await b.get());
    check('兩本都在', result['1']?.n === '一' && result['9']?.n === '舊版新增');
  }],

  ['已知限制：0.6.0 離線時改過備註，搬移後才連線', async ({ a, b, same, check, note }) => {
    await a.set({ area: 'sync', items: { ...EMPTY, wishlistRemarks: { 1: '一', 2: '二' } } });
    await same();
    await b.offline(true);
    await b.oldEdit({ id: '1', note: '離線修改' });
    await a.update();
    await a.settle();
    await b.offline(false);
    check('最後兩邊一致', await same());
    await a.update();
    await same();
    const result = books(await a.get());
    check('沒被修改的書不受影響', result['2']?.n === '二');
    note(`離線修改的結果為「${result['1']?.n}」（設計文件預期會遺失，留下「一」）`);
  }],

  ['大量資料：一次寫入 490 本', async ({ a, b, until, check, note }) => {
    const start = Date.now();
    await b.takeChanges();
    await a.update({ books: range(490, i => [id(i), { n: '字'.repeat(40) }]) });
    const arrived = await until(async () => Object.keys(books(await b.get())).length === 490);
    check('B 收到全部 490 本', arrived);
    const changes = await b.takeChanges();
    note(`花費 ${((Date.now() - start) / 1000).toFixed(1)} 秒，onChanged ${changes.length} 次，每次 key 數：${changes.slice(0, 12).map(c => c.keys.length).join('、')}${changes.length > 12 ? '…' : ''}`);
  }],

  ['兩邊離線各新增 300 本，合計超過上限後仍可刪除恢復', async ({ a, b, same, check, note, attempt }) => {
    await a.offline(true); await b.offline(true);
    await a.update({ books: range(300, i => [id(i), { n: 'A' }]) });
    await b.update({ books: range(300, i => [id(1000 + i), { n: 'B' }]) });
    await a.offline(false); await b.offline(false);
    check('最後兩邊一致', await same());
    const count = Object.keys(books(await a.get())).length;
    note(`合計 ${count} 本`);
    note(`此時新增：${await attempt(a.update(setNote('1', '新')))}`);
    check('可刪除 200 本', await attempt(a.update({ books: range(200, i => [id(i), null]) })) === '成功');
    await same();
    check('刪除後可新增', await attempt(b.update(setNote('1', '新'))) === '成功');
  }]
];
