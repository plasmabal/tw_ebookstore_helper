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

describe('設定頁：空間不足', () => {
  test('標籤改名後放不下時顯示錯誤且不寫入', async () => {
    const sync = toBooks({ schemaVersion: '0.2.0', wishlistRemarks: { '1': 'x'.repeat(8000) }, wishlistTags: { '1': ['舊'], '2': ['舊'] } });
    const page = await openManagement({ sync });
    await page.evaluate(() => renameWishlistTag('舊', '新'.repeat(100)));
    await waitUntil(() => page.dialogs.length, 'alert 未出現');
    expect(page.dialogs[0]).toContain('儲存失敗');
    expect(await getSync(page)).toEqual(sync);
  });
});
