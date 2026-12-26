const { useBrowser, settle, textsOf, waitUntil } = require('./harness');

const { openSite } = useBrowser();

describe('Readmoo 價格試算', () => {
  test('待購清單：依售價顯示最優價格，停售不顯示，頁面變動後不重複', async () => {
    const page = await openSite({
      url: 'https://readmoo.com/checkout/cart#wishlist',
      fixture: 'wishlist_prices.html'
    });
    await page.waitForSelector('.teh-best-price-hint', { timeout: 5000 });
    const hints = () => page.$$eval('li.cart-list-item', items => items.map(li => [
      li.dataset.tehBookId,
      [...li.querySelectorAll('.item-price-box__main > .teh-best-price-hint')].map(el => el.textContent)
    ]));
    const expected = [
      ['11111', ['↳ 75折: 224']],
      ['22222', ['↳ -50: 100']], // 特價 150（原價 200）以特價計算
      ['33333', []]              // 停止銷售
    ];
    expect(await hints()).toEqual(expected);

    await page.evaluate(() => document.body.appendChild(document.createElement('div')));
    await settle();
    expect(await hints()).toEqual(expected);
  });

  const detail = (extra = '') => `
    <div class="book-detail-info">
      <div class="price">電子書售價 <strong itemprop="price">NT$ 299</strong></div>
      ${extra}
    </div>`;
  const openBook = (html) => openSite({ url: 'https://readmoo.com/book/1', html });

  test('詳情頁：下拉選單列出四種方案並標示最佳', async () => {
    const page = await openBook(detail('<button>領書額度兌換</button>'));
    await page.waitForSelector('.teh-best-option-btn', { timeout: 5000 });
    expect(await textsOf(page, '.teh-price-dropdown li')).toEqual([
      '75折: 224 (最佳)', '8折: 239', '-50: 249', '領書額度 2 點 ($334)'
    ]);

    const isOpen = () => page.$eval('.teh-price-dropdown', el => getComputedStyle(el).display !== 'none');
    expect(await isOpen()).toBe(false);
    await page.click('.teh-best-option-btn');
    expect(await isOpen()).toBe(true);
    await page.evaluate(() => document.body.click());
    expect(await isOpen()).toBe(false);
  });

  test('詳情頁：領書額度按鈕停用時不列出領書方案', async () => {
    const page = await openBook(detail('<button disabled>領書額度兌換</button>'));
    await page.waitForSelector('.teh-best-option-btn', { timeout: 5000 });
    expect(await textsOf(page, '.teh-price-dropdown li')).toEqual([
      '75折: 224 (最佳)', '8折: 239', '-50: 249'
    ]);
  });

  test('詳情頁：停用的領書按鈕較晚出現時，移除領書方案', async () => {
    const page = await openBook(detail());
    await page.waitForSelector('.teh-best-option-btn', { timeout: 5000 });
    expect(await textsOf(page, '.teh-price-dropdown li')).toHaveLength(4);

    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<button disabled>領書額度兌換</button>'));
    await waitUntil(async () => (await textsOf(page, '.teh-price-dropdown li')).length === 3, '選單未更新');
    expect((await page.$$('.teh-price-helper-container')).length).toBe(1);
  });

  test('詳情頁：獨家優惠說明較晚出現時，移除試算', async () => {
    const page = await openBook(detail());
    await page.waitForSelector('.teh-best-option-btn', { timeout: 5000 });
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div class="promotion-rule">不再適用其他優惠</div>'));
    await page.waitForSelector('.teh-price-helper-container', { hidden: true, timeout: 5000 });
  });

  // 記錄試算被移除的次數，用來偵測反覆重建
  const countRemovals = (page) => page.evaluate(() => {
    window.removals = 0;
    new MutationObserver(records => records.forEach(r => r.removedNodes.forEach(n => {
      if (n.className?.startsWith?.('teh-')) window.removals++;
    }))).observe(document.body, { childList: true, subtree: true });
  });

  test.each([
    ['一般頁面', detail()],
    ['價格區塊互相包含', '<div class="panel-body"><div>電子書售價 <br>199<div class="price">電子書：<strong>299</strong></div></div></div>']
  ])('內容未變時不重建（%s）', async (_name, html) => {
    const page = await openBook(html);
    await page.waitForSelector('.teh-best-option-btn', { timeout: 5000 });
    await countRemovals(page);
    await page.evaluate(() => document.body.appendChild(document.createElement('div')));
    await settle();
    expect(await page.evaluate(() => window.removals)).toBe(0);
  });

  test('活動頁宣傳卡片：顯示試算', async () => {
    const page = await openSite({
      url: 'https://readmoo.com/campaign/x', html: '<div class="panel-body"><div>電子書售價 <br>199</div></div>'
    });
    await page.waitForSelector('.panel-body .teh-best-option-btn', { timeout: 5000 });
    expect((await textsOf(page, '.teh-price-dropdown li'))[0]).toBe('75折: 149 (最佳)');
  });

  // 結構取自 2026-12-26 的真實活動頁；首頁的書籍卡片也是相同寫法
  const card = `<li class="listItem-box"><h4><a>書名</a></h4><div class="price-info">
    <span class="bg-danger">85折</span><span class="price our-price">電子書 NT$ <strong>259</strong></span></div></li>`;

  test('活動頁書籍列表：標籤放在價格之後，頁面變動後不重複', async () => {
    const page = await openSite({ url: 'https://readmoo.com/campaign/2026/12/x/index', html: `<ul>${card}</ul>` });
    await page.waitForSelector('.price-info > .price + .teh-best-price-hint', { timeout: 5000 });
    await countRemovals(page);
    await page.evaluate(() => document.body.appendChild(document.createElement('div')));
    await settle();
    expect(await textsOf(page, '.teh-best-price-hint')).toEqual(['↳ 75折: 194']);
    expect(await page.evaluate(() => window.removals)).toBe(0);
  });

  test('首頁的書籍卡片不顯示試算', async () => {
    const page = await openSite({ url: 'https://readmoo.com/', html: `<ul>${card}</ul>` });
    await settle();
    expect(await page.$('.teh-best-price-hint')).toBeNull();
  });

  test('待購清單：書籍改為停止銷售時移除提示，其他書不受影響', async () => {
    const page = await openSite({ url: 'https://readmoo.com/checkout/cart#wishlist', fixture: 'wishlist_prices.html' });
    await waitUntil(async () => (await page.$$('.teh-best-price-hint')).length === 2, '提示未顯示');
    await page.evaluate(() => {
      const span = document.createElement('span');
      span.className = 'text-attention';
      span.textContent = '停止銷售';
      document.querySelector('li.cart-list-item').appendChild(span);
    });
    await waitUntil(async () => (await page.$$('.teh-best-price-hint')).length === 1, '提示未移除');
  });

  test('詳情頁：限時獨家優惠不顯示試算', async () => {
    const page = await openBook(detail('<div class="promotion-rule">不再適用其他優惠</div>'));
    await settle();
    expect(await page.$('.teh-price-helper-container')).toBeNull();
  });
});
