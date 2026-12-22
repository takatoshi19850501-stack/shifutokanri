// UI 部品：ダイアログ、トースト、確認、利用者選択、スタッフ選択など
import { esc, normSearch, matchPerson, byKana, kanaRow, KANA_ROWS, hiraToKata, isKanaOnly, cleanName, uid, today, WD } from './util.js';
import { CLIENT_STATUS, jobCategory, CATEGORY_LABEL } from './logic.js';

export const S = { store: null, user: null, route: '', app: null };
export function canEdit() { return S.user && S.user.role !== 'viewer'; }

export function h(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------- トースト ----------
export function toast(msg, { error = false, action, ms = 3500 } = {}) {
  // オフライン中に「保存しました」等と出して保存済みと誤解させないよう、未送信であることを添える
  if (!error && S.store?.outbox?.size && /保存|登録|反映|移動|変更|削除|追加|コピー|休止|再開|確定|戻し|やり直/.test(msg) && !/未送信|端末|親機/.test(msg)) msg += '（この端末に保存・未送信）';
  const el = h(`<div class="toast ${error ? 'err' : ''}" role="status"><span>${esc(msg)}</span></div>`);
  if (action) { const b = h(`<button>${esc(action.label)}</button>`); b.onclick = () => { action.fn(); el.remove(); }; el.appendChild(b); }
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), error ? Math.max(ms, 6000) : ms);
}
export function showError(e) { console.error(e); toast(e?.message || String(e), { error: true }); }

// ---------- ダイアログ ----------
/** open({title, body (Element|string), actions:[{label, primary, danger, onClick(close) → false で閉じない}], wide}) */
export function openDialog({ title, body, actions = [], wide = false, onClose }) {
  const ov = h(`<div class="overlay" role="dialog" aria-modal="true"><div class="dialog ${wide ? 'wide' : ''}">
    <header><h2>${esc(title)}</h2><button class="btn ghost icon" data-x aria-label="閉じる">✕</button></header>
    <div class="body"></div><footer></footer></div></div>`);
  const bodyEl = $('.body', ov);
  if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.appendChild(body);
  const close = (v) => { ov.remove(); document.removeEventListener('keydown', onKey); onClose && onClose(v); };
  const foot = $('footer', ov);
  if (!actions.length) foot.remove();
  for (const a of actions) {
    const b = h(`<button class="btn ${a.primary ? 'primary' : ''} ${a.danger ? 'danger' : ''}">${esc(a.label)}</button>`);
    b.onclick = async () => {
      if (!a.onClick) return close();
      b.disabled = true;
      try { const r = await a.onClick(close, bodyEl); if (r !== false) close(r); } catch (e) { showError(e); } finally { b.disabled = false; }
    };
    foot.appendChild(b);
  }
  $('[data-x]', ov).onclick = () => close();
  ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
  const onKey = (e) => { if (e.key === 'Escape' && document.body.lastElementChild === ov) close(); };
  document.addEventListener('keydown', onKey);
  document.body.appendChild(ov);
  setTimeout(() => { const f = $('input:not([type=checkbox]):not([type=hidden]), select, textarea', bodyEl); if (f && window.innerWidth > 899) f.focus(); }, 30);
  return { el: ov, body: bodyEl, close };
}
export function confirmDialog(title, message, { ok = 'OK', danger = false, cancel = 'キャンセル' } = {}) {
  return new Promise((resolve) => {
    openDialog({
      title, body: typeof message === 'string' ? `<div style="white-space:pre-wrap">${esc(message)}</div>` : message,
      actions: [{ label: cancel, onClick: () => resolve(false) }, { label: ok, primary: !danger, danger, onClick: () => resolve(true) }],
      onClose: () => resolve(false),
    });
  });
}
export function choiceDialog(title, message, choices) {
  return new Promise((resolve) => {
    const body = h(`<div><p style="margin-top:0">${esc(message)}</p><div class="stack"></div></div>`);
    const d = openDialog({ title, body, onClose: () => resolve(null) });
    for (const c of choices) {
      const b = h(`<button class="btn" style="width:100%;justify-content:flex-start;text-align:left;white-space:normal;padding:10px 14px"><div><b>${esc(c.label)}</b>${c.sub ? `<div class="small muted">${esc(c.sub)}</div>` : ''}</div></button>`);
      b.onclick = () => { resolve(c.value); d.el.remove(); };
      $('.stack', body).appendChild(b);
    }
  });
}

// ---------- 利用者選択（あいうえお順・検索・最近・お気に入り・本日・担当別・状況別） ----------
const PREF = 'houmon-shift-prefs';
export function prefs() { try { return JSON.parse(localStorage.getItem(PREF)) || {}; } catch { return {}; } }
export function setPref(k, v) { const p = prefs(); p[k] = v; localStorage.setItem(PREF, JSON.stringify(p)); }
export function noteRecent(clientId) { const r = (prefs().recent || []).filter((x) => x !== clientId); r.unshift(clientId); setPref('recent', r.slice(0, 20)); }
export function toggleFav(clientId) { const f = new Set(prefs().fav || []); f.has(clientId) ? f.delete(clientId) : f.add(clientId); setPref('fav', [...f]); return f.has(clientId); }

export function pickClient({ title = '利用者を選択', includeEnded = false, multi = false } = {}) {
  return new Promise((resolve) => {
    const store = S.store;
    let tab = 'kana', row = null, q = '', staffFilter = '', statusFilter = '';
    const selected = new Set();
    const body = h(`<div>
      <div class="row nw"><input type="search" class="grow" placeholder="氏名・ふりがな・カタカナで検索（部分一致）" aria-label="検索" autocomplete="off"></div>
      <div class="seg" style="margin:8px 0;overflow-x:auto;max-width:100%">
        <button data-t="kana">あいうえお</button><button data-t="recent">最近</button><button data-t="fav">お気に入り</button>
        <button data-t="today">本日の訪問</button><button data-t="staff">担当別</button><button data-t="status">状況別</button>
      </div>
      <div class="sub-ctl"></div>
      <div class="list" style="max-height:52vh;overflow:auto;margin-top:8px"></div>
      <details style="margin-top:10px"><summary class="btn sm">＋ 新しい利用者をここで追加</summary>
        <div class="row" style="margin-top:8px"><input type="text" class="grow nn" placeholder="氏名（必須）"><input type="text" class="grow nk" placeholder="フリガナ（任意）">
        <button class="btn primary sm addc">追加して選択</button></div></details>
    </div>`);
    const listEl = $('.list', body), ctl = $('.sub-ctl', body);
    const actions = multi ? [{ label: 'キャンセル', onClick: () => resolve(null) }, { label: '選択した利用者で決定', primary: true, onClick: () => resolve([...selected].map((id) => store.get('clients', id))) }] : [];
    const d = openDialog({ title, body, actions, onClose: () => resolve(null) });
    const done = (c) => { noteRecent(c.id); resolve(c); d.el.remove(); };
    const pool = () => store.all('clients').filter((c) => includeEnded || c.status !== 'ended');
    function render() {
      $$('.seg button', body).forEach((b) => b.classList.toggle('on', b.dataset.t === tab && !q));
      let items = pool();
      ctl.innerHTML = '';
      if (q) items = items.filter((c) => matchPerson(c, q)).sort(byKana);
      else if (tab === 'kana') {
        const counts = {}; items.forEach((c) => { const r = c.kana ? kanaRow(c.kana) : '未'; counts[r] = (counts[r] || 0) + 1; });
        const idx = h(`<div class="kanaidx"></div>`);
        for (const k of [...KANA_ROWS, '他', '未']) {
          const b = h(`<button ${counts[k] ? '' : 'disabled'} class="${row === k ? 'on' : ''}" title="${k === '未' ? 'フリガナ未登録' : k + '行'}">${k}</button>`);
          b.onclick = () => { row = row === k ? null : k; render(); };
          idx.appendChild(b);
        }
        ctl.appendChild(idx);
        if (row) items = items.filter((c) => (c.kana ? kanaRow(c.kana) : '未') === row);
        items.sort(byKana);
      } else if (tab === 'recent') { const r = prefs().recent || []; items = r.map((id) => store.get('clients', id)).filter(Boolean); }
      else if (tab === 'fav') { const f = new Set(prefs().fav || []); items = items.filter((c) => f.has(c.id)).sort(byKana); }
      else if (tab === 'today') {
        const t = today(); const ids = new Set(store.all('visits').filter((v) => v.date === t && v.status !== 'cancelled').map((v) => v.clientId));
        items = items.filter((c) => ids.has(c.id)).sort(byKana);
      } else if (tab === 'staff') {
        const sel = h(`<select aria-label="担当スタッフ"><option value="">担当スタッフを選択</option>${staffOptions(staffFilter)}</select>`);
        sel.onchange = () => { staffFilter = sel.value; render(); };
        ctl.appendChild(sel);
        const ruleClients = new Set(store.all('rules').filter((r) => r.staffId === staffFilter).map((r) => r.clientId));
        items = staffFilter ? items.filter((c) => (c.staffIds || []).includes(staffFilter) || ruleClients.has(c.id)).sort(byKana) : [];
      } else if (tab === 'status') {
        const sel = h(`<div class="chips">${Object.entries(CLIENT_STATUS).map(([k, v]) => `<button class="chip sm ${statusFilter === k ? 'on' : ''}" data-s="${k}">${v}</button>`).join('')}</div>`);
        sel.onclick = (e) => { const b = e.target.closest('[data-s]'); if (b) { statusFilter = b.dataset.s; render(); } };
        ctl.appendChild(sel);
        items = store.all('clients').filter((c) => c.status === (statusFilter || 'active')).sort(byKana);
      }
      const fav = new Set(prefs().fav || []);
      listEl.innerHTML = items.length ? '' : `<div class="empty">${tab === 'kana' && !row && !q ? '上の「あ・か・さ…」を押すか、検索してください' : '該当する利用者がいません'}</div>`;
      if (tab === 'kana' && !row && !q) {
        // 行未選択時は全員をあいうえお順で表示（見出し付き）
        listEl.innerHTML = '';
        let last = null;
        for (const c of items) { const r = c.kana ? kanaRow(c.kana) : '未'; if (r !== last) { listEl.appendChild(h(`<div class="section-h">${r === '未' ? 'フリガナ未登録' : r + '行'}</div>`)); last = r; } listEl.appendChild(itemEl(c, fav)); }
        if (!items.length) listEl.innerHTML = '<div class="empty">利用者が登録されていません</div>';
      } else for (const c of items.slice(0, 300)) listEl.appendChild(itemEl(c, fav));
    }
    function itemEl(c, fav) {
      const el = h(`<div class="item" tabindex="0">${multi ? `<input type="checkbox" ${selected.has(c.id) ? 'checked' : ''} aria-label="選択">` : ''}
        <div class="grow"><div class="title">${esc(c.name)} ${c.status && c.status !== 'active' ? `<span class="badge warn">${CLIENT_STATUS[c.status]}</span>` : ''}</div>
        <div class="sub">${esc(c.kana || 'フリガナ未登録')}${c.area ? ' ・ ' + esc(c.area) : ''}</div></div>
        <button class="btn ghost icon fav" aria-label="お気に入り" title="お気に入り">${fav.has(c.id) ? '★' : '☆'}</button></div>`);
      el.onclick = (e) => {
        if (e.target.closest('.fav')) { e.stopPropagation(); toggleFav(c.id); render(); return; }
        if (multi) { selected.has(c.id) ? selected.delete(c.id) : selected.add(c.id); render(); return; }
        done(c);
      };
      el.onkeydown = (e) => { if (e.key === 'Enter') el.click(); };
      return el;
    }
    $('input[type=search]', body).oninput = (e) => { q = e.target.value; render(); };
    $('.seg', body).onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) { tab = b.dataset.t; q = ''; $('input[type=search]', body).value = ''; render(); } };
    $('.addc', body).onclick = async () => {
      try {
        const c = await quickAddClient($('.nn', body).value, $('.nk', body).value);
        if (c) { if (multi) { selected.add(c.id); render(); } else done(c); }
      } catch (e) { showError(e); }
    };
    if ((prefs().recent || []).length && store.all('clients').length > 30) tab = 'recent';
    render();
  });
}
/** 画面を離れずに利用者を追加（同名がいれば確認） */
export async function quickAddClient(name, kana) {
  name = cleanName(name);
  if (!name) { toast('氏名を入力してください', { error: true }); return null; }
  const dup = S.store.all('clients').filter((c) => normSearch(c.name) === normSearch(name));
  if (dup.length && !(await confirmDialog('同名の利用者がいます', `「${name}」はすでに登録されています。同姓同名の別の方として追加しますか？`, { ok: '別人として追加' }))) return null;
  const c = { id: uid('c'), name, kana: kana ? hiraToKata(kana.trim()) : (isKanaOnly(name) ? hiraToKata(name) : ''), kanaChecked: !!kana, status: 'new', createdAt: new Date().toISOString() };
  await S.store.commit([{ c: 'clients', id: c.id, data: c }], { label: `利用者追加 ${name}` });
  toast(`${name} さんを追加しました`);
  return c;
}

export function sortedStaff(filter = 'all') {
  let list = S.store.all('staff').filter((s) => !s.retired);
  if (filter === 'nurse' || filter === 'rehab') list = list.filter((s) => jobCategory(s.job) === filter);
  return list.sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || String(a.kana || a.name).localeCompare(String(b.kana || b.name), 'ja'));
}
export function staffOptions(selected, { blank } = {}) {
  return (blank ? `<option value="">${esc(blank)}</option>` : '') + sortedStaff().map((s) => `<option value="${s.id}" ${s.id === selected ? 'selected' : ''}>${esc(s.name)}（${esc(s.job || '')}）</option>`).join('');
}
export function staffLabel(s) { return s ? `${s.name}${s.job ? `（${s.job}）` : ''}` : '未定'; }
export function catLabel(s) { return CATEGORY_LABEL[jobCategory(s?.job)] || ''; }

// 汎用チップ選択
export function chipGroup(items, value, onChange, { multi = false, cls = '' } = {}) {
  const el = h(`<div class="chips ${cls}"></div>`);
  let cur = multi ? new Set(value || []) : value;
  const render = () => {
    el.innerHTML = '';
    for (const it of items) {
      const on = multi ? cur.has(it.value) : cur === it.value;
      const b = h(`<button type="button" class="chip ${on ? 'on' : ''}" aria-pressed="${on}">${esc(it.label)}</button>`);
      b.onclick = () => {
        if (multi) { cur.has(it.value) ? cur.delete(it.value) : cur.add(it.value); onChange([...cur]); }
        else { cur = it.value; onChange(cur); }
        render();
      };
      el.appendChild(b);
    }
  };
  render();
  el.set = (v) => { cur = multi ? new Set(v || []) : v; render(); };
  return el;
}
export const weekdayItems = () => [1, 2, 3, 4, 5, 6, 0].map((d) => ({ value: d, label: WD[d] }));

/** ドラッグ（またはボタン）での並べ替え */
export function makeSortable(listEl, onDone) {
  let dragEl = null;
  listEl.addEventListener('pointerdown', (e) => {
    const hdl = e.target.closest('.drag-handle'); if (!hdl) return;
    dragEl = hdl.closest('[data-id]'); dragEl.classList.add('dragging');
    hdl.setPointerCapture(e.pointerId); e.preventDefault();
    const move = (ev) => {
      const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-id]');
      if (over && over !== dragEl && over.parentNode === listEl) {
        const r = over.getBoundingClientRect();
        listEl.insertBefore(dragEl, ev.clientY < r.top + r.height / 2 ? over : over.nextSibling);
      }
    };
    const up = () => { hdl.removeEventListener('pointermove', move); hdl.removeEventListener('pointerup', up); dragEl.classList.remove('dragging'); dragEl = null; onDone($$('[data-id]', listEl).map((x) => x.dataset.id)); };
    hdl.addEventListener('pointermove', move); hdl.addEventListener('pointerup', up);
  });
}

// 音声入力（ブラウザの音声認識。多くのブラウザで音声が外部サーバーに送られるため、設定で許可された場合のみ）
export function voiceButton(target) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const b = h(`<button type="button" class="btn sm" title="音声入力">🎤 音声</button>`);
  b.onclick = async () => {
    const st = S.store.settings();
    if (!SR) { toast('このブラウザは音声認識に対応していません。キーボードのマイクボタン（音声入力）をご利用ください。', { error: true }); return; }
    if (!st.voiceAllowed) {
      toast('音声認識は設定で事業所の許可が必要です。代わりにスマートフォンのキーボードのマイクで入力できます。', { error: true, ms: 7000 });
      return;
    }
    const r = new SR(); r.lang = 'ja-JP'; r.interimResults = false;
    b.textContent = '● 録音中…'; b.disabled = true;
    r.onresult = (e) => { const t = [...e.results].map((x) => x[0].transcript).join(''); target.value = (target.value ? target.value + '\n' : '') + t; target.dispatchEvent(new Event('input')); };
    r.onend = () => { b.textContent = '🎤 音声'; b.disabled = false; };
    r.onerror = (e) => toast('音声認識エラー: ' + e.error, { error: true });
    r.start();
  };
  return b;
}
