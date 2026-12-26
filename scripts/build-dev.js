// 產生供本機 Chrome「載入未封裝項目」使用的開發版目錄，與專案目錄及商店版完全分開。
// manifest 不含 key，Chrome 會依目錄路徑產生 ID：路徑不變 ID 就不變，且不同於商店版。
// 用法：npm run build:dev（之後到 chrome://extensions 重新載入「(DEV)」版本）
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { ROOT, assemble } = require('./build');

const DEV_NAME = 'Taiwan Ebookstore Helper (DEV)';
const TARGET = path.resolve(process.argv[2] || path.join(os.homedir(), 'ChromeExtensions/tw_ebookstore_helper-dev'));

try {
  if (fs.existsSync(TARGET) && fs.readdirSync(TARGET).length > 0) {
    // 只清空由本腳本產生的目錄
    const manifestPath = path.join(TARGET, 'manifest.json');
    const name = fs.existsSync(manifestPath) && JSON.parse(fs.readFileSync(manifestPath, 'utf8')).name;
    if (name !== DEV_NAME) throw new Error(`${TARGET} 已有其他內容，未更動`);
    fs.readdirSync(TARGET).forEach(entry => fs.rmSync(path.join(TARGET, entry), { recursive: true }));
  }
  fs.mkdirSync(TARGET, { recursive: true });

  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).version;
  const revision = execFileSync('git', ['describe', '--always', '--dirty', '--exclude=*'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const { count } = assemble(TARGET, { name: DEV_NAME, version_name: `${version}-dev (${revision})` });
  console.log(`✅ ${TARGET} (${version}, ${revision}, ${count} files)`);
} catch (err) {
  console.error('❌ Dev build failed:', err.message);
  process.exitCode = 1;
}
