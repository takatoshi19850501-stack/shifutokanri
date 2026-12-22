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
      // 電波が弱い・親機に届かないときに長く待たされないよう時間制限を付ける
      const ms = method === 'GET' ? 10000 : 30000;
      res = await fetch(path, {
        method, credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(this.csrf ? { 'X-CSRF-Token': this.csrf } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined,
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
    this.status = 'idle'; // idle|saving|saved|error|offline|pending
    this.statusMsg = '';
    this.pending = 0;
    // ---- オフライン利用 ----
    this.offlineCapable = false; // この端末でオフライン利用がオンか
    this.offlineMode = false;    // 親機に届かない状態か
    this.outbox = new Map();     // key -> {collection,id,data,baseVersion,label,at}（未送信の変更）
    this.shadow = new Map();     // key -> 親機の内容（未送信の変更がある項目のみ）
    this.conflicts = [];         // [{entry, current, currentVersion}]
    this.flushing = null;
    this.persist = null;         // 保存処理（app.js が設定）
  }
  queueCount() { return this.outbox.size; }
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
      const key = r.collection + '/' + r.id;
      if (r.seq > this.seq) this.seq = r.seq;
      // 未送信の変更がある項目は、画面には自分の変更を出したまま、親機の内容を控えておく
      if (this.outbox.has(key)) { this.shadow.set(key, r); continue; }
      if (r.deleted) m.delete(r.id); else m.set(r.id, r.data);
      this.meta.set(key, { version: r.version, updated_at: r.updated_at, updated_by: r.updated_by });
    }
  }
  /** 保存しておいた未送信の変更を読み込む（起動時） */
  loadQueue(q) {
    if (!q) return;
    for (const sh of q.shadow || []) this.shadow.set(sh.collection + '/' + sh.id, sh);
    for (const e of q.outbox || []) {
      const key = e.collection + '/' + e.id;
      this.outbox.set(key, e);
      const m = this.data[e.collection];
      if (m) { if (e.data == null) m.delete(e.id); else m.set(e.id, e.data); }
    }
    this.conflicts = q.conflicts || [];
  }
  /** 未送信の変更として、この端末に保存する */
  queue(prepared, label) {
    const at = new Date().toISOString();
    for (const p of prepared) {
      const key = p.collection + '/' + p.id;
      const cur = this.outbox.get(key);
      if (cur) {
        cur.data = p.data; cur.at = at;
        if (label && !cur.label.includes(label)) cur.label = cur.label ? `${cur.label}／${label}` : label;
      } else {
        // 親機の内容を控える（新規の場合は控えなし）
        const meta = this.meta.get(key);
        const before = this.data[p.collection].get(p.id);
        if (meta) this.shadow.set(key, { collection: p.collection, id: p.id, data: before ?? null, deleted: before == null ? 1 : 0, version: meta.version, updated_at: meta.updated_at, updated_by: meta.updated_by, seq: 0 });
        this.outbox.set(key, { collection: p.collection, id: p.id, data: p.data, baseVersion: p.baseVersion, label: label || '', at });
      }
      const m = this.data[p.collection];
      if (p.data == null) m.delete(p.id); else m.set(p.id, p.data);
    }
    this.setPendingStatus();
  }
  setPendingStatus(extra = '') {
    const n = this.outbox.size, c = this.conflicts.length;
    if (c) this.setStatus('conflict', `外出中の変更 ${c} 件が、親機側の変更とぶつかっています。確認してください。`);
    else if (n) this.setStatus('pending', `未送信の変更が ${n} 件あります。この端末にだけ保存されています。親機につながると自動で送ります。${extra}`);
  }
  async savePersist() { if (this.persist) { try { await this.persist(); } catch (e) { this.setStatus('error', 'この端末への保存に失敗しました：' + e.message); throw e; } } }
  /** 未送信の変更を親機に送る */
  flush() {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      let sent = 0;
      try {
        for (const [key, e] of [...this.outbox]) {
          let r;
          try {
            r = await this.backend.batch([{ collection: e.collection, id: e.id, data: e.data, baseVersion: e.baseVersion }], `外出中の変更：${e.label || ''}`.replace(/：$/, ''));
          } catch (err) {
            if (err instanceof ConflictError) {
              await this.sync({ noFlush: true });
              const sh = this.shadow.get(key);
              const current = sh && !sh.deleted ? sh.data : null;
              this.outbox.delete(key); this.shadow.delete(key);
              if (sameData(current, e.data)) {
                // すでに同じ内容が親機にある（前回の送信が届いていた等）
                if (sh) this.applyRecords([sh]);
                sent++;
              } else {
                this.conflicts.push({ entry: e, current, currentVersion: sh?.version || 0, by: sh?.updated_by || '', at: sh?.updated_at || '' });
                if (sh) this.applyRecords([sh]); else this.data[e.collection].delete(e.id);
              }
              await this.savePersist();
              continue;
            }
            throw err; // 通信エラー・ログイン切れ：残りはそのまま
          }
          this.outbox.delete(key); this.shadow.delete(key);
          this.applyRecords(r.results);
          sent++;
          await this.savePersist();
        }
        if (this.conflicts.length || this.outbox.size) this.setPendingStatus();
        else if (sent) this.setStatus('saved', `外出中の変更 ${sent} 件を親機に送りました`);
        this.emit('data');
        if (this.conflicts.length) this.emit('conflicts');
        return sent;
      } catch (err) {
        if (err.network) { this.offlineMode = true; this.setPendingStatus(); }
        else if (!(err instanceof AuthError)) this.setStatus('error', err.message);
        this.emit('data');
        throw err;
      } finally { this.flushing = null; }
    })();
    return this.flushing;
  }
  /** ぶつかった変更を解決する：mine=自分の変更で上書き / theirs=親機の内容を残す */
  async resolveConflict(i, choice) {
    const c = this.conflicts[i];
    if (!c) return;
    if (choice === 'mine') {
      const e = c.entry;
      const r = await this.backend.batch([{ collection: e.collection, id: e.id, data: e.data, baseVersion: this.version(e.collection, e.id) }], `外出中の変更（上書き）：${e.label || ''}`);
      this.applyRecords(r.results);
    }
    this.conflicts.splice(i, 1);
    await this.savePersist();
    if (this.conflicts.length || this.outbox.size) this.setPendingStatus();
    else this.setStatus('saved', '確認が終わりました');
    this.emit('data');
  }
  async sync({ noFlush = false } = {}) {
    try {
      const r = await this.backend.sync(this.seq);
      if (r.records.length) { this.applyRecords(r.records); this.emit('data'); }
      this.seq = Math.max(this.seq, r.seq);
      const wasOffline = this.offlineMode;
      this.offlineMode = false;
      if (r.records.length || wasOffline) this.savePersist().catch(() => {});
      if (!noFlush && this.outbox.size) { await this.flush().catch((e) => { if (e instanceof AuthError) throw e; }); }
      else if (this.status === 'offline' || this.status === 'error') this.setStatus('saved', '同期しました');
      return r.records.length;
    } catch (e) {
      if (e instanceof AuthError) throw e;
      if (this.offlineCapable && e.network) { this.offlineMode = true; if (this.outbox.size || this.conflicts.length) { this.setPendingStatus(); return 0; } this.setStatus('offline', '親機に接続できません。この端末に保存したデータを表示しています。変更は未送信として保存します。'); return 0; }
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
    // オフライン利用中：親機に届かない、または未送信の変更が残っている間は、この端末に順番どおり保存する
    if (this.offlineCapable && (this.offlineMode || this.outbox.size)) {
      return this.commitQueued(prepared, label, undoable);
    }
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
      } else if (e.network && this.offlineCapable) {
        // 通信エラー：届いていない可能性が高いので未送信として保存（届いていた場合も送信時に同じ内容なら自動で片付ける）
        this.offlineMode = true;
        return this.commitQueued(prepared, label, undoable);
      } else if (e.network) {
        this.setStatus('offline', e.message);
      } else {
        this.setStatus('error', e.message);
      }
      this.emit('data');
      throw e;
    }
  }
  async commitQueued(prepared, label, undoable) {
    // 失敗したら元に戻せるよう、関係する項目の状態を控える
    const keys = prepared.map((p) => p.collection + '/' + p.id);
    const saved = keys.map((k) => ({ k, o: this.outbox.has(k) ? { ...this.outbox.get(k) } : null, sh: this.shadow.get(k) || null }));
    this.queue(prepared.map(({ before, ...rest }) => rest), label);
    try { await this.savePersist(); }
    catch (e) {
      // この端末にも保存できなかった：画面と未送信リストを元に戻す
      for (const p of prepared) { const m = this.data[p.collection]; if (p.before == null) m.delete(p.id); else m.set(p.id, p.before); }
      for (const { k, o, sh } of saved) {
        if (o) this.outbox.set(k, o); else this.outbox.delete(k);
        if (sh) this.shadow.set(k, sh); else this.shadow.delete(k);
      }
      this.emit('data');
      throw e;
    }
    if (undoable) {
      this.undoStack.push({ label, ops: prepared.map((p) => ({ c: p.collection, id: p.id, before: p.before, after: p.data })) });
      if (this.undoStack.length > 100) this.undoStack.shift();
      this.redoStack = [];
    }
    this.emit('data');
    if (!this.offlineMode) this.flush().catch(() => {});
    return { queued: true, results: [] };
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

// 内容が同じか（id とキーの順序の違いは無視）
export function sameData(a, b) {
  if (a == null || b == null) return a == null && b == null;
  const norm = (o) => JSON.stringify(Object.keys(o).filter((k) => k !== 'id').sort().map((k) => [k, o[k]]));
  return norm(a) === norm(b);
}
