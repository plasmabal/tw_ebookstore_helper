const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '../../readmoo_reader_main.js'), 'utf8');

/** 在假的 window 中執行 readmoo_reader_main.js */
function load() {
  const window = new EventTarget();
  new Function('window', `with (window) { ${source} }`)(window);
  return { window, send: (name) => window.dispatchEvent(new Event(name)) };
}

const createApp = () => ({
  previewTimer: 1, restAlertTimer: 2, resetPreviewTimer: jest.fn(), resetRestAlertTimer: jest.fn()
});

describe('讀墨閱讀器計時器', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('閱讀器較晚載入時仍會套用，停用後恢復原本的計時器', () => {
    const { window, send } = load();
    const app = createApp();
    const { resetPreviewTimer } = app;
    send('__teh_enable');
    jest.advanceTimersByTime(30000);
    window.MooReaderApp = app;
    jest.advanceTimersByTime(200);
    expect(app.resetPreviewTimer).not.toBe(resetPreviewTimer);
    expect(jest.getTimerCount()).toBe(0);

    send('__teh_disable');
    expect(app.resetPreviewTimer).toBe(resetPreviewTimer);
    expect(resetPreviewTimer).toHaveBeenCalledTimes(1);
  });

  test('沒有閱讀器時停止輪詢，重複啟用不會同時執行多個輪詢，重新啟用可再試', () => {
    const { window, send } = load();
    send('__teh_enable');
    send('__teh_enable');
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(120000);
    expect(jest.getTimerCount()).toBe(0);

    window.MooReaderApp = createApp();
    const { resetPreviewTimer } = window.MooReaderApp;
    send('__teh_enable');
    expect(window.MooReaderApp.resetPreviewTimer).not.toBe(resetPreviewTimer);
  });
});
