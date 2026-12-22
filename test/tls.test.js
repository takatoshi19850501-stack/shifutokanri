// スマホ用 HTTPS 証明書の自動作成のテスト
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { ensureLocalTls, isPrivateV4 } = require('../server/tls.js');

test('証明書を作り、作った CA で検証できる。2回目は作り直さない', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-tls-'));
  const t = ensureLocalTls(dir);
  assert.equal(t.renewed, true);
  assert.equal(ensureLocalTls(dir).renewed, false);
  assert.ok(!t.caCert.includes('PRIVATE KEY'), 'スマホに渡す CA 証明書に秘密鍵を含めない');
  const ca = new crypto.X509Certificate(t.caCert);
  assert.ok(ca.ca);
  assert.ok(new crypto.X509Certificate(t.cert).checkIssued(ca));
  const srv = https.createServer({ key: t.key, cert: t.cert }, (q, r) => r.end('ok'));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const body = await new Promise((resolve, reject) => https.get({ host: '127.0.0.1', port: srv.address().port, ca: t.caCert }, (r) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => resolve(d)); }).on('error', reject));
  srv.close();
  assert.equal(body, 'ok');
});

test('事業所内のアドレスだけを対象にする', () => {
  for (const ip of ['192.168.1.20', '10.0.0.5', '172.16.3.4', '100.100.1.1']) assert.ok(isPrivateV4(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '192.0.2.2']) assert.ok(!isPrivateV4(ip), ip);
});
