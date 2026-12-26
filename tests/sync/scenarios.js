// 兩台裝置的同步情境。a、b 為裝置；資料皆為假資料。
// check(說明, 是否符合)：不符合代表設計文件的假設有誤；note(說明)：只記錄觀察結果。
const EMPTY = { wishlistRemarks: {}, wishlistTags: {}, wishlistRemovedAt: {} };
const books = (data) => Object.fromEntries(Object.entries(data.sync).filter(([k]) => k.startsWith('wb_')).map(([k, v]) => [k.slice(3), v]));
const range = (count, build) => Object.fromEntries(Array.from({ length: count }, (_, i) => build(i)));
const id = (i) => String(210000000000000 + i);
const setNote = (key, n) => ({ books: { [key]: { n } } });
// 0.5.2 的資料：沒有 wishlistRemovedAt。書 1～20 有備註，書 1、2 有標籤
const ids052 = Array.from({ length: 20 }, (_, i) => String(i + 1));
const DATA_052 = {
  authorBlacklist: [{ name: '作者甲', note: '原因', tags: ['名單標籤'] }], publisherWhitelist: [{ name: '出版社乙', note: '', tags: [] }],
  wishlistRemarks: Object.fromEntries(ids052.map(i => [i, `備註${i}`])), wishlistTags: { 1: ['共用', '獨有'], 2: ['共用'] },
  wishlistTagTemplates: ['常用'], schemaVersion: '0.2.0'
};
const LISTS_052 = ['authorBlacklist', 'publisherWhitelist', 'wishlistTagTemplates', 'schemaVersion'];
/** 除了 changed 列出的書，其餘都和 0.5.2 的原始資料相同 */
const isIntact = (data, changed = []) => ids052.filter(i => !changed.includes(i)).every(i => {
  const book = books(data)[i];
  return book?.n === `備註${i}` && JSON.stringify(book.t || []) === JSON.stringify(DATA_052.wishlistTags[i] || []);
});

/**
 * 補傳離線時寫入的資料。Chrome 上傳失敗後不會自動重試：下一次上傳成功才解除擱置，
 * 再下一次修改時一起送出，因此需要兩次編輯（重開 Chrome 也會補傳）。
 */
const flush = async (from, to, until) => {
  for (const key of ['flush1', 'flush2']) {
    await from.set({ area: 'sync', items: { [key]: Date.now() } });
    if (!await until(async () => key in (await to.get()).sync)) throw new Error('恢復連線後仍無法上傳');
  }
};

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
  }],

  ['離線時儲存的備註，恢復連線後再編輯兩次才會全部送達', async ({ a, b, until, check, note }) => {
    await a.offline(true);
    await a.update({ books: range(5, i => [id(i), { n: '離線' }]) });
    await a.settle();
    await a.offline(false);
    await a.settle();
    note(`恢復連線 30 秒後，B 收到 ${Object.keys(books(await b.get())).length}/5 本`);
    await flush(a, b, until);
    check('編輯兩次後 B 收到全部', await until(async () => Object.keys(books(await b.get())).length === 5));
  }],

  ['0.5.2 直接升級：另一台收到完整資料，之後也升級', async ({ a, b, same, check }) => {
    await a.set({ area: 'sync', items: DATA_052 });
    await b.set({ area: 'local', items: { localToSyncMigrated: true, wishlistRemarks: { 1: '過期', 99: '過期' } } });
    await same();
    await a.open();
    check('最後兩邊一致', await same());
    const data = await b.get();
    check('20 本的備註與標籤都在', Object.keys(books(data)).length === 20 && isIntact(data));
    check('名單、常用標籤與版本不變', LISTS_052.every(key => JSON.stringify(data.sync[key]) === JSON.stringify(DATA_052[key])));
    await a.update({ books: { 20: null } });
    await same();
    await b.open();
    await same();
    const result = await a.get();
    check('B 升級後，刪除的書與本機的過期資料都沒有出現', Object.keys(books(result)).length === 19 && isIntact(result, ['20']));
  }],

  ['0.5.2 的誤刪：搬移後在只載入一部分的待購清單觸發', async ({ a, b, same, check }) => {
    await a.set({ area: 'sync', items: DATA_052 });
    await same();
    await b.old052Wishlist(ids052); // 搬移前就開著的分頁
    await a.open();
    await same();
    await b.old052Revisit(['3']);
    await b.old052Wishlist(['3']); // 重新開啟的分頁
    await b.settle();
    await a.open();
    check('最後兩邊一致', await same());
    const data = await a.get();
    check('20 本的備註與標籤都在', Object.keys(books(data)).length === 20 && isIntact(data));
    check('常用標籤不變', JSON.stringify(data.sync.wishlistTagTemplates) === JSON.stringify(['常用']));
  }],

  ['0.5.2 在搬移後編輯：新版會併入，其他書不受影響', async ({ a, b, same, check, note }) => {
    await a.set({ area: 'sync', items: DATA_052 });
    await same();
    await b.old052Wishlist(ids052);
    await a.open();
    await same();
    await b.old052Save({ id: '1', note: '看到空白後重寫', tags: ['新標籤'] });
    await b.old052Save({ id: '30', note: '新書' });
    await same();
    await a.open();
    check('最後兩邊一致', await same());
    const data = await b.get();
    const book = books(data)['1'];
    check('同一本書的新舊備註與標籤都保留', ['備註1', '看到空白後重寫'].every(text => book?.n.includes(text)) && ['共用', '獨有', '新標籤'].every(tag => book?.t?.includes(tag)));
    check('新書已併入，其他書不變', books(data)['30']?.n === '新書' && isIntact(data, ['1']));
    note(`同一本書的備註為 ${JSON.stringify(book?.n)}`);
  }],

  ['已知限制：0.5.2 離線時編輯並誤刪，搬移後才連線', async ({ a, b, same, check, note }) => {
    await a.set({ area: 'sync', items: DATA_052 });
    await same();
    await b.offline(true);
    await b.old052Wishlist(['1', '2']); // 誤刪書 3～20
    await b.old052Save({ id: '1', note: '離線修改' });
    const offline = (await b.get()).sync.wishlistRemarks;
    check('對照：0.5.2 確實誤刪並改了備註', JSON.stringify(offline) === JSON.stringify({ 1: '離線修改', 2: '備註2' }));
    await a.open();
    await a.settle();
    await b.offline(false);
    check('最後兩邊一致', await same());
    await a.open();
    await same();
    const data = await a.get();
    check('誤刪沒有影響已搬移的書', isIntact(data, ['1']));
    check('書 1 至少保留原本的備註', books(data)['1']?.n.includes('備註1'));
    note(`離線修改的書 1 為 ${JSON.stringify(books(data)['1'])}`);
  }],

  ['新版離線搬移，0.5.2 先連線並改過備註', async ({ a, b, until, same, check, note }) => {
    await a.set({ area: 'sync', items: DATA_052 });
    await same();
    await a.offline(true);
    await a.open();
    await b.old052Wishlist(ids052);
    await b.old052Save({ id: '1', note: '先連線的修改', tags: ['共用', '獨有'] });
    await b.settle();
    await a.offline(false);
    await a.settle();
    await a.open();
    check('A 的備註完整', isIntact(await a.get(), ['1']));
    await flush(a, b, until);
    check('最後兩邊一致', await same());
    const data = await b.get();
    check('其他書不變', isIntact(data, ['1']));
    check('0.5.2 的修改沒有遺失', books(data)['1']?.n.includes('先連線的修改'));
    note(`書 1 為 ${JSON.stringify(books(data)['1'])}`);
  }],

  ['0.5.2 首次開啟設定頁，以本機舊資料覆蓋', async ({ a, b, same, check, note }) => {
    await a.set({ area: 'sync', items: DATA_052 });
    await b.set({ area: 'local', items: { wishlistRemarks: { 1: '備註1', 2: '本機舊內容', 20: '備註20' } } });
    await same();
    await a.open();
    await a.update({ books: { 20: null } });
    await same();
    await b.old052Options();
    check('對照：0.5.2 確實寫回本機舊資料', (await b.get()).sync.wishlistRemarks['20'] === '備註20');
    await same();
    await a.open();
    check('最後兩邊一致', await same());
    const data = await a.get();
    check('原本的備註都還在', isIntact(data, ['2', '20']) && books(data)['2']?.n.includes('備註2'));
    note(`內容不同的書 2 為 ${JSON.stringify(books(data)['2']?.n)}；已刪除的書 20 ${books(data)['20'] ? '重新出現' : '沒有出現'}`);
  }]
];
