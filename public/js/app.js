// アプリ起動・ログイン・画面枠・ルーティング
import { esc, today, debounce } from './util.js';
import { Store, ServerBackend, LocalBackend, AuthError } from './store.js';
import { defaultSettings, buildReminders, makeCtx } from './logic.js';
import { S, h, $, $$, toast, showError, openDialog, confirmDialog } from './ui.js';
import { seedDemo } from './demo.js';

const VIEWS = {
  shift: { label: 'シフト', ico: '🗓', mod: () => import('./views/shift.js') },
  base: { label: '基本シフト', ico: '🔁', mod: () => import('./views/base.js') },
  quick: { label: 'クイック登録', ico: '✚', mod: () => import('./views/quick.js') },
  todo: { label: '未調整リスト', ico: '⚠', mod: () => import('./views/todo.js') },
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
  if ('serviceWorker' in navigator && location.protocol === 'https:' || location.hostname === 'localhost') {
    navigator.serviceWorker?.register('sw.js').catch(() => {});
  }
  backend = new ServerBackend();
  let st = null;
  const forceDemo = new URLSearchParams(location.search).has('demo');
  if (!forceDemo) { try { st = await backend.status(); } catch { st = null; } }
  if (!st || !st.server) {
    backend = new LocalBackend();
    S.demo = true;
    return start((await backend.me()).user);
  }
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
    try { const r = await backend.login($('[name=u]', el).value, $('[name=p]', el).value); $('#boot').innerHTML = ''; start(r.user); }
    catch (e) { showError(e); }
  };
  $('button', el).onclick = go;
  $('[name=p]', el).onkeydown = (e) => { if (e.key === 'Enter') go(); };
  $('[name=u]', el).focus();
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

async function start(user, idleMinutes) {
  $('#boot').innerHTML = '<div class="empty">データを読み込み中…</div>';
  const store = new Store(backend);
  S.store = store; S.user = user;
  try { await store.sync(); } catch (e) { if (e instanceof AuthError) return showLogin(e.message); throw e; }
  if (S.demo && !store.all('staff').length) { await seedDemo(store); }
  if (!store.get('settings', 'main') && user.role !== 'viewer') {
    await store.commit([{ c: 'settings', id: 'main', data: defaultSettings() }], { label: '初期設定', undoable: false });
  }
  $('#boot').remove();
  if (user.role !== 'viewer') autoStatus(store).catch(() => {});
  buildShell();
  store.on((kind) => {
    if (kind === 'status') renderSaveState();
    if (kind === 'data') { refreshView(); renderCounts(); }
  });
  // 他端末の変更をリアルタイム受信（SSE）＋定期同期
  backend.listen((seq) => { if (seq > store.seq) store.sync().catch(handleAuth); });
  setInterval(() => store.sync().catch(handleAuth), 30000);
  window.addEventListener('online', () => store.sync().catch(handleAuth));
  window.addEventListener('offline', () => store.setStatus('offline', 'オフラインです。変更は保存できません。'));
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
function handleAuth(e) { if (e instanceof AuthError) showLogin('一定時間操作がなかったため、自動的にログアウトしました。'); }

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
  for (const k of BOTTOM) { const v = VIEWS[k]; bn.appendChild(h(`<a href="#/${k}" data-r="${k}"><span class="ico">${v.ico}</span>${v.label}<span class="count"></span></a>`)); }
  $('a[data-r=more]', bn).onclick = (e) => { e.preventDefault(); openMenu(); };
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
function renderSaveState() {
  const el = $('#savestate'); if (!el) return;
  const s = S.store.status;
  el.className = s;
  el.textContent = { idle: '保存済み', saved: '保存済み', saving: '保存中…', error: '保存されていません', offline: '未接続・保存不可' }[s] || s;
  el.title = S.store.statusMsg || '';
  if ((s === 'error' || s === 'offline') && S.store.statusMsg) toast(S.store.statusMsg, { error: true });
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
    const lo = h(`<a class="item" href="#"><span style="width:24px">⎋</span><span class="grow">ログアウト</span></a>`);
    lo.onclick = async (e) => { e.preventDefault(); await backend.logout(); location.hash = ''; location.reload(); };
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
    if (Date.now() - last > min * 60000) { await backend.logout(); showLogin('一定時間操作がなかったため、自動的にログアウトしました。'); last = Date.now() + 1e12; }
  }, 30000);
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
