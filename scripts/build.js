// 打包 release.zip：只收錄 manifest 與各 HTML 實際引用的檔案，新增的開發用檔案不會誤入。
// 用法：node scripts/build.js [輸出路徑]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function checkIconSize(file, expectedSize) {
  const buffer = fs.readFileSync(path.join(ROOT, file));
  if (buffer.toString('hex', 0, 8) !== '89504e470d0a1a0a') {
    throw new Error(`File is not a valid PNG: ${file}`);
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width !== expectedSize || height !== expectedSize) {
    throw new Error(`Icon size mismatch! ${file} is ${width}x${height}, but must be exactly ${expectedSize}x${expectedSize}.`);
  }
}

function collectFiles(manifest) {
  const pages = [manifest.options_page, manifest.action.default_popup];
  const files = new Set(['LICENSE', ...pages, ...Object.values(manifest.icons)]);
  manifest.content_scripts.forEach(cs => [...(cs.js || []), ...(cs.css || [])].forEach(f => files.add(f)));
  pages.forEach(page => {
    const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
    for (const [, file] of html.matchAll(/<(?:script|link|img)\b[^>]*?\b(?:src|href)="([^"]+)"/g)) files.add(file);
  });
  return [...files];
}

/** 檢查圖示並將需要的檔案複製到 dir；移除開發用的 key，不更動原始檔 */
function assemble(dir, overrides = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  Object.entries(manifest.icons).forEach(([size, file]) => checkIconSize(file, Number(size)));

  const files = collectFiles(manifest);
  files.forEach(file => {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), target);
  });

  delete manifest.key;
  Object.assign(manifest, overrides);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { manifest, count: files.length + 1 };
}

function buildZip(output) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'teh-build-'));
  try {
    const { manifest, count } = assemble(staging);
    // zip 會沿用既有壓縮檔的內容，必須先刪除舊檔
    fs.rmSync(output, { force: true });
    execFileSync('zip', ['-rX', output, '.'], { cwd: staging, stdio: 'inherit' });
    console.log(`✅ ${path.basename(output)} created successfully (v${manifest.version}, ${count} files)`);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = { ROOT, assemble };

if (require.main === module) {
  try {
    buildZip(path.resolve(process.argv[2] || path.join(ROOT, 'release.zip')));
  } catch (err) {
    console.error('❌ Build failed:', err.message);
    process.exitCode = 1;
  }
}
