// オフライン利用（この端末にデータと未送信の変更を保存する）
//
// ・オンにした端末だけが対象（共用PCなどには利用者情報を残さない）
// ・データは IndexedDB に保存。端末の画面ロック（パスコード）が前提
// ・電波がないときの再開には、前回ログインしたときのパスワードで端末内だけで本人確認する
//   （パスワードそのものは保存せず、PBKDF2 で作った照合用の値だけを保存）

const CFG_KEY = 'houmon-shift-offline';
const SEEN_KEY = 'houmon-shift-server-seen';
const DB_NAME = 'houmon-shift';
const ITER = 210000;

export const supported = () => typeof indexedDB !== 'undefined' && !!globalThis.crypto?.subtle && globalThis.isSecureContext && 'serviceWorker' in navigator;

export function config() { try { return JSON.parse(localStorage.getItem(CFG_KEY)) || null; } catch { return null; } }
export function enabledFor(username) { const c = config(); return !!c && (!username || c.username === username); }
export function markServerSeen() { try { localStorage.setItem(SEEN_KEY, '1'); } catch {} }
export function serverSeen() { try { return localStorage.getItem(SEEN_KEY) === '1'; } catch { return false; } }

// ---------- IndexedDB（キーと値だけの小さな保存庫） ----------
let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction('kv', mode);
    const req = fn(t.objectStore('kv'));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error || new Error('この端末への保存に失敗しました'));
    t.onabort = () => reject(t.error || new Error('この端末への保存に失敗しました（空き容量を確認してください）'));
  });
}
export const kvGet = (k) => tx('readonly', (s) => s.get(k));
export const kvSet = (k, v) => tx('readwrite', (s) => s.put(v, k));
export const kvClear = () => tx('readwrite', (s) => s.clear());

// ---------- 端末内の本人確認 ----------
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function derive(password, salt, iter) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}
/** パスワード確認済みの状態で呼ぶ：照合用の値を保存してオフライン利用をオンにする */
export async function enable(user, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt, ITER);
  localStorage.setItem(CFG_KEY, JSON.stringify({ username: user.username, name: user.name, role: user.role, salt: b64(salt), hash, iter: ITER, at: new Date().toISOString() }));
}
/** ログインのたびに照合用の値を更新（パスワード変更に追従） */
export async function refreshSecret(user, password) {
  const c = config();
  if (!c || c.username !== user.username) return;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  c.salt = b64(salt); c.hash = await derive(password, salt, c.iter || ITER); c.name = user.name; c.role = user.role;
  localStorage.setItem(CFG_KEY, JSON.stringify(c));
}
export async function verify(password) {
  const c = config();
  if (!c) return false;
  const h = await derive(password, unb64(c.salt), c.iter || ITER);
  return h === c.hash;
}
export async function disable() {
  try { localStorage.removeItem(CFG_KEY); } catch {}
  try { await kvClear(); } catch {}
}

// ---------- データの保存・読み込み ----------
export async function saveSnapshot(store) {
  const records = [];
  for (const [c, m] of Object.entries(store.data)) {
    for (const [id, data] of m) {
      const key = c + '/' + id;
      // 未送信の変更は outbox に入っているので、ここには親機の内容を保存する
      if (store.outbox.has(key)) {
        const sh = store.shadow.get(key);
        if (sh) records.push(sh);
        continue;
      }
      const meta = store.meta.get(key) || {};
      records.push({ collection: c, id, data, version: meta.version || 0, updated_at: meta.updated_at, updated_by: meta.updated_by, seq: 0, deleted: 0 });
    }
  }
  for (const [key, sh] of store.shadow) if (!store.data[sh.collection]?.has(sh.id) && !records.includes(sh)) records.push(sh);
  await kvSet('snapshot', { seq: store.seq, savedAt: new Date().toISOString(), records });
}
export const loadSnapshot = () => kvGet('snapshot');
export async function saveQueue(store) {
  await kvSet('queue', { outbox: [...store.outbox.values()], conflicts: store.conflicts, shadow: [...store.shadow.values()] });
}
export const loadQueue = () => kvGet('queue');
