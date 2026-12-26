// 兩個 Chrome 的實際同步測試。步驟說明見 README.md。
//   node tests/sync/run.js --build      只建立測試用擴充功能
//   node tests/sync/run.js --open       建立測試用擴充功能，並開啟兩個獨立的 Chrome
//   node tests/sync/run.js              等兩邊連線後依序執行所有情境
//   node tests/sync/run.js --only=0.5.2 只執行名稱包含該文字的情境（連線測試一定執行）
//   node tests/sync/run.js --simulate   不開 Chrome，以簡化的同步模型檢查測試程式本身
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');
const allScenarios = require('./scenarios');
const { buildOld052 } = require('./v052');

const ROOT = path.resolve(__dirname, '../..');
const TARGET = path.join(os.homedir(), 'ChromeExtensions/teh-synctest');
const EXTENSION = path.join(TARGET, 'extension');
const PORT = 47831;
const OLD_VERSION = 'v0.6.0';
const only = process.argv.find(arg => arg.startsWith('--only='))?.slice('--only='.length);
const scenarios = allScenarios.filter(([name], i) => i === 0 || !only || name.includes(only));
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function build() {
  fs.mkdirSync(TARGET, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(EXTENSION, 'old'), { recursive: true });
  fs.readdirSync(path.join(__dirname, 'extension')).forEach(file => fs.copyFileSync(path.join(__dirname, 'extension', file), path.join(EXTENSION, file)));
  ['teh-constants.js', 'teh-sync.js', 'teh-books.js'].forEach(file => fs.copyFileSync(path.join(ROOT, file), path.join(EXTENSION, file)));
  ['teh-constants.js', 'teh-sync.js'].forEach(file => fs.writeFileSync(path.join(EXTENSION, 'old', file),
    execFileSync('git', ['show', `${OLD_VERSION}:${file}`], { cwd: ROOT })));
  fs.writeFileSync(path.join(EXTENSION, 'old', 'v052.js'), buildOld052());
  const config = path.join(EXTENSION, 'config.js');
  if (!fs.existsSync(config)) fs.writeFileSync(config, `window.TEST_CONFIG = ${JSON.stringify({ port: PORT, token: crypto.randomUUID() })};\n`);
}

function openChromes() {
  ['A', 'B'].forEach(name => spawn('open', ['-na', 'Google Chrome', '--args',
    `--user-data-dir=${path.join(TARGET, `profile-${name}`)}`, '--no-first-run', 'chrome://extensions'], { stdio: 'ignore' }));
}

/** 等兩個擴充功能頁面連線，回傳以 HTTP 傳送指令的裝置 */
async function connect() {
  const { token } = JSON.parse(fs.readFileSync(path.join(EXTENSION, 'config.js'), 'utf8').match(/\{.*\}/)[0]);
  const clients = new Map();
  const pending = new Map();
  const server = http.createServer(async (request, response) => {
    if (request.headers['x-token'] !== token) { response.writeHead(403).end(); return; }
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = JSON.parse(text);
    const reply = (data) => response.end(JSON.stringify(data));
    if (request.url === '/result') { pending.get(body.commandId)?.(body); pending.delete(body.commandId); reply({}); return; }
    if (!clients.has(body.id)) {
      if (clients.size === 2) { response.writeHead(409).end(); return; }
      clients.set(body.id, { device: 'AB'[clients.size], queue: [], notify: () => {} });
      console.log(`裝置 ${clients.get(body.id).device} 已連線`);
    }
    const client = clients.get(body.id);
    if (!client.queue.length) await Promise.race([new Promise(resolve => { client.notify = resolve; }), sleep(20000)]);
    reply({ device: client.device, ...client.queue.shift() });
  });
  await new Promise((resolve, reject) => server.on('error', reject).listen(PORT, '127.0.0.1', resolve));
  console.log('等待兩個測試頁面連線…');
  while (clients.size < 2) await sleep(500);

  const deviceFor = (client) => new Proxy({}, { get: (_, method) => (arg) => new Promise((resolve, reject) => {
    const commandId = crypto.randomUUID();
    const timer = setTimeout(() => { pending.delete(commandId); reject(new Error(`裝置 ${client.device} 沒有回應：${method}`)); }, 60000);
    pending.set(commandId, ({ value, error }) => { clearTimeout(timer); if (error) reject(new Error(error)); else resolve(value); });
    client.queue.push({ commandId, method, arg });
    client.notify();
  }) });
  return { devices: [...clients.values()].map(deviceFor), close: () => { server.close(); server.closeAllConnections(); }, limits: { timeout: 300000, interval: 2000, settle: 30000 } };
}

/** 簡化的同步模型：每個 key 獨立，衝突時以伺服器為準，伺服器上為刪除時保留本機修改 */
function simulate() {
  const { createDevice, openPage } = require('../logic/booksHarness');
  const { createAgent } = require('./extension/agent');
  const oldSource = ['teh-constants.js', 'teh-sync.js'].map(file => execFileSync('git', ['show', `${OLD_VERSION}:${file}`], { cwd: ROOT, encoding: 'utf8' })).join('\n');
  const server = new Map(); // key → { version, value }
  let version = 0;
  const all = [0, 1].map(() => {
    const chrome = createDevice();
    const window = {};
    const locks = { request: (_name, task) => task() };
    new Function('window', 'chrome', 'navigator', oldSource)(window, chrome, { locks });
    new Function('window', buildOld052())(window);
    const device = { chrome, known: new Map(), isOffline: false };
    const clear = async (area) => area.remove(Object.keys(await area.get(null)));
    device.agent = {
      ...createAgent(chrome, openPage(chrome), window.TEH, window.createOld052(chrome)),
      clear: async () => { await clear(chrome.storage.sync); await clear(chrome.storage.local); },
      offline: async (value) => { device.isOffline = value; }
    };
    return device;
  });
  const text = (value) => (value === undefined ? undefined : JSON.stringify(value));
  const timer = setInterval(async () => {
    for (const { chrome, known, isOffline } of all) {
      if (isOffline) continue;
      const data = await chrome.storage.sync.get(null);
      const incoming = {};
      const removed = [];
      new Set([...Object.keys(data), ...known.keys(), ...server.keys()]).forEach(key => {
        const [mine, theirs] = [known.get(key) || {}, server.get(key) || {}];
        const isDirty = text(data[key]) !== text(mine.value);
        if (theirs.version !== mine.version && !(isDirty && theirs.value === undefined)) {
          if (theirs.value === undefined) removed.push(key); else incoming[key] = theirs.value;
          known.set(key, theirs);
        } else if (isDirty) {
          const entry = { version: ++version, value: data[key] };
          server.set(key, entry);
          known.set(key, entry);
        }
      });
      chrome.storage.sync.applyRemote(incoming, removed);
    }
  }, 5);
  return { devices: all.map(d => d.agent), close: () => clearInterval(timer), limits: { timeout: 2000, interval: 20, settle: 60 } };
}

async function main() {
  if (process.argv.includes('--build') || process.argv.includes('--open')) {
    build();
    console.log(`測試用擴充功能：${EXTENSION}`);
    if (process.argv.includes('--open')) openChromes();
    return;
  }
  const { devices, close, limits } = process.argv.includes('--simulate') ? simulate() : await connect();
  const until = async (condition) => {
    const end = Date.now() + limits.timeout;
    while (Date.now() < end) { if (await condition()) return true; await sleep(limits.interval); }
    return false;
  };
  const settle = () => sleep(limits.settle);
  const [a, b] = devices.map(device => new Proxy(device, { get: (target, name) => {
    if (name === 'settle') return settle; // 讓已寫入的內容有時間送達伺服器
    return name === 'then' ? undefined : target[name];
  } }));
  const sorted = (data) => JSON.stringify(Object.entries(data).sort(([x], [y]) => (x < y ? -1 : 1)));
  const isSame = async () => sorted((await a.get()).sync) === sorted((await b.get()).sync);
  // 兩邊一致後再等一段時間確認穩定，避免剛寫入、尚未送出時誤判
  const same = () => until(async () => { if (!await isSame()) return false; await settle(); return isSame(); });
  const attempt = (promise) => promise.then(() => '成功', error => `失敗（${error.message}）`);

  const lines = [`# 同步測試結果 ${new Date().toISOString()}`, ''];
  const log = (line) => { console.log(line); lines.push(line); };
  let failures = 0;
  const reset = async () => {
    await a.offline(false); await b.offline(false);
    await a.clear(); await b.clear();
    if (!await until(async () => Object.keys((await a.get()).sync).length + Object.keys((await b.get()).sync).length === 0)) throw new Error('無法清空測試資料');
    await settle();
  };
  const check = (text, isOk) => { if (!isOk) failures++; log(`- ${isOk ? '✅' : '❌'} ${text}`); };
  try {
    for (const [name, run] of scenarios) {
      log(`\n## ${name}`);
      try {
        await reset();
        const result = await run({ a, b, until, same, attempt, check, note: (text) => log(`- ℹ️ ${text}`) });
        if (result === false) { log('\n基本同步不成功，停止其他情境。'); break; }
      } catch (error) { check(`執行失敗：${error.message}`, false); }
    }
  } finally {
    await reset().catch(error => log(`清理失敗：${error.message}`));
    close();
  }
  log(`\n${failures ? `❌ ${failures} 項不符合預期` : '✅ 全部符合預期'}`);
  if (!process.argv.includes('--simulate')) {
    const file = path.join(TARGET, 'result.md');
    fs.writeFileSync(file, lines.join('\n'));
    console.log(`結果已存到 ${file}`);
  }
  process.exitCode = failures ? 1 : 0;
}
main().catch(error => { console.error(error); process.exit(1); });
