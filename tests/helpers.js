/**
 * 將資料寫入真擴充功能的 chrome.storage.sync，透過 management.html 特權頁執行。
 * @param {object} data  要寫入的 storage key-value 物件
 */
async function setStorage(data) {
  const setup = await global.browser.newPage();
  await setup.goto(`chrome-extension://${global.EXTENSION_ID}/management.html`);
  await setup.evaluate((d) => chrome.storage.sync.set(d), data);
  await setup.close();
}

module.exports = { setStorage };
