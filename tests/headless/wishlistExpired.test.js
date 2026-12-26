// 逾期資料要等書單穩定 8 秒才刪除；獨立成檔以便與其他測試平行執行
const { useBrowser, getData, toBooks, waitUntil } = require('./harness');

const { openSite } = useBrowser();

const WISHLIST_URL = 'https://readmoo.com/checkout/cart#wishlist';
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n) => Date.now() - n * DAY;
// fixture 內有兩本書：12345、67890
const openWishlist = (sync) => openSite({ url: WISHLIST_URL, fixture: 'wishlist.html', sync: toBooks(sync) });

describe('離開待購清單滿 30 天', () => {
  test('離開滿 30 天才清除，並保留其獨有標籤', async () => {
    const page = await openWishlist({
      wishlistRemarks:   { '12345': '在清單中', '88888': '29 天', '99999': '31 天' },
      wishlistTags:      { '12345': ['奇幻'], '99999': ['舊標籤', '奇幻'] },
      wishlistRemovedAt: { '88888': daysAgo(29), '99999': daysAgo(31) }
    });
    // 刪除前需等待較久，確認書單已完整載入
    const data = await waitUntil(async () => {
      const d = await getData(page);
      return !('99999' in d.wishlistRemarks) && d;
    }, '逾期資料未清除', 12000);

    expect(data.wishlistRemarks).toEqual({ '12345': '在清單中', '88888': '29 天' });
    expect(data.wishlistTags).toEqual({ '12345': ['奇幻'] });
    expect(data.wishlistTagTemplates).toEqual(['舊標籤']);
    expect(Object.keys(data.wishlistRemovedAt)).toEqual(['88888']);
  });

  test('常用標籤已滿而無法保留獨有標籤時，不刪除該書', async () => {
    const page = await openWishlist({
      wishlistTags: { '99999': ['獨有標籤'.repeat(20)] }, wishlistRemovedAt: { '99999': daysAgo(31) },
      wishlistTagTemplates: Array.from({ length: 80 }, (_, i) => `${i}`.padStart(98, 'x'))
    });
    await page.evaluate(() => {
      const { updateBooks } = window.TEH;
      window.TEH.updateBooks = (build) => updateBooks(build).catch(e => { window.failedReason = e.reason; throw e; });
    });
    await page.waitForFunction(() => window.failedReason, { timeout: 12000 }); // 確認已嘗試清除
    await new Promise(r => setTimeout(r, 300)); // 驗證「不應發生」，需固定等待
    expect((await getData(page)).wishlistTags).toEqual({ '99999': ['獨有標籤'.repeat(20)] });
  });
});
