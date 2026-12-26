const baseData = require('./testData.json');

const testData = {
  ...baseData,
  publisherWhitelist: [...baseData.publisherWhitelist, { name: '奇幻基地', note: '測試資料 (Kobo)', tags: [] }]
};

describe('Kobo 黑白名單 E2E 測試', () => {
  jest.setTimeout(60000);
  let page;

  beforeAll(async () => {
    const EXTENSION_ID = global.EXTENSION_ID;
    const setupPage = await global.browser.newPage();
    await setupPage.goto(`chrome-extension://${EXTENSION_ID}/management.html`);
    await setupPage.evaluate(async (data) => {
      return new Promise(resolve => chrome.storage.sync.set(data, resolve));
    }, testData);
    await setupPage.close();
  });

  beforeEach(async () => {
    page = await global.browser.newPage();
  });

  afterEach(async () => {
    if (page && !page.isClosed()) {
      await page.close();
    }
  });

  // 搜尋頁有時很久才觸發 DOMContentLoaded（第三方腳本拖住），因此不等載入事件，只看標記是否出現
  const open = (url) => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(e => {
    if (e.name !== 'TimeoutError') throw e;
  });

  // 用固定間隔輪詢：預設的 requestAnimationFrame 在視窗被遮住時會暫停
  const expectClass = async (selector, className) => {
    const check = (sel, cls) => document.querySelector(sel)?.classList.contains(cls);
    await page.waitForFunction(check, { timeout: 20000, polling: 200 }, selector, className).catch(async () => {
      const state = await page.evaluate(sel => ({
        title: document.title, readyState: document.readyState, count: document.querySelectorAll(sel).length,
        className: document.querySelector(sel)?.className
      }), selector);
      throw new Error(`${selector} 沒有 ${className}：${JSON.stringify(state)}`);
    });
  };

  test('1. 優良作者與出版社 (書籍頁): 布蘭登．山德森、奇幻基地', async () => {
    // 翠海的雀絲 by 布蘭登．山德森
    await open('https://www.kobo.com/tw/zh/ebook/QNNMWo57eDWTP0YfThPf4w');
    await expectClass('[data-testid="book-metadata-details"] a[href*="/author/"]', 'teh-whitelisted-text');
    await expectClass('[data-testid="product-detail-book-about-details"] a[href*="fcsearchfield=imprint" i]', 'teh-whitelisted-text');
  });

  test('2. 黑名單作者 (書籍頁): 九把刀', async () => {
    // 功夫 by 九把刀
    await open('https://www.kobo.com/tw/zh/ebook/w3UfB3BDfT2PS3bHS1fYzA');
    await expectClass('[data-testid="book-metadata-details"] a[href*="/author/"]', 'teh-blacklisted-text');
    await expectClass('[data-testid="book-metadata-details"] h1', 'teh-blacklisted-title');
  });

  test('3. 黑名單作者 (搜尋頁): 九把刀', async () => {
    await open('https://www.kobo.com/tw/zh/search?query=%E4%B9%9D%E6%8A%8A%E5%88%80');
    await expectClass('[data-testid="authors"] a[data-testid="book-attribute-link"]', 'teh-blacklisted-text');
  });

  test('4. 黑名單作者 (作者頁): 九把刀', async () => {
    await open('https://www.kobo.com/tw/zh/author/%E4%B9%9D%E6%8A%8A%E5%88%80');
    await expectClass('[data-ratunit="item"] a.contributor-name', 'teh-blacklisted-text');
    await expectClass('[data-ratunit="item"] h2.title a', 'teh-blacklisted-title');
  });
});
