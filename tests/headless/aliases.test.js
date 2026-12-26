const { useBrowser, getSync, waitUntil, waitForSync, textsOf, retype } = require('./harness');

const { openManagement, openSite } = useBrowser();
const entry = (name, aliases, extra = {}) => ({ name, note: '', tags: [], ...(aliases && { aliases }), ...extra });
const openWith = (publisherBlacklist, more = {}) => openManagement({ sync: { schemaVersion: '0.2.0', publisherBlacklist, ...more } });

describe('設定頁：名單別名', () => {
  const ALIAS = '#section-pub-black .input-card .alias-text-input';

  test('新增含別名的條目，並清空輸入框', async () => {
    const page = await openWith([]);
    await page.type('#pub-input', '圓神出版');
    await page.type(ALIAS, '圓神');
    await page.keyboard.press('Enter');
    await page.type(ALIAS, ' 圓神文創 '); // 沒按 Enter 也要儲存
    await page.click('#add-pub');
    const data = await waitForSync(page, d => d.publisherBlacklist.length === 1);

    expect(data.publisherBlacklist).toEqual([entry('圓神出版', ['圓神', '圓神文創'])]);
    await waitUntil(async () => (await textsOf(page, '#pub-list .item-aliases'))[0] === '別名：圓神、圓神文創');
    expect(await textsOf(page, '#pub-list .item-name')).toEqual(['圓神出版']);
    expect(await page.$eval(ALIAS, el => el.value)).toBe('');
    expect(await page.$$('#section-pub-black .input-card .tag-chip')).toHaveLength(0);
  });

  test('長名稱不截斷，逗號視為名稱的一部分', async () => {
    const page = await openWith([]);
    const name = 'Penguin Random House Publishing Group, Inc.';
    await page.type('#pub-input', '企鵝蘭登');
    await page.type(ALIAS, name);
    await page.keyboard.press('Enter');
    await page.click('#add-pub');
    const data = await waitForSync(page, d => d.publisherBlacklist.length === 1);
    expect(data.publisherBlacklist[0].aliases).toEqual([name]);
  });

  test('沒有別名，或別名與名稱相同時，不寫入 aliases', async () => {
    const page = await openWith([]);
    await page.type('#pub-input', '甲');
    await page.type(ALIAS, '甲');
    await page.click('#add-pub');
    const data = await waitForSync(page, d => d.publisherBlacklist.length === 1);
    expect(data.publisherBlacklist).toEqual([entry('甲')]);
  });

  test('編輯時可新增與移除別名', async () => {
    const page = await openWith([entry('甲', ['a', 'b'], { note: '備註', tags: ['x'] })]);
    await page.click('#pub-list .edit-btn');
    await page.click('.item-edit-row [aria-label="移除別名 a"]');
    await page.type('.item-edit-row .alias-text-input', 'c');
    await page.click('.btn-save-edit');
    const data = await waitForSync(page, d => d.publisherBlacklist[0].aliases?.includes('c'));
    expect(data.publisherBlacklist).toEqual([entry('甲', ['b', 'c'], { note: '備註', tags: ['x'] })]);
  });

  test.each([
    ['名稱與別筆的別名相同', '圓神', ''],
    ['別名與別筆的名稱相同', '新的', '圓神出版'],
    ['別名與別筆的別名相同', '新的', '圓神']
  ])('新增時%s：提示是哪一筆，不寫入且保留輸入', async (_title, name, alias) => {
    const list = [entry('圓神出版', ['圓神'])];
    const page = await openWith(list);
    await page.type('#pub-input', name);
    if (alias) await page.type(ALIAS, alias);
    await page.click('#add-pub');
    await waitUntil(() => page.dialogs.length, 'alert 未出現');

    expect(page.dialogs[0]).toContain(`「${alias || name}」`);
    expect(page.dialogs[0]).toContain('「圓神出版」');
    expect((await getSync(page)).publisherBlacklist).toEqual(list);
    expect(await page.$eval('#pub-input', el => el.value)).toBe(name);
  });

  test('編輯後與別筆重複時提示且不寫入；不同名單可以重複', async () => {
    const list = [entry('甲', ['a']), entry('乙')];
    const page = await openWith(list, { publisherWhitelist: [entry('丙')] });
    await page.click('#pub-list li:nth-child(2) .edit-btn');
    await page.type('.item-edit-row .alias-text-input', 'a');
    await page.keyboard.press('Enter');
    await page.click('.btn-save-edit');
    await waitUntil(() => page.dialogs.length, 'alert 未出現');
    expect(page.dialogs[0]).toContain('「甲」');
    expect((await getSync(page)).publisherBlacklist).toEqual(list);

    await page.click('.item-edit-row [aria-label="移除別名 a"]');
    await page.type('.item-edit-row .alias-text-input', '丙');
    await page.click('.btn-save-edit');
    const data = await waitForSync(page, d => d.publisherBlacklist[1].aliases);
    expect(data.publisherBlacklist[1]).toEqual(entry('乙', ['丙']));
  });

  test('原本就重複的舊條目仍可編輯備註', async () => {
    const page = await openWith([entry('甲'), entry('甲', undefined, { note: '第二筆' })]);
    await page.click('#pub-list li:nth-child(2) .edit-btn');
    await retype(page, '.edit-note-textarea', '改過');
    await page.click('.btn-save-edit');
    const data = await waitForSync(page, d => d.publisherBlacklist[1].note === '改過');
    expect(data.publisherBlacklist).toHaveLength(2);
    expect(page.dialogs).toEqual([]);
  });

  test('重新命名標籤時保留別名', async () => {
    const page = await openWith([entry('甲', ['a'], { tags: ['舊'] })]);
    await page.evaluate(() => renameListTag('舊', '新'));
    const data = await waitForSync(page, d => d.publisherBlacklist[0].tags[0] === '新');
    expect(data.publisherBlacklist[0].aliases).toEqual(['a']);
  });
});

describe('備份：名單別名', () => {
  const importBackup = async (page, data) => {
    await page.$eval('#import-file', (input, content) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([content], 'backup.json', { type: 'application/json' }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, JSON.stringify(data));
    await waitUntil(() => page.dialogs.length, '對話框未出現');
  };

  test('匯入後保留別名', async () => {
    const page = await openWith([]);
    await importBackup(page, { publisherBlacklist: [entry('甲', ['a'])] });
    const data = await waitForSync(page, d => d.publisherBlacklist.length === 1);
    expect(data.publisherBlacklist).toEqual([entry('甲', ['a'])]);
  });

  test.each([['字串', 'a'], ['含非字串', [1]], ['空值', null]])('別名格式錯誤（%s）時拒絕匯入', async (_title, aliases) => {
    const list = [entry('原本')];
    const page = await openWith(list);
    await importBackup(page, { publisherBlacklist: [{ name: '甲', note: '', tags: [], aliases }] });
    expect(page.dialogs[0]).toContain('結構損壞');
    expect((await getSync(page)).publisherBlacklist).toEqual(list);
  });
});

describe('網站標記：以別名比對', () => {
  const kobo = (imprint) => ({
    url: 'https://www.kobo.com/tw/zh/ebook/x',
    html: `<div data-testid="book-metadata-details"><h1>書名</h1><a id="author" href="/tw/zh/author/x">作者別名</a></div>
      <div data-testid="product-detail-book-about-details"><a id="publisher" href="/tw/zh/search?query=x&fcsearchfield=Imprint">${imprint}</a></div>`
  });
  const readmoo = (publisher) => ({
    url: 'https://readmoo.com/book/1',
    html: `<div class="book-detail-info"><h1>書名</h1><div class="contributors-list-item"><a id="author" itemprop="name">作者別名</a></div>
      <a id="publisher" href="/publisher/1">${publisher}</a></div>`
  });
  const has = (page, selector, name) => page.$eval(selector, (el, c) => el.classList.contains(c), name);

  test('同一筆在讀墨以名稱、在 Kobo 以別名標記', async () => {
    const sync = { publisherBlacklist: [entry('圓神出版', ['圓神'])], authorWhitelist: [entry('作者', ['作者別名'])] };
    for (const site of [readmoo('圓神出版'), kobo('圓神')]) {
      const page = await openSite({ ...site, sync });
      await page.waitForSelector('#publisher.teh-blacklisted-text', { timeout: 5000 });
      expect(await has(page, 'h1', 'teh-blacklisted-title')).toBe(true);
      expect(await has(page, '#author', 'teh-whitelisted-text')).toBe(true);
    }
  });

  test('別名仍須完全相同；黑名單的別名優先於優良名單', async () => {
    const sync = { publisherBlacklist: [entry('甲', ['圓神'])], publisherWhitelist: [entry('圓神')], authorWhitelist: [entry('作者', ['作者別名'])] };
    const page = await openSite({ ...kobo('圓神'), sync });
    await page.waitForSelector('#publisher.teh-blacklisted-text', { timeout: 5000 });
    expect(await has(page, '#publisher', 'teh-whitelisted-text')).toBe(false);

    const other = await openSite({ ...kobo('圓神文創'), sync });
    await other.waitForSelector('#author.teh-whitelisted-text', { timeout: 5000 });
    expect(await has(other, '#publisher', 'teh-blacklisted-text')).toBe(false);
  });

  test('別名格式異常時略過，不影響其他條目', async () => {
    const page = await openSite({ ...kobo('圓神'), sync: { publisherBlacklist: [entry('甲', 5), entry('乙', [null, '圓神'])] } });
    await page.waitForSelector('#publisher.teh-blacklisted-text', { timeout: 5000 });
  });
});

describe('設定頁：編輯期間名單在別處變更', () => {
  const EDIT = '#pub-list .item-edit-row';
  const startEdit = (page) => page.click('#pub-list li:nth-child(1) .edit-btn');
  const change = (page, items) => page.evaluate((data) => chrome.storage.sync.set(data), items);
  const save = (page) => page.click(`${EDIT} .btn-save-edit`);

  test('只套用改過的欄位，保留別處新增的別名與備註', async () => {
    const page = await openWith([entry('甲', ['舊別名', '要移除'], { tags: ['原標籤', '別處刪除'] })]);
    await startEdit(page);
    await change(page, { publisherBlacklist: [entry('甲', ['舊別名', '要移除', '新別名'], { note: '別處的備註', tags: ['原標籤', '別處標籤'] })] });
    await page.click(`${EDIT} [aria-label="移除別名 要移除"]`);
    await page.type(`${EDIT} .tag-text-input`, '新標籤');
    await page.keyboard.press('Enter');
    await save(page);
    const { publisherBlacklist } = await waitForSync(page, s => s.publisherBlacklist[0].tags.includes('新標籤'));
    expect(publisherBlacklist).toEqual([entry('甲', ['舊別名', '新別名'], { note: '別處的備註', tags: ['原標籤', '別處標籤', '新標籤'] })]);
  });

  test('兩邊都改了備註時提示，不覆蓋，並保留輸入內容', async () => {
    const page = await openWith([entry('甲', null, { note: '原本' })]);
    await startEdit(page);
    const latest = [entry('甲', null, { note: '別處改的' })];
    await change(page, { publisherBlacklist: latest });
    await retype(page, `${EDIT} .edit-note-textarea`, '這裡改的');
    await save(page);
    await waitUntil(() => page.dialogs.length === 1);
    expect(page.dialogs[0]).toContain('別處改的');
    expect((await getSync(page)).publisherBlacklist).toEqual(latest);
    expect(await page.$eval(`${EDIT} .edit-note-textarea`, el => el.value)).toBe('這裡改的');
  });

  test.each([
    ['已併入其他筆的別名', { publisherBlacklist: [entry('乙', ['甲'])] }],
    ['已改到另一份名單', { publisherBlacklist: [entry('乙')], publisherWhitelist: [entry('甲')] }],
    ['有兩筆同名而無法確定', { publisherBlacklist: [entry('甲', null, { note: '一' }), entry('甲', null, { note: '二' })] }]
  ])('%s時提示，不重複建立', async (_label, latest) => {
    const page = await openWith([entry('甲'), entry('乙')]);
    await startEdit(page);
    await change(page, latest);
    await retype(page, `${EDIT} .edit-note-textarea`, '編輯中');
    await save(page);
    await waitUntil(() => page.dialogs.length === 1);
    expect(await getSync(page, Object.keys(latest))).toEqual(latest);
    expect(await page.$(EDIT)).not.toBeNull();
  });

  test('有多筆同名時，即使改了名稱也不另外新增', async () => {
    const page = await openWith([entry('甲')]);
    await startEdit(page);
    const latest = [entry('甲', null, { note: '一' }), entry('甲', null, { note: '二' })];
    await change(page, { publisherBlacklist: latest });
    await retype(page, `${EDIT} .edit-name-input`, '丙');
    await save(page);
    await waitUntil(() => page.dialogs.length === 1);
    expect((await getSync(page)).publisherBlacklist).toEqual(latest);
  });

  test('名單含異常資料時，其他條目仍可顯示、編輯與刪除', async () => {
    const page = await openManagement({
      sync: { schemaVersion: '0.2.0', publisherBlacklist: [null, { name: '甲', aliases: 'x', note: '', tags: 'x' }, entry('乙')] }, waitForInit: false
    });
    await waitUntil(async () => (await textsOf(page, '#pub-list .item-name')).join() === '甲,乙');
    await page.click('#pub-list li:nth-child(1) .edit-btn');
    await page.waitForSelector(EDIT);
    await page.click(`${EDIT} .btn-cancel-edit`);
    await page.click('#pub-list li:nth-child(2) .delete-btn');
    await waitForSync(page, s => s.publisherBlacklist.length === 2);
  });
});
