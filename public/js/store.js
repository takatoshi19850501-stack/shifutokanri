// データ層：サーバー同期（または体験版のローカル保存）、楽観的排他、取り消し／やり直し
import { uid } from './util.js';

export const COLLS = ['clients', 'staff', 'rules', 'visits', 'events', 'memos', 'days', 'settings'];

export class ConflictError extends Error {}
export class AuthError extends Error {}

// ---------- サーバー接続 ----------
export class ServerBackend {
  constructor() { this.csrf = null; this.mode = 'server'; }
  async req(method, path, body) {
    let res;
    try {
      res = await fetch(path, {
        method, credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(this.csrf ? { 'X-CSRF-Token': this.csrf } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw Object.assign(new Error('サーバーに接続できません（通信エラー）。変更は保存されていません。'), { network: true });
    }
    let json = null;
    try { json = await res.json(); } catch {}
    if (res.status === 401) throw new AuthError(json?.error || 'ログインが必要です');
    if (res.status === 409) throw Object.assign(new ConflictError(json?.error || '競合が発生しました'), { conflicts: json?.conflicts });
    if (!res.ok) throw new Error(json?.error || `エラー (${res.status})`);
    return json;
  }
  status() { return this.req('GET', '/api/status'); }
  async me() { const r = await this.req('GET', '/api/me'); this.csrf = r.csrf; return r; }
  async login(username, password) { const r = await this.req('POST', '/api/login', { username, password }); this.csrf = r.csrf; return r; }
  async setup(body) { const r = await this.req('POST', '/api/setup', body); this.csrf = r.csrf; return r; }
  logout() { return this.req('POST', '/api/logout').catch(() => {}); }
  sync(since) { return this.req('GET', `/api/sync?since=${since}`); }
  batch(ops, label) { return this.req('POST', '/api/batch', { ops, label }); }
  history(params = {}) { return this.req('GET', '/api/history?' + new URLSearchParams(params)); }
  listen(onSeq) {
    try {
      const es = new EventSource('/api/events');
      es.onmessage = (e) => { try { onSeq(JSON.parse(e.data).seq); } catch {} };
      return () => es.close();
    } catch { return () => {}; }
  }
}

// ---------- 体験版（ブラウザ内保存・同期なし） ----------
const LKEY = 'houmon-shift-demo-db';
export class LocalBackend {
  constructor() {
    this.mode = 'local';
    try { this.db = JSON.parse(localStorage.getItem(LKEY)) || null; } catch { this.db = null; }
    if (!this.db) this.db = { seq: 0, records: {}, history: [] };
  }
  save() {
    try { localStorage.setItem(LKEY, JSON.stringify(this.db)); }
    catch (e) { throw new Error('ブラウザの保存領域がいっぱいです。変更は保存されていません。'); }
  }
  async status() { return { server: false }; }
  async me() { return { user: { username: 'demo', name: '体験ユーザー', role: 'admin' }, idleMinutes: 0 }; }
  async logout() {}
  async sync(since) {
    const records = Object.values(this.db.records).filter((r) => r.seq > since).sort((a, b) => a.seq - b.seq);
    return { seq: this.db.seq, records, full: since === 0 };
  }
  async batch(ops, label) {
    const conflicts = ops.filter((op) => ((this.db.records[op.collection + '/' + op.id]?.version) || 0) !== (op.baseVersion || 0));
    if (conflicts.length) throw new ConflictError('競合が発生しました');
    const snapshot = JSON.stringify(this.db);
    const at = new Date().toISOString();
    const results = [];
    for (const op of ops) {
      const key = op.collection + '/' + op.id;
      const cur = this.db.records[key];
      const rec = { collection: op.collection, id: op.id, version: (cur?.version || 0) + 1, seq: ++this.db.seq, deleted: op.data == null ? 1 : 0,
        updated_at: at, updated_by: '体験ユーザー', data: op.data == null ? null : { ...op.data, id: op.id } };
      this.db.records[key] = rec;
      this.db.history.push({ hid: this.db.seq, seq: rec.seq, collection: op.collection, id: op.id, action: rec.deleted ? 'delete' : cur && !cur.deleted ? 'update' : 'create',
        before: cur && !cur.deleted ? cur.data : null, after: rec.data, user: '体験ユーザー', at, label });
      results.push(rec);
    }
    if (this.db.history.length > 3000) this.db.history = this.db.history.slice(-3000);
    try { this.save(); } catch (e) { this.db = JSON.parse(snapshot); throw e; }
    return { seq: this.db.seq, results };
  }
  async history(params = {}) {
    let h = this.db.history.filter((x) => x.seq > Number(params.since || 0));
    if (params.collection) h = h.filter((x) => x.collection === params.collection);
    if (params.id) h = h.filter((x) => x.id === params.id);
    return { history: h.slice().reverse().slice(0, Number(params.limit || 300)) };
  }
  listen() { return () => {}; }
  reset() { localStorage.removeItem(LKEY); this.db = { seq: 0, records: {}, history: [] }; }
}

// ---------- ストア ----------
export class Store {
  constructor(backend) {
    this.backend = backend;
    this.data = Object.fromEntries(COLLS.map((c) => [c, new Map()]));
    this.meta = new Map(); // key -> {version, updated_at, updated_by}
    this.seq = 0;
    this.listeners = new Set();
    this.undoStack = []; this.redoStack = [];
    this.status = 'idle'; // idle|saving|saved|error|offline
    this.statusMsg = '';
    this.pending = 0;
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind) { for (const fn of this.listeners) { try { fn(kind); } catch (e) { console.error(e); } } }
  setStatus(s, msg = '') { this.status = s; this.statusMsg = msg; this.emit('status'); }

  all(c) { return [...this.data[c].values()]; }
  get(c, id) { return id ? this.data[c].get(id) || null : null; }
  version(c, id) { return this.meta.get(c + '/' + id)?.version || 0; }
  info(c, id) { return this.meta.get(c + '/' + id) || null; }
  settings() { return this.get('settings', 'main') || {}; }

  applyRecords(records) {
    for (const r of records) {
      const m = this.data[r.collection];
      if (!m) continue;
      if (r.deleted) m.delete(r.id); else m.set(r.id, r.data);
      this.meta.set(r.collection + '/' + r.id, { version: r.version, updated_at: r.updated_at, updated_by: r.updated_by });
      if (r.seq > this.seq) this.seq = r.seq;
    }
  }
  async sync() {
    try {
      const r = await this.backend.sync(this.seq);
      if (r.records.length) { this.applyRecords(r.records); this.emit('data'); }
      this.seq = Math.max(this.seq, r.seq);
      if (this.status === 'offline' || this.status === 'error') this.setStatus('saved', '同期しました');
      return r.records.length;
    } catch (e) {
      if (e instanceof AuthError) throw e;
      this.setStatus('offline', e.message);
      return 0;
    }
  }

  /**
   * 変更をまとめて保存（全件成功か全件失敗）
   * ops: [{c:'visits', id, data}]  data=null で削除
   */
  async commit(ops, { label = '', undoable = true } = {}) {
    if (!ops.length) return;
    const prepared = ops.map((o) => {
      const id = o.id || (o.data && o.data.id) || uid();
      return { collection: o.c, id, data: o.data == null ? null : { ...o.data, id }, baseVersion: this.version(o.c, id), before: this.get(o.c, id) };
    });
    this.pending++;
    this.setStatus('saving', '保存中…');
    try {
      const r = await this.backend.batch(prepared.map(({ before, ...rest }) => rest), label);
      this.applyRecords(r.results);
      if (undoable) {
        this.undoStack.push({ label, ops: prepared.map((p) => ({ c: p.collection, id: p.id, before: p.before, after: p.data })) });
        if (this.undoStack.length > 100) this.undoStack.shift();
        this.redoStack = [];
      }
      this.pending--;
      this.setStatus('saved', `保存しました${label ? '：' + label : ''}`);
      this.emit('data');
      return r;
    } catch (e) {
      this.pending--;
      if (e instanceof ConflictError) {
        await this.sync();
        this.setStatus('error', '他の端末の更新と競合したため保存していません');
      } else if (e.network) {
        this.setStatus('offline', e.message);
      } else {
        this.setStatus('error', e.message);
      }
      this.emit('data');
      throw e;
    }
  }
  async undo() {
    const u = this.undoStack.pop();
    if (!u) return false;
    try {
      await this.commit(u.ops.map((o) => ({ c: o.c, id: o.id, data: o.before })), { label: '取り消し：' + u.label, undoable: false });
      this.redoStack.push(u);
      return true;
    } catch (e) { this.undoStack.push(u); throw e; }
  }
  async redo() {
    const u = this.redoStack.pop();
    if (!u) return false;
    try {
      await this.commit(u.ops.map((o) => ({ c: o.c, id: o.id, data: o.after })), { label: 'やり直し：' + u.label, undoable: false });
      this.undoStack.push(u);
      return true;
    } catch (e) { this.redoStack.push(u); throw e; }
  }
}
