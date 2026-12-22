// アプリ起動・ログイン・画面枠・ルーティング
import { esc, today, debounce } from './util.js';
import { Store, ServerBackend, LocalBackend, AuthError } from './store.js';
import * as offline from './offline.js';
import { fmtDateTime } from './util.js';
import { defaultSettings, buildReminders, makeCtx } from './logic.js';
import { S, h, $, $$, toast, showError, openDialog, confirmDialog } from './ui.js';
import { seedDemo } from './demo.js';

const VIEWS = {
  shift: { label: 'シフト', ico: '🗓', mod: () => import('./views/shift.js') },
  base: { label: '基本シフト', ico: '🔁', mod: () => import('./views/base.js') },
  quick: { label: 'クイック登録', short: '登録', ico: '✚', mod: () => import('./views/quick.js') },
  todo: { label: '未調整リスト', short: '未調整', ico: '⚠', mod: () => import('./views/todo.js') },
  events: { label: 'イベント', ico: '📅', mod: () => import('./views/events.js') },
  clients: { label: '利用者', ico: '👤', mod: () => import('./views/masters.js'), fn: 'renderClients' },
  staff: { label: 'スタッフ', ico: '🧑‍⚕️', mod: () => import('./views/masters.js'), fn: 'renderStaff' },
  print: { label: '印刷・出力', ico: '🖨', mod: () => import('./views/print.js') },
  settings: { label: '設定', ico: '⚙', mod: () => import('./views/settings.js') },
  wizard: { label: '初期設定', ico: '🧭', mod: () => import('./views/settings.js'), fn: 'renderWizard', hidden: true },
  more: { label: 'メニュー', ico: '☰', hidden: true },
};
const BOTTOM = ['shift', 'todo', 'quick', 'events', 'more'];

let current = null; // { name, ctl }
let backend;

async function boot() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  backend = new ServerBackend();
  let st = null;
  const forceDemo = new URLSearchParams(location.search).has('demo');
  if (!forceDemo) { try { st = await backend.status(); } catch { st = null; } }
  if (!forceDemo && !st?.server) {
    // 親機に届かない：この端末に保存したデータがあれば、それで開く
    const cfg = offline.config();
    if (cfg && offline.supported()) {
      const snap = await offline.loadSnapshot().catch(() => null);
      if (snap) return showOfflineUnlock(cfg, snap);
    }
    if (offline.serverSeen()) return showNoServer();
  }
  if (!st || !st.server) {
    backend = new LocalBackend();
    S.demo = true;
    return start((await backend.me()).user);
  }
  offline.markServerSeen();
  if (st.needsSetup) return showSetup();
  try { const me = await backend.me(); return start(me.user, me.idleMinutes); } catch (e) { if (e instanceof AuthError) return showLogin(); throw e; }
}

function showLogin(msg) {
  document.body.querySelector('#app')?.remove();
  $('#boot').innerHTML = '';
  const el = h(`<div class="login"><div class="card stack">
    <h2>訪問シフト調整 ログイン</h2>
    ${msg ? `<div class="warnbox small">${esc(msg)}</div>` : ''}
    <label class="field"><span>ユーザー名</span><input type="text" name="u" autocomplete="username" autocapitalize="off"></label>
    <label class="field"><span>パスワード</span><input type="password" name="p" autocomplete="current-password"></label>
    <button class="btn primary" style="width:100%">ログイン</button>
    <div class="small muted">利用者の個人情報を扱います。共用端末では使用後に必ずログアウトしてください。</div></div></div>`);
  $('#boot').appendChild(el);
  const go = async () => {
    try {
      const pw = $('[name=p]', el).value;
      const r = await backend.login($('[name=u]', el).value, pw);
      if (!(await checkOfflineOwner(r.user, pw))) return;
      $('#boot').innerHTML = ''; start(r.user);
    } catch (e) { showError(e); }
  };
  $('button', el).onclick = go;
  $('[name=p]', el).onkeydown = (e) => { if (e.key === 'Enter') go(); };
  $('[name=u]', el).focus();
}
// この端末のオフライン用データが別の人のものなら、送信前の変更を守る
async function checkOfflineOwner(user, password) {
  const cfg = offline.config();
  if (!cfg) return true;
  if (cfg.username === user.username) { await offline.refreshSecret(user, password).catch(() => {}); return true; }
  const q = await offline.loadQueue().catch(() => null);
  if (q && ((q.outbox || []).length || (q.conflicts || []).length)) {
    await backend.logout();
    showLogin(`この端末には ${cfg.name || cfg.username} さんの未送信の変更が残っています。先に ${cfg.name || cfg.username} さんでログインして送信してください。`);
    return false;
  }
  await offline.disable(); // 前の人のデータはこの端末から消す
  return true;
}
function showNoServer() {
  $('#boot').innerHTML = '';
  const el = h(`<div class="login"><div class="card stack">
    <h2>親機に接続できません</h2>
    <p class="small" style="margin:0">アプリを動かしているPC（親機）に届きませんでした。</p>
    <ul class="small" style="margin:0;padding-left:1.2em"><li>親機と同じWi-Fiにつながっていますか（モバイルデータでは届きません）</li><li>親機の電源が入っていて、黒い画面が開いていますか</li></ul>
    <p class="small muted" style="margin:0">外出先でも使いたい場合は、親機と同じWi-Fiにいるときに、メニューの「この端末でオフラインでも使う」をオンにしてください。</p>
    <button class="btn primary" style="width:100%">もう一度つなぐ</button></div></div>`);
  $('#boot').appendChild(el);
  $('button', el).onclick = () => location.reload();
}
function showOfflineUnlock(cfg, snap) {
  $('#boot').innerHTML = '';
  const el = h(`<div class="login"><div class="card stack">
    <h2>オフラインで開く</h2>
    <div class="warnbox small">親機に接続できないため、この端末に保存したデータ（${esc(fmtDateTime(snap.savedAt))} 時点）で開きます。変更は「未送信」としてこの端末に保存し、親機につながったときに送ります。</div>
    <div class="small">ユーザー：<b>${esc(cfg.name || cfg.username)}</b></div>
    <label class="field"><span>パスワード</span><input type="password" name="p" autocomplete="current-password"></label>
    <button class="btn primary go" style="width:100%">開く</button>
    <button class="btn retry" style="width:100%">親機にもう一度つなぐ</button></div></div>`);
  $('#boot').appendChild(el);
  let tries = 0;
  const go = async () => {
    const ok = await offline.verify($('[name=p]', el).value).catch(() => false);
    if (!ok) {
      tries++;
      if (tries >= 5) { $('.go', el).disabled = true; setTimeout(() => { $('.go', el).disabled = false; tries = 0; }, 60000); }
      return toast('パスワードが違います', { error: true });
    }
    $('#boot').innerHTML = '';
    start({ username: cfg.username, name: cfg.name, role: cfg.role }, 0, { offline: true, snap });
  };
  $('.go', el).onclick = go;
  $('[name=p]', el).onkeydown = (e) => { if (e.key === 'Enter') go(); };
  $('.retry', el).onclick = () => location.reload();
  $('[name=p]', el).focus();
}

function showSetup() {
  $('#boot').innerHTML = '';
  const el = h(`<div class="login"><div class="card stack">
    <h2>はじめに：管理者アカウントの作成</h2>
    <p class="small muted" style="margin:0">最初に事業所の管理者アカウントを作成します。この後、初期設定ウィザードに進みます。</p>
    <label class="field"><span>表示名</span><input type="text" name="n" placeholder="例：管理者 山田"></label>
    <label class="field"><span>ユーザー名（半角英数字）</span><input type="text" name="u" autocomplete="username" autocapitalize="off"></label>
    <label class="field"><span>パスワード（8文字以上）</span><input type="password" name="p" autocomplete="new-password"></label>
    <button class="btn primary" style="width:100%">作成して開始</button></div></div>`);
  $('#boot').appendChild(el);
  $('button', el).onclick = async () => {
    try { const r = await backend.setup({ name: $('[name=n]', el).value, username: $('[name=u]', el).value, password: $('[name=p]', el).value }); $('#boot').innerHTML = ''; start(r.user); }
    catch (e) { showError(e); }
  };
}

let started = false;
async function start(user, idleMinutes, opts = {}) {
  if (started) { location.reload(); return; } // 画面を作り直すときは読み込み直す（タイマー等の重複を防ぐ）
  started = true;
  $('#boot').innerHTML = '<div class="empty">データを読み込み中…</div>';
  const store = new Store(backend);
  S.store = store; S.user = user;
  if (!S.demo && offline.supported() && offline.enabledFor(user.username)) {
    attachOffline(store);
    if (opts.offline) { store.applyRecords(opts.snap.records || []); store.seq = opts.snap.seq || 0; }
    store.loadQueue(await offline.loadQueue().catch(() => null));
  }
  if (opts.offline) {
    store.offlineMode = true;
    if (store.outbox.size || store.conflicts.length) store.setPendingStatus();
    else store.setStatus('offline', '親機に接続できません。この端末に保存したデータを表示しています。変更は未送信として保存します。');
  } else {
    try { await store.sync(); } catch (e) { if (e instanceof AuthError) { started = false; return showLogin(e.message); } throw e; }
  }
  if (S.demo && !store.all('staff').length) { await seedDemo(store); }
  if (!opts.offline && !store.get('settings', 'main') && user.role !== 'viewer') {
    await store.commit([{ c: 'settings', id: 'main', data: defaultSettings() }], { label: '初期設定', undoable: false });
  }
  $('#boot').remove();
  if (user.role !== 'viewer' && !opts.offline) autoStatus(store).catch(() => {});
  buildShell();
  store.on((kind) => {
    if (kind === 'status') renderSaveState();
    if (kind === 'data') { refreshView(); renderCounts(); }
    if (kind === 'conflicts') showConflicts();
  });
  if (store.conflicts.length) showConflicts();
  // 他端末の変更をリアルタイム受信（SSE）＋定期同期
  backend.listen((seq) => { if (seq > store.seq) store.sync().catch(handleAuth); });
  setInterval(() => { if (store.offlineMode) tryReconnect(); else store.sync().catch(handleAuth); }, store.offlineCapable ? 15000 : 30000);
  window.addEventListener('online', () => (store.offlineMode ? tryReconnect() : store.sync().catch(handleAuth)));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && store.offlineMode) tryReconnect(); });
  window.addEventListener('offline', () => {
    if (store.offlineCapable) { store.offlineMode = true; if (store.outbox.size) store.setPendingStatus(); else store.setStatus('offline', '電波がありません。変更は未送信としてこの端末に保存します。'); }
    else store.setStatus('offline', 'オフラインです。変更は保存できません。');
  });
  if (!S.demo) setupIdleLogout(idleMinutes || 30);
  window.addEventListener('hashchange', route);
  setupShortcuts();
  const st = store.settings();
  if (!st.wizardDone && !location.hash && user.role === 'admin' && !S.demo) location.hash = '#/wizard';
  route();
  renderCounts();
}
// 日付が来た確定イベントに合わせて利用者の状況を更新（入院開始・再開日到来）
async function autoStatus(store) {
  const t = today();
  const ops = [];
  for (const c of store.all('clients')) {
    const evs = store.all('events').filter((e) => e.clientId === c.id && e.confirmed && e.status !== 'cancelled' && e.start <= t).sort((a, b) => b.start.localeCompare(a.start));
    const last = evs.find((e) => ['hospital', 'pause', 'resume', 'end'].includes(e.type));
    if (!last) continue;
    let want = null;
    if (last.type === 'resume' && ['hospital', 'paused', 'resume'].includes(c.status)) want = 'active';
    if (last.type === 'hospital' && (!last.end || last.end >= t) && c.status === 'active') want = 'hospital';
    if (last.type === 'pause' && (!last.end || last.end >= t) && c.status === 'active') want = 'paused';
    if (want && want !== c.status) ops.push({ c: 'clients', id: c.id, data: { ...c, status: want } });
  }
  if (ops.length) await store.commit(ops, { label: '利用状況の自動更新', undoable: false });
}
function handleAuth(e) {
  if (!(e instanceof AuthError)) return;
  const n = S.store?.outbox?.size || 0;
  showLogin(n ? `ログインの有効期限が切れました。ログインすると、未送信の変更 ${n} 件を親機に送ります。` : '一定時間操作がなかったため、自動的にログアウトしました。');
}

// ---------- オフライン利用 ----------
let snapTimer = null;
function attachOffline(store) {
  store.offlineCapable = true;
  store.persist = async () => {
    await offline.saveQueue(store);
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => offline.saveSnapshot(store).catch((e) => console.error('snapshot', e)), 1500);
  };
}
let reconnecting = false;
async function tryReconnect() {
  if (reconnecting) return;
  reconnecting = true;
  try {
    try { await backend.status(); } catch { return; } // まだ届かない
    try { await backend.me(); } catch (e) { if (e instanceof AuthError) return handleAuth(e); return; }
    S.store.offlineMode = false;
    await S.store.sync().catch(handleAuth);
  } finally { reconnecting = false; }
}
function describeRecord(c, d) {
  if (!d) return '（削除）';
  const st = S.store;
  if (c === 'visits') {
    const cl = st.get('clients', d.clientId); const sf = st.get('staff', d.staffId);
    return `${cl?.name || ''} ${d.date || '日付未定'} ${d.start || '時間未定'}（${d.duration || ''}分） 担当：${sf?.name || '未定'}${d.status && d.status !== 'scheduled' ? ' ［' + ({ paused: '休止', cancelled: '中止', pending: '未調整' }[d.status] || d.status) + '］' : ''}`;
  }
  if (c === 'memos') return `${st.get('clients', d.clientId)?.name || ''} ${String(d.text || '').slice(0, 60)}`;
  if (c === 'events') return `${st.get('clients', d.clientId)?.name || ''} ${d.type || ''} ${d.start || ''}${d.end ? '〜' + d.end : ''}`;
  return d.name || d.officeName || d.id || '';
}
const COLL_LABEL = { clients: '利用者', staff: 'スタッフ', rules: '基本シフト', visits: '訪問', events: 'イベント', memos: 'メモ', days: '日の状態', settings: '設定' };
function showConflicts() {
  const st = S.store;
  if (!st.conflicts.length || document.querySelector('.conflict-dialog')) return;
  const body = h(`<div class="stack conflict-dialog"></div>`);
  const draw = () => {
    if (!st.conflicts.length) { d.close(); toast('確認が終わりました'); return; }
    body.innerHTML = `<p class="small" style="margin:0">外出中にこの端末で変更した内容が、そのあいだに親機側でも変更されていました。<b>どちらを残すか</b>選んでください（選ぶまで親機の内容のままです）。</p>` +
      st.conflicts.map((c, i) => `<div class="card stack" data-i="${i}">
        <div><b>${esc(COLL_LABEL[c.entry.collection] || c.entry.collection)}</b> <span class="small muted">${esc(c.entry.label || '')}</span></div>
        <div class="small"><span class="badge warn">外出中のあなたの変更</span> ${esc(describeRecord(c.entry.collection, c.entry.data))}<div class="muted">${esc(fmtDateTime(c.entry.at))}</div></div>
        <div class="small"><span class="badge info">親機の今の内容</span> ${esc(describeRecord(c.entry.collection, c.current))}<div class="muted">${esc([c.by, c.at && fmtDateTime(c.at)].filter(Boolean).join('・'))}</div></div>
        <div class="row"><button class="btn sm primary mine">自分の変更にする</button><button class="btn sm theirs">親機の内容を残す</button></div></div>`).join('');
  };
  const d = openDialog({ title: `確認が必要な変更（${st.conflicts.length}件）`, body });
  draw();
  body.addEventListener('click', async (e) => {
    const card = e.target.closest('[data-i]'); if (!card) return;
    const i = Number(card.dataset.i);
    const choice = e.target.closest('.mine') ? 'mine' : e.target.closest('.theirs') ? 'theirs' : null;
    if (!choice) return;
    e.target.disabled = true;
    try { await st.resolveConflict(i, choice); draw(); } catch (err) { e.target.disabled = false; showError(err); }
  });
}
function showQueue() {
  const st = S.store;
  const items = [...st.outbox.values()];
  const body = h(`<div class="stack"><p class="small" style="margin:0">次の変更は、<b>この端末にだけ保存されていて、まだ親機に届いていません。</b>親機と同じWi-Fiでアプリを開くと自動で送ります。</p>
    <div class="list">${items.map((e) => `<div class="item"><span class="badge warn">${esc(COLL_LABEL[e.collection] || e.collection)}</span><span class="grow small">${esc(e.label || '')}<div class="muted">${esc(describeRecord(e.collection, e.data))}</div></span></div>`).join('') || '<div class="empty">未送信の変更はありません</div>'}</div>
    <button class="btn primary send">今すぐ送る</button></div>`);
  const d = openDialog({ title: `未送信の変更（${items.length}件）`, body });
  $('.send', body).onclick = async () => {
    d.close();
    S.store.offlineMode = true;
    await tryReconnect();
    if (S.store.offlineMode) toast('親機に接続できません。親機と同じWi-Fiにつないでから、もう一度お試しください。', { error: true });
  };
}
async function toggleOffline() {
  const st = S.store;
  if (offline.enabledFor(S.user.username)) {
    if (st.outbox.size || st.conflicts.length) return toast('未送信・確認待ちの変更があるため、オフにできません。先に親機に送ってください。', { error: true });
    if (!(await confirmDialog('オフライン利用をオフにする', 'この端末に保存したデータを消します。電波がない場所ではアプリが開けなくなります。', { ok: 'オフにする', danger: true }))) return;
    await offline.disable();
    st.offlineCapable = false; st.persist = null;
    return toast('オフライン利用をオフにしました（この端末のデータを消しました）');
  }
  if (st.offlineMode) return toast('親機につながっているときにオンにしてください', { error: true });
  const body = h(`<div class="stack"><p class="small" style="margin:0">この端末に利用者の情報を含むデータを保存し、電波がない場所でも開けるようにします。<b>端末の画面ロック（パスコード）を必ず設定してください。</b>共用の端末ではオンにしないでください。</p>
    <label class="field"><span>確認のため、いまのパスワードを入力</span><input type="password" name="p" autocomplete="current-password"></label>
    <p class="small muted" style="margin:0">電波がない場所でアプリを開くときは、このパスワードで本人確認します。</p></div>`);
  openDialog({ title: 'この端末でオフラインでも使う', body, actions: [{ label: 'キャンセル' }, { label: 'オンにする', primary: true, onClick: async () => {
    const pw = $('[name=p]', body).value;
    try {
      await backend.login(S.user.username, pw); // パスワードの確認（新しいログインになる）
      await offline.enable(S.user, pw);
      attachOffline(st);
      await offline.saveQueue(st);
      await offline.saveSnapshot(st);
      toast('オンにしました。この端末は電波がなくても開けます');
    } catch (e) { showError(e); return false; }
  } }] });
}

function buildShell() {
  const app = h(`<div id="app">
    <header id="top">
      <button class="btn ghost icon show-sm" id="menuBtn" aria-label="メニュー">☰</button>
      <div class="brand"></div>
      ${S.demo ? '<span class="badge warn" title="データはこのブラウザ内にのみ保存され、他の端末とは同期しません">体験版（架空データ）</span>' : ''}
      <span id="savestate" class="idle" role="status">保存済み</span>
      <div class="right row nw">
        <button class="btn ghost icon" id="undoBtn" title="元に戻す (Ctrl+Z)" aria-label="元に戻す">↶</button>
        <button class="btn ghost icon" id="redoBtn" title="やり直し (Ctrl+Y)" aria-label="やり直し">↷</button>
        <button class="btn ghost icon" id="bellBtn" title="リマインド" aria-label="リマインド">🔔<span class="count"></span></button>
        <button class="btn ghost sm hide-sm" id="userBtn">${esc(S.user.name)}</button>
      </div>
    </header>
    <nav id="nav" aria-label="メインメニュー"></nav>
    <main id="main"></main>
    <nav id="bottomnav" aria-label="主要機能"></nav>
  </div>`);
  document.body.prepend(app);
  const nav = $('#nav');
  for (const [k, v] of Object.entries(VIEWS)) if (!v.hidden) nav.appendChild(h(`<a href="#/${k}" data-r="${k}"><span class="ico">${v.ico}</span>${v.label}<span class="count"></span></a>`));
  const bn = $('#bottomnav');
  for (const k of BOTTOM) { const v = VIEWS[k]; bn.appendChild(h(`<a href="#/${k}" data-r="${k}"><span class="ico">${v.ico}</span><span class="lbl">${v.short || v.label}</span><span class="count"></span></a>`)); }
  $('a[data-r=more]', bn).onclick = (e) => { e.preventDefault(); openMenu(); };
  // 下のメニューの実際の高さ（文字サイズ設定・ジェスチャー領域で変わる）に合わせて＋ボタンの位置を決める
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => document.documentElement.style.setProperty('--bn-h', bn.offsetHeight + 'px')).observe(bn);
  $('#menuBtn').onclick = openMenu;
  $('#userBtn').onclick = openMenu;
  $('#undoBtn').onclick = () => S.store.undo().then((ok) => toast(ok ? '元に戻しました' : '元に戻せる操作はありません')).catch(showError);
  $('#redoBtn').onclick = () => S.store.redo().then((ok) => toast(ok ? 'やり直しました' : 'やり直せる操作はありません')).catch(showError);
  $('#bellBtn').onclick = showReminders;
  if (S.user.role !== 'viewer') {
    const fab = h(`<button id="fab" title="クイック登録 (N)" aria-label="新規登録">＋</button>`);
    fab.onclick = () => { location.hash = '#/quick'; };
    document.body.appendChild(fab);
  }
  renderBrand();
  renderSaveState();
}
function renderBrand() { const b = $('#top .brand'); if (b) b.textContent = S.store.settings().officeName || '訪問シフト調整'; }
let lastToastStatus = '';
function renderSaveState() {
  const el = $('#savestate'); if (!el) return;
  const s = S.store.status;
  el.className = s;
  const offTxt = S.store.offlineCapable ? 'オフライン' : '未接続・保存不可';
  el.textContent = { idle: '保存済み', saved: '保存済み', saving: '保存中…', error: '保存されていません', offline: offTxt, pending: `未送信 ${S.store.outbox.size}件`, conflict: `要確認 ${S.store.conflicts.length}件` }[s] || s;
  el.title = S.store.statusMsg || '';
  el.style.cursor = s === 'pending' || s === 'conflict' ? 'pointer' : '';
  el.onclick = s === 'conflict' ? showConflicts : s === 'pending' ? showQueue : null;
  if (s === 'error' || (s === 'offline' && !S.store.offlineCapable)) { if (S.store.statusMsg) toast(S.store.statusMsg, { error: true }); }
  else if (lastToastStatus !== s && (s === 'offline' || s === 'pending') && S.store.statusMsg) toast(S.store.statusMsg);
  lastToastStatus = s;
}
function openMenu() {
  const body = h(`<div class="list"></div>`);
  for (const [k, v] of Object.entries(VIEWS)) {
    if (v.hidden && k !== 'wizard') continue;
    const a = h(`<a class="item" href="#/${k}"><span style="width:24px">${v.ico}</span><span class="grow">${v.label}</span></a>`);
    body.appendChild(a);
  }
  body.appendChild(h(`<div class="item small muted">ログイン中：${esc(S.user.name)}（${{ admin: '管理者', editor: '編集者', viewer: '閲覧者' }[S.user.role]}）</div>`));
  if (!S.demo) {
    if (offline.supported()) {
      const on = offline.enabledFor(S.user.username);
      const of = h(`<a class="item" href="#"><span style="width:24px">📶</span><span class="grow">この端末でオフラインでも使う<div class="small muted">${on ? 'オン（電波がなくても開けます）' : 'オフ'}</div></span></a>`);
      of.onclick = (e) => { e.preventDefault(); toggleOffline(); };
      body.appendChild(of);
    } else {
      body.appendChild(h(`<a class="item" href="/phone.html"><span style="width:24px">📶</span><span class="grow">外出先でも使う（スマホの準備）<div class="small muted">スマホ用のアドレス（https）で開くと使えます</div></span></a>`));
    }
    const lo = h(`<a class="item" href="#"><span style="width:24px">⎋</span><span class="grow">ログアウト</span></a>`);
    lo.onclick = async (e) => {
      e.preventDefault();
      const st = S.store; const n = st.outbox.size + st.conflicts.length;
      if (n && !(await confirmDialog('未送信の変更があります', `未送信・確認待ちの変更が ${n} 件あります。ログアウトすると、これらはこの端末から消え、親機には届きません。`, { ok: '消してログアウト', danger: true }))) return;
      if (offline.config() && !n && !(await confirmDialog('ログアウト', 'ログアウトすると、オフライン用にこの端末に保存したデータも消えます。', { ok: 'ログアウト' }))) return;
      await offline.disable();
      await backend.logout(); location.hash = ''; location.reload();
    };
    body.appendChild(lo);
  }
  const d = openDialog({ title: 'メニュー', body });
  body.addEventListener('click', (e) => { if (e.target.closest('a')) d.close(); });
}

function reminders() {
  const st = S.store;
  return buildReminders({ events: st.all('events'), memos: st.all('memos'), visits: st.all('visits'), clients: st.all('clients'), settings: { ...defaultSettings(), ...st.settings() }, today: today(), ctx: makeCtx(st) });
}
function renderCounts() {
  renderBrand();
  const rem = reminders();
  const bell = $('#bellBtn .count');
  if (bell) bell.innerHTML = rem.length ? `<span class="badge err">${rem.length}</span>` : '';
  const pend = S.store.all('visits').filter((v) => v.status === 'pending').length + S.store.all('memos').filter((m) => m.status === 'unread').length;
  $$('a[data-r=todo] .count').forEach((e) => { e.innerHTML = pend ? `<span class="badge err">${pend}</span>` : ''; });
  maybeNotify(rem.length);
}
// 端末通知：ロック画面に個人情報を出さないよう件数のみ
function maybeNotify(n) {
  if (!n || !('Notification' in window) || Notification.permission !== 'granted') return;
  const key = 'houmon-shift-notified-' + today();
  if (localStorage.getItem(key)) return;
  localStorage.setItem(key, '1');
  try { new Notification('訪問シフト調整', { body: `確認が必要な項目が ${n} 件あります`, tag: 'houmon-shift' }); } catch {}
}
function showReminders() {
  const rem = reminders();
  const body = h(`<div><div class="list">${rem.map((r) => `<div class="item" data-k="${r.kind}" data-id="${r.id || ''}"><span class="badge ${r.level === 'warn' ? 'warn' : 'info'}">${r.level === 'warn' ? '要対応' : 'お知らせ'}</span><span class="grow">${esc(r.msg)}</span>${r.kind === 'check' ? '<button class="btn sm chk">確認した</button>' : ''}</div>`).join('') || '<div class="empty">現在リマインドはありません</div>'}</div>
    ${'Notification' in window && Notification.permission === 'default' ? '<p class="small"><button class="btn sm np">この端末で通知を受け取る</button> <span class="muted">通知には件数のみ表示し、利用者名は表示しません。</span></p>' : ''}</div>`);
  const d = openDialog({ title: 'リマインド', body });
  body.addEventListener('click', async (e) => {
    if (e.target.closest('.np')) { await Notification.requestPermission(); return; }
    const it = e.target.closest('.item'); if (!it) return;
    if (e.target.closest('.chk')) {
      const ev = S.store.get('events', it.dataset.id);
      await S.store.commit([{ c: 'events', id: ev.id, data: { ...ev, lastChecked: today() } }], { label: '状況確認済み' }).catch(showError);
      it.remove(); return;
    }
    d.close();
    if (it.dataset.k === 'event' || it.dataset.k === 'check') location.hash = '#/events?focus=' + it.dataset.id;
    else location.hash = '#/todo';
  });
}

function setupIdleLogout(min) {
  let last = Date.now();
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach((ev) => window.addEventListener(ev, () => { last = Date.now(); }, { passive: true }));
  setInterval(async () => {
    if (Date.now() - last <= min * 60000) return;
    last = Date.now() + 1e12;
    if (S.store.offlineMode && S.store.offlineCapable) return lockOffline(() => { last = Date.now(); });
    await backend.logout();
    handleAuth(new AuthError(''));
  }, 30000);
}
// 電波がない間の自動ロック（端末内のパスワード確認で解除。データは消さない）
function lockOffline(onUnlock) {
  const cfg = offline.config();
  const el = h(`<div class="overlay" style="z-index:9999;background:var(--bg,#fff)"><div class="login"><div class="card stack">
    <h2>ロック中</h2><p class="small" style="margin:0">一定時間操作がなかったため、画面をロックしました。</p>
    <div class="small">ユーザー：<b>${esc(cfg?.name || '')}</b></div>
    <label class="field"><span>パスワード</span><input type="password" name="p" autocomplete="current-password"></label>
    <button class="btn primary" style="width:100%">解除</button></div></div></div>`);
  document.body.appendChild(el);
  $('#app')?.setAttribute('aria-hidden', 'true');
  const go = async () => {
    if (!(await offline.verify($('[name=p]', el).value).catch(() => false))) return toast('パスワードが違います', { error: true });
    el.remove(); $('#app')?.removeAttribute('aria-hidden'); onUnlock();
  };
  $('button', el).onclick = go;
  $('[name=p]', el).onkeydown = (e) => { if (e.key === 'Enter') go(); };
}
function setupShortcuts() {
  window.addEventListener('keydown', (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); (e.shiftKey ? S.store.redo() : S.store.undo()).then((ok) => ok && toast(e.shiftKey ? 'やり直しました' : '元に戻しました')).catch(showError); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); S.store.redo().then((ok) => ok && toast('やり直しました')).catch(showError); }
    else if (!typing && !e.ctrlKey && !e.metaKey && !document.querySelector('.overlay')) {
      if (e.key === 'n' && S.user.role !== 'viewer') location.hash = '#/quick';
      else if (e.key === 'g') location.hash = '#/shift';
      else if (e.key === '?') openDialog({ title: 'キーボードショートカット', body: `<div class="stack small">
        <div><kbd>N</kbd> クイック登録</div><div><kbd>G</kbd> シフト画面</div><div><kbd>←</kbd><kbd>→</kbd> 前日・翌日（シフト画面）</div><div><kbd>T</kbd> 今日（シフト画面）</div>
        <div><kbd>Ctrl</kbd>+<kbd>Z</kbd> 元に戻す　<kbd>Ctrl</kbd>+<kbd>Y</kbd> やり直し</div><div><kbd>Delete</kbd> 選択した訪問を削除（確認あり）</div><div><kbd>Esc</kbd> 選択解除・閉じる</div></div>` });
    }
  });
}

export function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '') || 'shift';
  const [name, qs] = raw.split('?');
  return { name: VIEWS[name] ? name : 'shift', params: Object.fromEntries(new URLSearchParams(qs || '')) };
}
let routeToken = 0;
async function route() {
  const token = ++routeToken;
  const { name, params } = parseHash();
  if (name === 'more') return openMenu();
  $$('#nav a, #bottomnav a').forEach((a) => a.classList.toggle('on', a.dataset.r === name));
  const main = $('#main');
  if (current?.ctl?.destroy) current.ctl.destroy();
  main.innerHTML = '';
  main.scrollTop = 0;
  const v = VIEWS[name];
  try {
    const mod = await v.mod();
    if (token !== routeToken) return; // 後から別の画面遷移が始まった
    main.innerHTML = '';
    const fn = mod[v.fn || 'render'];
    current = { name, params, ctl: (await fn(main, params)) || null };
  } catch (e) { showError(e); main.innerHTML = `<div class="page"><div class="errbox">画面の表示に失敗しました：${esc(e.message)}</div></div>`; }
  $('#fab')?.classList.toggle('hidden', name === 'quick');
}
const refreshView = debounce(() => {
  if (!current) return;
  if (document.querySelector('.overlay') && !current.ctl?.liveUpdate) { pendingRefresh = true; return; }
  if (current.ctl?.update) current.ctl.update(); else route();
}, 60);
let pendingRefresh = false;
new MutationObserver(() => { if (pendingRefresh && !document.querySelector('.overlay')) { pendingRefresh = false; refreshView(); } }).observe(document.body, { childList: true });

export function navigate(hash) { if (location.hash === hash) route(); else location.hash = hash; }
S.app = { navigate, route, renderCounts };

boot().catch((e) => { console.error(e); $('#boot').innerHTML = `<div class="errbox">起動に失敗しました：${esc(e.message)}</div>`; });
