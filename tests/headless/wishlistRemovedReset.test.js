// 書單較晚載入或切換頁面的情境，需固定等待；獨立成檔以便與其他測試平行執行
const { useBrowser, getData, toBooks, waitForData } = require('./harness');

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

describe('離開待購清單的重新比對', () => {
  test('標記已逾期、但書籍較晚才載入時，不刪除資料並取消標記', async () => {
    const page = await openSite({
      url: WISHLIST_URL,
      html: `<ul class="cart-list-item-list">${bookHtml('1')}</ul>`,
      sync: toBooks({ wishlistRemarks: { '1': 'a', '2': '重新加入的書' }, wishlistRemovedAt: { '2': daysAgo(31) } })
    });
    await sleep(4000); // 已超過標記時間（2 秒），尚未到刪除時間（8 秒）
    await page.evaluate(html => document.querySelector('ul').insertAdjacentHTML('beforeend', html), bookHtml('2'));
    const data = await waitForData(page, d => !d.wishlistRemovedAt['2']);
    expect(data.wishlistRemarks).toEqual({ '1': 'a', '2': '重新加入的書' });
  });

  test('離開待購清單頁後不處理，返回時重新比對', async () => {
    const page = await openSite({
      url: WISHLIST_URL,
      html: `<ul class="cart-list-item-list">${bookHtml('1')}</ul>`,
      sync: toBooks({ wishlistRemarks: { '1': 'a', '2': 'b' } })
    });
    await page.waitForSelector('.teh-wishlist-remark-container', { timeout: 5000 });
    await page.evaluate(() => { window.location.hash = '#cart'; });
    await sleep(3000); // 超過確認時間，驗證「不應發生」
    expect((await getData(page)).wishlistRemovedAt).toEqual({});
    await page.evaluate(() => { window.location.hash = '#wishlist'; });
    await waitForData(page, d => d.wishlistRemovedAt['2']);
  });
});
