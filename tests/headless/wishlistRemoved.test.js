const { useBrowser, waitUntil, waitForSync, textsOf } = require('./harness');

const { openSite } = useBrowser();

const WISHLIST_URL = 'https://readmoo.com/checkout/cart#wishlist';
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n) => Date.now() - n * DAY;
const bookHtml = (id) => `
  <li class="cart-list-item">
    <a class="item-cover-link" href="https://readmoo.com/book/${id}"></a>
    <div class="item-detail-content"><div class="item-contributor-box">作者</div></div>
    <button class="btn-remove">移除</button>
  </li>`;

// fixture 內有兩本書：12345、67890
const openWishlist = (sync) => openSite({ url: WISHLIST_URL, fixture: 'wishlist.html', sync });

describe('離開待購清單的書籍', () => {
  test('離開清單的書籍只標記時間，資料保留，且其標籤不列入篩選列', async () => {
    const sync = {
      wishlistRemarks: { '12345': '在清單中', '99999': '離開清單' },
      wishlistTags:    { '12345': ['奇幻'], '99999': ['舊標籤'] }
    };
    const page = await openWishlist(sync);
    const data = await waitForSync(page, d => d.wishlistRemovedAt);

    expect(Object.keys(data.wishlistRemovedAt)).toEqual(['99999']);
    expect(Math.abs(Date.now() - data.wishlistRemovedAt['99999'])).toBeLessThan(10000);
    expect(data).toMatchObject(sync);
    await waitUntil(async () => (await textsOf(page, '.teh-filter-tag')).length === 1, '篩選列未更新');
    expect(await textsOf(page, '.teh-filter-tag')).toEqual(['奇幻']);
  });

  test('離開滿 30 天才清除，並保留其獨有標籤', async () => {
    const page = await openWishlist({
      wishlistRemarks:   { '12345': '在清單中', '88888': '29 天', '99999': '31 天' },
      wishlistTags:      { '12345': ['奇幻'], '99999': ['舊標籤', '奇幻'] },
      wishlistRemovedAt: { '88888': daysAgo(29), '99999': daysAgo(31) }
    });
    const data = await waitForSync(page, d => !('99999' in d.wishlistRemarks));

    expect(data.wishlistRemarks).toEqual({ '12345': '在清單中', '88888': '29 天' });
    expect(data.wishlistTags).toEqual({ '12345': ['奇幻'] });
    expect(data.wishlistTagTemplates).toEqual(['舊標籤']);
    expect(Object.keys(data.wishlistRemovedAt)).toEqual(['88888']);
  });

  test('較晚才渲染出來的書籍會取消標記，備註不受影響', async () => {
    const page = await openSite({
      url: WISHLIST_URL,
      html: `<ul class="cart-list-item-list">${bookHtml('1')}</ul>`,
      sync: { wishlistRemarks: { '1': 'a', '2': '慢載入的書' } }
    });
    await waitForSync(page, d => d.wishlistRemovedAt?.['2']);

    await page.evaluate(html => document.querySelector('ul').insertAdjacentHTML('beforeend', html), bookHtml('2'));
    const data = await waitForSync(page, d => !d.wishlistRemovedAt['2']);
    expect(data.wishlistRemarks).toEqual({ '1': 'a', '2': '慢載入的書' });
  });
});
