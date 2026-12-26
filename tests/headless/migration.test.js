const { useBrowser, getSync, getLocal, getData, waitUntil, waitForSync, waitForData, settle, textsOf, retype } = require('./harness');

const { openSite, openManagement } = useBrowser();

const entry = (name, note = '') => ({ name, note, tags: [] });
const OVERSIZED = [entry('放不下的作者', 'x'.repeat(9000))]; // 超過 sync 單一 key 8KB 上限

// 設定頁與 content script 都會觸發 local → sync 搬移，行為必須一致
describe.each([
  ['設定頁', (options) => openManagement({ ...options, waitForInit: false })],
  ['書店頁面', (options) => openSite({
    ...options, url: 'https://readmoo.com/contributor/1', html: '<h1>放不下的作者</h1>'
  })]
])('local → sync 一次性搬移（%s）', (_name, open) => {
  const isMigrated = async (page) => (await getLocal(page)).localToSyncMigrated === true;

  test('sync 為空時搬移所有舊資料', async () => {
    const local = {
      authorBlacklist: [entry('本機作者')],
      wishlistRemarks: { '1': '本機備註' },
      readmooAutoClosePreviewDialog: true
    };
    const page = await open({ local });
    await waitUntil(() => isMigrated(page), '未標記為完成');
    expect(await getData(page)).toMatchObject(local);
    expect(await getSync(page)).toMatchObject({ wb_1: { n: '本機備註' }, wishlistRemarks: {}, wishlistTags: {}, wishlistRemovedAt: {} });
  });

  test('與 sync 已有的資料逐筆合併，同一筆以 sync 為準', async () => {
    const page = await open({
      sync:  { schemaVersion: '0.2.0', authorBlacklist: [entry('作者', '新備註')], wishlistTags: {}, wishlistRemarks: { '1': '新' } },
      local: { authorBlacklist: [entry('作者', '舊備註'), entry('本機作者')], wishlistTags: { '1': ['a'] }, wishlistRemarks: { '1': '舊', '2': 'b' } }
    });
    await waitUntil(() => isMigrated(page), '未標記為完成');
    const data = await getData(page);
    expect(data.authorBlacklist).toEqual([entry('作者', '新備註'), entry('本機作者')]);
    expect(data.wishlistTags).toEqual({ '1': ['a'] }); // 新裝置會先寫入空的 wishlistTags，不可因此略過
    expect(data.wishlistRemarks).toEqual({ '1': '新', '2': 'b' });
  });

  test('部分資料放不進 sync 時，其餘照常搬移，且不標記完成以便重試', async () => {
    const local = { authorBlacklist: OVERSIZED, publisherBlacklist: [entry('出版社')], wishlistTags: { '1': ['a'] } };
    const page = await open({ local });
    await waitUntil(async () => (await getSync(page)).publisherBlacklist, '其餘資料未搬移');

    expect(await getData(page)).toEqual({
      publisherBlacklist: local.publisherBlacklist, wishlistRemarks: {}, wishlistTags: local.wishlistTags, wishlistRemovedAt: {}
    });
    const after = await getLocal(page);
    expect(after).toMatchObject(local);
    expect(after.localToSyncMigrated).toBeUndefined();
  });

  test('已完成搬移後不再讀取舊資料，避免刪除的條目復活', async () => {
    const page = await open({
      sync:  { schemaVersion: '0.2.0', wishlistTags: {}, authorBlacklist: [] },
      local: { localToSyncMigrated: true, authorBlacklist: [entry('已刪除的作者')] }
    });
    await new Promise(r => setTimeout(r, 300)); // 驗證「不應發生」，需固定等待
    expect(await getSync(page)).toEqual({ schemaVersion: '0.2.0', wishlistTags: {}, authorBlacklist: [] });
  });

  test('舊版搬移失敗卻標記完成（sync 沒有該 key）時，重新搬移', async () => {
    const page = await open({
      sync:  { schemaVersion: '0.2.0', wishlistTags: {}, authorBlacklist: [] },
      local: { localToSyncMigrated: true, wishlistRemarks: { '1': '救回的備註' }, authorBlacklist: [entry('已刪除的作者')] }
    });
    const data = await waitForData(page, d => d.wishlistRemarks['1']);
    expect(data.wishlistRemarks).toEqual({ '1': '救回的備註' });
    expect(data.authorBlacklist).toEqual([]);
    await waitUntil(() => isMigrated(page), '未標記為完成');
  });

  test('名單需要重新搬移時，過期的備註不會復活', async () => {
    const sync = { schemaVersion: '0.2.0', wishlistRemarks: {}, wishlistTags: {}, wishlistRemovedAt: {}, wb_1: { n: '新備註' } };
    const local = { localToSyncMigrated: true, authorBlacklist: OVERSIZED, wishlistRemarks: { '1': '舊', '2': '已刪除' } };
    const first = await open({ sync, local });
    await waitUntil(async () => (await getLocal(first)).localToSyncMigratedKeys, '未重新搬移');
    const second = await open({ sync: await getSync(first), local: await getLocal(first) });
    await new Promise(r => setTimeout(r, 300)); // 驗證「不應發生」，需固定等待
    expect((await getData(second)).wishlistRemarks).toEqual({ '1': '新備註' });
  });

  test('舊格式轉換後，舊版裝置寫入的內容立即併入', async () => {
    const page = await open({ sync: { schemaVersion: '0.2.0', wishlistRemarks: { '1': '甲' }, wishlistTags: { '1': ['a'] } } });
    await waitForSync(page, d => d.wb_1);
    await page.evaluate(() => chrome.storage.sync.applyRemote({ wishlistRemarks: { '1': '甲', '2': '舊版新增' } }));
    const sync = await waitForSync(page, d => d.wb_2);
    expect(sync).toMatchObject({ wb_1: { n: '甲', t: ['a'] }, wb_2: { n: '舊版新增' }, wishlistRemarks: {}, wishlistTags: {} });
  });
});

test('設定頁：名單搬移未完成時不執行 schema 遷移', async () => {
  const local = { authorBlacklist: OVERSIZED, publisherBlacklist: [entry('出版社')] };
  const page = await openManagement({ local, waitForInit: false });
  await page.waitForSelector('#pub-list .item-name', { timeout: 5000 });
  expect(await getSync(page)).toEqual({ publisherBlacklist: local.publisherBlacklist });
});

test('書店頁面：放不進 sync 的名單仍以本機資料標記', async () => {
  const page = await openSite({
    url: 'https://readmoo.com/contributor/1', html: '<h1>放不下的作者</h1>', local: { authorBlacklist: OVERSIZED }
  });
  await page.waitForSelector('h1.teh-blacklisted-text', { timeout: 5000 });
});

describe('舊資料超過 8KB、仍有部分留在本機時', () => {
  const WISHLIST_URL = 'https://readmoo.com/checkout/cart#wishlist';
  const EDITOR = '.teh-wishlist-remark-editor';
  const filler = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [String(900000 + i), '備註內容'.repeat(6) + i]));
  const remarks = { ...filler, '12345': '備註甲', '67890': '備註乙' };
  const authors = Array.from({ length: 200 }, (_, i) => entry(`作者${i}`, '備註備註備註'));

  // 以同一份 storage 內容重新開啟，模擬重新載入
  const reopen = async (page, open) => open({ sync: await getSync(page), local: await getLocal(page) });
  const openWishlist = (options) => openSite({ ...options, url: WISHLIST_URL, fixture: 'wishlist.html' });
  const shownRemarks = (page) => textsOf(page, '.teh-wishlist-remark-text');
  const waitForRemarks = (page, expected) => waitUntil(
    async () => JSON.stringify(await shownRemarks(page)) === JSON.stringify(expected), `備註未顯示為 ${expected}`
  );
  const editFirst = async (page, text) => {
    await page.click('li.cart-list-item .teh-wishlist-remark-container');
    await retype(page, EDITOR, text);
    await page.click('.teh-wishlist-edit-actions .teh-btn-save');
    await page.waitForSelector(EDITOR, { hidden: true, timeout: 5000 });
  };

  test('書店頁面：全部備註一次搬完，編輯與移除只影響該書', async () => {
    const page = await openWishlist({ local: { wishlistRemarks: remarks } });
    await waitForRemarks(page, ['備註甲', '備註乙']);
    expect((await getData(page)).wishlistRemarks).toEqual(remarks);
    await editFirst(page, '改過');
    await waitForRemarks(page, ['改過', '備註乙']);

    const page2 = await reopen(page, openWishlist);
    await waitForRemarks(page2, ['改過', '備註乙']);
    await page2.click('li.cart-list-item .btn-remove');
    await waitForRemarks(page2, ['', '備註乙']);

    const page3 = await reopen(page2, openWishlist);
    await waitForRemarks(page3, ['', '備註乙']);
    expect((await getData(page3)).wishlistRemarks).toEqual({ ...filler, '67890': '備註乙' });
  });

  test('設定頁：顯示完整名單與提示，新增、刪除後重新載入都不遺失', async () => {
    const open = (options) => openManagement({ ...options, waitForInit: false });
    const names = (page) => textsOf(page, '#author-list .item-name');
    const waitForCount = (page, n) => waitUntil(async () => (await names(page)).length === n, `名單不是 ${n} 筆`);

    const page = await open({ local: { authorBlacklist: authors } });
    await waitForCount(page, 200);
    await page.waitForSelector('#local-data-notice:not([hidden])', { timeout: 5000 });
    await page.click('button[data-target="section-author-black"]');
    await page.type('#author-input', '新作者');
    await page.click('#add-author');
    await waitForCount(page, 201);
    await page.click('#author-list li:last-child .delete-btn');
    await waitForCount(page, 200);

    const page2 = await reopen(page, open);
    await waitForCount(page2, 200);
    expect((await names(page2)).sort()).toEqual([...(await names(page))].sort());
    expect(await names(page2)).toContain('新作者');
  });

  test('設定頁：標籤重命名不影響留在本機的條目', async () => {
    const page = await openManagement({
      waitForInit: false, local: { authorBlacklist: authors, publisherBlacklist: [{ name: '出版社', note: '', tags: ['舊'] }] }
    });
    await waitUntil(async () => (await textsOf(page, '#author-list .item-name')).length === 200, '名單未顯示');
    await page.evaluate(() => renameListTag('舊', '新'));
    await waitForSync(page, d => d.publisherBlacklist?.[0].tags[0] === '新');
    const data = await page.evaluate(() => window.TEH.readSync(['authorBlacklist']));
    expect(data.authorBlacklist).toHaveLength(200);
  });

  test('設定頁：匯入備份會取代留在本機的舊資料', async () => {
    const page = await openManagement({ waitForInit: false, local: { authorBlacklist: authors } });
    await waitUntil(async () => (await textsOf(page, '#author-list .item-name')).length === 200, '名單未顯示');
    await page.evaluate(() => handleImport(new File(['{"authorBlacklist":[{"name":"還原"}]}'], 'b.json')));
    await waitUntil(async () => (await textsOf(page, '#author-list .item-name')).join() === '還原', '名單未還原');
    expect(await page.evaluate(() => window.TEH.getLeftovers(['authorBlacklist']))).toEqual({});
  });
});

test('設定頁：名單搬移未完成時匯入備份，不標記 schema 遷移完成', async () => {
  const page = await openManagement({ waitForInit: false, local: { authorBlacklist: [{ name: '放不下', note: 'x'.repeat(9000) }] } });
  await page.waitForSelector('#author-list .item-name', { timeout: 5000 });
  await page.evaluate(() => handleImport(new File(['{"publisherBlacklist":[{"name":"還原"}]}'], 'b.json')));
  await waitUntil(() => page.dialogs.length === 2, '匯入結果未出現');
  const sync = await getSync(page);
  expect(sync.publisherBlacklist).toEqual([{ name: '還原' }]);
  expect(sync).not.toHaveProperty('schemaVersion');
});

describe('首次搬移的提示', () => {
  const sync = { schemaVersion: '0.2.0', wishlistRemarks: { '1': '甲' } };
  const openStore = (options) => openSite({ ...options, url: 'https://readmoo.com/contributor/1', html: '<h1>作者</h1>' });

  test('書店頁面顯示一次，重新載入後不再顯示', async () => {
    const page = await openStore({ sync });
    await page.waitForSelector('.teh-toast', { timeout: 5000 });
    expect((await textsOf(page, '.teh-toast')).join()).toContain('備註格式已更新');

    const page2 = await openStore({ sync: await getSync(page), local: await getLocal(page) });
    await settle();
    expect(await page2.$('.teh-toast')).toBeNull();
  });

  test('設定頁顯示提示；沒有舊資料時不顯示', async () => {
    const page = await openManagement({ sync });
    await page.waitForSelector('#migration-notice:not([hidden])', { timeout: 5000 });
    const page2 = await openManagement({ sync: { schemaVersion: '0.2.0' } });
    expect(await page2.$eval('#migration-notice', el => el.hidden)).toBe(true);
  });
});

test('readSync 與 writeSync 拒絕舊格式的書籍 key', async () => {
  const page = await openManagement();
  const errors = await page.evaluate(() => Promise.all([
    window.TEH.readSync(['wishlistRemarks']), window.TEH.writeSync({ wishlistTags: {} })
  ].map(p => p.then(() => null, e => e.name))));
  expect(errors).toEqual(['TypeError', 'TypeError']);
});
