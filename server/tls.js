// 事業所内（LAN）向けの HTTPS 証明書を自動で作る（無料・外部サービス不要）
//
// しくみ：
//  1. このPCだけの「ローカル認証局（CA）」を1回作る（DATA_DIR/tls/ca-*.pem）。
//     スマホにはこの CA 証明書（公開してよい部分）を1回だけ入れて「信頼」してもらう。
//  2. その CA で、このPCのアドレス（localhost・192.168.x.x など）用のサーバー証明書を作る。
//     アドレスが変わったときや期限が近いときは自動で作り直す（スマホ側の再設定は不要）。
//
// 安全のため CA には「名前の制約（Name Constraints）」を付け、
// 事業所内のアドレス（プライベートIP・localhost・.local）以外の証明書は作れても無効になるようにしている。
// CA の秘密鍵（ca-key.pem）は外に出さないこと。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const forge = require('node-forge');

const { pki, asn1 } = forge;
const SERVER_DAYS = 397; // 端末側の上限（398日）より短くする
const RENEW_BEFORE_DAYS = 30;

// 名前の制約で許可するアドレス範囲
const PERMITTED_V4 = [
  ['10.0.0.0', '255.0.0.0'],
  ['172.16.0.0', '255.240.0.0'],
  ['192.168.0.0', '255.255.0.0'],
  ['127.0.0.0', '255.0.0.0'],
  ['100.64.0.0', '255.192.0.0'], // CGNAT・VPN（Tailscale 等）
  ['169.254.0.0', '255.255.0.0'],
];
const PERMITTED_DNS = ['localhost', 'local'];

function isPrivateV4(ip) {
  const n = ip.split('.').map(Number);
  if (n.length !== 4 || n.some((x) => !(x >= 0 && x <= 255))) return false;
  return PERMITTED_V4.some(([base, mask]) => {
    const b = base.split('.').map(Number); const m = mask.split('.').map(Number);
    return n.every((x, i) => (x & m[i]) === (b[i] & m[i]));
  });
}

/** このPCの、スマホから届く可能性のあるIPv4アドレス */
function lanAddresses() {
  return [...new Set(Object.values(os.networkInterfaces()).flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal && isPrivateV4(a.address)).map((a) => a.address))].sort();
}
function localHostName() {
  const h = os.hostname().toLowerCase().replace(/\.local$/, '').replace(/[^a-z0-9-]/g, '');
  return h ? `${h}.local` : null;
}

function ipBytes(ip) { return ip.split('.').map((x) => String.fromCharCode(Number(x))).join(''); }

function nameConstraintsExt() {
  const subtrees = [
    ...PERMITTED_DNS.map((d) => asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
      asn1.create(asn1.Class.CONTEXT_SPECIFIC, 2, false, d), // dNSName
    ])),
    ...PERMITTED_V4.map(([b, m]) => asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
      asn1.create(asn1.Class.CONTEXT_SPECIFIC, 7, false, ipBytes(b) + ipBytes(m)), // iPAddress + mask
    ])),
  ];
  const value = asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
    asn1.create(asn1.Class.CONTEXT_SPECIFIC, 0, true, subtrees), // permittedSubtrees
  ]);
  return { id: '2.5.29.30', critical: true, value: asn1.toDer(value).getBytes() };
}

function newKeyPair() {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const key = pki.privateKeyFromPem(pem);
  return { key, publicKey: pki.setRsaPublicKey(key.n, key.e), pem };
}
function serial() { return '01' + crypto.randomBytes(15).toString('hex'); } // 正の数にする

function makeCa() {
  const kp = newKeyPair();
  const cert = pki.createCertificate();
  cert.publicKey = kp.publicKey;
  cert.serialNumber = serial();
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + 10 * 365 * 86400000);
  const host = (os.hostname() || 'pc').replace(/[^A-Za-z0-9-]/g, '').slice(0, 30) || 'pc';
  const attrs = [
    { name: 'commonName', value: `Houmon Shift Local CA (${host})` },
    { name: 'organizationName', value: 'Houmon Shift (this PC only)' },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, pathLenConstraint: 0, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
    nameConstraintsExt(),
  ]);
  cert.sign(kp.key, forge.md.sha256.create());
  return { keyPem: kp.pem, certPem: pki.certificateToPem(cert) };
}

function makeServerCert(ca, names) {
  const caKey = pki.privateKeyFromPem(ca.keyPem);
  const caCert = pki.certificateFromPem(ca.certPem);
  const kp = newKeyPair();
  const cert = pki.createCertificate();
  cert.publicKey = kp.publicKey;
  cert.serialNumber = serial();
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + SERVER_DAYS * 86400000);
  cert.setSubject([{ name: 'commonName', value: names.dns[0] || 'localhost' }]);
  cert.setIssuer(caCert.subject.attributes);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: [...names.dns.map((value) => ({ type: 2, value })), ...names.ip.map((ip) => ({ type: 7, ip }))] },
    { name: 'subjectKeyIdentifier' },
    { name: 'authorityKeyIdentifier', keyIdentifier: caCert.generateSubjectKeyIdentifier().getBytes() },
  ]);
  cert.sign(caKey, forge.md.sha256.create());
  return { keyPem: kp.pem, certPem: pki.certificateToPem(cert) };
}

function wantedNames() {
  const host = localHostName();
  return { dns: ['localhost', ...(host ? [host] : [])], ip: ['127.0.0.1', ...lanAddresses()] };
}

/** 現在の証明書が、今のアドレスをすべて含み、期限に余裕があるか */
function certStillGood(certPem, names) {
  try {
    const x = new crypto.X509Certificate(certPem);
    if (new Date(x.validTo).getTime() - Date.now() < RENEW_BEFORE_DAYS * 86400000) return false;
    const san = x.subjectAltName || '';
    return names.ip.every((ip) => san.includes(`IP Address:${ip}`)) && names.dns.every((d) => san.includes(`DNS:${d}`));
  } catch { return false; }
}

/**
 * 証明書を用意する（なければ作る・古ければ作り直す）。
 * @returns {{key:string, cert:string, caCert:string, names:{dns:string[],ip:string[]}, renewed:boolean}}
 */
function ensureLocalTls(dataDir) {
  const dir = path.join(dataDir, 'tls');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const p = (f) => path.join(dir, f);
  let ca;
  if (fs.existsSync(p('ca-key.pem')) && fs.existsSync(p('ca-cert.pem'))) {
    ca = { keyPem: fs.readFileSync(p('ca-key.pem'), 'utf8'), certPem: fs.readFileSync(p('ca-cert.pem'), 'utf8') };
  } else {
    ca = makeCa();
    fs.writeFileSync(p('ca-key.pem'), ca.keyPem, { mode: 0o600 });
    fs.writeFileSync(p('ca-cert.pem'), ca.certPem);
  }
  const names = wantedNames();
  let renewed = false;
  let srv = null;
  if (fs.existsSync(p('server-key.pem')) && fs.existsSync(p('server-cert.pem'))) {
    srv = { keyPem: fs.readFileSync(p('server-key.pem'), 'utf8'), certPem: fs.readFileSync(p('server-cert.pem'), 'utf8') };
    // CA を作り直した後の古いサーバー証明書は使わない
    try { if (!new crypto.X509Certificate(srv.certPem).verify(new crypto.X509Certificate(ca.certPem).publicKey)) srv = null; } catch { srv = null; }
  }
  if (!srv || !certStillGood(srv.certPem, names)) {
    srv = makeServerCert(ca, names);
    fs.writeFileSync(p('server-key.pem'), srv.keyPem, { mode: 0o600 });
    fs.writeFileSync(p('server-cert.pem'), srv.certPem);
    renewed = true;
  }
  return { key: srv.keyPem, cert: srv.certPem, caCert: ca.certPem, names, renewed };
}

module.exports = { ensureLocalTls, lanAddresses, isPrivateV4 };
