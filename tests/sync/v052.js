// 由 v0.5.2 的原始程式產生 window.createOld052(chrome)，供 run.js 建立測試擴充功能與 --simulate 使用。
// 儲存相關的程式一字不改；只把畫面函式換成空函式，並以假的 document 提供待購清單上的書。
const { execFileSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const read = (file) => execFileSync('git', ['show', `v0.5.2:${file}`], { cwd: ROOT, encoding: 'utf8' });

function slice(text, start, end) {
  const [from, to] = [text.indexOf(start), text.indexOf(end)];
  if (from < 0 || to < from) throw new Error(`v0.5.2 找不到「${start}」到「${end}」`);
  return text.slice(from, to);
}

function buildOld052() {
  const content = read('content.js').trimEnd();
  if (!content.endsWith('})();')) throw new Error('v0.5.2 content.js 的結尾和預期不同');
  const management = read('management.js');
  return `window.createOld052 = (chrome) => {
  function openPage(document, window, MutationObserver, onRun) {
    let api;
    ${content.slice(0, -'})();'.length)}
    injectPriceInfo = checkLists = handleBookPageWishlistButton = injectBookDetailNote = renderTagFilterBar = applyActiveFilters = () => {};
    const originalRun = run;
    run = (refresh) => { originalRun(refresh); onRun(); };
    api = { save: saveWishlistData };
    })();
    return api;
  }
  function openOptions() {
    ${slice(management, 'const LIST_KEYS', '// Shared tag pool')}
    ${slice(management, 'const MIGRATIONS', '// --- Settings Loading ---')}
    return migrateLocalToSync().then(runMigrations);
  }
  let page;
  const flush = () => chrome.storage.sync.get(null); // 0.5.2 的清理沒有等待寫入完成；後送出的讀取會排在寫入之後
  const toItems = (ids) => ids.map(id => ({
    dataset: {},
    querySelector: (selector) => (selector === '.item-cover-link' ? { href: 'https://readmoo.com/book/' + id } : null)
  }));
  return {
    /** 開啟待購清單，畫面上有 ids 這些書 */
    async openWishlist(ids) {
      const current = { items: toItems(ids) };
      const document = { body: {}, addEventListener: () => {}, querySelector: () => null, querySelectorAll: (selector) => (selector === 'li.cart-list-item' ? current.items : []) };
      const fakeWindow = {
        TEH: { findSite: () => ({}) },
        location: { hash: '#wishlist', pathname: '/' },
        addEventListener: (_type, listener) => { current.revisit = listener; }
      };
      await new Promise(resolve => {
        current.api = openPage(document, fakeWindow, class { observe() {} }, resolve);
      });
      page = current;
      await flush();
    },
    /** 在同一個分頁切換後再回到待購清單，此時畫面上只有 ids 這些書 */
    async revisitWishlist(ids) { page.items = toItems(ids); page.revisit(); await flush(); },
    /** 在目前的分頁儲存一本書 */
    save: ({ id, note, tags = [] }) => new Promise(resolve => page.api.save(id, note, tags, resolve)),
    openOptions
  };
};
`;
}
module.exports = { buildOld052 };
