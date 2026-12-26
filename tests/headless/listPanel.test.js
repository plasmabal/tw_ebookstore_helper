const { useBrowser, getSync, waitForSync, waitUntil, settle } = require('./harness');

const { openSite } = useBrowser();

const READMOO = {
  url: 'https://readmoo.com/book/210000000000101',
  html: `<div class="book-detail-info"><h1>測試書</h1>
    <ul><li class="contributors-list-item">作者：<span><a itemprop="name" href="/contributor/1">測試作者</a></span></li>
    <li class="contributors-list-item">原文作者：<span><a itemprop="name" href="/contributor/2">Test Author</a></span></li>
    <li>出版社：<a href="/publisher/1">測試出版社</a></li></ul></div>`
};
const BOOKS = {
  url: 'https://www.books.com.tw/products/0010000000',
  html: `<div class="type02_p01_wrap"><h1>測試書</h1><ul>
    <li>作者：<a href="//search.books.com.tw/search/query/key/x/adv_author/1/">測試作者</a></li>
    <li>出版社：<a href="https://www.books.com.tw/web/sys_puballb/books/?pubid=test">測試出版社</a></li></ul></div>`
};
const KOBO = {
  url: 'https://www.kobo.com/tw/zh/ebook/test',
  html: `<div data-testid="book-metadata-details"><h1>測試書</h1>
    <span style="display:flex"><a href="/tw/zh/author/x">測試作者</a>,</span></div>
    <div data-testid="product-detail-book-about-details"><ul><li>出版單位：<a href="/tw/zh/search?fcsearchfield=Imprint&query=x">測試出版社</a></li></ul></div>`
};

/** 滑鼠移到名稱上，等按鈕出現 */
async function hoverName(page, name) {
  const point = await waitUntil(() => page.evaluate((text) => {
    const el = [...document.querySelectorAll('a')].find(a => a.textContent.trim() === text);
    const rect = el.getBoundingClientRect();
    return { x: rect.left + 5, y: rect.top + rect.height / 2 };
  }, name), `找不到 ${name}`);
  await waitUntil(async () => {
    await page.mouse.move(0, 0);
    await page.mouse.move(point.x, point.y);
    return page.evaluate((text) => {
      const btn = document.querySelector('.teh-list-btn');
      return btn?.style.display === 'block' && btn.getAttribute('aria-label').endsWith(`：${text}`);
    }, name);
  }, `${name} 的按鈕沒有出現`);
}

// 視窗在 shadow root 內，以 pierce 選擇器取得（harness 會將 closed 改為 open）
const READY = 'pierce/.teh-list-action';
async function openPanel(page, name) {
  await hoverName(page, name);
  await page.click('.teh-list-btn');
  await page.waitForSelector(READY);
}
const panelText = (page) => page.$eval('pierce/.teh-list-panel', el => el.textContent);
const waitForPanel = (page, text) => waitUntil(async () => (await panelText(page)).includes(text), `視窗沒有顯示「${text}」`);
const waitForMark = (page, name, className) => waitUntil(() => page.evaluate((text, cls) => (
  [...document.querySelectorAll('a')].find(a => a.textContent.trim() === text).classList.contains(cls)
), name, className), `${name} 沒有套用 ${className}`);

describe.each([['讀墨', READMOO], ['博客來', BOOKS], ['Kobo', KOBO]])('%s 書籍頁', (_site, target) => {
  test('可將作者加入黑名單、出版社加入優良名單，並立即標記', async () => {
    const page = await openSite({ ...target });
    await openPanel(page, '測試作者');
    await page.type('pierce/.teh-list-note', '測試備註');
    await page.click('pierce/.teh-list-add-black');
    await waitForMark(page, '測試作者', 'teh-blacklisted-text');
    await waitForPanel(page, '測試備註');
    await page.keyboard.press('Escape');

    await openPanel(page, '測試出版社');
    await page.click('pierce/.teh-list-add-white');
    await waitForMark(page, '測試出版社', 'teh-whitelisted-text');
    const sync = await getSync(page);
    expect(sync.authorBlacklist).toEqual([{ name: '測試作者', note: '測試備註', tags: [] }]);
    expect(sync.publisherWhitelist).toEqual([{ name: '測試出版社', note: '', tags: [] }]);
  });
});

describe('按鈕', () => {
  test('平常不顯示，也不改變網站的版面；離開後消失，移到按鈕上則保留', async () => {
    const page = await openSite({ ...READMOO });
    const layout = () => page.$$eval('.book-detail-info *', els => els.map(el => JSON.stringify(el.getBoundingClientRect())));
    const markup = () => page.$eval('.book-detail-info', el => el.innerHTML);
    const before = [await layout(), await markup()];
    expect(await page.$('.teh-list-btn')).toBeNull();

    await hoverName(page, '測試作者');
    expect([await layout(), await markup()]).toEqual(before);
    await page.hover('.teh-list-btn');
    await settle();
    expect(await page.$eval('.teh-list-btn', el => el.style.display)).toBe('block');

    await page.mouse.move(600, 500);
    await waitUntil(() => page.$eval('.teh-list-btn', el => el.style.display === 'none'), '按鈕沒有消失');
  });

  test('沒有移到按鈕上，直接離開名稱也會消失', async () => {
    const page = await openSite({ ...READMOO });
    await hoverName(page, '測試作者');
    await page.mouse.move(600, 500);
    await waitUntil(() => page.$eval('.teh-list-btn', el => el.style.display === 'none'), '按鈕沒有消失');
  });

  test('已在名單中（含別名）時顯示不同圖示', async () => {
    const page = await openSite({ ...READMOO, sync: { authorWhitelist: [{ name: '別的寫法', aliases: ['測試作者'], note: '', tags: [] }] } });
    await waitForMark(page, '測試作者', 'teh-whitelisted-text');
    await hoverName(page, '測試作者');
    expect(await page.$eval('.teh-list-btn', el => el.textContent)).toBe('✎');
    await hoverName(page, 'Test Author');
    expect(await page.$eval('.teh-list-btn', el => el.textContent)).toBe('＋');
  });

  test('列表頁不顯示', async () => {
    const page = await openSite({
      url: 'https://readmoo.com/search/keyword?q=x',
      html: '<div class="listItem-box"><h4><a href="/book/1">書</a></h4><div class="contributor-info"><a href="/contributor/1">測試作者</a></div></div>',
      sync: { authorBlacklist: [{ name: '測試作者', note: '', tags: [] }] }
    });
    await waitForMark(page, '測試作者', 'teh-blacklisted-text');
    await page.hover('.contributor-info a');
    await settle();
    expect(await page.$('.teh-list-btn')).toBeNull();
  });
});

describe('設為別名', () => {
  const sync = {
    authorBlacklist: [{ name: '其他作者', note: '', tags: [] }],
    authorWhitelist: [{ name: '測試作者', aliases: ['舊別名'], note: '原備註', tags: ['奇幻'] }],
    publisherWhitelist: [{ name: '某出版社', note: '', tags: [] }]
  };

  test('只列出同類型的條目，同一頁的名稱排在最前面', async () => {
    const page = await openSite({ ...READMOO, sync });
    await openPanel(page, 'Test Author');
    expect(await page.$$eval('pierce/.teh-list-alias-select optgroup', els => els.map(g => [g.label, ...[...g.children].map(o => o.textContent)])))
      .toEqual([['這一頁', '✅ 測試作者'], ['其他', '🚫 其他作者']]);
    expect(await page.$eval('pierce/.teh-list-add-alias', el => el.disabled)).toBe(true);
  });

  test('同一頁的出版社與作者同名時，不算同類型的名稱', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [{ name: '測試出版社', note: '', tags: [] }] } });
    await openPanel(page, 'Test Author');
    expect(await page.$$eval('pierce/.teh-list-alias-select optgroup', els => els.map(g => g.label))).toEqual(['其他']);
  });

  test('保留原本的別名、標籤與備註，新備註接在後面', async () => {
    const page = await openSite({ ...READMOO, sync });
    await openPanel(page, 'Test Author');
    await page.type('pierce/.teh-list-note', '新備註');
    await page.select('pierce/.teh-list-alias-select', await page.$eval('pierce/optgroup option', el => el.value));
    await page.click('pierce/.teh-list-add-alias');
    await waitForMark(page, 'Test Author', 'teh-whitelisted-text');
    await waitForPanel(page, '測試作者 的別名');
    expect(await getSync(page, ['authorWhitelist', 'authorBlacklist'])).toEqual({
      authorBlacklist: sync.authorBlacklist,
      authorWhitelist: [{ name: '測試作者', aliases: ['舊別名', 'Test Author'], note: '原備註\n新備註', tags: ['奇幻'] }]
    });
  });

  test('該筆已在別處刪除時提示，不會重新建立', async () => {
    const page = await openSite({ ...READMOO, sync });
    await openPanel(page, 'Test Author');
    await page.select('pierce/.teh-list-alias-select', await page.$eval('pierce/optgroup option', el => el.value));
    await page.evaluate(() => chrome.storage.sync.set({ authorWhitelist: [] }));
    await page.click('pierce/.teh-list-add-alias');
    await waitForPanel(page, '已不在名單中');
    expect((await getSync(page)).authorWhitelist).toEqual([]);
  });

  test('名單是空的時不顯示', async () => {
    const page = await openSite({ ...READMOO });
    await openPanel(page, '測試作者');
    expect(await page.$('pierce/.teh-list-alias-select')).toBeNull();
  });
});

describe('已在名單中', () => {
  const other = { name: '其他作者', note: '', tags: [] };
  const entry = { name: '主要名稱', aliases: ['測試作者', 'B'], note: '備註內容', tags: ['標籤一'] };

  test('顯示所在條目、備註與標籤，可只移除別名', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [other, entry] } });
    await openPanel(page, '測試作者');
    const text = await panelText(page);
    ['黑名單', '主要名稱 的別名', '備註內容', '#標籤一'].forEach(part => expect(text).toContain(part));
    await page.click('pierce/.teh-list-remove-alias');
    const { authorBlacklist } = await waitForSync(page, s => s.authorBlacklist[1].aliases.length === 1);
    expect(authorBlacklist).toEqual([other, { ...entry, aliases: ['B'] }]);
    await page.waitForSelector('pierce/.teh-list-add-black'); // 重畫為加入名單的畫面
  });

  test('移除最後一個別名時省略 aliases', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [{ ...entry, aliases: ['測試作者'] }] } });
    await openPanel(page, '測試作者');
    await page.click('pierce/.teh-list-remove-alias');
    const { authorBlacklist } = await waitForSync(page, s => !('aliases' in s.authorBlacklist[0]));
    expect(authorBlacklist).toEqual([{ name: '主要名稱', note: '備註內容', tags: ['標籤一'] }]);
  });

  test('移除只刪除該筆', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [other, { name: '測試作者', note: '', tags: [] }] } });
    await openPanel(page, '測試作者');
    expect(await page.$('pierce/.teh-list-remove-alias')).toBeNull();
    await page.click('pierce/.teh-list-remove');
    const { authorBlacklist } = await waitForSync(page, s => s.authorBlacklist.length === 1);
    expect(authorBlacklist).toEqual([other]);
  });

  test('改到另一份名單時一次寫入，並保留所有內容', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [other, entry], authorWhitelist: [] } });
    await openPanel(page, '測試作者');
    await page.evaluate(() => {
      window.writes = [];
      const set = chrome.storage.sync.set.bind(chrome.storage.sync);
      chrome.storage.sync.set = (items) => { window.writes.push(Object.keys(items).sort()); return set(items); };
    });
    await page.click('pierce/.teh-list-move');
    await waitForMark(page, '測試作者', 'teh-whitelisted-text');
    const sync = await getSync(page);
    expect([sync.authorBlacklist, sync.authorWhitelist]).toEqual([[other], [entry]]);
    expect(await page.evaluate(() => window.writes)).toEqual([['authorBlacklist', 'authorWhitelist']]);
  });

  test('另一份名單已有相同名稱時不搬移，並說明原因', async () => {
    const lists = { authorBlacklist: [entry], authorWhitelist: [{ name: 'B', note: '', tags: [] }] };
    const page = await openSite({ ...READMOO, sync: lists });
    await openPanel(page, '測試作者');
    await page.click('pierce/.teh-list-move');
    await waitForPanel(page, '「B」已經在這份名單的「B」中');
    expect(await getSync(page, Object.keys(lists))).toEqual(lists);
  });

  test('黑白名單都有時兩筆都列出，不提供改到另一份', async () => {
    const item = { name: '測試作者', note: '', tags: [] };
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [item], authorWhitelist: [item] } });
    await openPanel(page, '測試作者');
    expect(await page.$$eval('pierce/.teh-list-match', els => els.length)).toBe(2);
    expect(await page.$('pierce/.teh-list-move')).toBeNull();
  });
});

describe('視窗', () => {
  test('空間不足時保留輸入內容、說明原因並可再試', async () => {
    const full = [{ name: '佔空間', note: 'x'.repeat(8050), tags: [] }];
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: full } });
    await openPanel(page, '測試作者');
    await page.type('pierce/.teh-list-note', '很長的備註內容'.repeat(5));
    await page.click('pierce/.teh-list-add-black');
    await waitForPanel(page, '超過同步儲存空間限制');
    expect(await page.$eval('pierce/.teh-list-note', el => el.value)).toBe('很長的備註內容'.repeat(5));
    expect((await getSync(page)).authorBlacklist).toEqual(full);
    await page.click('pierce/.teh-list-add-white');
    await waitForMark(page, '測試作者', 'teh-whitelisted-text');
  });

  test('開啟後在別處加入相同名稱時，不會重複加入', async () => {
    const page = await openSite({ ...READMOO });
    await openPanel(page, '測試作者');
    const added = [{ name: '測試作者', note: '別處', tags: [] }];
    await page.evaluate((list) => chrome.storage.sync.set({ authorBlacklist: list }), added);
    await page.click('pierce/.teh-list-add-black');
    await waitForPanel(page, '已經在這份名單');
    expect((await getSync(page)).authorBlacklist).toEqual(added);
  });

  test('名稱與備註以純文字顯示', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [{ name: '測試作者', note: '<img src=x class="xss">', tags: ['<b>t</b>'] }] } });
    await openPanel(page, '測試作者');
    expect(await page.$('pierce/.teh-list-panel img, .teh-list-panel b')).toBeNull();
    expect(await panelText(page)).toContain('<img src=x class="xss">');
  });

  test('按 Esc 或點視窗外關閉，點視窗內不關閉', async () => {
    const page = await openSite({ ...READMOO });
    await openPanel(page, '測試作者');
    await page.click('pierce/.teh-list-panel-name');
    expect(await page.$('pierce/.teh-list-panel')).not.toBeNull();
    await page.keyboard.press('Escape');
    expect(await page.$('pierce/.teh-list-panel')).toBeNull();
    await openPanel(page, '測試作者');
    await page.mouse.click(700, 550);
    expect(await page.$('pierce/.teh-list-panel')).toBeNull();
  });

  test('名稱靠近右側時不超出畫面', async () => {
    const page = await openSite({ ...READMOO, html: `<div style="position:absolute;right:5px;top:20px">${READMOO.html}</div>` });
    await openPanel(page, '測試作者');
    const { right, width } = await page.$eval('pierce/.teh-list-panel', el => ({ right: el.getBoundingClientRect().right, width: document.documentElement.clientWidth }));
    expect(right).toBeLessThanOrEqual(width);
  });
});

describe('名單在別處變更', () => {
  const plain = (name, extra = {}) => ({ name, note: '', tags: [], ...extra });
  const applyRemote = (page, items) => page.evaluate((data) => chrome.storage.sync.set(data), items);

  test('有同名條目時，設為別名會改到選取的那一筆', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [plain('甲', { note: '一' }), plain('甲', { note: '二' })] } });
    await openPanel(page, 'Test Author');
    await page.select('pierce/.teh-list-alias-select', '1');
    await page.click('pierce/.teh-list-add-alias');
    const { authorBlacklist } = await waitForSync(page, s => s.authorBlacklist.some(item => item.aliases));
    expect(authorBlacklist).toEqual([plain('甲', { note: '一' }), plain('甲', { note: '二', aliases: ['Test Author'] })]);
  });

  test.each(['teh-list-remove', 'teh-list-move', 'teh-list-remove-alias'])('有同名條目且無法確定是哪一筆時不修改，並顯示最新內容：%s', async (button) => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [plain('甲', { note: '重要' }), plain('甲', { aliases: ['測試作者'], note: '舊' })] } });
    await openPanel(page, '測試作者');
    const latest = [plain('甲', { note: '重要' }), plain('甲', { aliases: ['測試作者'], note: '新內容' })];
    await applyRemote(page, { authorBlacklist: latest });
    await page.click(`pierce/.${button}`);
    await waitForPanel(page, '新內容');
    await waitForPanel(page, '已在別處變更');
    expect(await getSync(page, ['authorBlacklist', 'authorWhitelist'])).toEqual({ authorBlacklist: latest });
  });

  test('兩筆名稱完全相同且都已變更時不移除任何一筆', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [plain('測試作者', { note: '一' }), plain('測試作者', { note: '二' })] } });
    await openPanel(page, '測試作者');
    const latest = [plain('測試作者', { note: '三' }), plain('測試作者', { note: '四' })];
    await applyRemote(page, { authorBlacklist: latest });
    await page.click('pierce/.teh-list-remove');
    await waitForPanel(page, '已在別處變更');
    expect((await getSync(page)).authorBlacklist).toEqual(latest);
  });

  test('別名已在別處移除時，不會移除整筆', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [plain('甲', { aliases: ['測試作者'], note: '備註' })] } });
    await openPanel(page, '測試作者');
    const latest = [plain('甲', { note: '備註' })];
    await applyRemote(page, { authorBlacklist: latest });
    await page.click('pierce/.teh-list-remove');
    await waitForPanel(page, '已在別處變更');
    expect((await getSync(page)).authorBlacklist).toEqual(latest);
  });

  test('只有備註在別處變更時仍可操作，並保留最新內容', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [plain('測試作者')] } });
    await openPanel(page, '測試作者');
    await applyRemote(page, { authorBlacklist: [plain('測試作者', { note: '新備註' })] });
    await page.click('pierce/.teh-list-move');
    const { authorWhitelist } = await waitForSync(page, s => s.authorWhitelist?.length);
    expect(authorWhitelist).toEqual([plain('測試作者', { note: '新備註' })]);
  });

  test('別處已設好相同別名時不重複加入，但保留輸入的備註', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [plain('甲')] } });
    await openPanel(page, 'Test Author');
    await page.type('pierce/.teh-list-note', '備註');
    await page.select('pierce/.teh-list-alias-select', '0');
    await applyRemote(page, { authorBlacklist: [plain('甲', { aliases: ['Test Author'] })] });
    await page.click('pierce/.teh-list-add-alias');
    const { authorBlacklist } = await waitForSync(page, s => s.authorBlacklist[0].note);
    expect(authorBlacklist).toEqual([plain('甲', { aliases: ['Test Author'], note: '備註' })]);
  });
});

describe('與網站互不干擾', () => {
  test('從備註欄拖曳到視窗外放開時不關閉', async () => {
    const page = await openSite({ ...READMOO });
    await openPanel(page, '測試作者');
    await page.type('pierce/.teh-list-note', '打了很多字的備註');
    const box = await page.$eval('pierce/.teh-list-note', (el) => {
      const rect = el.getBoundingClientRect();
      return { x: rect.left + 100, y: rect.top + 15, right: rect.right };
    });
    await page.mouse.move(box.x, box.y);
    await page.mouse.down();
    await page.mouse.move(box.right + 60, box.y, { steps: 5 });
    await page.mouse.up();
    expect(await page.$eval('pierce/.teh-list-note', el => el.value)).toBe('打了很多字的備註');
  });

  test('視窗內的按鍵不會傳到網站', async () => {
    const page = await openSite({ ...READMOO });
    await page.evaluate(() => {
      window.keys = [];
      ['keydown', 'keypress', 'keyup'].forEach(type => document.addEventListener(type, e => window.keys.push(e.key)));
    });
    await openPanel(page, '測試作者');
    await page.type('pierce/.teh-list-note', 's/');
    await page.keyboard.down('Escape');
    expect(await page.$('pierce/.teh-list-panel')).toBeNull();
    await page.keyboard.up('Escape');
    await page.evaluate(() => { window.keys = window.keys.filter(key => key !== 'Escape'); }); // 視窗關閉後的 keyup
    expect(await page.evaluate(() => window.keys)).toEqual([]);

    // 焦點不在視窗內時，關閉視窗的 Esc 也不傳到網站
    await openPanel(page, '測試作者');
    await page.evaluate(() => { document.activeElement?.blur(); window.keys = []; });
    await page.keyboard.down('Escape');
    expect(await page.$('pierce/.teh-list-panel')).toBeNull();
    expect(await page.evaluate(() => window.keys)).toEqual([]);
  });

  test('網站的程式無法讀取視窗內容，也無法以程式觸發按鈕', async () => {
    const page = await openSite({ ...READMOO, sync: { authorWhitelist: [{ name: '私密名單', note: '', tags: [] }] } });
    const name = '.contributors-list-item a';
    await hoverName(page, '測試作者');
    await page.$eval('.teh-list-btn', el => el.click());
    await settle();
    expect(await page.$('pierce/.teh-list-panel')).toBeNull();

    await page.mouse.move(600, 500);
    await waitUntil(() => page.$eval('.teh-list-btn', el => el.style.display === 'none'), '按鈕沒有消失');
    await page.$eval(name, el => el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(await page.$eval('.teh-list-btn', el => el.style.display)).toBe('none');

    await openPanel(page, '測試作者');
    await waitForPanel(page, '私密名單');
    expect(await page.evaluate(() => document.documentElement.innerHTML)).not.toContain('私密名單');
    expect(await page.evaluate(() => window.shadowModes)).toEqual(['closed']);
    await page.$eval('pierce/.teh-list-add-black', el => el.click());
    await settle();
    expect((await getSync(page)).authorBlacklist).toBeUndefined();
  });

  test('不重新載入就換頁時關閉視窗；同一頁重繪時保留', async () => {
    const page = await openSite({ ...READMOO });
    await openPanel(page, '測試作者');
    await page.type('pierce/.teh-list-note', '輸入中');
    await page.evaluate(() => { document.body.innerHTML = document.body.innerHTML; });
    await settle();
    expect(await page.$eval('pierce/.teh-list-note', el => el.value)).toBe('輸入中');
    await page.evaluate(() => { history.pushState({}, '', '/book/210000000000202'); document.body.append('新頁面'); });
    await waitUntil(async () => !await page.$('pierce/.teh-list-panel'), '視窗沒有關閉');
    await openPanel(page, '測試作者');
  });

  test('body 有定位與邊距時，按鈕與視窗仍在名稱旁', async () => {
    const page = await openSite({ ...READMOO, html: `<style>body { position: relative; margin: 80px 0 0 100px; }</style>${READMOO.html}` });
    await hoverName(page, '測試作者');
    const rectOf = (selector) => page.$eval(selector, el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
    const name = await rectOf('.contributors-list-item a');
    const button = await rectOf('.teh-list-btn');
    expect(Math.abs(button.left - name.right)).toBeLessThan(15);
    await page.click('.teh-list-btn');
    await page.waitForSelector(READY);
    const panel = await rectOf('pierce/.teh-list-panel');
    expect([Math.abs(panel.left - name.left), Math.abs(panel.top - name.bottom)].every(gap => gap < 15)).toBe(true);
  });
});

describe('錯誤處理', () => {
  test('儲存失敗後，尚未選取條目的「設為別名」仍不可按', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [{ name: '佔空間', note: 'x'.repeat(8100), tags: [] }] } });
    await openPanel(page, '測試作者');
    await page.type('pierce/.teh-list-note', '很長的備註內容'.repeat(5));
    await page.click('pierce/.teh-list-add-black');
    await waitForPanel(page, '超過同步儲存空間限制');
    expect(await page.$$eval('pierce/.teh-list-action', els => els.map(el => el.disabled))).toEqual([false, false, true]);
  });

  test('名單含異常資料時仍可使用', async () => {
    const page = await openSite({ ...READMOO, sync: { authorBlacklist: [null, { name: '測試作者', aliases: 'x', note: '', tags: 'x' }, { name: '甲', note: '', tags: [] }] } });
    await openPanel(page, 'Test Author');
    await page.select('pierce/.teh-list-alias-select', '1');
    await page.click('pierce/.teh-list-add-alias');
    await waitForPanel(page, '甲 的別名');
    await page.keyboard.press('Escape');
    await openPanel(page, '測試作者');
    await page.click('pierce/.teh-list-remove');
    await waitForSync(page, s => s.authorBlacklist.length === 2);
  });
});
