const testData = require('../testData.json');
const { useBrowser, getSync, getData, toBooks, waitUntil, waitForSync, waitForData, textsOf, retype } = require('./harness');

const { openManagement } = useBrowser();

const openSection = (page, id) => page.click(`button[data-target="${id}"]`);
const namesIn = (page, listId) => textsOf(page, `#${listId} .item-name`);

describe('名單管理', () => {
  test('顯示四個清單的條目、標籤與計數', async () => {
    const page = await openManagement({ sync: testData });

    expect(await namesIn(page, 'pub-list')).toEqual(['典石成金工作室']);
    expect(await namesIn(page, 'author-list')).toEqual(['林熹', '九把刀']);
    expect(await namesIn(page, 'white-pub-list')).toEqual(['獨步文化']);
    expect(await namesIn(page, 'white-author-list')).toEqual(['布蘭登．山德森']);
    expect(await textsOf(page, '#white-author-list .item-tag-chip')).toEqual(['奇幻', '史詩']);
    expect(await textsOf(page, '#count-author-black')).toEqual(['2']);
  });

  test('按 Enter 新增含備註的條目，並清空輸入框', async () => {
    const page = await openManagement({ sync: testData });
    await openSection(page, 'section-author-black');
    await page.type('#author-input', '新測試作者');
    await page.type('#author-note', '測試備註');
    await page.keyboard.press('Enter');
    const data = await waitForSync(page, d => d.authorBlacklist.length === 3);

    expect(data.authorBlacklist[2]).toEqual({ name: '新測試作者', note: '測試備註', tags: [] });
    await waitUntil(async () => (await namesIn(page, 'author-list')).includes('新測試作者'));
    expect(await page.$eval('#author-input', el => el.value)).toBe('');
  });

  test('備註欄可用 Shift+Enter 換行', async () => {
    const page = await openManagement({ sync: testData });
    await page.type('#pub-input', '多行備註');
    await page.type('#pub-note', '第一行');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Enter');
    await page.keyboard.up('Shift');
    await page.type('#pub-note', '第二行');
    await page.keyboard.press('Enter');
    const data = await waitForSync(page, d => d.publisherBlacklist.length === 2);
    expect(data.publisherBlacklist[1].note).toBe('第一行\n第二行');
  });

  test('新增含標籤的條目', async () => {
    const page = await openManagement({ sync: testData });
    await openSection(page, 'section-pub-white');
    await page.type('#white-pub-input', '新出版社');
    await page.type('#section-pub-white .tag-text-input', '測試標籤');
    await page.keyboard.press('Enter');
    await page.click('#add-white-pub');
    const data = await waitForSync(page, d => d.publisherWhitelist.length === 2);

    expect(data.publisherWhitelist[1]).toEqual({ name: '新出版社', note: '', tags: ['測試標籤'] });
  });

  test('不可新增重複名稱', async () => {
    const page = await openManagement({ sync: testData });
    await page.type('#pub-input', '典石成金工作室');
    await page.click('#add-pub');
    await waitUntil(() => page.dialogs.length, 'alert 未出現');
    expect(page.dialogs[0]).toContain('「典石成金工作室」已經在這份名單');
    await retype(page, '#pub-input', '另一家');
    await page.click('#add-pub');
    const data = await waitForSync(page, d => d.publisherBlacklist.some(i => i.name === '另一家'));

    expect(data.publisherBlacklist.map(i => i.name)).toEqual(['典石成金工作室', '另一家']);
  });

  test('編輯名稱與備註，標籤保留', async () => {
    const page = await openManagement({ sync: testData });
    await openSection(page, 'section-pub-black');
    await page.click('#pub-list .edit-btn');
    await retype(page, '.edit-name-input', '修改後名稱');
    await retype(page, '.edit-note-textarea', '修改後備註');
    await page.click('.btn-save-edit');
    const data = await waitForSync(page, d => d.publisherBlacklist[0].name === '修改後名稱');

    expect(data.publisherBlacklist).toEqual([{ name: '修改後名稱', note: '修改後備註', tags: ['爛翻譯'] }]);
    await waitUntil(async () => (await namesIn(page, 'pub-list'))[0] === '修改後名稱');
  });

  test('取消編輯恢復原始資料', async () => {
    const page = await openManagement({ sync: testData });
    await page.click('#pub-list .edit-btn');
    await retype(page, '.edit-name-input', '不應儲存的名稱');
    await page.click('.btn-cancel-edit');

    expect(await namesIn(page, 'pub-list')).toEqual(['典石成金工作室']);
    expect((await getSync(page)).publisherBlacklist).toEqual(testData.publisherBlacklist);
  });

  test('刪除只移除該條目', async () => {
    const page = await openManagement({ sync: testData });
    await openSection(page, 'section-author-black');
    await page.click('#author-list li:first-child .delete-btn');
    await waitForSync(page, d => d.authorBlacklist.length === 1);

    expect((await getSync(page)).authorBlacklist).toEqual([testData.authorBlacklist[1]]);
    await waitUntil(async () => (await namesIn(page, 'author-list')).length === 1);
    expect(await namesIn(page, 'author-list')).toEqual(['九把刀']);
  });

  test('儲存失敗（超過 8KB）時顯示錯誤且不寫入', async () => {
    const page = await openManagement({ sync: testData });
    await page.type('#pub-input', '太長');
    await page.$eval('#pub-note', el => { el.value = 'x'.repeat(9000); });
    await page.click('#add-pub');
    await waitUntil(() => page.dialogs.length, 'alert 未出現');

    expect(page.dialogs[0]).toContain('儲存失敗');
    expect((await getSync(page)).publisherBlacklist).toEqual(testData.publisherBlacklist);
  });
});

describe('設定頁開啟期間資料在別處變更', () => {
  const entry = (name, note = '') => ({ name, note, tags: [] });
  const setSync = (page, data) => page.evaluate(d => chrome.storage.sync.set(d), data);
  const open = (names) => openManagement({
    sync: { schemaVersion: '0.2.0', publisherBlacklist: names.map(n => entry(n)) }
  });
  const names = (data) => data.publisherBlacklist.map(i => i.name);

  test('清單會自動更新', async () => {
    const page = await open(['A']);
    await setSync(page, { publisherBlacklist: [entry('A'), entry('別處新增')] });
    await waitUntil(async () => (await namesIn(page, 'pub-list')).length === 2, '清單未更新');
    expect(await textsOf(page, '#count-pub-black')).toEqual(['2']);
  });

  test('編輯中不重繪，儲存時保留別處的變更', async () => {
    const page = await open(['A', 'B']);
    await page.click('#pub-list li:nth-child(2) .edit-btn');
    await retype(page, '.edit-name-input', 'B2');
    // 別處在最前面新增一筆並刪除 A，原本的 index 已不可用
    await setSync(page, { publisherBlacklist: [entry('NEW'), entry('C'), entry('B')] });
    await new Promise(r => setTimeout(r, 200)); // 驗證「不應重繪」，需固定等待
    expect(await page.$eval('.edit-name-input', el => el.value)).toBe('B2');

    await page.click('.btn-save-edit');
    const data = await waitForSync(page, d => names(d).includes('B2'));
    expect(names(data)).toEqual(['NEW', 'C', 'B2']);
  });

  test('編輯的條目已在別處刪除時，儲存會重新加入', async () => {
    const page = await open(['A']);
    await page.click('#pub-list .edit-btn');
    await retype(page, '.edit-name-input', 'A2');
    await setSync(page, { publisherBlacklist: [entry('NEW')] });
    await page.click('.btn-save-edit');
    const data = await waitForSync(page, d => names(d).includes('A2'));
    expect(names(data)).toEqual(['NEW', 'A2']);
  });

  test('畫面尚未更新就按刪除，只刪除該條目', async () => {
    const page = await open(['A', 'B']);
    // 在同一個 tick 內變更並點擊，此時畫面必定還是舊的
    await page.evaluate((list) => {
      chrome.storage.sync.set({ publisherBlacklist: list });
      document.querySelector('#pub-list .delete-btn').click();
    }, [entry('NEW'), entry('A'), entry('B')]);
    const data = await waitForSync(page, d => !names(d).includes('A'));
    expect(names(data)).toEqual(['NEW', 'B']);
  });

  test('連續刪除兩筆都會生效', async () => {
    const page = await open(['A', 'B', 'C']);
    await page.evaluate(() => {
      const buttons = document.querySelectorAll('#pub-list .delete-btn');
      buttons[0].click();
      buttons[1].click();
    });
    const data = await waitForSync(page, d => names(d).length === 1);
    expect(names(data)).toEqual(['C']);
  });

  test('同時編輯兩筆時，儲存、新增或刪除其他條目都保留未儲存的內容', async () => {
    const e = (name) => ({ name, note: '', tags: [] });
    const page = await openManagement({ sync: { schemaVersion: '0.2.0', publisherBlacklist: [e('A'), e('B'), e('C')] } });
    const row = (n) => `#pub-list li:nth-child(${n})`;
    const draft = () => page.$eval('#pub-list .edit-note-textarea', el => el.value);
    const waitForList = (names) => waitForSync(page, d => d.publisherBlacklist.map(i => i.name).join() === names);

    await page.click(`${row(1)} .edit-btn`);
    await page.click(`${row(2)} .edit-btn`);
    await page.type(`${row(2)} textarea`, '尚未儲存');
    await retype(page, `${row(1)} .edit-name-input`, 'A2');
    await page.click(`${row(1)} .btn-save-edit`);
    await page.waitForSelector(`${row(1)} .item-name`, { timeout: 5000 });
    expect(await draft()).toBe('尚未儲存');

    await page.type('#pub-input', 'D');
    await page.click('#add-pub');
    await page.waitForSelector(`${row(4)} .item-name`, { timeout: 5000 });
    expect(await draft()).toBe('尚未儲存');

    await page.click(`${row(3)} .delete-btn`);
    await waitForList('A2,B,D');
    await page.waitForSelector(row(4), { hidden: true, timeout: 5000 });
    expect(await draft()).toBe('尚未儲存');

    await page.click(`${row(2)} .btn-save-edit`);
    const data = await waitForSync(page, d => d.publisherBlacklist[1].note);
    expect(data.publisherBlacklist.map(i => [i.name, i.note])).toEqual([['A2', ''], ['B', '尚未儲存'], ['D', '']]);
  });

  test('取消編輯後補上編輯期間的變更', async () => {
    const page = await openManagement({ sync: testData });
    await page.click('#pub-list .edit-btn');
    await page.evaluate(() => chrome.storage.sync.set({ authorBlacklist: [{ name: '別處新增', note: '', tags: [] }] }));
    await page.click('#pub-list .btn-cancel-edit');
    await waitUntil(async () => (await textsOf(page, '#author-list .item-name')).join() === '別處新增', '名單未更新');
  });

  test('編輯儲存失敗後，不影響之後的操作', async () => {
    const page = await open(['A', 'B']);
    await page.click('#pub-list .edit-btn');
    await page.$eval('.edit-note-textarea', el => { el.value = 'x'.repeat(9000); });
    await page.click('.btn-save-edit');
    await waitUntil(() => page.dialogs.length, 'alert 未出現');
    expect(page.dialogs[0]).toContain('儲存失敗');
    expect(await page.$('.edit-note-textarea')).not.toBeNull(); // 保留編輯內容

    await page.click('.btn-cancel-edit');
    await page.click('#pub-list li:nth-child(2) .delete-btn');
    const data = await waitForSync(page, d => d.publisherBlacklist.length === 1);
    expect(data.publisherBlacklist).toEqual([entry('A')]);
  });
});

describe('輸入法（IME）防護', () => {
  const pressEnter = (page, selector, value, isComposing) => page.$eval(selector, (el, v, composing) => {
    el.value = v;
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: composing, bubbles: true }));
  }, value, isComposing);

  test('組字中的 Enter 不加入標籤，組字結束後才加入', async () => {
    const page = await openManagement({ sync: testData });
    const input = '#section-pub-black .tag-text-input';
    await pressEnter(page, input, 'ㄅㄧㄠ', true);
    expect((await page.$$('#section-pub-black .tag-chip')).length).toBe(0);
    await pressEnter(page, input, '標籤', false);
    expect((await page.$$('#section-pub-black .tag-chip')).length).toBe(1);
  });

  test('組字中的 Enter 不新增條目，組字結束後才新增', async () => {
    const page = await openManagement({ sync: testData });
    await pressEnter(page, '#pub-input', '組字中', true);
    await pressEnter(page, '#pub-input', '組字完成', false);
    const data = await waitForSync(page, d => d.publisherBlacklist.length > 1);
    expect(data.publisherBlacklist.map(i => i.name)).toEqual(['典石成金工作室', '組字完成']);
  });
});

/** 標籤管理頁的內容：[[標籤, 計數文字], ...] */
const tagRows = (page, managerId) => page.$$eval(`#${managerId} .tag-manager-item`, items => items.map(li => [
  li.querySelector('.tag-manager-name').textContent,
  li.querySelector('.tag-manager-count').textContent
]));

const clickTagButton = (page, managerId, tag, buttonClass) => page.evaluate((id, t, cls) => {
  const row = [...document.querySelectorAll(`#${id} .tag-manager-item`)]
    .find(li => li.querySelector('.tag-manager-name').textContent === t);
  if (!row) throw new Error(`找不到標籤：${t}`);
  row.querySelector(cls).click();
}, managerId, tag, buttonClass);

async function renameTag(page, managerId, from, to) {
  await clickTagButton(page, managerId, from, '.btn-tag-rename');
  await retype(page, '.tag-rename-input', to);
  await page.click('.btn-tag-rename-confirm');
}
const deleteTag = (page, managerId, tag) => clickTagButton(page, managerId, tag, '.btn-tag-delete');

async function openTagManager(sync, section) {
  const page = await openManagement({ sync });
  await openSection(page, section);
  await page.waitForSelector(`#${section} .tag-manager-item`, { timeout: 5000 });
  return page;
}

describe('名單標籤管理', () => {
  const MANAGER = 'list-tag-manager';
  const open = () => openTagManager(testData, 'section-list-tags');

  test('列出所有標籤與使用次數', async () => {
    const page = await open();
    expect(Object.fromEntries(await tagRows(page, MANAGER))).toEqual({
      '爛翻譯': '1 個條目', '台灣作者': '1 個條目', '奇幻': '2 個條目', '科幻': '1 個條目', '史詩': '1 個條目'
    });
  });

  test('標籤與物件內建屬性同名時，次數仍正確', async () => {
    const sync = { schemaVersion: '0.2.0', publisherBlacklist: [{ name: 'A', note: '', tags: ['constructor'] }] };
    const page = await openTagManager(sync, 'section-list-tags');
    expect(await tagRows(page, MANAGER)).toEqual([['constructor', '1 個條目']]);
  });

  test('重命名會套用到所有清單，畫面同步更新', async () => {
    const page = await open();
    await renameTag(page, MANAGER, '奇幻', '玄幻');
    const data = await waitForSync(page, d => d.authorWhitelist[0].tags.includes('玄幻'));

    expect(data.authorWhitelist[0].tags).toEqual(['玄幻', '史詩']);
    expect(data.publisherWhitelist[0].tags).toEqual(['玄幻', '科幻']);
    expect(data.publisherBlacklist).toEqual(testData.publisherBlacklist);
    await waitUntil(async () => Object.fromEntries(await tagRows(page, MANAGER))['玄幻'] === '2 個條目');
  });

  test('確認後從所有條目刪除標籤', async () => {
    const page = await open();
    await deleteTag(page, MANAGER, '奇幻');
    const data = await waitForSync(page, d => !d.authorWhitelist[0].tags.includes('奇幻'));

    expect(page.dialogs[0]).toContain('奇幻');
    expect(data.authorWhitelist[0].tags).toEqual(['史詩']);
    expect(data.publisherWhitelist[0].tags).toEqual(['科幻']);
  });
});

describe('待購清單標籤管理', () => {
  const MANAGER = 'wishlist-tag-manager';
  const SEED = {
    schemaVersion: '0.2.0',
    wishlistTags: { '12345': ['小說', '想買'], '67890': ['小說'] },
    wishlistTagTemplates: ['奇幻', '想買']
  };
  const open = () => openTagManager(toBooks(SEED), 'section-wishlist-tags');

  test('使用中的標籤依數量排在前面，常用標籤顯示 (0 本) 且不重複', async () => {
    const page = await open();
    expect(await tagRows(page, MANAGER)).toEqual([['小說', '2 本'], ['想買', '1 本'], ['奇幻', '(0 本)']]);
  });

  test('重命名會同步更新書籍與常用標籤', async () => {
    const page = await open();
    await renameTag(page, MANAGER, '想買', '必買');
    const data = await waitForData(page, d => d.wishlistTags['12345'].includes('必買'));

    expect(data.wishlistTags).toEqual({ '12345': ['小說', '必買'], '67890': ['小說'] });
    expect(data.wishlistTagTemplates).toEqual(['奇幻', '必買']);
  });

  test('刪除使用中的標籤，書籍沒有標籤時移除該筆資料', async () => {
    const page = await open();
    await deleteTag(page, MANAGER, '小說');
    const data = await waitForData(page, d => !('67890' in d.wishlistTags));
    expect(data.wishlistTags).toEqual({ '12345': ['想買'] });
  });

  test('刪除常用標籤', async () => {
    const page = await open();
    await deleteTag(page, MANAGER, '奇幻');
    const data = await waitForData(page, d => !d.wishlistTagTemplates.includes('奇幻'));
    expect(data.wishlistTagTemplates).toEqual(['想買']);
    expect(data.wishlistTags).toEqual(SEED.wishlistTags);
  });
});

describe('備份與還原', () => {
  test('匯出包含所有名單、備註與標籤', async () => {
    const sync = { ...testData, wishlistRemarks: { '1': '備註' }, wishlistTags: { '1': ['a'] }, wishlistTagTemplates: ['b'] };
    const page = await openManagement({ sync: toBooks(sync) });
    await openSection(page, 'section-system');
    await page.evaluate(() => {
      URL.createObjectURL = (blob) => { window.exportedBlob = blob; return 'blob:test'; };
      HTMLAnchorElement.prototype.click = function () { window.exportedName = this.download; };
    });
    await page.click('#export-btn');
    await page.waitForFunction(() => window.exportedName, { timeout: 5000 });

    expect(await page.evaluate(() => window.exportedName)).toMatch(/^teh_backup_\d{8}_\d{4}\.json$/);
    expect(JSON.parse(await page.evaluate(() => window.exportedBlob.text()))).toEqual(sync);
  });

  test('匯出檔名使用本地日期', async () => {
    const page = await openManagement({ sync: testData });
    await openSection(page, 'section-system');
    await page.emulateTimezone('Asia/Taipei');
    const name = await page.evaluate(async () => {
      // 台灣 12/25 07:30，UTC 仍是 12/24
      const fixed = new Date('2026-12-25T07:30:00+08:00').getTime();
      window.Date = class extends Date { constructor() { super(fixed); } };
      URL.createObjectURL = () => 'blob:test';
      return new Promise(resolve => {
        HTMLAnchorElement.prototype.click = function () { resolve(this.download); };
        document.getElementById('export-btn').click();
      });
    });
    expect(name).toBe('teh_backup_20261225_0730.json');
  });

  /** 透過檔案選取欄位匯入，等第一個對話框出現 */
  async function importText(page, text) {
    await page.$eval('#import-file', (input, content) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([content], 'backup.json', { type: 'application/json' }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, text);
    await waitUntil(() => page.dialogs.length, '對話框未出現');
  }

  test('匯入舊格式備份：確認後覆蓋資料、補上 tags 並顯示成功', async () => {
    const page = await openManagement({ sync: testData });
    await importText(page, JSON.stringify({
      publisherBlacklist: [{ name: '匯入出版社', note: '' }],
      authorWhitelist:    [{ name: '匯入作者', note: '', tags: ['x'] }],
      unknownKey: '不應寫入'
    }));
    await waitUntil(() => page.dialogs.length === 2, '成功訊息未出現');

    expect(page.dialogs[0]).toContain('覆蓋');
    expect(page.dialogs[1]).toContain('成功');
    const data = await getSync(page);
    expect(data.publisherBlacklist).toEqual([{ name: '匯入出版社', note: '', tags: [] }]);
    expect(data.authorWhitelist).toEqual([{ name: '匯入作者', note: '', tags: ['x'] }]);
    expect(data.schemaVersion).toBe('0.2.0');
    expect(data).not.toHaveProperty('unknownKey');
  });

  test('匯入後清除「離開清單」標記，避免還原的備註立即到期', async () => {
    const page = await openManagement({
      sync: toBooks({ ...testData, wishlistRemarks: { '1': '舊' }, wishlistTags: { '2': ['a'] }, wishlistRemovedAt: { '1': 1, '2': 1 } })
    });
    await importText(page, JSON.stringify({ wishlistRemarks: { '1': '還原的備註' } }));
    await waitUntil(() => page.dialogs.length === 2, '成功訊息未出現');
    const data = await getData(page);
    expect(data.wishlistRemarks).toEqual({ '1': '還原的備註' });
    expect(data.wishlistRemovedAt).toEqual({});
  });

  test('只覆蓋備份中有的項目；不在備份中的書清除該項目', async () => {
    const page = await openManagement({
      sync: toBooks({ ...testData, wishlistRemarks: { '1': 'a', '2': 'b' }, wishlistTags: { '1': ['x'], '3': ['y'] }, wishlistTagTemplates: ['z'] })
    });
    await importText(page, JSON.stringify({ wishlistRemarks: { '2': '新', '4': 'd' } }));
    await waitUntil(() => page.dialogs.length === 2, '成功訊息未出現');
    expect(await getData(page)).toMatchObject({
      ...testData, wishlistRemarks: { '2': '新', '4': 'd' }, wishlistTags: { '1': ['x'], '3': ['y'] }, wishlistTagTemplates: ['z']
    });
    expect((await getData(page)).wishlistRemarks).toEqual({ '2': '新', '4': 'd' });
  });

  test('只匯入名單時，書籍的離開時間不變', async () => {
    const page = await openManagement({ sync: toBooks({ ...testData, wishlistRemarks: { '1': 'a' }, wishlistRemovedAt: { '1': 5 } }) });
    await importText(page, JSON.stringify({ publisherBlacklist: [] }));
    await waitUntil(() => page.dialogs.length === 2, '成功訊息未出現');
    expect((await getData(page)).wishlistRemovedAt).toEqual({ '1': 5 });
  });

  test('舊備份的名單補上 tags 後超過 8KB 時，仍可匯入', async () => {
    const list = Array.from({ length: 200 }, (_, i) => ({ name: `作者${String(i).padStart(4, '0')}`, note: '' }));
    const page = await openManagement({ sync: testData });
    await importText(page, JSON.stringify({ authorBlacklist: list, wishlistRemarks: { '1': '備註' } }));
    await waitUntil(() => page.dialogs.length === 2, '匯入結果未出現');
    expect(page.dialogs[1]).toContain('成功');
    expect(await getData(page)).toMatchObject({ authorBlacklist: list, wishlistRemarks: { '1': '備註' } });
    await waitUntil(async () => (await namesIn(page, 'author-list')).length === 200, '名單未顯示');
  });

  test('可匯入 490 本書並完整取代既有的 490 本', async () => {
    const books = (offset) => Object.fromEntries(Array.from({ length: 490 }, (_, i) => [String(offset + i), '備註'.repeat(15)]));
    const page = await openManagement({ sync: toBooks({ schemaVersion: '0.2.0', wishlistRemarks: books(1000) }) });
    await importText(page, JSON.stringify({ wishlistRemarks: books(5000), wishlistTags: {} }));
    await waitUntil(() => page.dialogs.length === 2, '成功訊息未出現');
    expect(page.dialogs[1]).toContain('成功');
    expect((await getData(page)).wishlistRemarks).toEqual(books(5000));
  });

  test('匯入資料超過單項 8KB 時，錯誤訊息說明實際原因且不寫入', async () => {
    const page = await openManagement({ sync: testData });
    await importText(page, JSON.stringify({ wishlistRemarks: { '1': 'x'.repeat(9000) } }));
    await waitUntil(() => page.dialogs.length === 2, '錯誤訊息未出現');
    expect(page.dialogs[1]).toContain('8 KB');
    expect(await getSync(page)).toEqual(testData);
  });

  test.each([
    ['不是 JSON',                    'invalid {{{',                                          '無法解析'],
    ['沒有任何有效 key',             { unknownKey: 'value' },                                '不包含有效的備份資料'],
    ['名單是空值',                   { publisherBlacklist: null },                           'publisherBlacklist 格式不符'],
    ['名單不是物件陣列',             { publisherBlacklist: ['not-an-object'] },              'publisherBlacklist 格式不符'],
    ['name 不是字串',                { publisherBlacklist: [{ name: 123 }] },                'publisherBlacklist 格式不符'],
    ['tags 含非字串',                { authorBlacklist: [{ name: 'A', tags: ['ok', 42] }] }, 'authorBlacklist 格式不符'],
    ['wishlistRemarks 值不是字串',   { wishlistRemarks: { '1': 999 } },                      'wishlistRemarks 格式不符'],
    ['wishlistTags 含非字串',        { wishlistTags: { '1': ['ok', null] } },                'wishlistTags 格式不符'],
    ['wishlistTagTemplates 含非字串', { wishlistTagTemplates: [1] },                         'wishlistTagTemplates 格式不符']
  ])('拒絕匯入：%s', async (_name, content, message) => {
    const page = await openManagement({ sync: testData });
    await importText(page, typeof content === 'string' ? content : JSON.stringify(content));

    expect(page.dialogs).toHaveLength(1);
    expect(page.dialogs[0]).toContain(message);
    expect(await getSync(page)).toEqual(testData);
  });
});

test('讀墨設定：開關會寫入並於重新開啟時還原', async () => {
  const page = await openManagement({ sync: testData });
  await page.$eval('#toggle-auto-close-preview', el => el.click());
  const sync = await waitForSync(page, d => d.readmooAutoClosePreviewDialog === true);
  const page2 = await openManagement({ sync });
  await page2.click('button[data-target="section-readmoo"]');
  await waitUntil(() => page2.$eval('#toggle-auto-close-preview', el => el.checked), '開關未還原');
});

describe('資料遷移', () => {
  test('寫入失敗時不更新 schemaVersion，下次重試', async () => {
    // 補上 tags 後超過 8KB
    const list = Array.from({ length: 200 }, (_, i) => ({ name: `作者${String(i).padStart(4, '0')}`, note: '' }));
    const page = await openManagement({ sync: { authorBlacklist: list }, waitForInit: false });
    await waitUntil(async () => (await textsOf(page, '#author-list .item-name')).length === 200, '名單未顯示');
    expect(await getSync(page)).toEqual({ authorBlacklist: list });
  });

  test('0.1.0 格式補上 tags 並更新 schemaVersion', async () => {
    const page = await openManagement({
      sync: { publisherBlacklist: [{ name: '舊格式出版社', note: '測試' }] }
    });
    const data = await getSync(page);
    expect(data.publisherBlacklist).toEqual([{ name: '舊格式出版社', note: '測試', tags: [] }]);
    expect(data).not.toHaveProperty('wishlistTags'); // 舊 key 只由 updateBooks 寫入
    expect(data.schemaVersion).toBe('0.2.0');
    expect(await namesIn(page, 'pub-list')).toEqual(['舊格式出版社']);
  });
});
