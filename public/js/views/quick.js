// クイック登録（選択入力・自由入力・音声・LINE貼り付け）
import { esc, uid, today, addDays, fmtDate, endTime, toMin, sha1, normSearch } from '../util.js';
import { defaultSettings, typeLabel, eventType, CHANGE_TYPES, parseMessages, VISIT_STATUS } from '../logic.js';
import { S, h, $, $$, toast, showError, openDialog, confirmDialog, pickClient, chipGroup, staffOptions, prefs, setPref, noteRecent, voiceButton, canEdit } from '../ui.js';
import { changeVisit, saveVisits, visitTitle } from '../actions.js';
import { saveEvent } from './events.js';

const DRAFT = 'houmon-shift-quick-draft';
const CHANGE_KEYS = CHANGE_TYPES.map((t) => t.key);
let q = null;
let tab = 'select';
const blank = () => ({ clientId: null, type: null, dateMode: 'today', date: today(), end: '', timeMode: 'keep', time: '', duration: null, visitId: null, newDate: '', newDateMode: 'date', staffId: '', note: '', confirmed: true, source: '', memoId: null });

export function render(main, params) {
  if (!canEdit()) { main.appendChild(h('<div class="page"><div class="warnbox">閲覧権限のため登録できません</div></div>')); return; }
  if (!q) { try { q = JSON.parse(localStorage.getItem(DRAFT)) || blank(); } catch { q = blank(); } }
  if (params.client) { q = blank(); q.clientId = params.client; }
  if (params.tab) tab = params.tab;
  const root = h(`<div class="page" style="max-width:820px"></div>`);
  main.appendChild(root);
  const draw = () => {
    root.innerHTML = '';
    const head = h(`<div class="row" style="margin-bottom:10px"><h2>クイック登録</h2><div class="seg right"><button data-t="select" class="${tab === 'select' ? 'on' : ''}">選択入力</button><button data-t="paste" class="${tab === 'paste' ? 'on' : ''}">LINE貼り付け・音声・文章</button></div></div>`);
    head.onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) { tab = b.dataset.t; draw(); } };
    root.appendChild(head);
    root.appendChild(tab === 'select' ? selectForm(draw) : pasteForm(draw));
  };
  draw();
  return { update: () => { if (!document.activeElement || !root.contains(document.activeElement)) draw(); } };
}
const saveDraft = () => localStorage.setItem(DRAFT, JSON.stringify(q));

function orderedTypes(cfg) {
  const usage = prefs().typeUsage || {};
  return (cfg.quickTypes || []).filter((t) => !t.hidden).sort((a, b) => (usage[b.key] || 0) - (usage[a.key] || 0) || a.order - b.order)
    .map((t) => ({ value: t.key, label: typeLabel(cfg, t.key) }));
}

function selectForm(redraw) {
  const cfg = { ...defaultSettings(), ...S.store.settings() };
  const client = S.store.get('clients', q.clientId);
  const isChange = CHANGE_KEYS.includes(q.type);
  const et = q.type && !isChange ? eventType(cfg, q.type) : null;
  const el = h(`<div class="stack">
    <div class="card stack"><div class="row"><b>① 利用者</b>${client ? `<span style="font-size:17px;font-weight:700">${esc(client.name)}</span>` : '<span class="muted">未選択</span>'}<button class="btn sm pick">${client ? '変更' : 'あいうえお順・検索から選ぶ'}</button></div><div class="recent chips"></div></div>
    <div class="card stack"><b>② 内容</b><div class="types"></div></div>
    <div class="card stack step3"></div>
    <div class="card stack"><b>④ 補足（任意）</b><div class="tmpl chips"></div><div class="row nw"><textarea name="note" rows="2" placeholder="補足事項（キーボードのマイクで音声入力も可）">${esc(q.note)}</textarea></div><div class="row voice"></div></div>
    <div class="card stack"><b>⑤ 確認・登録</b><div class="preview"></div>
      <div class="row"><button class="btn" data-a="reset">クリア</button><button class="btn" data-a="last">前回の内容を再利用</button><button class="btn" data-a="memo">メモとして保存のみ</button>
      <span class="right row"><button class="btn primary" data-a="save">登録</button><button class="btn primary" data-a="savecont">登録して続けて入力</button></span></div>
      <div class="small muted">入力途中の内容は自動で下書き保存されます（この端末のみ）。</div></div></div>`);
  // ① 利用者
  const recent = (prefs().recent || []).map((id) => S.store.get('clients', id)).filter(Boolean).slice(0, 8);
  const fav = (prefs().fav || []).map((id) => S.store.get('clients', id)).filter(Boolean).slice(0, 8);
  for (const c of [...fav, ...recent.filter((r) => !fav.includes(r))].slice(0, 12)) {
    const b = h(`<button class="chip sm ${c.id === q.clientId ? 'on' : ''}">${fav.includes(c) ? '★' : ''}${esc(c.name)}</button>`);
    b.onclick = () => { q.clientId = c.id; q.visitId = null; noteRecent(c.id); saveDraft(); redraw(); };
    $('.recent', el).appendChild(b);
  }
  $('.pick', el).onclick = async () => { const c = await pickClient(); if (c) { q.clientId = c.id; q.visitId = null; saveDraft(); redraw(); } };
  // ② 内容
  $('.types', el).appendChild(chipGroup(orderedTypes(cfg), q.type, (v) => { q.type = v; q.visitId = null; saveDraft(); redraw(); }));
  // ③ 日付・時間など
  const s3 = $('.step3', el);
  if (!q.type) s3.innerHTML = '<b>③ 日付・時間</b><div class="muted small">先に内容を選んでください</div>';
  else if (isChange) changeStep(s3, cfg, redraw);
  else eventStep(s3, cfg, et, redraw);
  // ④ 補足
  for (const t of cfg.templates || []) { const b = h(`<button class="chip sm">${esc(t)}</button>`); b.onclick = () => { const ta = $('[name=note]', el); ta.value = (ta.value ? ta.value + ' ' : '') + t; q.note = ta.value; saveDraft(); renderPreview(); }; $('.tmpl', el).appendChild(b); }
  const ta = $('[name=note]', el);
  ta.oninput = () => { q.note = ta.value; saveDraft(); renderPreview(); };
  $('.voice', el).appendChild(voiceButton(ta));
  // ⑤ プレビュー
  function renderPreview() { $('.preview', el).innerHTML = describe(cfg); }
  renderPreview();
  el.addEventListener('change', renderPreview);
  el.onclick = async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
    if (a === 'reset') { q = blank(); saveDraft(); redraw(); }
    if (a === 'last') { const l = prefs().lastQuick; if (l) { q = { ...l, date: q.date, dateMode: q.dateMode }; saveDraft(); redraw(); } else toast('前回の入力はありません'); }
    if (a === 'memo') { if (!q.clientId && !q.note) return toast('利用者または補足を入力してください', { error: true }); await saveMemo('unread'); toast('メモを保存しました（未調整リストに表示）'); q = blank(); saveDraft(); redraw(); }
    if (a === 'save' || a === 'savecont') {
      try {
        const ok = await submit(cfg);
        if (!ok) return;
        const u = prefs().typeUsage || {}; u[q.type] = (u[q.type] || 0) + 1; setPref('typeUsage', u);
        setPref('lastQuick', { ...q, visitId: null, memoId: null, source: '' });
        const keepClient = q.clientId;
        q = blank();
        if (a === 'savecont') q.clientId = keepClient;
        saveDraft();
        if (a === 'save') S.app.navigate('#/shift'); else redraw();
      } catch (err) { showError(err); }
    }
  };
  return el;
}

const DATE_SHORT = [['today', '今日', 0], ['tomorrow', '明日', 1], ['dayafter', '明後日', 2], ['nextweek', '来週', 7], ['pick', '日付指定'], ['undecided', '未定']];
function dateChips(cur, onPick, { allowUndecided = true } = {}) {
  const items = DATE_SHORT.filter((d) => allowUndecided || d[0] !== 'undecided').map(([k, l]) => ({ value: k, label: l }));
  return chipGroup(items, cur, onPick);
}
function resolveDate(mode, value) {
  const m = DATE_SHORT.find((d) => d[0] === mode);
  if (m && m[2] != null) return addDays(today(), m[2]);
  if (mode === 'undecided') return null;
  return value || today();
}

function changeStep(s3, cfg, redraw) {
  s3.innerHTML = '<b>③ 対象の訪問と変更内容</b>';
  if (!q.clientId) { s3.appendChild(h('<div class="muted small">利用者を選んでください</div>')); return; }
  const vs = S.store.all('visits').filter((v) => v.clientId === q.clientId && v.date && v.date >= addDays(today(), -1) && v.date <= addDays(today(), 45) && ['scheduled', 'pending', 'paused'].includes(v.status))
    .sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')));
  const ctx = (id) => S.store.get('staff', id)?.name || '未定';
  s3.appendChild(h('<div class="small muted">変更する訪問（変更前）を選択</div>'));
  const vl = h('<div class="chips"></div>');
  for (const v of vs.slice(0, 20)) {
    const b = h(`<button class="chip sm ${q.visitId === v.id ? 'on' : ''}">${fmtDate(v.date)} ${v.start || '時間未定'} ${esc(ctx(v.staffId))}${v.status !== 'scheduled' ? `[${VISIT_STATUS[v.status]}]` : ''}</button>`);
    b.onclick = () => { q.visitId = v.id; const vv = S.store.get('visits', v.id); q.time = vv.start || ''; q.duration = vv.duration; q.staffId = vv.staffId || ''; saveDraft(); redraw(); };
    vl.appendChild(b);
  }
  if (!vs.length) vl.innerHTML = '<span class="muted small">今後45日以内の訪問予定がありません。（イベント「その他」やメモとして保存できます）</span>';
  s3.appendChild(vl);
  const v = S.store.get('visits', q.visitId);
  if (!v) return;
  if (q.type === 'cancel_once') { s3.appendChild(h(`<div class="infobox small">${esc(visitTitle(v))} を「休止（今回のみ休み）」にします。基本シフトは変わりません。</div>`)); return; }
  if (q.type === 'date_change' || q.type === 'transfer') {
    s3.appendChild(h('<div class="small muted">変更後の日付</div>'));
    s3.appendChild(dateChips(q.newDateMode, (m) => { q.newDateMode = m; if (m === 'pick' && !q.newDate) q.newDate = addDays(v.date, 1); saveDraft(); redraw(); }));
    if (q.newDateMode === 'pick') { const di = h(`<input type="date" value="${q.newDate || ''}">`); di.onchange = () => { q.newDate = di.value; saveDraft(); }; s3.appendChild(di); }
  }
  if (q.type !== 'staff_change') timeBlock(s3, cfg, redraw, v);
  if (q.type === 'staff_change' || q.type === 'transfer' || q.type === 'date_change') {
    const sel = h(`<label class="field"><span>担当スタッフ${q.type === 'staff_change' ? '' : '（変更する場合）'}</span><select>${staffOptions(q.staffId, { blank: '未定' })}</select></label>`);
    $('select', sel).onchange = (e) => { q.staffId = e.target.value; saveDraft(); };
    s3.appendChild(sel);
  }
}
function timeBlock(s3, cfg, redraw, v) {
  s3.appendChild(h('<div class="small muted">時間</div>'));
  const items = [{ value: 'keep', label: v ? `変更なし（${v.start || '未定'}）` : '指定なし' }, { value: 'time', label: '時間指定' }, { value: 'am', label: '午前希望' }, { value: 'pm', label: '午後希望' }, { value: 'undecided', label: '時間未定' }];
  s3.appendChild(chipGroup(items, q.timeMode, (m) => { q.timeMode = m; saveDraft(); redraw(); }));
  if (q.timeMode === 'time') {
    const row = h(`<div class="row"><input type="time" step="300" value="${q.time || ''}"><span class="small muted endt"></span></div>`);
    const upd = () => { $('.endt', row).textContent = q.time ? `〜${endTime(q.time, q.duration || cfg.defaultDuration)}` : ''; };
    $('input', row).onchange = (e) => { q.time = e.target.value; saveDraft(); upd(); };
    upd(); s3.appendChild(row);
  }
  s3.appendChild(h('<div class="small muted">訪問時間</div>'));
  s3.appendChild(chipGroup((cfg.durations || []).map((d) => ({ value: d, label: d + '分' })), Number(q.duration || v?.duration || cfg.defaultDuration), (d) => { q.duration = d; saveDraft(); redraw(); }));
}
function eventStep(s3, cfg, et, redraw) {
  s3.innerHTML = `<b>③ ${et.period ? '期間' : '日付'}</b>`;
  s3.appendChild(dateChips(q.dateMode, (m) => { q.dateMode = m; if (m === 'pick' && !q.date) q.date = today(); saveDraft(); redraw(); }, { allowUndecided: false }));
  if (q.dateMode === 'pick') { const di = h(`<input type="date" value="${q.date || today()}">`); di.onchange = () => { q.date = di.value; saveDraft(); }; s3.appendChild(di); }
  if (et.period) {
    const row = h(`<label class="field"><span>終了日（空欄＝未定）</span><input type="date" value="${q.end || ''}"></label>`);
    $('input', row).onchange = (e) => { q.end = e.target.value; saveDraft(); };
    s3.appendChild(row);
  }
  const ti = h(`<label class="field"><span>時間（任意・受診や会議など）</span><input type="time" value="${q.time || ''}" step="300"></label>`);
  $('input', ti).onchange = (e) => { q.time = e.target.value; saveDraft(); };
  s3.appendChild(ti);
  s3.appendChild(h('<div class="small muted">確度</div>'));
  s3.appendChild(chipGroup([{ value: true, label: '確定' }, { value: false, label: '予定（未確定）' }], !!q.confirmed, (v) => { q.confirmed = v; saveDraft(); redraw(); }));
  if (et.suspend) s3.appendChild(h(`<div class="infobox small">${q.confirmed ? '登録後、期間内の訪問予定を確認して一括休止できます（基本シフトは残ります）。' : '予定の段階では訪問予定を変更しません。'}</div>`));
}

function describe(cfg) {
  const c = S.store.get('clients', q.clientId);
  if (!c || !q.type) return '<span class="muted">利用者と内容を選ぶと、登録内容がここに表示されます</span>';
  const t = typeLabel(cfg, q.type);
  if (CHANGE_KEYS.includes(q.type)) {
    const v = S.store.get('visits', q.visitId);
    if (!v) return `<span class="muted">${esc(c.name)}：${t} — 対象の訪問を選んでください</span>`;
    const after = planChange(v, cfg);
    return `<div><b>${esc(c.name)}</b>：${esc(t)}</div><div class="diff-del small">変更前：${esc(visitTitle(v))} ${esc(S.store.get('staff', v.staffId)?.name || '')}</div>
      <div class="diff-add small">変更後：${after.status === 'paused' ? '休止' : after.status === 'pending' ? '未調整（' + esc(after.note || '') + '）' : `${fmtDate(after.date)} ${after.start || '時間未定'}〜 ${esc(S.store.get('staff', after.staffId)?.name || '未定')}`}</div>`;
  }
  const et = eventType(cfg, q.type);
  const d = resolveDate(q.dateMode, q.date);
  return `<div><b>${esc(c.name)}</b>：${esc(t)}${q.confirmed ? '（確定）' : '（予定）'} ${fmtDate(d)}${q.time ? ' ' + q.time : ''}${et.period ? '〜' + (q.end ? fmtDate(q.end) : '未定') : ''}</div>${q.note ? `<div class="small">${esc(q.note)}</div>` : ''}`;
}
function planChange(v, cfg) {
  const n = { ...v };
  const note = q.note ? q.note : '';
  if (q.type === 'cancel_once') { n.status = 'paused'; n.note = note || '今回のみ休み'; return n; }
  if (q.type === 'staff_change') { n.staffId = q.staffId || null; if (!n.staffId) n.status = 'pending'; return n; }
  if (q.type === 'date_change' || q.type === 'transfer') {
    const nd = resolveDate(q.newDateMode, q.newDate);
    n.date = nd; if (q.staffId) n.staffId = q.staffId;
    if (!nd) { n.status = 'pending'; n.note = (note ? note + ' ' : '') + '振替先未定'; }
  }
  if (q.duration) n.duration = Number(q.duration);
  if (q.timeMode === 'time' && q.time) n.start = q.time;
  if (['am', 'pm', 'undecided'].includes(q.timeMode)) { n.start = null; n.status = 'pending'; n.note = (note ? note + ' ' : '') + { am: '午前希望', pm: '午後希望', undecided: '時間未定' }[q.timeMode]; }
  if (note && n.status !== 'pending') n.note = note;
  return n;
}

async function saveMemo(status, extra = {}) {
  const m = { id: q.memoId || uid('m'), clientId: q.clientId, text: [typeLabel({ ...defaultSettings(), ...S.store.settings() }, q.type || '') , q.note].filter(Boolean).join('：') || q.source || '(内容なし)',
    original: q.source || '', source: q.source ? 'paste' : 'quick', status, priority: 'normal', createdAt: new Date().toISOString(), by: S.user.name, parsed: { ...q }, ...extra };
  if (q.memoId) { const cur = S.store.get('memos', q.memoId); if (cur) Object.assign(m, { createdAt: cur.createdAt, original: cur.original || m.original, hash: cur.hash }); }
  await S.store.commit([{ c: 'memos', id: m.id, data: m }], { label: 'メモ保存' });
  return m;
}

async function submit(cfg) {
  if (!q.clientId) { toast('利用者を選んでください', { error: true }); return false; }
  if (!q.type) { toast('内容を選んでください', { error: true }); return false; }
  noteRecent(q.clientId);
  if (CHANGE_KEYS.includes(q.type)) {
    const v = S.store.get('visits', q.visitId);
    if (!v) { toast('対象の訪問を選んでください', { error: true }); return false; }
    const n = planChange(v, cfg);
    const changes = {};
    for (const k of ['date', 'start', 'staffId', 'duration', 'note', 'status']) if ((n[k] ?? null) !== (v[k] ?? null)) changes[k] = n[k];
    const ok = q.type === 'cancel_once'
      ? await saveVisits([{ ...v, ...changes }], { label: `今回のみ休み（${S.store.get('clients', v.clientId)?.name}）`, skipCheck: true })
      : await changeVisit(v, changes, { label: `${typeLabel(cfg, q.type)}（${S.store.get('clients', v.clientId)?.name}）`, askScope: q.type !== 'date_change' && q.type !== 'transfer' });
    if (!ok) return false;
    await saveMemo('applied', { visitIds: [v.id], before: v, after: { ...v, ...changes } });
    toast('シフトに反映しました');
    return true;
  }
  const et = eventType(cfg, q.type);
  const start = resolveDate(q.dateMode, q.date);
  const e = { id: uid('e'), clientId: q.clientId, type: q.type, start, end: et.period ? q.end || null : null, time: q.time || null, confirmed: !!q.confirmed, note: q.note, status: 'open', source: q.source || null };
  await saveEvent(e);
  await saveMemo(q.confirmed ? 'applied' : 'adjusting', { eventId: e.id });
  return true;
}

// ---------- LINE貼り付け・音声・自由入力 ----------
let pasteState = { text: '', results: null };
function pasteForm(redraw) {
  const el = h(`<div class="stack">
    <div class="card stack">
      <div class="small muted">グループLINEのメッセージ（複数可）をそのまま貼り付けるか、音声・文章で入力してください。登録済みの利用者と照合し、利用者ごとに分割します。曖昧な点は「要確認」として表示し、自動では補完しません。</div>
      <textarea class="src" rows="7" placeholder="例：&#10;10:12 山下 佐藤さん 12/23から入院されました。退院は未定です。&#10;鈴木さん 12/24の14:00を12/26の10:00に変更お願いします">${esc(pasteState.text)}</textarea>
      <div class="row"><button class="btn primary parse">解析する</button><span class="voicebox"></span><button class="btn sm clr">クリア</button>
      <span class="small muted right">文章は外部に送信せず、この端末内で解析します</span></div>
    </div><div class="results stack"></div></div>`);
  const ta = $('.src', el);
  $(".voicebox", el).appendChild(voiceButton(ta));
  ta.oninput = () => { pasteState.text = ta.value; };
  $('.clr', el).onclick = () => { pasteState = { text: '', results: null }; redraw(); };
  $('.parse', el).onclick = async () => {
    pasteState.text = ta.value;
    const res = parseMessages(ta.value, { clients: S.store.all('clients'), staff: S.store.all('staff'), base: today() });
    const memos = S.store.all('memos');
    for (const r of res) {
      r.hash = await sha1(normSearch(r.text));
      r.dup = memos.some((m) => m.hash === r.hash);
    }
    pasteState.results = res;
    renderResults();
  };
  function renderResults() {
    const box = $('.results', el);
    box.innerHTML = '';
    const res = pasteState.results;
    if (!res) return;
    if (!res.length) { box.innerHTML = '<div class="empty">読み取れる内容がありませんでした</div>'; return; }
    const cfg = { ...defaultSettings(), ...S.store.settings() };
    const typeOpts = [...(cfg.quickTypes || [])].map((t) => `<option value="${t.key}">${esc(typeLabel(cfg, t.key))}</option>`).join('');
    box.appendChild(h(`<div class="row"><b>${res.length}件の候補</b><span class="small muted">内容を確認・修正してから登録してください</span><button class="btn sm right allmemo">すべてメモとして保存</button></div>`));
    res.forEach((r, i) => {
      if (r.done) return;
      const c = S.store.get('clients', r.clientId);
      const card = h(`<div class="card stack" data-i="${i}">
        <div class="small muted" style="white-space:pre-wrap;background:#f6f7f9;padding:6px 8px;border-radius:6px">元の文章：${esc(r.text)}</div>
        <div class="row">
          <button class="btn sm pickc">${c ? '利用者：' + esc(c.name) : '利用者を選択'}</button>
          ${!c && r.clientCandidates.length ? r.clientCandidates.map((id) => `<button class="chip sm cand" data-id="${id}">${esc(S.store.get('clients', id)?.name || '')}?</button>`).join('') : ''}
          <select class="typ"><option value="">内容を選択</option>${typeOpts}</select>
        </div>
        <div class="row small">日付：${r.dates.map((d) => `<span class="badge info">${fmtDate(d)}</span>`).join(' ') || '<span class="muted">なし</span>'}　時間：${r.times.map((t) => `<span class="badge info">${t}</span>`).join(' ') || '<span class="muted">なし</span>'}
          ${r.staffId ? `　スタッフ：${esc(S.store.get('staff', r.staffId)?.name || '')}` : ''}${r.openEnded ? '　<span class="badge warn">終了日未定</span>' : ''}${r.planned ? '　<span class="badge warn">予定（未確定）</span>' : ''}</div>
        ${r.review.length ? `<div class="warnbox small">要確認：${r.review.map(esc).join(' / ')}</div>` : ''}
        ${r.dup ? '<div class="errbox small">同じ内容のメモがすでに登録されています（重複の可能性）</div>' : ''}
        <div class="row"><button class="btn sm primary toquick">クイック登録で反映</button><button class="btn sm tomemo">メモとして保存</button><button class="btn sm skip">対応不要</button></div></div>`);
      $('.typ', card).value = r.type || '';
      $('.typ', card).onchange = (e) => { r.type = e.target.value; };
      card.onclick = async (e) => {
        try {
          if (e.target.closest('.pickc')) { const x = await pickClient(); if (x) { r.clientId = x.id; r.review = r.review.filter((m) => !m.includes('利用者')); renderResults(); } }
          if (e.target.closest('.cand')) { r.clientId = e.target.closest('.cand').dataset.id; r.review = r.review.filter((m) => !m.includes('利用者')); renderResults(); }
          if (e.target.closest('.toquick')) {
            const memo = await memoFromParsed(r, 'adjusting');
            q = prefillFromParsed(r, cfg);
            q.memoId = memo.id;
            saveDraft(); r.done = true; tab = 'select'; redraw();
          }
          if (e.target.closest('.tomemo')) { await memoFromParsed(r, 'unread'); r.done = true; toast('メモを保存しました'); renderResults(); }
          if (e.target.closest('.skip')) { await memoFromParsed(r, 'none'); r.done = true; renderResults(); }
        } catch (err) { showError(err); }
      };
      box.appendChild(card);
    });
    $('.allmemo', box).onclick = async () => {
      const left = res.filter((r) => !r.done && !r.dup);
      const ops = [];
      for (const r of left) { const m = memoData(r, 'unread'); ops.push({ c: 'memos', id: m.id, data: m }); r.done = true; }
      if (!ops.length) return toast('保存する候補がありません');
      await S.store.commit(ops, { label: `メモ一括保存（${ops.length}件）` }).catch(showError);
      toast(`${ops.length} 件をメモとして保存しました（重複候補は除外）`);
      renderResults();
    };
  }
  renderResults();
  return el;
}
function memoData(r, status) {
  const cfg = { ...defaultSettings(), ...S.store.settings() };
  return { id: uid('m'), clientId: r.clientId || null, text: r.text, original: r.line || r.text, source: 'paste', sender: r.sender || null, status, priority: 'normal', hash: r.hash,
    createdAt: new Date().toISOString(), by: S.user.name, parsed: { type: r.type, typeLabel: r.type ? typeLabel(cfg, r.type) : '', dates: r.dates, times: r.times, staffId: r.staffId, review: r.review } };
}
async function memoFromParsed(r, status) {
  const m = memoData(r, status);
  await S.store.commit([{ c: 'memos', id: m.id, data: m }], { label: 'メモ保存' });
  return m;
}
export function prefillFromParsed(r, cfg) {
  const n = blank();
  n.clientId = r.clientId; n.type = r.type; n.source = r.text; n.note = '';
  n.confirmed = !r.planned;
  const d0 = r.dates[0];
  if (CHANGE_KEYS.includes(r.type)) {
    // 変更前の日付に一致する訪問を選ぶ（複数候補なら選ばない）
    const vs = S.store.all('visits').filter((v) => v.clientId === r.clientId && v.date === d0 && v.status !== 'cancelled');
    if (vs.length === 1) { n.visitId = vs[0].id; n.duration = vs[0].duration; n.staffId = vs[0].staffId || ''; }
    const nd = r.dates[1];
    if (nd) { n.newDateMode = 'pick'; n.newDate = nd; }
    const t = r.times.length >= 2 ? r.times[1] : r.type === 'time_change' ? r.times[0] : null;
    if (t) { n.timeMode = 'time'; n.time = t; }
  } else if (d0) {
    n.dateMode = 'pick'; n.date = d0;
    if (r.end || r.dates[1]) n.end = r.end || r.dates[1];
    if (r.times[0]) n.time = r.times[0];
  }
  void cfg;
  return n;
}
