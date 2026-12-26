// 提示需停留 5 秒才算看過；獨立成檔以便與其他測試平行執行
const { useBrowser, getSync, getLocal, waitUntil, waitForSync, settle, textsOf } = require('./harness');

const { openSite, openManagement } = useBrowser();

const SYNC = { schemaVersion: '0.2.0', wishlistRemarks: { '12345': '甲' } };
const openCart = (options, hash = '#wishlist') =>
  openSite({ ...options, url: `https://readmoo.com/checkout/cart${hash}`, fixture: 'wishlist.html' });
const reopen = async (page, open) => open({ sync: await getSync(page), local: await getLocal(page) });
const waitForToast = async (page) => {
  await page.waitForSelector('.teh-toast', { timeout: 5000 });
  expect((await textsOf(page, '.teh-toast')).join()).toContain('備註格式已更新');
};
const waitUntilSeen = (page) => waitUntil(
  async () => (await getLocal(page)).wishlistMigrationNotice === false, '未標記為已看過', 9000
);

describe('首次搬移的提示', () => {
  test('首頁不顯示；待購清單顯示，還沒看清楚就換頁會再次顯示，看過後不再顯示', async () => {
    const home = await openSite({ sync: SYNC, url: 'https://readmoo.com/', html: '<h1>首頁</h1>' });
    await waitForSync(home, d => d.wb_12345);
    await settle();
    expect(await home.$('.teh-toast')).toBeNull();

    const first = await reopen(home, openCart);
    await waitForToast(first);
    const second = await reopen(first, openCart);
    await waitForToast(second);
    await waitUntilSeen(second);

    const third = await reopen(second, openCart);
    await settle();
    expect(await third.$('.teh-toast')).toBeNull();
  });

  test('從購物車切換到待購清單時顯示', async () => {
    const page = await openCart({ sync: SYNC }, '#cart');
    await waitForSync(page, d => d.wb_12345);
    await settle();
    expect(await page.$('.teh-toast')).toBeNull();
    await page.evaluate(() => { window.location.hash = '#wishlist'; });
    await waitForToast(page);
  });

  test('設定頁顯示提示並標記為已看過；沒有舊資料時不顯示', async () => {
    const page = await openManagement({ sync: SYNC });
    await page.waitForSelector('#migration-notice:not([hidden])', { timeout: 5000 });
    await waitUntilSeen(page);
    const page2 = await openManagement({ sync: { schemaVersion: '0.2.0' } });
    expect(await page2.$eval('#migration-notice', el => el.hidden)).toBe(true);
  });
});
