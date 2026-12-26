const status = (text) => { document.getElementById('status').textContent = text; };
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function start() {
  const { port, token } = window.TEST_CONFIG;
  localStorage.id ||= crypto.randomUUID();
  const request = async (path, body) => {
    const response = await fetch(`http://127.0.0.1:${port}/${path}`, { method: 'POST', headers: { 'X-Token': token }, body: JSON.stringify({ id: localStorage.id, ...body }) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
  const agent = createAgent(chrome, window.TEH, document.getElementById('old').contentWindow.TEH, window.createOld052(chrome));
  for (;;) {
    try {
      const command = await request('next', {});
      document.getElementById('name').textContent = `裝置 ${command.device}`;
      status('已連線');
      if (!command.method) continue;
      status(`執行：${command.method}`);
      if (!Object.hasOwn(agent, command.method)) throw new Error(`未知的指令 ${command.method}`);
      const result = await Promise.resolve(agent[command.method](command.arg))
        .then(value => ({ value }), error => ({ error: String(error?.message || error) }));
      await request('result', { commandId: command.commandId, ...result });
    } catch (error) {
      status(`等待測試程式（${error.message}）`);
      await wait(2000);
    }
  }
}
window.addEventListener('load', start);
