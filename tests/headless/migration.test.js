const { useBrowser, getSync, getLocal, waitUntil } = require('./harness');

const { openSite, openManagement } = useBrowser();

const entry = (name, note = '') => ({ name, note, tags: [] });
const OVERSIZED = [entry('放不下的作者', 'x'.repeat(9000))]; // 超過 sync 單一 key 8KB 上限

// 設定頁與 content script 都會觸發 local → sync 搬移，行為必須一致
describe.each([
  ['設定頁', (options) => openManagement({ ...options, waitForInit: false })],
  ['書店頁面', (options) => openSite({
    ...options, url: 'https://readmoo.com/contributor/1', html: '<h1>放不下的作者</h1>'
  })]
])('local → sync 一次性搬移（%s）', (_name, open) => {
  const isMigrated = async (page) => (await getLocal(page)).localToSyncMigrated === true;

  test('sync 為空時搬移所有舊資料', async () => {
    const local = {
      authorBlacklist: [entry('本機作者')],
      wishlistRemarks: { '1': '本機備註' },
      readmooAutoClosePreviewDialog: true
    };
    const page = await open({ local });
    await waitUntil(() => isMigrated(page), '未標記為完成');
    expect(await getSync(page)).toMatchObject(local);
  });

  test('sync 已有的資料不會被舊資料覆蓋，只補上 sync 沒有的項目', async () => {
    const page = await open({
      sync:  { schemaVersion: '0.2.0', authorBlacklist: [entry('其他裝置同步來的作者')] },
      local: { authorBlacklist: [entry('本機舊作者')], publisherBlacklist: [entry('本機出版社')] }
    });
    await waitUntil(() => isMigrated(page), '未標記為完成');
    const data = await getSync(page);
    expect(data.authorBlacklist).toEqual([entry('其他裝置同步來的作者')]);
    expect(data.publisherBlacklist).toEqual([entry('本機出版社')]);
  });

  test('部分資料放不進 sync 時，其餘照常搬移，且不標記完成以便重試', async () => {
    const local = { authorBlacklist: OVERSIZED, publisherBlacklist: [entry('出版社')], wishlistTags: { '1': ['a'] } };
    const page = await open({ local });
    await waitUntil(async () => (await getSync(page)).wishlistTags, '其餘資料未搬移');
    await waitUntil(async () => (await getSync(page)).publisherBlacklist, '其餘資料未搬移');

    expect(await getSync(page)).toEqual({ publisherBlacklist: local.publisherBlacklist, wishlistTags: local.wishlistTags });
    expect(await getLocal(page)).toEqual(local);
  });

  test('已完成搬移後不再讀取舊資料，避免刪除的條目復活', async () => {
    const page = await open({
      sync:  { schemaVersion: '0.2.0', wishlistTags: {} },
      local: { localToSyncMigrated: true, authorBlacklist: [entry('已刪除的作者')] }
    });
    await new Promise(r => setTimeout(r, 300)); // 驗證「不應發生」，需固定等待
    expect(await getSync(page)).toEqual({ schemaVersion: '0.2.0', wishlistTags: {} });
  });
});

test('設定頁：搬移未完成時不執行 schema 遷移，避免寫入空的 wishlistTags 擋住重試', async () => {
  const local = { wishlistTags: { '1': ['x'.repeat(9000)] }, publisherBlacklist: [entry('出版社')] };
  const page = await openManagement({ local, waitForInit: false });
  await page.waitForSelector('#pub-list .item-name', { timeout: 5000 });
  expect(await getSync(page)).toEqual({ publisherBlacklist: local.publisherBlacklist });
});

test('書店頁面：放不進 sync 的名單仍以本機資料標記', async () => {
  const page = await openSite({
    url: 'https://readmoo.com/contributor/1', html: '<h1>放不下的作者</h1>', local: { authorBlacklist: OVERSIZED }
  });
  await page.waitForSelector('h1.teh-blacklisted-text', { timeout: 5000 });
});
