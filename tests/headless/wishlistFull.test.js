const { useBrowser, getSync, waitForSync, textsOf, retype } = require('./harness');

const { openSite } = useBrowser();

const EDITOR = '.teh-wishlist-remark-editor';
const openWishlist = (sync) => openSite({
  url: 'https://readmoo.com/checkout/cart#wishlist', fixture: 'wishlist.html', sync // 清單內有 12345、67890
});
const editFirst = async (page, text) => {
  await page.click('li.cart-list-item .teh-wishlist-remark-container');
  await retype(page, EDITOR, text);
  await page.click('.teh-wishlist-edit-actions .teh-btn-save');
};
const ago = (days) => Date.now() - days * 24 * 60 * 60 * 1000;

describe('同步空間不足時', () => {
  test('從最早離開清單的書籍開始清除，清單中的備註不受影響', async () => {
    const page = await openWishlist({
      wishlistRemarks:   { '67890': 'y'.repeat(2000), '1': 'a'.repeat(2900), '2': 'b'.repeat(2900) },
      wishlistTags:      { '2': ['舊標籤'] },
      wishlistRemovedAt: { '1': ago(1), '2': ago(20) }
    });
    await page.waitForSelector('.teh-wishlist-remark-container', { timeout: 5000 });
    await editFirst(page, 'z'.repeat(500));
    const data = await waitForSync(page, d => d.wishlistRemarks['12345']);

    expect(Object.keys(data.wishlistRemarks).sort()).toEqual(['1', '12345', '67890']);
    expect(data.wishlistTags).toEqual({});
    expect(data.wishlistTagTemplates).toEqual(['舊標籤']);
    expect(Object.keys(data.wishlistRemovedAt)).toEqual(['1']);
    expect((await textsOf(page, '.teh-toast')).join()).toContain('已清除 1 本');
  });

  test('標記尚未更新、但仍在清單中的書籍不會被清除', async () => {
    const sync = {
      wishlistRemarks: { '67890': 'y'.repeat(8000) }, wishlistRemovedAt: { '67890': ago(20) }
    };
    const page = await openWishlist(sync);
    await page.waitForSelector('.teh-wishlist-remark-container', { timeout: 5000 });
    await editFirst(page, 'z'.repeat(500));
    await page.waitForSelector('.teh-toast', { timeout: 5000 });
    expect((await getSync(page)).wishlistRemarks).toEqual(sync.wishlistRemarks);
    expect(await page.$(EDITOR)).not.toBeNull();
  });
});
