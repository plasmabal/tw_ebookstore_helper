const { useBrowser, settle } = require('./harness');

const { openSite } = useBrowser();

// 頁面片段依 docs/readmoo.md、docs/books.md、docs/kobo.md 記錄的選擇器撰寫，
// 用來驗證標記邏輯；無法偵測網站改版（由 test:e2e 負責）。

const entry = (name) => ({ name, note: '', tags: [] });
const LISTS = {
  publisherBlacklist: [entry('黑出版社')],
  authorBlacklist:    [entry('黑作者'), entry('兩邊都有')],
  publisherWhitelist: [entry('白出版社')],
  authorWhitelist:    [entry('白作者'), entry('兩邊都有')]
};

/** 開啟頁面，等第一輪標記完成後回傳；頁面需至少含一個會被標記的元素 */
async function openMarked(url, html, sync = LISTS) {
  const page = await openSite({ url, html, sync });
  await page.waitForSelector('.teh-blacklisted-text, .teh-whitelisted-text', { timeout: 5000 });
  return page;
}

/** 回傳元素上由擴充功能加上的 class */
const marks = (page, selector) => page.$eval(selector, el => [...el.classList].filter(c => c.startsWith('teh-')));

const BLACK = ['teh-blacklisted-text'];
const WHITE = ['teh-whitelisted-text'];
const TITLE = ['teh-blacklisted-title'];
const BLOCK = ['teh-blacklisted-block'];

describe('Readmoo 名單標記', () => {
  const book = (author, publisher) => `
    <div class="book-detail-info">
      <h1>書名</h1>
      <div class="contributors-list-item"><a id="author" itemprop="name"> ${author} </a></div>
      <a id="publisher" href="/publisher/1">${publisher}</a>
    </div>`;
  const BOOK_URL = 'https://readmoo.com/book/1';

  test('詳情頁：黑名單作者與書名變淡，白名單出版社突顯', async () => {
    const page = await openMarked(BOOK_URL, book('黑作者', '白出版社'));
    expect(await marks(page, '#author')).toEqual(BLACK);
    expect(await marks(page, '#publisher')).toEqual(WHITE);
    expect(await marks(page, 'h1')).toEqual(TITLE);
    expect(await marks(page, '.book-detail-info')).toEqual(BLOCK);
  });

  test('詳情頁：黑名單出版社也會標記書名', async () => {
    const page = await openMarked(BOOK_URL, book('路人', '黑出版社'));
    expect(await marks(page, '#publisher')).toEqual(BLACK);
    expect(await marks(page, '#author')).toEqual([]);
    expect(await marks(page, 'h1')).toEqual(TITLE);
  });

  test('只有白名單時不標記書名', async () => {
    const page = await openMarked(BOOK_URL, book('白作者', '路人'));
    expect(await marks(page, '#author')).toEqual(WHITE);
    expect(await marks(page, 'h1')).toEqual([]);
    expect(await marks(page, '.book-detail-info')).toEqual([]);
  });

  test('同時在黑白名單時以黑名單為準', async () => {
    const page = await openMarked(BOOK_URL, book('兩邊都有', '路人'));
    expect(await marks(page, '#author')).toEqual(BLACK);
  });

  test('從名單移除後即時取消標記', async () => {
    const page = await openMarked(BOOK_URL, book('黑作者', '路人'));
    await page.evaluate(() => chrome.storage.sync.set({ authorBlacklist: [] }));
    await page.waitForFunction(() => !document.querySelector('.teh-blacklisted-text'), { timeout: 5000 });
    expect(await marks(page, 'h1')).toEqual([]);
    expect(await marks(page, '.book-detail-info')).toEqual([]);
  });

  const card = (id, author) => `
    <div class="listItem-box" id="${id}">
      <h4><a>書名</a></h4>
      <div class="contributor-info"><a>${author}</a></div>
      <div class="publisher-info"><a>路人</a></div>
    </div>`;

  test('列表頁：只標記符合的卡片，動態載入的卡片也會標記', async () => {
    const page = await openMarked('https://readmoo.com/category/1', card('a', '黑作者') + card('b', '路人'));
    expect(await marks(page, '#a')).toEqual(BLOCK);
    expect(await marks(page, '#a h4 a')).toEqual(TITLE);
    expect(await marks(page, '#b')).toEqual([]);

    await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), card('c', '黑作者'));
    await page.waitForSelector('#c.teh-blacklisted-block', { timeout: 5000 });
  });

  test.each([
    ['作者頁',   'contributor', '黑作者'],
    ['出版社頁', 'publisher',   '黑出版社']
  ])('%s：標記大標題，忽略標題內的按鈕文字', async (_name, path, title) => {
    const page = await openMarked(`https://readmoo.com/${path}/1`, `<h1>${title}<button>關注</button></h1>`);
    expect(await marks(page, 'h1')).toEqual(BLACK);
  });
});

describe('博客來名單標記', () => {
  const AUTHOR = '//search.books.com.tw/search/query/key/x/adv_author/1/';

  test('詳情頁：標記作者、出版社與書名', async () => {
    const page = await openMarked('https://www.books.com.tw/products/1', `
      <div class="type02_p01_wrap">
        <h1>書名</h1>
        <a id="author" href="${AUTHOR}">黑作者</a>
        <a id="publisher" href="https://www.books.com.tw/web/sys_puballb/books/?pubid=x">白出版社</a>
      </div>`);
    expect(await marks(page, '#author')).toEqual(BLACK);
    expect(await marks(page, '#publisher')).toEqual(WHITE);
    expect(await marks(page, 'h1')).toEqual(TITLE);
  });

  test('搜尋頁：標記 .table-td 內的書籍', async () => {
    const page = await openMarked('https://search.books.com.tw/search/query/key/x', `
      <div class="table-td" id="a"><h4><a>書名</a></h4><a href="${AUTHOR}">黑作者</a></div>
      <div class="table-td" id="b"><h4><a>書名</a></h4><a href="${AUTHOR}">路人</a></div>`);
    expect(await marks(page, '#a h4 a')).toEqual(TITLE);
    expect(await marks(page, '#b h4 a')).toEqual([]);
  });
});

describe('Readmoo 作者頁與出版社頁', () => {
  const card = (box) => `<div class="${box}"><h4><a class="t">書名</a></h4>
    <div class="contributor-info"><a class="a">黑作者</a></div><div class="publisher-info"><a class="p">白出版社</a></div></div>`;
  test.each([
    ['作者頁', 'contributor', '黑作者', 'gridItem-box'],
    ['出版社頁', 'publisher', '黑出版社', 'listItem-box']
  ])('%s：標記大標題與列表中的書籍', async (_name, path, heading, box) => {
    const page = await openMarked(`https://readmoo.com/${path}/1`, `<h1>${heading}</h1>${card(box)}`);
    expect(await marks(page, 'h1')).toEqual(BLACK);
    expect(await marks(page, '.a')).toEqual(BLACK);
    expect(await marks(page, '.p')).toEqual(WHITE);
    expect(await marks(page, '.t')).toEqual(TITLE);
    expect(await marks(page, `.${box}`)).toEqual(BLOCK);
  });
});

describe('Kobo 名單標記', () => {
  // 結構取自 2026-12-25 的真實頁面
  test('詳情頁：標記作者與書名，不誤標系列名稱', async () => {
    const page = await openMarked('https://www.kobo.com/tw/zh/ebook/x', `
      <div data-testid="book-metadata-details">
        <h1 data-testid="book-title">書名</h1>
        <div aria-label="由">
          <span><a id="black" href="https://www.kobo.com/tw/zh/author/a">黑作者</a>,</span>
          <span><a id="white" href="https://www.kobo.com/tw/zh/author/b">白作者</a></span>
        </div>
        <div aria-label="系列 - "><a id="series" href="https://www.kobo.com/tw/zh/series/c">黑作者</a></div>
      </div>`);
    expect(await marks(page, '#black')).toEqual(BLACK);
    expect(await marks(page, '#white')).toEqual(WHITE);
    expect(await marks(page, '#series')).toEqual([]);
    expect(await marks(page, 'h1')).toEqual(TITLE);
  });

  const detailPage = (imprint) => `
    <main>
      <div data-testid="book-metadata-details">
        <div data-testid="book-cover-container"><img alt="封面"></div>
        <h1 data-testid="book-title">書名</h1>
        <div aria-label="由"><span><a href="https://www.kobo.com/tw/zh/author/b">白作者</a></span></div>
      </div>
      <div data-testid="book-synopsis-and-about"><div data-testid="product-detail-book-about-details">
        <div hidden="until-found"><ul>
          <li><span>出版商：</span><span id="company">黑出版社</span></li>
          <li><span>出版單位：</span><a id="imprint" href="https://www.kobo.com/tw/zh/search?query=x&fcsearchfield=Imprint">${imprint}</a></li>
        </ul></div>
      </div></div>
      <a id="other" href="https://www.kobo.com/tw/en/search?query=x&fcsearchfield=imprint">黑出版社</a>
    </main>`;

  test('詳情頁：標記出版單位（收合時也標記），黑名單時書名與封面一併標記', async () => {
    const page = await openMarked('https://www.kobo.com/tw/zh/ebook/x', detailPage('黑出版社'));
    expect(await marks(page, '#imprint')).toEqual(BLACK);
    expect(await marks(page, 'h1')).toEqual(TITLE);
    expect(await marks(page, '[data-testid="book-metadata-details"]')).toEqual(BLOCK);
    expect(await marks(page, '#company')).toEqual([]);
    expect(await marks(page, '#other')).toEqual([]);
  });

  test('詳情頁：優良出版社只標記名稱', async () => {
    const page = await openMarked('https://www.kobo.com/tw/zh/ebook/x', detailPage('白出版社'));
    expect(await marks(page, '#imprint')).toEqual(WHITE);
    expect(await marks(page, 'h1')).toEqual([]);
  });

  test('作者頁（舊版版面）：標記作者與書名，不誤標系列名稱', async () => {
    const item = (id, author) => `
      <li class="item-wrapper book" data-ratunit="item" id="${id}"><div class="item-detail"><div class="item-info">
        <h2 class="title product-field"><a href="/tw/zh/ebook/x">書名</a></h2>
        <div class="contributors product-field contributor-list"><span class="synopsis-text">由
          <a class="contributor-name" href="/tw/zh/author/x">${author}</a></span></div>
        <span class="product-sequence-field"><a class="series" href="/tw/zh/series/x">黑作者</a></span>
      </div></div></li>`;
    const page = await openMarked('https://www.kobo.com/tw/zh/author/x', `<ul class="result-items">${item('a', '黑作者')}${item('b', '白作者')}</ul>`);
    expect(await marks(page, '#a .contributor-name')).toEqual(BLACK);
    expect(await marks(page, '#a h2 a')).toEqual(TITLE);
    expect(await marks(page, '#a .series')).toEqual([]);
    expect(await marks(page, '#b .contributor-name')).toEqual(WHITE);
    expect(await marks(page, '#b h2 a')).toEqual([]);
  });

  test('搜尋頁：只標記符合的書籍', async () => {
    const card = (id, author) => `
      <div data-ratunit="item" id="${id}">
        <a data-testid="title">書名</a>
        <div data-testid="authors"><a data-testid="book-attribute-link">${author}</a></div>
      </div>`;
    const page = await openMarked('https://www.kobo.com/tw/zh/search?query=x', card('a', '黑作者') + card('b', '白作者'));
    expect(await marks(page, '#a [data-testid="title"]')).toEqual(TITLE);
    expect(await marks(page, '#b [data-testid="title"]')).toEqual([]);
    expect(await marks(page, '#b [data-testid="book-attribute-link"]')).toEqual(WHITE);
  });
});

test('不支援的網站不做任何標記', async () => {
  const page = await openSite({
    url: 'https://example.com/book/1',
    html: '<div class="book-detail-info"><h1>書名</h1><a href="/publisher/1">黑出版社</a></div>',
    sync: LISTS
  });
  await settle();
  expect(await page.$('[class*="teh-"]')).toBeNull();
});
