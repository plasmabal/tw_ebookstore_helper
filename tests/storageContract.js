/**
 * chrome.storage 的行為契約。模擬的 chrome（headless 組）與真 Chrome（extension 組）
 * 都執行同一份測試，確保模擬行為沒有偏離真實環境。
 *
 * @param {() => Promise<object>} openPage 開啟一個可使用 chrome.storage 的頁面
 */
function describeStorageContract(openPage) {
  describe('chrome.storage 契約', () => {
    let page;
    beforeAll(async () => { page = await openPage(); });
    beforeEach(async () => {
      await page.evaluate(async () => {
        await chrome.storage.sync.clear();
        await chrome.storage.local.clear();
      });
    });
    afterAll(async () => { if (page && !page.isClosed()) await page.close(); });

    test('get 支援字串、陣列、預設值物件與 null', async () => {
      const results = await page.evaluate(async () => {
        const { sync } = chrome.storage;
        await sync.set({ a: 1, b: [2] });
        return [await sync.get('a'), await sync.get(['b', 'x']), await sync.get({ a: 0, x: 9 }), await sync.get(null)];
      });
      expect(results).toEqual([{ a: 1 }, { b: [2] }, { a: 1, x: 9 }, { a: 1, b: [2] }]);
    });

    test('remove 只移除指定 key', async () => {
      const result = await page.evaluate(async () => {
        await chrome.storage.sync.set({ a: 1, b: 2 });
        await chrome.storage.sync.remove('a');
        return chrome.storage.sync.get(null);
      });
      expect(result).toEqual({ b: 2 });
    });

    test('單一 key 上限為 8192 bytes（key + JSON，中文以 UTF-8 計）', async () => {
      const results = await page.evaluate(async () => {
        const attempt = (value) => chrome.storage.sync.set({ k: value }).then(() => 'ok', e => e.message);
        // 1 byte 的 key + 2 bytes 引號 + 內容
        return [await attempt('x'.repeat(8189)), await attempt('x'.repeat(8190)),
                await attempt('中'.repeat(2729)), await attempt('中'.repeat(2730))];
      });
      expect(results[0]).toBe('ok');
      expect(results[1]).toMatch(/quota/i);
      expect(results[2]).toBe('ok');
      expect(results[3]).toMatch(/quota/i);
    });

    test('超過配額時整批不寫入，callback 可讀到 lastError', async () => {
      const result = await page.evaluate(async () => {
        const message = await new Promise(resolve => {
          chrome.storage.sync.set({ small: 1, big: 'x'.repeat(9000) }, () => resolve(chrome.runtime.lastError?.message));
        });
        return { message, data: await chrome.storage.sync.get(null) };
      });
      expect(result.message).toMatch(/quota/i);
      expect(result.data).toEqual({});
    });

    test('總量上限為 100KB', async () => {
      const message = await page.evaluate(async () => {
        const items = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`k${i}`, 'x'.repeat(8000)]));
        return chrome.storage.sync.set(items).then(() => 'ok', e => e.message);
      });
      expect(message).toMatch(/quota/i);
    });

    test('最多 512 個 key', async () => {
      const results = await page.evaluate(async () => {
        const attempt = (items) => chrome.storage.sync.set(items).then(() => 'ok', e => e.message);
        const items = Object.fromEntries(Array.from({ length: 512 }, (_, i) => [`k${i}`, 1]));
        return [await attempt(items), await attempt({ extra: 1 }), await attempt({ k0: 2 }),
                Object.keys(await chrome.storage.sync.get(null)).length];
      });
      expect(results).toEqual(['ok', expect.stringMatching(/quota|MAX_ITEMS/i), 'ok', 512]);
    });

    test('同一次 set 放大與清空不同的 key 時，以寫入後的總量計算', async () => {
      const results = await page.evaluate(async () => {
        const attempt = (items) => chrome.storage.sync.set(items).then(() => 'ok', e => e.message);
        const big = 'x'.repeat(8000);
        await chrome.storage.sync.set(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, big])));
        // 新資料排在前面：若逐一檢查就會先超過總量
        return [await attempt({ a: big }), await attempt({ a: big, k0: {} }),
                (await chrome.storage.sync.get(['a', 'k0']))];
      });
      expect(results[0]).toMatch(/quota/i);
      expect(results[1]).toBe('ok');
      expect(results[2]).toEqual({ a: 'x'.repeat(8000), k0: {} });
    });

    test('大小以 Chrome 的序列化結果計算：< 與 U+2028 占 6 bytes，時間戳以科學記號儲存', async () => {
      const results = await page.evaluate(async () => {
        const attempt = (value) => chrome.storage.sync.set({ k: value }).then(() => 'ok', e => e.message);
        // stored：Chrome 實際寫入的文字
        const record = (r, stored, spare) =>
          ({ n: 'x'.repeat(8192 - `k{"n":"","r":${stored}}`.length + spare), r });
        return [
          await attempt('<'.repeat(1364)), await attempt('<'.repeat(1365)),
          await attempt('\u2028'.repeat(1364)), await attempt('\u2028'.repeat(1365)),
          await attempt(record(1782712345678, '1.782712345678e+12', 0)),
          await attempt(record(1782712345678, '1.782712345678e+12', 1)),
          await attempt(record(1782000000000, '1.782e+12', 0)),
          await attempt(record(1782000000000, '1.782e+12', 1))
        ];
      });
      const tooBig = expect.stringMatching(/quota/i);
      expect(results).toEqual(['ok', tooBig, 'ok', tooBig, 'ok', tooBig, 'ok', tooBig]);
    });

    test('物件的 key 儲存後依字串排序', async () => {
      const keys = await page.evaluate(async () => {
        await chrome.storage.sync.set({ k: { b: 1, a: 2, wb_10: 3, wb_9: 4 } });
        return Object.keys((await chrome.storage.sync.get('k')).k);
      });
      expect(keys).toEqual(['a', 'b', 'wb_10', 'wb_9']);
    });

    test('批次 remove 只觸發一次 onChanged', async () => {
      const events = await page.evaluate(async () => {
        await chrome.storage.sync.set({ a: {}, b: 2, c: 3 });
        await new Promise(r => setTimeout(r, 200));
        const received = [];
        chrome.storage.onChanged.addListener((changes) => received.push(changes));
        await chrome.storage.sync.remove(['a', 'b', 'missing']);
        await new Promise(r => setTimeout(r, 200));
        return received;
      });
      expect(events).toEqual([{ a: { oldValue: {} }, b: { oldValue: 2 } }]);
    });

    test('onChanged 只包含有變動的 key，並附新舊值', async () => {
      const event = await page.evaluate(async () => {
        await chrome.storage.sync.set({ same: 1, edited: 'old' });
        // 等初始寫入的事件過去，再開始監聽
        await new Promise(r => setTimeout(r, 200));
        const received = new Promise(resolve => {
          chrome.storage.onChanged.addListener((changes, area) => resolve({ changes, area }));
        });
        await chrome.storage.sync.set({ same: 1, edited: 'new', added: true });
        return received;
      });
      expect(event).toEqual({
        area: 'sync',
        changes: { edited: { oldValue: 'old', newValue: 'new' }, added: { newValue: true } }
      });
    });
  });
}

module.exports = { describeStorageContract };
