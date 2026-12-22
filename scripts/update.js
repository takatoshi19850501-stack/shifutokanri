// アプリを最新版に更新する（update-windows.bat / update-mac.command から実行）
//
// ・GitHub から最新版をダウンロードして、アプリのファイルだけを入れ替える
// ・data フォルダ（利用者・シフトなどのデータ、バックアップ、証明書）には一切触れない
// ・入れ替える前の版を data/app-backup に保存（直近3回分）
// ・送信するのは「最新版があるか」の問い合わせとダウンロードだけで、利用者の情報は送らない
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawnSync } = require('node:child_process');

const REPO = 'takatoshi19850501-stack/shifutokanri';
const BRANCH = 'main';
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const VERSION_FILE = path.join(ROOT, '.version');
// 更新で中身を丸ごと入れ替えるフォルダ（ここにある古いファイルは消える）
const MANAGED_DIRS = ['server', 'public', 'test', 'scripts'];
// 触らないもの
const KEEP = (rel) => rel === '.version' || rel.startsWith('data/') || rel.startsWith('node_modules/') || rel.startsWith('public/vendor/') || rel.startsWith('.git/');

const log = (...a) => console.log(...a);
function fail(msg) { console.error('\n' + msg + '\n'); process.exit(1); }

function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
    s.setTimeout(1000, () => { s.destroy(); resolve(false); });
  });
}

async function latestSha() {
  const r = await fetch(`https://api.github.com/repos/${REPO}/commits/${BRANCH}`, { headers: { Accept: 'application/vnd.github.sha', 'User-Agent': 'houmon-shift-updater' } });
  if (!r.ok) throw new Error(`最新版の確認に失敗しました（${r.status}）`);
  return (await r.text()).trim();
}
async function download() {
  const r = await fetch(`https://codeload.github.com/${REPO}/zip/refs/heads/${BRANCH}`, { headers: { 'User-Agent': 'houmon-shift-updater' } });
  if (!r.ok) throw new Error(`ダウンロードに失敗しました（${r.status}）`);
  return Buffer.from(await r.arrayBuffer());
}

function walk(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out); else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

function backupCurrent() {
  const dir = path.join(DATA_DIR, 'app-backup');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dest = path.join(dir, stamp);
  fs.mkdirSync(dest, { recursive: true });
  for (const rel of walk(ROOT)) {
    if (KEEP(rel)) continue;
    const to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), to);
  }
  if (fs.existsSync(VERSION_FILE)) fs.copyFileSync(VERSION_FILE, path.join(dest, '.version'));
  // 直近3回分だけ残す
  const olds = fs.readdirSync(dir).sort().reverse().slice(3);
  for (const o of olds) fs.rmSync(path.join(dir, o), { recursive: true, force: true });
  return dest;
}

async function main() {
  log('訪問シフト調整アプリの更新を確認しています…');
  if (fs.existsSync(path.join(ROOT, '.git')) && !process.argv.includes('--force')) {
    fail('このフォルダは Git で管理されています（開発用）。git pull で更新してください。');
  }
  const ports = [Number(process.env.PORT || 8080), Number(process.env.HTTPS_PORT || 8443)];
  for (const p of ports) {
    if (await portInUse(p)) fail('アプリが起動したままです。先にアプリの黒い画面を閉じてから、もう一度更新してください。');
  }

  const current = fs.existsSync(VERSION_FILE) ? fs.readFileSync(VERSION_FILE, 'utf8').trim() : '';
  // 版の確認（GitHub の混雑などで確認できないときは、ダウンロードした中身に書かれた版で判断する）
  let sha = null;
  try { sha = await latestSha(); } catch { sha = null; }
  if (sha && current === sha) { log('\nすでに最新版です。更新の必要はありません。'); return; }

  let JSZip;
  try { JSZip = require('jszip'); } catch { fail('更新に必要な部品が見つかりません。start-windows.bat（Mac は start-mac.command）で一度起動してから、もう一度お試しください。'); }
  log('最新版をダウンロードしています…');
  let zipBuf;
  try { zipBuf = await download(); } catch (e) { fail(`${e.message}\nインターネットにつながっているか確認してください。`); }
  const zip = await JSZip.loadAsync(zipBuf);
  const zipSha = /^[0-9a-f]{40}$/.test(String(zip.comment || '').trim()) ? String(zip.comment).trim() : null;
  sha = zipSha || sha || 'unknown-' + Date.now();
  if (current === sha) { log('\nすでに最新版です。更新の必要はありません。'); return; }
  log('新しい版があります。入れ替えます…');
  const files = new Map(); // rel -> zip entry
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const rel = name.split('/').slice(1).join('/'); // 先頭の「shifutokanri-main/」を外す
    if (!rel || KEEP(rel)) continue;
    if (rel.includes('..') || path.isAbsolute(rel)) continue; // 念のため
    files.set(rel, entry);
  }
  if (!files.has('package.json') || !files.has('server/server.js')) fail('ダウンロードした内容が正しくありません。時間をおいてもう一度お試しください。');

  const backup = backupCurrent();
  log(`今の版を保存しました：${path.relative(ROOT, backup)}`);

  const oldPkg = fs.existsSync(path.join(ROOT, 'package.json')) ? fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8') : '';
  const oldLock = fs.existsSync(path.join(ROOT, 'package-lock.json')) ? fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8') : '';

  // 新しい版にないファイルを消す（入れ替え対象のフォルダの中だけ）
  for (const d of MANAGED_DIRS) {
    for (const rel of walk(path.join(ROOT, d)).map((r) => `${d}/${r}`)) {
      if (!KEEP(rel) && !files.has(rel)) fs.rmSync(path.join(ROOT, rel), { force: true });
    }
  }
  // 書き込み
  let n = 0;
  for (const [rel, entry] of files) {
    const to = path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, await entry.async('nodebuffer'));
    if (/\.command$/.test(rel)) { try { fs.chmodSync(to, 0o755); } catch {} }
    n++;
  }
  log(`${n} 個のファイルを更新しました。`);

  const newPkg = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8');
  const newLock = fs.existsSync(path.join(ROOT, 'package-lock.json')) ? fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8') : '';
  if (newPkg !== oldPkg || newLock !== oldLock || !fs.existsSync(path.join(ROOT, 'node_modules'))) {
    log('必要な部品を更新しています（1〜2分かかることがあります）…');
    const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
    if (r.status !== 0) fail(`部品の更新に失敗しました。前の版は ${path.relative(ROOT, backup)} に保存してあります。`);
  }
  fs.writeFileSync(VERSION_FILE, sha + '\n');
  log('\n更新が終わりました。いつもどおり起動してください。データはそのまま使えます。');
  log('スマホは、次にアプリを開いたときに自動で新しい画面になります（再読み込みが必要な場合があります）。');
}

main().catch((e) => fail('更新に失敗しました：' + e.message));
