const { useBrowser, getData, toBooks, waitForData, settle, clickByText, textsOf, retype } = require('./harness');

const WISHLIST_URL = 'https://readmoo.com/checkout/cart#wishlist';
const item = (id) => `li.cart-list-item[data-teh-book-id="${id}"]`;
const remarkOf = (id) => `${item(id)} .teh-wishlist-remark-text`;
const EDITOR = '.teh-wishlist-remark-editor';
const ACTIVE = 'teh-filter-tag-active';

const { openSite } = useBrowser();

// fixture 內有兩本書：12345、67890
async function openWishlist(sync = {}) {
  const page = await openSite({ url: WISHLIST_URL, fixture: 'wishlist.html', sync: toBooks(sync) });
  await page.waitForSelector(`${item('67890')} .teh-wishlist-remark-container`, { timeout: 5000 });
  return page;
}

async function startEditing(page, id = '12345') {
  await page.click(`${item(id)} .teh-wishlist-remark-container`);
  await page.waitForSelector(EDITOR, { timeout: 5000 });
}

const save = (page) => page.click('.teh-wishlist-edit-actions .teh-btn-save');
const waitForDisplayMode = (page) => page.waitForSelector(EDITOR, { hidden: true, timeout: 5000 });
const clickTag = (page, tag) => clickByText(page, '.teh-filter-tag', tag);

const visibleBooks = (page) => page.$$eval('li.cart-list-item', items => items
  .filter(li => getComputedStyle(li).display !== 'none')
  .map(li => li.dataset.tehBookId));
const activeTags = (page) => textsOf(page, `.teh-filter-tag.${ACTIVE}`);
const isClearActive = (page) => page.$eval('.teh-filter-clear-btn', (el, cls) => el.classList.contains(cls), ACTIVE);

describe('待購清單：備註顯示與編輯', () => {
  test('顯示已儲存的備註與標籤，無備註的書籍留白', async () => {
    const page = await openWishlist({
      wishlistRemarks: { '12345': '想購買這本書' },
      wishlistTags:    { '12345': ['奇幻', '想買'] }
    });

    expect(await textsOf(page, '.teh-wishlist-remark-text')).toEqual(['想購買這本書', '']);
    expect(await textsOf(page, `${item('12345')} .teh-wishlist-tag-chip`)).toEqual(['奇幻', '想買']);
    expect(await textsOf(page, `${item('67890')} .teh-wishlist-tag-chip`)).toEqual([]);
  });

  test('點擊容器進入編輯模式並預填現有備註', async () => {
    const page = await openWishlist({ wishlistRemarks: { '12345': '現有備註內容' } });
    await startEditing(page);
    expect(await page.$eval(EDITOR, el => el.value)).toBe('現有備註內容');
  });

  test('儲存後回到顯示模式、顯示新備註並寫入 storage', async () => {
    const page = await openWishlist({ wishlistRemarks: { '12345': '舊備註' } });
    await startEditing(page);
    await retype(page, EDITOR, '新備註');
    await save(page);
    await waitForDisplayMode(page);

    expect(await page.$eval(remarkOf('12345'), el => el.textContent)).toBe('新備註');
    expect((await getData(page)).wishlistRemarks).toEqual({ '12345': '新備註' });
  });

  test('儲存後立即顯示新內容，不會先閃過舊備註', async () => {
    const page = await openWishlist({ wishlistRemarks: { '12345': '舊備註' } });
    await startEditing(page);
    await retype(page, EDITOR, '新備註');
    const firstShown = await page.evaluate((selector) => new Promise(resolve => {
      new MutationObserver(() => {
        const el = document.querySelector(selector);
        if (el) resolve(el.textContent);
      }).observe(document.body, { childList: true, subtree: true });
      document.querySelector('.teh-wishlist-edit-actions .teh-btn-save').click();
    }), remarkOf('12345'));
    expect(firstShown).toBe('新備註');
  });

  test('重新讀取途中又有變更時，最後顯示最新內容', async () => {
    const page = await openWishlist({ wishlistRemarks: { '12345': '第一版' } });
    await page.evaluate(async () => {
      // 讓下一次讀取先取得內容、較晚才回傳，期間再變更一次
      const { readBooks } = window.TEH;
      const started = new Promise(resolve => {
        window.TEH.readBooks = async () => {
          window.TEH.readBooks = readBooks;
          const result = await readBooks();
          resolve();
          await new Promise(r => setTimeout(r, 200));
          return result;
        };
      });
      await chrome.storage.sync.set({ wb_12345: { n: '第二版' } });
      await started;
      await chrome.storage.sync.set({ wb_12345: { n: '第三版' } });
    });
    await page.waitForFunction(
      (sel) => document.querySelector(sel).textContent === '第三版', { timeout: 5000 }, remarkOf('12345')
    );
  });

  test('取消編輯不更動備註', async () => {
    const page = await openWishlist({ wishlistRemarks: { '12345': '原始備註' } });
    await startEditing(page);
    await retype(page, EDITOR, '不應儲存的內容');
    await page.click('.teh-wishlist-edit-actions .teh-btn-cancel');
    await waitForDisplayMode(page);

    expect(await page.$eval(remarkOf('12345'), el => el.textContent)).toBe('原始備註');
    expect((await getData(page)).wishlistRemarks).toEqual({ '12345': '原始備註' });
  });

  test('備註超過 8KB 時顯示錯誤、保留編輯內容且不寫入', async () => {
    const page = await openWishlist({ wishlistRemarks: { '12345': '原備註' } });
    await startEditing(page);
    await page.$eval(EDITOR, el => { el.value = 'x'.repeat(9000); });
    await save(page);
    await page.waitForSelector('.teh-toast', { timeout: 5000 });

    expect(await page.$eval('.teh-toast', el => el.textContent)).toContain('這本書的備註與標籤過長');
    expect(await page.$eval(EDITOR, el => el.value.length)).toBe(9000);
    expect((await getData(page)).wishlistRemarks).toEqual({ '12345': '原備註' });
  });

  test('擴充功能更新後的舊分頁：儲存時提示重新整理，並保留編輯內容', async () => {
    const page = await openWishlist({ wishlistRemarks: { '12345': '原備註' } });
    await startEditing(page);
    await retype(page, EDITOR, '尚未儲存');
    await page.evaluate(() => { delete chrome.runtime.id; }); // 擴充功能更新後，舊分頁的 runtime 會失效
    await save(page);
    await page.waitForSelector('.teh-toast', { timeout: 5000 });
    expect(await page.$eval('.teh-toast', el => el.textContent)).toContain('重新整理');
    expect(await page.$eval(EDITOR, el => el.value)).toBe('尚未儲存');
  });

  test('storage 較晚到達時，已存在的容器會重新渲染', async () => {
    const page = await openWishlist();
    expect(await textsOf(page, '.teh-wishlist-remark-text')).toEqual(['', '']);

    await page.evaluate(() => chrome.storage.sync.set({ wb_12345: { n: '延遲載入備註', t: ['延遲Tag'] } }));
    await page.waitForSelector(`${item('12345')} .teh-wishlist-tag-chip`, { timeout: 5000 });

    expect(await page.$eval(remarkOf('12345'), el => el.textContent)).toBe('延遲載入備註');
    expect(await textsOf(page, `${item('12345')} .teh-wishlist-tag-chip`)).toEqual(['延遲Tag']);
  });
});

describe('待購清單：標籤篩選', () => {
  const TAGS = { '12345': ['想買', '奇幻'], '67890': ['輕小說', '想買'] };

  test('篩選列依 zh-TW 排序列出所有標籤，初始皆未啟用', async () => {
    const page = await openWishlist({ wishlistTags: TAGS });
    const expected = ['想買', '奇幻', '輕小說'].sort((a, b) => a.localeCompare(b, 'zh-TW'));

    expect(await textsOf(page, '.teh-filter-tag')).toEqual(expected);
    expect(await activeTags(page)).toEqual([]);
    expect(await isClearActive(page)).toBe(false);
  });

  test('點擊標籤啟用篩選，再點一次恢復', async () => {
    const page = await openWishlist({ wishlistTags: TAGS });
    await clickTag(page, '奇幻');
    expect(await visibleBooks(page)).toEqual(['12345']);
    expect(await activeTags(page)).toEqual(['奇幻']);
    expect(await isClearActive(page)).toBe(true);

    await clickTag(page, '奇幻');
    expect(await visibleBooks(page)).toEqual(['12345', '67890']);
    expect(await activeTags(page)).toEqual([]);
    expect(await isClearActive(page)).toBe(false);
  });

  test('多個標籤以 AND 交集篩選', async () => {
    const page = await openWishlist({ wishlistTags: TAGS });
    await clickTag(page, '想買');
    expect(await visibleBooks(page)).toEqual(['12345', '67890']);
    await clickTag(page, '奇幻');
    expect(await visibleBooks(page)).toEqual(['12345']);
  });

  test('無符合書籍時顯示提示，清除篩選後全部恢復', async () => {
    const page = await openWishlist({ wishlistTags: TAGS });
    const messageDisplay = () => page.$eval('.teh-wishlist-empty-filter-msg', el => el.style.display);

    await clickTag(page, '奇幻');
    await clickTag(page, '輕小說');
    expect(await visibleBooks(page)).toEqual([]);
    expect(await messageDisplay()).toBe('block');

    await page.click('.teh-filter-clear-btn');
    expect(await visibleBooks(page)).toEqual(['12345', '67890']);
    expect(await messageDisplay()).toBe('none');
    expect(await activeTags(page)).toEqual([]);
    expect(await isClearActive(page)).toBe(false);
  });

  test('storage 更新後保留已啟用的篩選', async () => {
    const page = await openWishlist({ wishlistTags: TAGS });
    await clickTag(page, '奇幻');
    await page.evaluate(() => chrome.storage.sync.set({ wb_12345: { n: '新備註', t: ['想買', '奇幻'] } }));
    await page.waitForFunction(
      (sel) => document.querySelector(sel).textContent === '新備註', { timeout: 5000 }, remarkOf('12345')
    );

    expect(await activeTags(page)).toEqual(['奇幻']);
    expect(await visibleBooks(page)).toEqual(['12345']);
  });

  test('切換 hash 再回到 #wishlist 會清空篩選', async () => {
    const page = await openWishlist({ wishlistTags: TAGS });
    await clickTag(page, '奇幻');
    await page.evaluate(() => { window.location.hash = '#other'; });
    await page.evaluate(() => { window.location.hash = '#wishlist'; });
    await page.waitForFunction(
      (cls) => !document.querySelector(`.teh-filter-tag.${cls}`), { timeout: 5000 }, ACTIVE
    );
    expect(await visibleBooks(page)).toEqual(['12345', '67890']);
  });

  test('點擊書籍上的標籤 chip 不進入編輯模式，也不改變篩選', async () => {
    const page = await openWishlist({ wishlistTags: TAGS });
    await page.click(`${item('12345')} .teh-wishlist-tag-chip`);

    // 編輯模式與篩選都是同步切換，不需等待
    expect(await page.$(EDITOR)).toBeNull();
    expect(await activeTags(page)).toEqual([]);
  });
});

describe('待購清單：移除書籍與常用標籤', () => {
  test('點擊移除按鈕會清除該書資料，並保留其獨有標籤', async () => {
    const page = await openWishlist({
      wishlistRemarks: { '12345': '備註' },
      wishlistTags:    { '12345': ['奇幻', '限定'], '67890': ['奇幻'] },
      wishlistRemovedAt: { '12345': Date.now() - 1000 }
    });
    await page.click(`${item('12345')} .btn-remove`);
    const data = await waitForData(page, d => !('12345' in d.wishlistRemarks));

    expect(data.wishlistTags).toEqual({ '67890': ['奇幻'] });
    expect(data.wishlistTagTemplates).toEqual(['限定']);
    expect(data.wishlistRemovedAt).toEqual({});
  });

  test('連續移除兩本書，兩本的資料都會清除', async () => {
    const page = await openWishlist({
      wishlistRemarks: { '12345': '備註A', '67890': '備註B' },
      wishlistTags:    { '12345': ['限定A'], '67890': ['限定B'] }
    });
    await page.$$eval('.btn-remove', buttons => buttons.forEach(b => b.click()));
    const data = await waitForData(page, d => (d.wishlistTagTemplates || []).length === 2);

    expect(data.wishlistRemarks).toEqual({});
    expect(data.wishlistTags).toEqual({});
    expect(data.wishlistTagTemplates).toEqual(['限定A', '限定B']);
  });

  test('編輯時清空標籤（書仍在清單）不會存成常用標籤', async () => {
    const page = await openWishlist({ wishlistTags: { '12345': ['奇幻'] } });
    await startEditing(page);
    await page.click(`${item('12345')} .teh-tag-chip button`);
    await save(page);
    await waitForDisplayMode(page);

    const data = await getData(page);
    expect(data.wishlistTags).toEqual({});
    expect(data.wishlistTagTemplates || []).toEqual([]);
  });

  test('常用標籤會出現在輸入建議，加入書籍後從常用標籤移除', async () => {
    const page = await openWishlist({ wishlistTagTemplates: ['奇幻', '想買'] });
    await startEditing(page);
    await page.type('.teh-tag-text-input', '奇');
    expect(await textsOf(page, '.teh-tag-autocomplete li')).toEqual(['奇幻']);

    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await save(page);
    await waitForDisplayMode(page);

    const data = await getData(page);
    expect(data.wishlistTags).toEqual({ '12345': ['奇幻'] });
    expect(data.wishlistTagTemplates).toEqual(['想買']);
  });
});

describe('書籍詳情頁：待購備註', () => {
  const openDetail = (sync = {}) =>
    openSite({ url: 'https://readmoo.com/book/12345', fixture: 'book_detail.html', sync: toBooks(sync) });
  const NOTE = '.teh-book-detail-note';

  test('顯示備註與標籤，頁面變動後不重複注入', async () => {
    const page = await openDetail({
      wishlistRemarks: { '12345': '這本很值得買' },
      wishlistTags:    { '12345': ['奇幻', '想買'] }
    });
    await page.waitForSelector(NOTE, { timeout: 5000 });
    expect(await textsOf(page, `${NOTE}-text`)).toEqual(['這本很值得買']);
    expect(await textsOf(page, `${NOTE} .teh-wishlist-tag-chip`)).toEqual(['奇幻', '想買']);

    await page.evaluate(() => document.body.appendChild(document.createElement('div')));
    await settle();
    expect((await page.$$(NOTE)).length).toBe(1);
  });

  test('離開清單的書籍仍顯示備註，重新編輯後重新計算保留期限', async () => {
    const page = await openDetail({
      wishlistRemarks:   { '12345': '之前的備註' },
      wishlistRemovedAt: { '12345': Date.now() - 1000 }
    });
    await page.waitForSelector(NOTE, { timeout: 5000 });
    await page.click(`${NOTE}-edit`);
    await retype(page, '.teh-remark-popover textarea', '改過的備註');
    await page.click('.teh-remark-popover .teh-btn-save');
    const data = await waitForData(page, d => d.wishlistRemarks['12345'] === '改過的備註');
    expect(data.wishlistRemovedAt).toEqual({});
  });

  test('無資料時不顯示，storage 更新後才出現', async () => {
    const page = await openDetail({ wishlistRemarks: { '99999': '別本書' } });
    await settle();
    expect(await page.$(NOTE)).toBeNull();

    await page.evaluate(() => chrome.storage.sync.set({ wb_12345: { n: '延遲備註' } }));
    await page.waitForSelector(NOTE, { timeout: 5000 });
    expect(await textsOf(page, `${NOTE}-text`)).toEqual(['延遲備註']);
  });
});

describe('書籍詳情頁：加入待購清單時填寫備註', () => {
  const POPOVER = '.teh-remark-popover';
  const openBook = (sync = {}) => openSite({
    url: 'https://readmoo.com/book/12345',
    html: '<button title="加入待購清單">待購清單</button><div role="dialog"><p id="modal">已加入</p></div><p id="outside">外部</p>',
    sync: toBooks(sync)
  });
  const clickAdd = async (page) => {
    await page.waitForFunction(() => document.querySelector('button[title*="待購清單"]').dataset.tehObserved, { timeout: 5000 });
    await page.click('button[title*="待購清單"]');
    await page.waitForSelector(POPOVER, { timeout: 5000 });
  };

  test('彈出浮窗，儲存後寫入並關閉', async () => {
    const page = await openBook();
    await clickAdd(page);
    await page.type(`${POPOVER} textarea`, '想買');
    await page.click(`${POPOVER} .teh-btn-save`);
    await page.waitForSelector(POPOVER, { hidden: true, timeout: 5000 });
    expect((await getData(page)).wishlistRemarks).toEqual({ '12345': '想買' });
  });

  test('儲存失敗時保留浮窗與輸入內容', async () => {
    const page = await openBook();
    await clickAdd(page);
    await page.$eval(`${POPOVER} textarea`, el => { el.value = 'x'.repeat(9000); });
    await page.click(`${POPOVER} .teh-btn-save`);
    await page.waitForSelector('.teh-toast', { timeout: 5000 });
    expect(await page.$eval(`${POPOVER} textarea`, el => el.value.length)).toBe(9000);
  });

  test('點擊站方對話框不關閉浮窗，點擊其他地方才關閉', async () => {
    const page = await openBook();
    await clickAdd(page);
    await page.$eval('#modal', el => el.click());
    expect(await page.$(POPOVER)).not.toBeNull();
    await page.$eval('#outside', el => el.click());
    expect(await page.$(POPOVER)).toBeNull();
  });

  test('重新加入清單時取消「離開清單」標記', async () => {
    const page = await openBook({ wishlistRemarks: { '12345': '之前的備註' }, wishlistRemovedAt: { '12345': 1 } });
    await clickAdd(page);
    const data = await waitForData(page, d => !('12345' in d.wishlistRemovedAt));
    expect(data.wishlistRemarks).toEqual({ '12345': '之前的備註' });
  });
});
