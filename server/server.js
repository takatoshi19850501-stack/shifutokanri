// 訪問シフト調整アプリ サーバー
// 依存なし（Node.js 22 以降の組み込み node:sqlite を使用）
'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const IDLE_MIN = Number(process.env.IDLE_MINUTES || 30);           // 自動ログアウト（分）
const SESSION_MAX_H = Number(process.env.SESSION_MAX_HOURS || 12);  // セッション最長（時間）
const SECURE_COOKIE = process.env.SECURE_COOKIE === '1' || !!process.env.TLS_CERT;
const BACKUP_KEEP = Number(process.env.BACKUP_KEEP || 30);
// スマホ用の HTTPS（このPCで作る証明書を使う）。LOCAL_HTTPS=0 で無効。TLS_CERT 指定時は使わない。
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 8443);
const LOCAL_HTTPS = process.env.LOCAL_HTTPS !== '0' && !process.env.TLS_CERT;
let localTls = null; // { caCert, names, ... }

const COLLECTIONS = new Set(['clients', 'staff', 'rules', 'visits', 'events', 'memos', 'days', 'settings']);
const ROLES = new Set(['admin', 'editor', 'viewer']);

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
fs.mkdirSync(path.join(DATA_DIR, 'backups'), { recursive: true, mode: 0o700 });

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      salt TEXT NOT NULL,
      hash TEXT NOT NULL,
      disabled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_seen INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS records (
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      data TEXT,
      version INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      PRIMARY KEY (collection, id)
    );
    CREATE INDEX IF NOT EXISTS records_seq ON records(seq);
    CREATE TABLE IF NOT EXISTS history (
      hid INTEGER PRIMARY KEY AUTOINCREMENT,
      seq INTEGER NOT NULL,
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      action TEXT NOT NULL,
      before TEXT,
      after TEXT,
      user TEXT NOT NULL,
      at TEXT NOT NULL,
      label TEXT
    );
    CREATE INDEX IF NOT EXISTS history_seq ON history(seq);
    CREATE TABLE IF NOT EXISTS audit (
      aid INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      user TEXT,
      ip TEXT,
      action TEXT NOT NULL,
      detail TEXT
    );
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  `);
  return db;
}

let db = openDb(path.join(DATA_DIR, 'app.db'));
try { fs.chmodSync(path.join(DATA_DIR, 'app.db'), 0o600); } catch {}

const nowIso = () => new Date().toISOString();
function getSeq() {
  const r = db.prepare("SELECT value FROM meta WHERE key='seq'").get();
  return r ? Number(r.value) : 0;
}
function setSeq(n) {
  db.prepare("INSERT INTO meta(key,value) VALUES('seq',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(n));
}
function audit(user, ip, action, detail) {
  db.prepare('INSERT INTO audit(at,user,ip,action,detail) VALUES(?,?,?,?,?)')
    .run(nowIso(), user || null, ip || null, action, detail ? String(detail).slice(0, 500) : null);
}

// ---------- パスワード ----------
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { salt, hash };
}
function verifyPassword(password, salt, hash) {
  const h = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  const b = Buffer.from(hash, 'hex');
  return b.length === h.length && crypto.timingSafeEqual(h, b);
}
function validPassword(p) { return typeof p === 'string' && p.length >= 8 && p.length <= 200; }
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------- ログイン試行制限 ----------
const failMap = new Map(); // key -> {count, until}
function isLocked(key) {
  const f = failMap.get(key);
  return f && f.until && f.until > Date.now();
}
function noteFail(key) {
  const f = failMap.get(key) || { count: 0, until: 0 };
  f.count++;
  if (f.count >= 5) { f.until = Date.now() + 15 * 60 * 1000; f.count = 0; }
  failMap.set(key, f);
}

// ---------- セッション ----------
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function cookieStr(req, name, value, maxAge) {
  const secure = SECURE_COOKIE || !!req.socket.encrypted;
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}${maxAge != null ? `; Max-Age=${maxAge}` : ''}`;
}
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const csrf = crypto.randomBytes(16).toString('hex');
  const t = Date.now();
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf,created_at,last_seen) VALUES(?,?,?,?,?)').run(sha256(token), userId, csrf, t, t);
  return { token, csrf };
}
function getSession(req) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const s = db.prepare(`SELECT s.token_hash, s.csrf, s.created_at, s.last_seen, u.id uid, u.username, u.name, u.role, u.disabled
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(sha256(token));
  if (!s) return null;
  const t = Date.now();
  if (s.disabled || t - s.last_seen > IDLE_MIN * 60000 || t - s.created_at > SESSION_MAX_H * 3600000) {
    db.prepare('DELETE FROM sessions WHERE token_hash=?').run(s.token_hash);
    return null;
  }
  db.prepare('UPDATE sessions SET last_seen=? WHERE token_hash=?').run(t, s.token_hash);
  return { tokenHash: s.token_hash, csrf: s.csrf, user: { id: s.uid, username: s.username, name: s.name, role: s.role } };
}
setInterval(() => {
  const t = Date.now();
  db.prepare('DELETE FROM sessions WHERE last_seen < ? OR created_at < ?').run(t - IDLE_MIN * 60000, t - SESSION_MAX_H * 3600000);
}, 5 * 60000).unref();

// ---------- HTTP ユーティリティ ----------
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const payload = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    ...SEC_HEADERS,
    'Content-Type': isBuf || typeof body === 'string' ? (headers['Content-Type'] || 'text/plain; charset=utf-8') : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(payload);
}
function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('リクエストが大きすぎます'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('JSON が不正です'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}
const clientIp = (req) => req.socket.remoteAddress || '';
const httpError = (status, message, extra) => Object.assign(new Error(message), { status, extra });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};
function serveStatic(req, res, urlPath) {
  let p = decodeURIComponent(urlPath);
  if (p === '/' || p === '') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'Forbidden');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      // SPA フォールバック
      if (!path.extname(p)) return serveStatic(req, res, '/index.html');
      return send(res, 404, 'Not Found');
    }
    const ext = path.extname(file).toLowerCase();
    const noCache = ext === '.html' || p === '/sw.js' || ext === '.webmanifest';
    res.writeHead(200, {
      ...SEC_HEADERS,
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': noCache ? 'no-cache' : 'public, max-age=300',
    });
    fs.createReadStream(file).pipe(res);
  });
}

// ---------- 変更通知（Server-Sent Events） ----------
const sseClients = new Set();
function broadcastSeq(seq) {
  for (const r of sseClients) { try { r.write(`data: ${JSON.stringify({ seq })}\n\n`); } catch {} }
}
setInterval(() => { for (const r of sseClients) { try { r.write(': ping\n\n'); } catch {} } }, 25000).unref();

// ---------- レコード操作 ----------
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
function applyBatch(ops, user, label) {
  if (!Array.isArray(ops) || ops.length === 0) throw httpError(400, '変更内容がありません');
  if (ops.length > 5000) throw httpError(400, '一度に変更できる件数を超えています');
  for (const op of ops) {
    if (!COLLECTIONS.has(op.collection)) throw httpError(400, `不明なデータ種別: ${op.collection}`);
    if (typeof op.id !== 'string' || !ID_RE.test(op.id)) throw httpError(400, '不正な ID');
    if (op.data != null && (typeof op.data !== 'object' || Array.isArray(op.data))) throw httpError(400, 'データ形式が不正です');
    if (op.data != null && JSON.stringify(op.data).length > 100000) throw httpError(400, 'データが大きすぎます');
  }
  const getRec = db.prepare('SELECT data, version, deleted FROM records WHERE collection=? AND id=?');
  const conflicts = [];
  for (const op of ops) {
    const cur = getRec.get(op.collection, op.id);
    const curVersion = cur ? cur.version : 0;
    const base = op.baseVersion == null ? 0 : Number(op.baseVersion);
    if (curVersion !== base) conflicts.push({ collection: op.collection, id: op.id, serverVersion: curVersion, baseVersion: base });
  }
  if (conflicts.length) throw httpError(409, '他の端末で先に更新されています。最新の内容を読み込みました。もう一度確認してください。', { conflicts });

  const results = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    let seq = getSeq();
    const at = nowIso();
    const upsert = db.prepare(`INSERT INTO records(collection,id,data,version,seq,deleted,updated_at,updated_by) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data, version=excluded.version, seq=excluded.seq, deleted=excluded.deleted, updated_at=excluded.updated_at, updated_by=excluded.updated_by`);
    const hist = db.prepare('INSERT INTO history(seq,collection,id,action,before,after,user,at,label) VALUES(?,?,?,?,?,?,?,?,?)');
    for (const op of ops) {
      const cur = getRec.get(op.collection, op.id);
      const version = (cur ? cur.version : 0) + 1;
      seq += 1;
      const deleted = op.data == null ? 1 : 0;
      const data = deleted ? null : JSON.stringify({ ...op.data, id: op.id });
      upsert.run(op.collection, op.id, data, version, seq, deleted, at, user.name);
      const before = cur && !cur.deleted ? cur.data : null;
      const action = deleted ? 'delete' : before ? 'update' : 'create';
      hist.run(seq, op.collection, op.id, action, before, data, user.name, at, label ? String(label).slice(0, 200) : null);
      results.push({ collection: op.collection, id: op.id, version, seq, deleted, updated_at: at, updated_by: user.name, data: data ? JSON.parse(data) : null });
    }
    setSeq(seq);
    db.exec('COMMIT');
    setImmediate(() => broadcastSeq(seq));
    return { seq, results };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function exportAll() {
  const records = db.prepare('SELECT collection,id,data,version,seq,deleted,updated_at,updated_by FROM records WHERE deleted=0').all()
    .map((r) => ({ ...r, data: JSON.parse(r.data) }));
  return { app: 'houmon-shift', format: 1, exportedAt: nowIso(), seq: getSeq(), records };
}
function writeBackupFile(reason) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(DATA_DIR, 'backups', `backup-${ts}-${reason}.json`);
  fs.writeFileSync(file, JSON.stringify(exportAll()), { mode: 0o600 });
  const files = fs.readdirSync(path.join(DATA_DIR, 'backups')).filter((f) => f.startsWith('backup-')).sort();
  while (files.length > BACKUP_KEEP) fs.unlinkSync(path.join(DATA_DIR, 'backups', files.shift()));
  return file;
}
function restoreAll(dump, user) {
  if (!dump || dump.app !== 'houmon-shift' || !Array.isArray(dump.records)) throw httpError(400, 'バックアップファイルの形式が不正です');
  for (const r of dump.records) {
    if (!COLLECTIONS.has(r.collection) || !ID_RE.test(String(r.id)) || typeof r.data !== 'object') throw httpError(400, 'バックアップに不正なデータが含まれています');
  }
  writeBackupFile('before-restore');
  db.exec('BEGIN IMMEDIATE');
  try {
    let seq = getSeq();
    const at = nowIso();
    // 既存レコードを削除扱いにし、復元データを新しいバージョンとして書き込む（同期中の端末にも反映される）
    const existing = db.prepare('SELECT collection,id,version FROM records').all();
    const inDump = new Set(dump.records.map((r) => r.collection + '/' + r.id));
    const upd = db.prepare('UPDATE records SET data=?, version=?, seq=?, deleted=?, updated_at=?, updated_by=? WHERE collection=? AND id=?');
    const ins = db.prepare('INSERT INTO records(collection,id,data,version,seq,deleted,updated_at,updated_by) VALUES(?,?,?,?,?,0,?,?)');
    const verMap = new Map(existing.map((e) => [e.collection + '/' + e.id, e.version]));
    for (const e of existing) {
      if (!inDump.has(e.collection + '/' + e.id)) { seq++; upd.run(null, e.version + 1, seq, 1, at, user.name, e.collection, e.id); }
    }
    for (const r of dump.records) {
      seq++;
      const key = r.collection + '/' + r.id;
      const data = JSON.stringify({ ...r.data, id: r.id });
      if (verMap.has(key)) upd.run(data, verMap.get(key) + 1, seq, 0, at, user.name, r.collection, r.id);
      else ins.run(r.collection, r.id, data, 1, seq, at, user.name);
    }
    setSeq(seq);
    db.prepare('INSERT INTO history(seq,collection,id,action,before,after,user,at,label) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(seq, 'system', 'restore', 'restore', null, null, user.name, at, `バックアップから復元（${dump.exportedAt || ''}）`);
    db.exec('COMMIT');
    setImmediate(() => broadcastSeq(seq));
    return { seq, count: dump.records.length };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---------- ルーティング ----------
function requireAuth(sess, role) {
  if (!sess) throw httpError(401, 'ログインが必要です（一定時間操作がなかったためログアウトした可能性があります）');
  if (role === 'editor' && !['admin', 'editor'].includes(sess.user.role)) throw httpError(403, '編集権限がありません');
  if (role === 'admin' && sess.user.role !== 'admin') throw httpError(403, '管理者権限が必要です');
}
function checkCsrf(req, sess) {
  const h = req.headers['x-csrf-token'];
  if (!sess || !h || h.length !== sess.csrf.length || !crypto.timingSafeEqual(Buffer.from(h), Buffer.from(sess.csrf))) {
    throw httpError(403, '不正なリクエストです（CSRF）。再読み込みしてください。');
  }
}
const userCount = () => db.prepare('SELECT COUNT(*) c FROM users').get().c;

async function handleApi(req, res, url) {
  const method = req.method;
  const p = url.pathname;
  const ip = clientIp(req);
  const sess = getSession(req);
  const mutating = method !== 'GET' && method !== 'HEAD';
  const publicEndpoints = ['/api/login', '/api/setup'];
  if (mutating && !publicEndpoints.includes(p)) checkCsrf(req, sess);

  if (p === '/api/status' && method === 'GET') {
    return send(res, 200, { server: true, needsSetup: userCount() === 0, loggedIn: !!sess, idleMinutes: IDLE_MIN });
  }
  if (p === '/api/setup' && method === 'POST') {
    if (userCount() > 0) throw httpError(403, '初期管理者はすでに登録されています');
    const b = await readBody(req);
    const username = String(b.username || '').trim();
    if (!/^[A-Za-z0-9_.@-]{3,64}$/.test(username)) throw httpError(400, 'ユーザー名は半角英数字3文字以上で入力してください');
    if (!validPassword(b.password)) throw httpError(400, 'パスワードは8文字以上にしてください');
    const { salt, hash } = hashPassword(b.password);
    const info = db.prepare('INSERT INTO users(username,name,role,salt,hash,created_at) VALUES(?,?,?,?,?,?)')
      .run(username, String(b.name || username).slice(0, 50), 'admin', salt, hash, nowIso());
    audit(username, ip, 'setup', '初期管理者作成');
    const s = createSession(Number(info.lastInsertRowid));
    return send(res, 200, { ok: true, csrf: s.csrf, user: { username, name: b.name || username, role: 'admin' } }, { 'Set-Cookie': cookieStr(req, 'sid', s.token) });
  }
  if (p === '/api/login' && method === 'POST') {
    const b = await readBody(req, 10000);
    const username = String(b.username || '').trim();
    const key = ip + '|' + username;
    if (isLocked(key) || isLocked(ip)) throw httpError(429, 'ログイン失敗が続いたため一時的にロックしています。15分後に再度お試しください。');
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(username);
    if (!u || u.disabled || !verifyPassword(b.password || '', u.salt, u.hash)) {
      noteFail(key); noteFail(ip + '|*');
      audit(username, ip, 'login_failed');
      throw httpError(401, 'ユーザー名またはパスワードが違います');
    }
    failMap.delete(key);
    const s = createSession(u.id);
    audit(u.username, ip, 'login');
    return send(res, 200, { ok: true, csrf: s.csrf, user: { username: u.username, name: u.name, role: u.role } }, { 'Set-Cookie': cookieStr(req, 'sid', s.token) });
  }
  if (p === '/api/logout' && method === 'POST') {
    if (sess) { db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sess.tokenHash); audit(sess.user.username, ip, 'logout'); }
    return send(res, 200, { ok: true }, { 'Set-Cookie': cookieStr(req, 'sid', '', 0) });
  }
  if (p === '/api/me' && method === 'GET') {
    requireAuth(sess);
    return send(res, 200, { user: sess.user, csrf: sess.csrf, idleMinutes: IDLE_MIN });
  }
  if (p === '/api/password' && method === 'POST') {
    requireAuth(sess);
    const b = await readBody(req, 10000);
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(sess.user.id);
    if (!verifyPassword(b.current || '', u.salt, u.hash)) throw httpError(400, '現在のパスワードが違います');
    if (!validPassword(b.password)) throw httpError(400, 'パスワードは8文字以上にしてください');
    const { salt, hash } = hashPassword(b.password);
    db.prepare('UPDATE users SET salt=?, hash=? WHERE id=?').run(salt, hash, u.id);
    db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash<>?').run(u.id, sess.tokenHash);
    audit(u.username, ip, 'password_change');
    return send(res, 200, { ok: true });
  }

  // ---- データ同期 ----
  if (p === '/api/sync' && method === 'GET') {
    requireAuth(sess);
    const since = Number(url.searchParams.get('since') || 0);
    const rows = db.prepare('SELECT collection,id,data,version,seq,deleted,updated_at,updated_by FROM records WHERE seq > ? ORDER BY seq').all(since);
    const records = rows.map((r) => ({ ...r, data: r.data ? JSON.parse(r.data) : null }));
    return send(res, 200, { seq: getSeq(), records, full: since === 0 });
  }
  if (p === '/api/batch' && method === 'POST') {
    requireAuth(sess, 'editor');
    const b = await readBody(req, 8 * 1024 * 1024);
    const out = applyBatch(b.ops, sess.user, b.label);
    return send(res, 200, out);
  }
  if (p === '/api/history' && method === 'GET') {
    requireAuth(sess);
    const since = Number(url.searchParams.get('since') || 0);
    const limit = Math.min(Number(url.searchParams.get('limit') || 300), 3000);
    const coll = url.searchParams.get('collection');
    const id = url.searchParams.get('id');
    let sql = 'SELECT hid,seq,collection,id,action,before,after,user,at,label FROM history WHERE seq > ?';
    const args = [since];
    if (coll) { sql += ' AND collection=?'; args.push(coll); }
    if (id) { sql += ' AND id=?'; args.push(id); }
    sql += ' ORDER BY hid DESC LIMIT ?'; args.push(limit);
    const rows = db.prepare(sql).all(...args).map((r) => ({ ...r, before: r.before ? JSON.parse(r.before) : null, after: r.after ? JSON.parse(r.after) : null }));
    return send(res, 200, { history: rows });
  }
  if (p === '/api/events' && method === 'GET') {
    requireAuth(sess);
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ seq: getSeq() })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  // ---- ユーザー管理（管理者） ----
  if (p === '/api/users' && method === 'GET') {
    requireAuth(sess, 'admin');
    return send(res, 200, { users: db.prepare('SELECT id,username,name,role,disabled,created_at FROM users ORDER BY id').all() });
  }
  if (p === '/api/users' && method === 'POST') {
    requireAuth(sess, 'admin');
    const b = await readBody(req, 10000);
    const username = String(b.username || '').trim();
    if (!/^[A-Za-z0-9_.@-]{3,64}$/.test(username)) throw httpError(400, 'ユーザー名は半角英数字3文字以上で入力してください');
    if (!ROLES.has(b.role)) throw httpError(400, '権限が不正です');
    if (!validPassword(b.password)) throw httpError(400, 'パスワードは8文字以上にしてください');
    if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) throw httpError(400, 'そのユーザー名は使用されています');
    const { salt, hash } = hashPassword(b.password);
    db.prepare('INSERT INTO users(username,name,role,salt,hash,created_at) VALUES(?,?,?,?,?,?)').run(username, String(b.name || username).slice(0, 50), b.role, salt, hash, nowIso());
    audit(sess.user.username, ip, 'user_create', `${username} (${b.role})`);
    return send(res, 200, { ok: true });
  }
  const um = p.match(/^\/api\/users\/(\d+)$/);
  if (um && method === 'PUT') {
    requireAuth(sess, 'admin');
    const b = await readBody(req, 10000);
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(Number(um[1]));
    if (!u) throw httpError(404, 'ユーザーが見つかりません');
    if (b.role != null && !ROLES.has(b.role)) throw httpError(400, '権限が不正です');
    const admins = db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin' AND disabled=0").get().c;
    if (u.role === 'admin' && admins <= 1 && ((b.role && b.role !== 'admin') || b.disabled)) throw httpError(400, '最後の管理者は変更・無効化できません');
    if (b.password != null) {
      if (!validPassword(b.password)) throw httpError(400, 'パスワードは8文字以上にしてください');
      const { salt, hash } = hashPassword(b.password);
      db.prepare('UPDATE users SET salt=?, hash=? WHERE id=?').run(salt, hash, u.id);
    }
    db.prepare('UPDATE users SET name=?, role=?, disabled=? WHERE id=?').run(b.name != null ? String(b.name).slice(0, 50) : u.name, b.role || u.role, b.disabled != null ? (b.disabled ? 1 : 0) : u.disabled, u.id);
    if (b.disabled || b.password != null || b.role) db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
    audit(sess.user.username, ip, 'user_update', u.username);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/audit' && method === 'GET') {
    requireAuth(sess, 'admin');
    return send(res, 200, { audit: db.prepare('SELECT * FROM audit ORDER BY aid DESC LIMIT 500').all() });
  }

  // ---- バックアップ ----
  if (p === '/api/backup' && method === 'GET') {
    requireAuth(sess, 'admin');
    audit(sess.user.username, ip, 'backup_download');
    const name = `houmon-shift-backup-${new Date().toISOString().slice(0, 10)}.json`;
    return send(res, 200, JSON.stringify(exportAll()), { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` });
  }
  if (p === '/api/backups' && method === 'GET') {
    requireAuth(sess, 'admin');
    const files = fs.readdirSync(path.join(DATA_DIR, 'backups')).filter((f) => f.endsWith('.json')).sort().reverse();
    return send(res, 200, { files });
  }
  if (p === '/api/backups/run' && method === 'POST') {
    requireAuth(sess, 'admin');
    const f = writeBackupFile('manual');
    audit(sess.user.username, ip, 'backup_run', path.basename(f));
    return send(res, 200, { ok: true, file: path.basename(f) });
  }
  if (p === '/api/restore' && method === 'POST') {
    requireAuth(sess, 'admin');
    const b = await readBody(req, 100 * 1024 * 1024);
    let dump = b.dump;
    if (b.file) {
      const name = path.basename(String(b.file));
      dump = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'backups', name), 'utf8'));
    }
    const out = restoreAll(dump, sess.user);
    audit(sess.user.username, ip, 'restore', `${out.count}件`);
    return send(res, 200, { ok: true, ...out });
  }
  throw httpError(404, 'API が見つかりません');
}

async function handler(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/phone-info' && req.method === 'GET') return send(res, 200, phoneInfo(req));
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    // スマホに入れる証明書（公開してよい CA 証明書のみ。秘密鍵は渡さない）
    if (url.pathname === '/ca.crt' && localTls) {
      return send(res, 200, Buffer.from(localTls.caCert), { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="houmon-shift-ca.crt"', 'Cache-Control': 'no-cache' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed');
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: status === 500 ? 'サーバーでエラーが発生しました' : e.message, ...(e.extra || {}) });
  }
}

function caFingerprint() {
  try { return new crypto.X509Certificate(localTls.caCert).fingerprint256; } catch { return ''; }
}
// スマホの準備ページ用の情報（アドレスとポートのみ。個人情報は含まない）
function phoneInfo(req) {
  if (!localTls) return { https: false };
  const host = (req.headers.host || '').replace(/:\d+$/, '');
  const ips = localTls.names.ip.filter((ip) => ip !== '127.0.0.1');
  const best = ips.includes(host) ? host : ips[0] || host || 'localhost';
  return { https: true, port: HTTPS_PORT, url: `https://${best}:${HTTPS_PORT}/`, urls: ips.map((ip) => `https://${ip}:${HTTPS_PORT}/`), fingerprint: caFingerprint() };
}

function setupLocalTls() {
  try { localTls = require('./tls.js').ensureLocalTls(DATA_DIR); return localTls; }
  catch (e) { console.error('HTTPS 証明書を準備できませんでした（スマホのオフライン利用は使えません）:', e.message); return null; }
}

function start() {
  let server;
  if (process.env.TLS_CERT && process.env.TLS_KEY) {
    server = https.createServer({ cert: fs.readFileSync(process.env.TLS_CERT), key: fs.readFileSync(process.env.TLS_KEY) }, handler);
  } else {
    server = http.createServer(handler);
  }
  let httpsServer = null;
  if (LOCAL_HTTPS && setupLocalTls()) {
    httpsServer = https.createServer({ key: localTls.key, cert: localTls.cert }, handler);
    httpsServer.on('error', (e) => console.error(`スマホ用 HTTPS（ポート ${HTTPS_PORT}）を開始できませんでした:`, e.message));
    httpsServer.listen(HTTPS_PORT, HOST);
    // アドレス変更・期限切れに備えて、1時間ごとに証明書を確認して入れ替える
    setInterval(() => {
      try {
        const t = require('./tls.js').ensureLocalTls(DATA_DIR);
        localTls = t;
        if (t.renewed) httpsServer.setSecureContext({ key: t.key, cert: t.cert });
      } catch (e) { console.error('証明書の更新に失敗しました', e.message); }
    }, 3600000).unref();
  }
  server.listen(PORT, HOST, () => {
    const proto = process.env.TLS_CERT ? 'https' : 'http';
    console.log(`訪問シフト調整アプリ: ${proto}://localhost:${PORT}/  (data: ${DATA_DIR})`);
    if (HOST === '0.0.0.0' || HOST === '::') {
      const lan = Object.values(require('node:os').networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
      if (lan.length) {
        console.log(`同じWi-Fiのスマホ・他のPCからは: ${lan.map((a) => `${proto}://${a}:${PORT}/`).join('  または  ')}`);
        if (httpsServer) console.log(`スマホを電波なしでも使えるようにするには、スマホで ${lan.map((a) => `http://${a}:${PORT}/phone.html`).join('  または  ')} を開いてください`);
      }
    }
  });
  server.httpsServer = httpsServer;
  const origClose = server.close.bind(server);
  server.close = (cb) => { if (httpsServer) httpsServer.close(); return origClose(cb); };
  // 起動時と24時間ごとの自動バックアップ
  try { if (userCount() > 0) writeBackupFile('auto'); } catch (e) { console.error('backup failed', e); }
  setInterval(() => { try { writeBackupFile('auto'); } catch (e) { console.error('backup failed', e); } }, 24 * 3600000).unref();
  return server;
}

if (require.main === module) start();
module.exports = { start, handler, _db: () => db };
