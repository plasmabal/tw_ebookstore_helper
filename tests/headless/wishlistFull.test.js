const { useBrowser, getSync, getData, toBooks, waitUntil, waitForData, textsOf, retype } = require('./harness');

const { openSite, openManagement } = useBrowser();

const EDITOR = '.teh-wishlist-remark-editor';
const DAY = 24 * 60 * 60 * 1000;
const openWishlist = async (sync) => {
  const page = await openSite({
    url: 'https://readmoo.com/checkout/cart#wishlist', fixture: 'wishlist.html', sync // 清單內有 12345、67890
  });
  await page.waitForSelector('.teh-wishlist-remark-container', { timeout: 5000 });
  return page;
};
const editFirst = async (page, text) => {
  await page.click('li.cart-list-item .teh-wishlist-remark-container');
  await retype(page, EDITOR, text);
  await page.click('.teh-wishlist-edit-actions .teh-btn-save');
};
const toastOf = async (page) => {
  await page.waitForSelector('.teh-toast', { timeout: 5000 });
  return (await textsOf(page, '.teh-toast')).join();
};
/** n 本已離開清單 1 天的書，每本 note 的長度為 length */
const filler = (n, length = 1) => Object.fromEntries(Array.from({ length: n }, (_, i) => [String(900000 + i), 'x'.repeat(length)]));
const markRemoved = (remarks, since = Date.now() - DAY) => Object.fromEntries(Object.keys(remarks).map(id => [id, since]));

describe('同步空間已滿時', () => {
  test('達 490 本時拒絕新增並保留輸入內容，既有資料不變；刪除一本後可以儲存', async () => {
    const remarks = { ...filler(489), '67890': '備註乙' };
    const page = await openWishlist(toBooks({ wishlistRemarks: remarks, wishlistRemovedAt: markRemoved(filler(489)) }));
    await editFirst(page, '新備註');
    expect(await toastOf(page)).toContain('同步空間已滿');
    expect(await page.$eval(EDITOR, el => el.value)).toBe('新備註');
    expect((await getData(page)).wishlistRemarks).toEqual(remarks);

    await page.click('li[data-teh-book-id="67890"] .btn-remove');
    await waitForData(page, d => !('67890' in d.wishlistRemarks));
    await page.click('.teh-wishlist-edit-actions .teh-btn-save');
    const data = await waitForData(page, d => d.wishlistRemarks['12345']);
    expect(data.wishlistRemarks).toEqual({ ...filler(489), '12345': '新備註' });
  });

  test('常用標籤放不下時仍可移除書籍', async () => {
    const templates = Array.from({ length: 80 }, (_, i) => `${i}`.padStart(98, 'x')); // 接近單一 key 上限
    const page = await openWishlist(toBooks({
      wishlistTags: { '12345': ['限定'.repeat(100)] }, wishlistTagTemplates: templates
    }));
    await page.click('li.cart-list-item .btn-remove');
    const data = await waitForData(page, d => !('12345' in d.wishlistTags));
    expect(data.wishlistTagTemplates).toEqual(templates);
  });

  test('其他裝置同步後超過 Chrome 上限時，仍可逐本移除', async () => {
    const page = await openWishlist(toBooks({ wishlistRemarks: { '12345': '甲', '67890': '乙' }, wishlistTags: { '12345': ['限定'] } }));
    const extra = toBooks({ wishlistRemarks: filler(600) });
    await page.evaluate(items => chrome.storage.sync.applyRemote(items), extra);
    await page.click('li.cart-list-item .btn-remove');
    const data = await waitForData(page, d => !('12345' in d.wishlistRemarks));
    expect(data.wishlistRemarks).toEqual({ ...filler(600), '67890': '乙' });
  });
});

describe('放不下而尚未搬移的書', () => {
  const LONG = 'x'.repeat(9000);
  const local = { wishlistRemarks: { '12345': LONG, '67890': '備註乙' } };

  test('照常顯示、不影響其他書，縮短後完成搬移', async () => {
    const page = await openSite({
      url: 'https://readmoo.com/checkout/cart#wishlist', fixture: 'wishlist.html', local
    });
    await waitUntil(async () => (await textsOf(page, '.teh-wishlist-remark-text'))[0] === LONG, '備註未顯示');
    expect((await getData(page)).wishlistRemarks).toEqual({ '67890': '備註乙' });

    await editFirst(page, '縮短');
    const data = await waitForData(page, d => d.wishlistRemarks['12345']);
    expect(data.wishlistRemarks).toEqual({ '12345': '縮短', '67890': '備註乙' });
  });

  test('設定頁顯示本數，處理後提示消失；匯出的備份包含這些書', async () => {
    const page = await openManagement({ local });
    const NOTICE = '#unsynced-books-notice';
    await page.waitForSelector(`${NOTICE}:not([hidden])`, { timeout: 5000 });
    expect((await textsOf(page, NOTICE)).join()).toContain('1 本');

    const exported = await page.evaluate(async () => {
      let blob;
      URL.createObjectURL = (b) => { blob = b; return 'blob:test'; };
      HTMLAnchorElement.prototype.click = () => {};
      await exportData();
      return JSON.parse(await blob.text());
    });
    expect(exported.wishlistRemarks).toEqual(local.wishlistRemarks);

    await page.evaluate(() => window.TEH.updateBooks(() => ({ books: { '12345': null } })));
    await waitUntil(() => page.$eval(NOTICE, el => el.hidden), '提示未消失');
  });
});

describe('設定頁：有放不下的書時', () => {
  const local = { wishlistRemarks: { '1': 'x'.repeat(9000) }, wishlistTags: { '1': ['甲'], '2': ['甲', '乙'] } };
  const viewOf = (page) => page.evaluate(async () => (await window.TEH.readBooks()).data);
  const importJson = async (page, data) => {
    const count = page.dialogs.length;
    await page.evaluate(text => handleImport(new File([text], 'b.json')), JSON.stringify(data));
    await waitUntil(() => page.dialogs.length === count + 2, '匯入結果未出現');
    return page.dialogs.at(-1);
  };

  test('刪除標籤套用到所有書', async () => {
    const page = await openManagement({ local });
    await page.evaluate(() => deleteWishlistTag('甲'));
    const data = await viewOf(page);
    expect(page.dialogs).toEqual([]);
    expect(data.wishlistTags).toEqual({ '2': ['乙'] });
    expect(data.wishlistRemarks).toEqual(local.wishlistRemarks);
  });

  test('可匯入只含標籤的備份，也可匯回剛匯出的完整備份', async () => {
    const page = await openManagement({ local });
    expect(await importJson(page, { wishlistTags: { '2': ['新'] } })).toContain('成功');
    let data = await viewOf(page);
    expect([data.wishlistRemarks, data.wishlistTags]).toEqual([local.wishlistRemarks, { '2': ['新'] }]);

    expect(await importJson(page, { wishlistRemarks: { ...local.wishlistRemarks, '2': '新增' }, wishlistTags: { '2': ['新'] } })).toContain('成功');
    data = await viewOf(page);
    expect([data.wishlistRemarks, data.wishlistTags]).toEqual([{ ...local.wishlistRemarks, '2': '新增' }, { '2': ['新'] }]);
  });
});

test('設定頁：常用標籤留在本機時，仍可刪除與改名', async () => {
  const templates = Array.from({ length: 600 }, (_, i) => `常用標籤${i}`);
  const page = await openManagement({ local: { wishlistTagTemplates: templates }, waitForInit: false });
  await page.waitForSelector('#local-data-notice:not([hidden])', { timeout: 5000 });
  await page.evaluate(async () => { await deleteWishlistTag('常用標籤0'); await renameWishlistTag('常用標籤1', '改名'); });
  const { wishlistTagTemplates: result } = await page.evaluate(() => window.TEH.readSync(['wishlistTagTemplates']));
  expect(result).toHaveLength(599);
  expect(result).toContain('改名');
  expect(result).not.toContain('常用標籤0');
  expect(result).not.toContain('常用標籤1');
});

test('設定頁：超過 Chrome 上限時刪除標籤，先刪除只有該標籤的書並提示', async () => {
  const seed = { ...toBooks({ wishlistRemarks: filler(520) }), wb_1: { t: ['甲'] }, wb_2: { n: '保留', t: ['甲'] }, wishlistTagTemplates: ['甲'] };
  const page = await openManagement({ sync: { schemaVersion: '0.2.0' } });
  await page.evaluate(items => chrome.storage.sync.applyRemote(items), seed);
  await page.evaluate(() => deleteWishlistTag('甲'));
  const sync = await getSync(page);
  expect(sync).not.toHaveProperty('wb_1');
  expect(sync.wb_2).toEqual({ n: '保留', t: ['甲'] });
  expect(page.dialogs).toHaveLength(1);
  expect(page.dialogs[0]).toContain('1 本');
});

describe('設定頁：空間不足', () => {
  test('標籤改名後放不下時顯示錯誤且不寫入', async () => {
    const sync = toBooks({ schemaVersion: '0.2.0', wishlistRemarks: { '1': 'x'.repeat(8110) }, wishlistTags: { '1': ['舊'], '2': ['舊'] } });
    const page = await openManagement({ sync });
    await page.click('button[data-target="section-wishlist-tags"]');
    await page.waitForSelector('#wishlist-tag-manager .btn-tag-rename', { timeout: 5000 });
    await page.click('#wishlist-tag-manager .btn-tag-rename');
    await retype(page, '.tag-rename-input', '新'.repeat(20)); // 輸入框的長度上限
    await page.click('.btn-tag-rename-confirm');
    await waitUntil(() => page.dialogs.length, 'alert 未出現');
    expect(page.dialogs[0]).toContain('儲存失敗');
    expect(await textsOf(page, '.tag-manager-name')).toEqual(['舊']);
    expect(await getSync(page)).toEqual(sync);
  });
});
