// 在 Node 中直接執行 teh-books.js，搭配模擬的 chrome.storage。
// 可用同一份 storage 開啟多個頁面，並在指定的寫入步驟中斷或插入外部變更。
const fs = require('fs');
const path = require('path');
const { installFakeChrome } = require('../headless/fakeChrome');

const ROOT = path.resolve(__dirname, '../..');
const SOURCE = ['teh-constants.js', 'teh-sync.js', 'teh-books.js']
  .map(file => fs.readFileSync(path.join(ROOT, file), 'utf8')).join('\n');

function createDevice({ sync = {}, local = {} } = {}) {
  const previous = global.window;
  global.window = {};
  installFakeChrome({ sync, local });
  const { chrome } = global.window;
  global.window = previous;
  return chrome;
}

function createLocks() {
  let tail = Promise.resolve();
  return { request: (_name, task) => (tail = tail.catch(() => {}).then(task)) };
}

/**
 * 開啟一個頁面，回傳其 window.TEH。
 * @param {object} chrome                 createDevice 的結果；同一裝置的頁面共用
 * @param {object} [options]
 * @param {object} [options.locks]        同網域的頁面共用同一個 createLocks()
 * @param {function} [options.beforeWrite] (次序, 方法, 內容) => void，每次寫入前呼叫；拋錯代表該次寫入失敗
 * @param {function} [options.afterWrite]  同上，寫入完成後呼叫
 */
function openPage(chrome, { locks = createLocks(), beforeWrite, afterWrite } = {}) {
  let count = 0;
  const wrap = (name, area) => Object.fromEntries(['get', 'set', 'remove'].map(method => [method, async (arg) => {
    if (method === 'get') return area.get(arg);
    const order = ++count;
    await beforeWrite?.(order, `${name}.${method}`, arg);
    const result = await area[method](arg);
    await afterWrite?.(order, `${name}.${method}`, arg);
    return result;
  }]));
  const wrapped = {
    runtime: chrome.runtime,
    storage: { ...chrome.storage, sync: wrap('sync', chrome.storage.sync), local: wrap('local', chrome.storage.local) }
  };
  const window = {};
  new Function('window', 'chrome', 'navigator', SOURCE)(window, wrapped, { locks });
  return window.TEH;
}

const readAll = async (chrome) => ({ sync: await chrome.storage.sync.get(null), local: await chrome.storage.local.get(null) });

module.exports = { createDevice, createLocks, openPage, readAll };
