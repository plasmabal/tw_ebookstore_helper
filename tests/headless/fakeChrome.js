/**
 * 在頁面內建立模擬的 chrome API（供 page.evaluateOnNewDocument 使用）。
 * 此函式會被序列化後送進瀏覽器執行，不可引用外部變數。
 *
 * 有模擬：callback 與 Promise 兩種呼叫方式、runtime.lastError、onChanged、
 *         sync 的單一 key 8KB 與總量 100KB 上限。
 * 未模擬：寫入頻率上限、跨分頁／跨裝置同步、content script 的 isolated world。
 */
function installFakeChrome(seed) {
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const bytes = (s) => new TextEncoder().encode(s).length;
  const itemSize = ([k, v]) => bytes(k) + bytes(JSON.stringify(v));
  const listeners = [];
  const runtime = { id: 'fake-extension-id' };

  // 有 callback 時透過 lastError 回報錯誤，否則 reject Promise
  function respond(work, callback) {
    const promise = Promise.resolve().then(work);
    if (!callback) return promise;
    promise.then(
      (value) => callback(value),
      (error) => {
        runtime.lastError = { message: error.message };
        try { callback(); } finally { delete runtime.lastError; }
      }
    );
  }

  function createArea(name, limits) {
    let data = clone(seed[name] || {});

    function commit(next) {
      const changes = {};
      new Set([...Object.keys(data), ...Object.keys(next)]).forEach(key => {
        if (JSON.stringify(data[key]) === JSON.stringify(next[key])) return;
        changes[key] = {};
        if (key in data) changes[key].oldValue = clone(data[key]);
        if (key in next) changes[key].newValue = clone(next[key]);
      });
      data = next;
      if (Object.keys(changes).length) {
        setTimeout(() => listeners.forEach(fn => fn(clone(changes), name)), 0);
      }
    }

    return {
      get(keys, callback) {
        if (typeof keys === 'function') { callback = keys; keys = null; }
        return respond(() => {
          if (keys === null || keys === undefined) return clone(data);
          const isDefaults = typeof keys === 'object' && !Array.isArray(keys);
          const result = isDefaults ? clone(keys) : {};
          const names = isDefaults ? Object.keys(keys) : [].concat(keys);
          names.forEach(k => { if (k in data) result[k] = clone(data[k]); });
          return result;
        }, callback);
      },
      set(items, callback) {
        const incoming = clone(items);
        return respond(() => {
          const next = { ...data, ...incoming };
          if (limits) {
            if (Object.entries(incoming).some(e => itemSize(e) > limits.perItem)) {
              throw new Error('Resource::kQuotaBytesPerItem quota exceeded');
            }
            if (Object.entries(next).reduce((sum, e) => sum + itemSize(e), 0) > limits.total) {
              throw new Error('Resource::kQuotaBytes quota exceeded');
            }
          }
          commit(next);
        }, callback);
      },
      remove(keys, callback) {
        return respond(() => {
          const next = { ...data };
          [].concat(keys).forEach(k => delete next[k]);
          commit(next);
        }, callback);
      },
      clear(callback) {
        return respond(() => commit({}), callback);
      }
    };
  }

  window.chrome = {
    runtime,
    storage: {
      sync: createArea('sync', { perItem: 8192, total: 102400 }),
      local: createArea('local', null),
      onChanged: { addListener: (fn) => listeners.push(fn) }
    }
  };
}

module.exports = { installFakeChrome };
