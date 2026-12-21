// サーバーAPIのテスト（認証・権限・同期・競合防止・CSRF・バックアップ）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-test-'));
const { handler } = require('../server/server.js');
let base;
const server = http.createServer(handler);

function client() {
  let cookie = '', csrf = '';
  return {
    async req(method, p, body, { noCsrf } = {}) {
      const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(csrf && !noCsrf ? { 'X-CSRF-Token': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const json = await res.json().catch(() => null);
      if (json?.csrf) csrf = json.csrf;
      return { status: res.status, json };
    },
  };
}

test.before(() => new Promise((r) => server.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
test.after(() => { server.closeAllConnections(); server.close(); });

test('初期設定・ログイン・権限・同期・競合', async () => {
  const admin = client();
  assert.equal((await admin.req('GET', '/api/status')).json.needsSetup, true);
  assert.equal((await admin.req('POST', '/api/setup', { username: 'admin', password: 'short' })).status, 400);
  assert.equal((await admin.req('POST', '/api/setup', { username: 'admin', password: 'password123', name: '管理者' })).status, 200);
  assert.equal((await client().req('POST', '/api/setup', { username: 'x2', password: 'password123' })).status, 403, '2回目の初期設定は不可');

  // 未ログインでは読めない
  const anon = client();
  assert.equal((await anon.req('GET', '/api/sync?since=0')).status, 401);

  // 書き込み・CSRF
  const ops = [{ collection: 'clients', id: 'c1', data: { name: '架空 花子' }, baseVersion: 0 }];
  assert.equal((await admin.req('POST', '/api/batch', { ops }, { noCsrf: true })).status, 403, 'CSRFトークンなしは拒否');
  const w = await admin.req('POST', '/api/batch', { ops, label: 'テスト' });
  assert.equal(w.status, 200);
  assert.equal(w.json.results[0].version, 1);

  // 古いバージョンでの上書きは 409（無断上書き防止）、全体が適用されない
  const stale = await admin.req('POST', '/api/batch', { ops: [{ collection: 'clients', id: 'c2', data: { name: 'B' }, baseVersion: 0 }, { collection: 'clients', id: 'c1', data: { name: '上書き' }, baseVersion: 0 }] });
  assert.equal(stale.status, 409);
  const s1 = await admin.req('GET', '/api/sync?since=0');
  assert.equal(s1.json.records.length, 1, '競合時は1件も書き込まれない');
  assert.equal(s1.json.records[0].data.name, '架空 花子');

  // 不正なコレクション
  assert.equal((await admin.req('POST', '/api/batch', { ops: [{ collection: 'users', id: 'x', data: {}, baseVersion: 0 }] })).status, 400);

  // 閲覧者は書き込めない（サーバー側で拒否）
  assert.equal((await admin.req('POST', '/api/users', { username: 'viewer1', password: 'password123', role: 'viewer', name: '閲覧' })).status, 200);
  assert.equal((await admin.req('POST', '/api/users', { username: 'editor1', password: 'password123', role: 'editor', name: '編集' })).status, 200);
  const viewer = client();
  assert.equal((await viewer.req('POST', '/api/login', { username: 'viewer1', password: 'password123' })).status, 200);
  assert.equal((await viewer.req('GET', '/api/sync?since=0')).status, 200);
  assert.equal((await viewer.req('POST', '/api/batch', { ops: [{ collection: 'clients', id: 'c3', data: { name: 'x' }, baseVersion: 0 }] })).status, 403);
  assert.equal((await viewer.req('GET', '/api/users')).status, 403);
  assert.equal((await viewer.req('GET', '/api/backup')).status, 403);

  // 編集者の変更が別端末（管理者）の差分同期に届く
  const editor = client();
  await editor.req('POST', '/api/login', { username: 'editor1', password: 'password123' });
  const seq = s1.json.seq;
  assert.equal((await editor.req('POST', '/api/batch', { ops: [{ collection: 'clients', id: 'c1', data: { name: '架空 花子', kana: 'カクウ ハナコ' }, baseVersion: 1 }] })).status, 200);
  const diff = await admin.req('GET', `/api/sync?since=${seq}`);
  assert.equal(diff.json.records.length, 1);
  assert.equal(diff.json.records[0].data.kana, 'カクウ ハナコ');
  assert.equal(diff.json.records[0].updated_by, '編集');

  // 変更履歴（変更前・変更後・変更者）
  const hist = await admin.req('GET', '/api/history?collection=clients&id=c1');
  assert.equal(hist.json.history[0].before.kana, undefined);
  assert.equal(hist.json.history[0].after.kana, 'カクウ ハナコ');

  // ログイン失敗の連続でロック
  const bad = client();
  for (let i = 0; i < 5; i++) await bad.req('POST', '/api/login', { username: 'editor1', password: 'wrong' });
  assert.equal((await bad.req('POST', '/api/login', { username: 'editor1', password: 'password123' })).status, 429);

  // バックアップと復元
  const bk = await fetch(base + '/api/backup', { headers: { Cookie: '' } });
  assert.equal(bk.status, 401);
  const dump = (await admin.req('GET', '/api/backup')).json;
  assert.equal(dump.records.length, 1);
  await admin.req('POST', '/api/batch', { ops: [{ collection: 'clients', id: 'c9', data: { name: '追加' }, baseVersion: 0 }] });
  const rs = await admin.req('POST', '/api/restore', { dump });
  assert.equal(rs.status, 200);
  const after = await admin.req('GET', '/api/sync?since=0');
  assert.deepEqual(after.json.records.filter((r) => !r.deleted).map((r) => r.id), ['c1']);

  // ログアウト後はアクセス不可
  await admin.req('POST', '/api/logout');
  assert.equal((await admin.req('GET', '/api/sync?since=0')).status, 401);
});

test('静的ファイル：パストラバーサル防止・セキュリティヘッダー', async () => {
  const r = await fetch(base + '/../server/server.js');
  assert.ok(!(await r.text()).includes('DatabaseSync'), 'サーバーのソースが読めない');
  const r2 = await fetch(base + '/%2e%2e/server/server.js');
  assert.ok([403, 404].includes(r2.status));
  const r3 = await fetch(base + '/');
  assert.equal(r3.headers.get('x-frame-options'), 'DENY');
  assert.ok(r3.headers.get('content-security-policy').includes("default-src 'self'"));
});
