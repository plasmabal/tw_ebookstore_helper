describe('Readmoo 價格試算與領書額度適用性測試', () => {
  let page;

  beforeEach(async () => {
    page = await global.browser.newPage();
  });

  afterEach(async () => {
    if (page && !page.isClosed()) {
      await page.close();
    }
  });

  const getDropdownText = async () => {
    await page.waitForSelector('.teh-best-option-btn', { timeout: 5000 });
    // 讀墨會在全新的 Chrome 顯示全畫面的訂閱通知提示並擋住按鈕，因此直接觸發點擊
    await page.$eval('.teh-best-option-btn', el => el.click());
    await page.waitForSelector('.teh-price-dropdown', { timeout: 5000 });
    return await page.evaluate(() => {
      return document.querySelector('.teh-price-dropdown').innerText;
    });
  };

  test('1. 不適用領書額度的書籍 (套書): 應該排除領書選項', async () => {
    // 丹．布朗【羅柏．蘭登系列】紀念套書
    await page.goto('https://readmoo.com/book/210470620000101', { waitUntil: 'networkidle2' });

    const dropdownText = await getDropdownText();
    expect(dropdownText).not.toContain('領書額度');
    expect(dropdownText).toContain('75折');
  });

  test('2. 適用領書額度的一般書籍: 應該保留領書選項', async () => {
    // 中國製造：從躺平、小粉紅到正能量...
    await page.goto('https://readmoo.com/book/210469196000101', { waitUntil: 'networkidle2' });

    const dropdownText = await getDropdownText();
    expect(dropdownText).toContain('領書額度');
    expect(dropdownText).toContain('75折');
  });

  test('3. 每日特惠書列表: 顯示試算標籤', async () => {
    await page.goto('https://readmoo.com/campaign/specialoffer/index', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.listItem-box .teh-best-price-hint', { timeout: 15000 });
  });

  test('4. 活動頁書籍列表: 顯示試算標籤', async () => {
    // 活動會結束，因此從首頁找目前的活動，取第一個有書籍列表的
    await page.goto('https://readmoo.com/', { waitUntil: 'domcontentloaded' });
    const urls = await page.$$eval('a[href*="/campaign/20"]', els =>
      [...new Set(els.map(a => a.href.split('?')[0]).filter(url => url.endsWith('/index')))].slice(0, 6));
    for (const url of urls) {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      if (await page.$('.listItem-box .price')) {
        await page.waitForSelector('.listItem-box .teh-best-price-hint', { timeout: 10000 });
        return;
      }
    }
    throw new Error(`找不到有書籍列表的活動頁：${urls.join(', ')}`);
  }, 60000);
});
