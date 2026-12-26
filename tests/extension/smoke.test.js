/**
 * 真 Chrome + 真擴充功能的最小驗證。會搶 focus，只放 headless 組測不到的項目：
 * manifest 注入、isolated world、跨分頁同步、真實的 storage 行為。
 */
const fs = require('fs');
const path = require('path');
const testData = require('../testData.json');
const { setStorage } = require('../helpers');
const { describeStorageContract } = require('../storageContract');

const optionsUrl = () => `chrome-extension://${global.EXTENSION_ID}/management.html`;

describe('擴充功能 smoke test', () => {
  let page;
  beforeEach(async () => { page = await global.browser.newPage(); });
  afterEach(async () => { if (page && !page.isClosed()) await page.close(); });

  test('manifest 會將 content scripts 注入讀墨，即時反映其他分頁的變更，並可儲存備註', async () => {
    await setStorage({ ...testData, wishlistRemarks: { '11111': '初始備註' } });

    const body = fs.readFileSync(path.join(__dirname, '../fixtures/wishlist_prices.html'), 'utf8');
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (request.isNavigationRequest()) request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body });
      else request.abort();
    });
    await page.goto('https://readmoo.com/checkout/cart#wishlist', { waitUntil: 'domcontentloaded' });

    const waitForRemark = (text) => page.waitForFunction(
      (t) => document.querySelector('.teh-wishlist-remark-text')?.textContent === t, { timeout: 5000 }, text
    );
    await waitForRemark('初始備註'); // 舊格式的資料會搬移後顯示
    expect(await page.$$eval('.teh-best-price-hint', els => els.map(el => el.textContent)))
      .toEqual(['↳ 75折: 224', '↳ -50: 100']);

    await setStorage({ wb_11111: { n: '其他分頁的更新' } });
    await waitForRemark('其他分頁的更新');

    // 從頁面編輯並儲存（驗證 Web Locks 在 content script 環境可用）
    await page.click('.teh-wishlist-remark-container');
    await page.$eval('.teh-wishlist-remark-editor', el => { el.value = '從頁面儲存'; });
    await page.click('.teh-wishlist-edit-actions .teh-btn-save');
    await waitForRemark('從頁面儲存');
  });

  test('設定頁可載入並顯示名單', async () => {
    await setStorage(testData);
    await page.goto(optionsUrl());
    await page.waitForFunction(
      () => document.querySelector('#pub-list .item-name')?.textContent === '典石成金工作室', { timeout: 5000 }
    );
  });
});

describeStorageContract(async () => {
  const page = await global.browser.newPage();
  // popup.html 不會自行讀寫 storage，不干擾契約測試
  await page.goto(`chrome-extension://${global.EXTENSION_ID}/popup.html`);
  return page;
});
