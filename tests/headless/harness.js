const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const { installFakeChrome } = require('./fakeChrome');

const ROOT = path.resolve(__dirname, '../..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

// 檔案清單直接取自 manifest，確保載入順序與正式環境一致
const siteScripts = manifest.content_scripts.find(cs => cs.js.includes('content.js'));
const readFiles = (files) => files.map(f => fs.readFileSync(path.join(ROOT, f), 'utf8'));

function launchHeadless() {
  // headless shell 沒有視窗，不會搶 focus；代價是無法載入擴充功能
  return puppeteer.launch({ headless: 'shell' });
}

/**
 * 在指定網址上顯示 fixture，並執行真正的 content scripts（含 sites.js）。
 * 所有請求都被攔截，不會連到真實網站。
 *
 * @param {object} browser
 * @param {object} options
 * @param {string} options.url        頁面網址（決定 sites.js 套用哪個平台）
 * @param {string} [options.fixture]  tests/fixtures/ 下的檔名
 * @param {string} [options.html]     直接給 body 內容（與 fixture 二擇一）
 * @param {object} [options.sync]     chrome.storage.sync 初始資料
 * @param {object} [options.local]    chrome.storage.local 初始資料
 */
async function openSite(browser, { url, fixture, html, sync = {}, local = {} }) {
  const body = fixture
    ? fs.readFileSync(path.join(ROOT, 'tests/fixtures', fixture), 'utf8')
    : `<!DOCTYPE html><html><body>${html}</body></html>`;
  const page = await browser.newPage();

  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body });
    } else {
      request.abort();
    }
  });

  await page.evaluateOnNewDocument(installFakeChrome, { sync, local });
  // 測試需要檢查 closed shadow root 的內容，因此改為 open 並記錄原本的設定
  await page.evaluateOnNewDocument(() => {
    window.shadowModes = [];
    const { attachShadow } = Element.prototype;
    Element.prototype.attachShadow = function(init) {
      window.shadowModes.push(init.mode);
      return attachShadow.call(this, { ...init, mode: 'open' });
    };
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  for (const css of readFiles(siteScripts.css)) await page.addStyleTag({ content: css });
  for (const js of readFiles(siteScripts.js)) await page.evaluate(js);
  return page;
}

const OPTIONS_ORIGIN = 'https://options.test';
const CONTENT_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

/**
 * 開啟設定頁（真正的 management.html 與其引用的檔案），等待初始化完成後回傳。
 * alert／confirm 會自動按「確定」，訊息依序記錄在 page.dialogs。
 * 測試遷移失敗時初始化不會走完，需設 waitForInit: false 並自行等待。
 */
async function openManagement(browser, { sync = {}, local = {}, waitForInit = true } = {}) {
  const page = await browser.newPage();
  page.dialogs = [];
  page.on('dialog', (dialog) => {
    page.dialogs.push(dialog.message());
    dialog.accept();
  });

  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const { origin, pathname } = new URL(request.url());
    const file = path.join(ROOT, pathname);
    const contentType = CONTENT_TYPES[path.extname(file)];
    if (origin === OPTIONS_ORIGIN && contentType && fs.existsSync(file)) {
      request.respond({ status: 200, contentType: `${contentType}; charset=utf-8`, body: fs.readFileSync(file) });
    } else {
      request.abort();
    }
  });

  await page.evaluateOnNewDocument(installFakeChrome, { sync, local });
  await page.goto(`${OPTIONS_ORIGIN}/management.html`);

  if (!waitForInit) return page;

  // 遷移流程跑完、四個清單的計數與 storage 一致，才算初始化完成
  await page.waitForFunction(async () => {
    const { localToSyncMigrated } = await chrome.storage.local.get('localToSyncMigrated');
    const data = await chrome.storage.sync.get(null);
    if (!localToSyncMigrated || !data.schemaVersion) return false;
    return Object.entries({
      publisherBlacklist: 'count-pub-black',
      authorBlacklist:    'count-author-black',
      publisherWhitelist: 'count-pub-white',
      authorWhitelist:    'count-author-white'
    }).every(([key, id]) => document.getElementById(id).textContent === String((data[key] || []).length));
  }, { timeout: 5000 });
  return page;
}

const getLocal = (page) => page.evaluate(() => chrome.storage.local.get(null));
const getSync = (page, keys = null) => page.evaluate((k) => chrome.storage.sync.get(k), keys);

const BOOK_FIELDS = { wishlistRemarks: 'n', wishlistTags: 't', wishlistRemovedAt: 'r' };

/** 將 { wishlistRemarks, wishlistTags, wishlistRemovedAt, ... } 轉為每本書一個 key 的儲存格式，供設定初始資料 */
function toBooks({ wishlistRemarks, wishlistTags, wishlistRemovedAt, ...others } = {}) {
  const maps = { wishlistRemarks, wishlistTags, wishlistRemovedAt };
  const result = { ...others };
  Object.entries(BOOK_FIELDS).forEach(([key, field]) => {
    result[key] = {}; // 舊 key 保留空物件
    Object.entries(maps[key] || {}).forEach(([id, value]) => {
      result[`wb_${id}`] = { ...result[`wb_${id}`], [field]: value };
    });
  });
  return result;
}

/** toBooks 的反向：讀取 sync 並還原成三個物件。只看新格式，尚未搬移的資料不會出現 */
async function getData(page) {
  const sync = await getSync(page);
  const isBook = (key) => key.startsWith('wb_');
  const books = Object.entries(sync).filter(([key]) => isBook(key));
  const maps = Object.entries(BOOK_FIELDS).map(([key, field]) => [key, Object.fromEntries(
    books.filter(([, record]) => field in record).map(([id, record]) => [id.slice(3), record[field]])
  )]);
  return { ...Object.fromEntries(Object.entries(sync).filter(([key]) => !isBook(key))), ...Object.fromEntries(maps) };
}

/** 重複執行 check 直到回傳 truthy；逾時則拋錯。取代固定秒數的等待。 */
async function waitUntil(check, message = '條件未成立', timeout = 5000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`等待逾時：${message}`);
    await sleep(20);
  }
}

/** 等待 storage 符合條件後回傳其內容 */
const waitForSync = (page, predicate) => waitUntil(async () => {
  const data = await getSync(page);
  return predicate(data) && data;
}, 'storage 未達到預期狀態');

const waitForData = (page, predicate) => waitUntil(async () => {
  const data = await getData(page);
  return predicate(data) && data;
}, '待購清單資料未達到預期狀態');

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 等 content.js 的 MutationObserver 跑完一輪（300ms debounce + 最多 500ms idle）。
 * 只用於「某事不應發生」的測試；可等待具體結果時請用 waitUntil／waitForSelector。
 */
const settle = () => sleep(900);

/** 點擊 selector 之中文字完全相符的元素，找不到就拋錯 */
const clickByText = (page, selector, text) => page.evaluate((sel, t) => {
  const el = [...document.querySelectorAll(sel)].find(e => e.textContent === t);
  if (!el) throw new Error(`找不到 ${sel}：${t}`);
  el.click();
}, selector, text);

const textsOf = (page, selector) => page.$$eval(selector, els => els.map(el => el.textContent));

/** 清空輸入框後輸入新內容 */
async function retype(page, selector, text) {
  await page.$eval(selector, el => { el.value = ''; });
  await page.type(selector, text);
}

/** 為 describe 建立共用瀏覽器；回傳的 track(page) 會在每個測試後自動關閉該頁 */
function useBrowser() {
  const context = { browser: null };
  let pages = [];
  beforeAll(async () => { context.browser = await launchHeadless(); });
  afterEach(async () => {
    await Promise.all(pages.map(p => p.close()));
    pages = [];
  });
  afterAll(async () => { await context.browser?.close(); });

  const track = (page) => { pages.push(page); return page; };
  return {
    openSite: async (options) => track(await openSite(context.browser, options)),
    openManagement: async (options) => track(await openManagement(context.browser, options))
  };
}

module.exports = {
  useBrowser, getSync, getLocal, getData, toBooks, waitUntil, waitForSync, waitForData, settle, clickByText, textsOf, retype
};
