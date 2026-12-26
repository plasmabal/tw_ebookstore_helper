/**
 * 在頁面內建立模擬的 chrome API（供 page.evaluateOnNewDocument 使用）。
 * 此函式會被序列化後送進瀏覽器執行，不可引用外部變數。
 *
 * 有模擬：callback 與 Promise 兩種呼叫方式、runtime.lastError、onChanged、
 *         sync 的單一 key 8KB、總量 100KB 與 512 個 key 上限。
 * 額外提供 storage.sync.applyRemote()，模擬從其他裝置同步進來的變更（不受配額限制）。
 * 未模擬：寫入頻率上限、跨分頁／跨裝置同步、content script 的 isolated world。
 */
function installFakeChrome(seed) {
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const bytes = (s) => new TextEncoder().encode(s).length;
  // Chrome 儲存物件時依 key 排序
  const sortKeys = (v) => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (typeof v !== 'object' || v === null) return v;
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])]));
  };
  // Chrome 序列化時把 <、U+2028、U+2029 轉為 6 個字元；超過 32 位元的整數存為浮點數：
  // 2147483648 → 2147483648.0，13 位數以上（時間戳）→ 1.782712345678e+12（皆為真 Chrome 實測）
  const itemSize = ([k, v]) => {
    let extra = 0;
    const json = JSON.stringify(v, (_, x) => {
      if (Number.isInteger(x) && (x > 2147483647 || x < -2147483648)) {
        extra += (Math.abs(x) >= 1e12 ? x.toExponential() : `${x}.0`).length - String(x).length;
      }
      return x;
    });
    return bytes(k) + bytes(json.replace(/[<\u2028\u2029]/g, 'xxxxxx')) + extra;
  };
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
        const incoming = sortKeys(clone(items));
        return respond(() => {
          const next = { ...data, ...incoming };
          if (limits) {
            if (Object.entries(incoming).some(e => itemSize(e) > limits.perItem)) {
              throw new Error('Resource::kQuotaBytesPerItem quota exceeded');
            }
            if (Object.entries(next).reduce((sum, e) => sum + itemSize(e), 0) > limits.total) {
              throw new Error('Resource::kQuotaBytes quota exceeded');
            }
            if (Object.keys(next).length > limits.maxItems) {
              throw new Error('MAX_ITEMS quota exceeded');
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
      },
      applyRemote(items, removedKeys = []) {
        const next = { ...data, ...sortKeys(clone(items)) };
        removedKeys.forEach(k => delete next[k]);
        commit(next);
      }
    };
  }

  window.chrome = {
    runtime,
    storage: {
      sync: createArea('sync', { perItem: 8192, total: 102400, maxItems: 512 }),
      local: createArea('local', null),
      onChanged: { addListener: (fn) => listeners.push(fn) }
    }
  };
}

module.exports = { installFakeChrome };
