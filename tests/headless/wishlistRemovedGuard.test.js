// 驗證「不應發生」的情境，需固定等待超過 2 秒的確認時間；獨立成檔以便與其他測試平行執行
const { useBrowser, getSync, getData, toBooks } = require('./harness');

const { openSite } = useBrowser();

const WISHLIST_URL = 'https://readmoo.com/checkout/cart#wishlist';
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n) => Date.now() - n * DAY;
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const bookHtml = (id) => `
  <li class="cart-list-item">
    <a class="item-cover-link" href="https://readmoo.com/book/${id}"></a>
    <div class="item-detail-content"><div class="item-contributor-box">作者</div></div>
    <button class="btn-remove">移除</button>
  </li>`;

describe('離開待購清單的誤判防護', () => {
  test('清單尚在變動時不做標記', async () => {
    const page = await openSite({
      url: WISHLIST_URL,
      html: `<ul class="cart-list-item-list">${bookHtml('1')}</ul>`,
      sync: toBooks({ wishlistRemarks: { '1': 'a', '2': 'b' } })
    });
    await sleep(1000); // 模擬第二本書晚 1 秒載入
    await page.evaluate(html => document.querySelector('ul').insertAdjacentHTML('beforeend', html), bookHtml('2'));
    await sleep(3500); // 超過確認時間，驗證「不應發生」
    expect((await getData(page)).wishlistRemovedAt).toEqual({});
  });

  test('頁面抓不到任何 bookId 時不標記也不清除', async () => {
    const sync = toBooks({ wishlistRemarks: { '99999': '備註' }, wishlistRemovedAt: { '99999': daysAgo(31) } });
    const page = await openSite({
      url: WISHLIST_URL,
      html: '<ul class="cart-list-item-list"><li class="cart-list-item"><div class="item-detail-content"></div></li></ul>',
      sync
    });
    await sleep(3500); // 超過確認時間，驗證「不應發生」
    expect(await getSync(page)).toEqual(sync);
  });
});
