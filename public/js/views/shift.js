// メイン：シフト作成・調整画面（横：スタッフ、縦：時間）
import { esc, today, addDays, fmtDate, fmtDateLong, toMin, toHHMM, endTime, holidayName, dow, startOfWeek, dateRange, monthStart, monthEnd, addMonths, WD, uid, fmtDateTime } from '../util.js';
import { checkVisit, makeCtx, findSlots, staffWorks, defaultSettings, VISIT_STATUS, DAY_STATUS, CATEGORY_LABEL, jobCategory, describeRule, CLIENT_STATUS, eventType } from '../logic.js';
import { S, h, $, $$, toast, showError, openDialog, confirmDialog, pickClient, sortedStaff, staffOptions, chipGroup, canEdit, prefs, setPref } from '../ui.js';
import { saveVisits, changeVisit, visitTitle } from '../actions.js';

const st = Object.assign({ date: today(), mode: window.innerWidth < 700 ? 'list' : 'day', filter: 'all', custom: [], staffId: null, clientId: null,
  selectMode: false, showCancelled: false, side: true }, prefs().shiftView || {}, { date: today(), selected: new Set() });
const savePrefs = () => setPref('shiftView', { mode: st.mode, filter: st.filter, custom: st.custom, staffId: st.staffId, side: st.side, showCancelled: st.showCancelled });

let root, ctx, cfg;
const scrollPos = {};

export function render(main, params) {
  if (params.date) st.date = params.date;
  if (params.mode) st.mode = params.mode;
  if (params.staff) { st.staffId = params.staff; }
  if (params.client) { st.clientId = params.client; st.mode = 'client'; }
  root = h(`<div class="page full"></div>`);
  main.appendChild(root);
  draw();
  const onKey = (e) => {
    if (document.querySelector('.overlay') || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
    if (e.key === 'ArrowLeft') { step(-1); } else if (e.key === 'ArrowRight') { step(1); } else if (e.key === 't') { st.date = today(); draw(); }
    else if (e.key === 'Escape') { st.selected.clear(); st.selectMode = false; draw(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selected.size) { e.preventDefault(); bulkDelete(); }
  };
  window.addEventListener('keydown', onKey);
  const timer = setInterval(() => { const n = $('.tt-now', root); if (n) positionNow(n); }, 60000);
  return { update: draw, destroy: () => { window.removeEventListener('keydown', onKey); clearInterval(timer); } };
}

function step(n) {
  if (st.mode === 'month') st.date = addMonths(st.date, n);
  else if (st.mode === 'week' || st.mode === 'staffweek') st.date = addDays(st.date, 7 * n);
  else st.date = addDays(st.date, n);
  draw();
}

function staffForView() {
  let list = sortedStaff(st.filter === 'custom' ? 'all' : st.filter);
  if (st.filter === 'custom' && st.custom.length) list = list.filter((s) => st.custom.includes(s.id));
  return list;
}

function draw() {
  const sc = $('.tt-scroll', root) || $('.scrollbox', root);
  if (sc) scrollPos[st.mode] = { x: sc.scrollLeft, y: sc.scrollTop };
  cfg = { ...defaultSettings(), ...S.store.settings() };
  ctx = makeCtx(S.store);
  root.innerHTML = '';
  root.appendChild(toolbar());
  if (st.mode === 'day' || st.mode === 'list') root.appendChild(dayBar());
  const body = h(`<div class="shiftwrap"></div>`);
  root.appendChild(body);
  if (st.mode === 'day') {
    const staff = staffForView();
    const cols = staff.map((s) => ({ staffId: s.id, date: st.date, label: s.name, sub: s.job || '', color: s.color, off: !staffWorks(s, st.date) }));
    body.appendChild(grid(cols));
    if (st.side && window.innerWidth >= 900) body.appendChild(sidePanel());
  } else if (st.mode === 'staffweek') {
    const s = S.store.get('staff', st.staffId) || staffForView()[0];
    if (!s) { body.appendChild(h('<div class="empty">スタッフを登録してください</div>')); }
    else {
      st.staffId = s.id;
      const ws = startOfWeek(st.date, cfg.weekStart);
      const cols = dateRange(ws, addDays(ws, 6)).map((d) => ({ staffId: s.id, date: d, label: fmtDate(d), sub: holidayName(d) || '', hol: !!holidayName(d) || dow(d) === 0, color: s.color, off: !staffWorks(s, d) }));
      body.appendChild(grid(cols));
    }
  } else if (st.mode === 'week') body.appendChild(weekTable());
  else if (st.mode === 'month') body.appendChild(monthTable());
  else if (st.mode === 'list') body.appendChild(listView());
  else if (st.mode === 'client') body.appendChild(clientView());
  if (st.selected.size || st.selectMode) root.appendChild(selBar());
  const sc2 = $('.tt-scroll', root) || $('.scrollbox', root);
  const pos = scrollPos[st.mode];
  if (sc2) {
    if (pos) { sc2.scrollLeft = pos.x; sc2.scrollTop = pos.y; }
    else if (st.mode === 'day' || st.mode === 'staffweek') {
      // 初回は現在時刻付近（当日）または 8:30 付近へ
      const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
      const target = st.date === today() ? Math.max(nowMin - 60, toMin(cfg.dayStart)) : toMin(cfg.dayStart);
      sc2.scrollTop = (target - toMin(cfg.dayStart)) * cfg.pxPerMin;
    }
  }
}

// ---------- ツールバー ----------
function toolbar() {
  const label = st.mode === 'month' ? `${st.date.slice(0, 4)}年${Number(st.date.slice(5, 7))}月`
    : (st.mode === 'week' || st.mode === 'staffweek') ? `${fmtDate(startOfWeek(st.date, cfg.weekStart))}〜${fmtDate(addDays(startOfWeek(st.date, cfg.weekStart), 6))}`
      : fmtDateLong(st.date);
  const hol = st.mode === 'day' || st.mode === 'list' ? holidayName(st.date) : null;
  const tb = h(`<div class="toolbar">
    <div class="row nw"><button class="btn icon" data-a="prev" aria-label="前へ">◀</button><button class="btn sm" data-a="today">今日</button><button class="btn icon" data-a="next" aria-label="次へ">▶</button></div>
    <label class="row nw" style="gap:4px"><b class="${hol || dow(st.date) === 0 ? 'hol' : ''}" style="${hol || (dow(st.date) === 0 && st.mode === 'day') ? 'color:var(--danger)' : ''}">${esc(label)}</b>${hol ? `<span class="badge err">${esc(hol)}</span>` : ''}
      <input type="date" value="${st.date}" data-a="date" style="width:42px;padding:4px;min-height:34px" aria-label="日付を選択" title="日付を選択"></label>
    <div class="seg" role="tablist" aria-label="表示形式">
      ${[['day', '日別'], ['list', 'リスト'], ['week', '週間'], ['staffweek', '個人週'], ['month', '個人月'], ['client', '利用者']].map(([k, l]) => `<button data-m="${k}" class="${st.mode === k ? 'on' : ''}">${l}</button>`).join('')}
    </div>
    ${['day', 'week', 'list'].includes(st.mode) ? `<div class="seg" aria-label="スタッフ絞り込み">${[['all', '全員'], ['nurse', '看護'], ['rehab', 'リハ'], ['custom', '選択']].map(([k, l]) => `<button data-f="${k}" class="${st.filter === k ? 'on' : ''}">${l}</button>`).join('')}</div>` : ''}
    ${['staffweek', 'month'].includes(st.mode) ? `<select data-a="staff" aria-label="スタッフ">${staffOptions(st.staffId)}</select>` : ''}
    <div class="right row nw">
      ${st.mode === 'day' && canEdit() ? `<button class="btn sm ${st.selectMode ? 'primary' : ''}" data-a="select" title="複数選択">☑ 選択</button>` : ''}
      <button class="btn sm" data-a="more" aria-label="その他の操作">…</button>
    </div></div>`);
  tb.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.m) { st.mode = b.dataset.m; if (st.mode === 'client' && !st.clientId) { const c = await pickClient(); if (c) st.clientId = c.id; } savePrefs(); draw(); return; }
    if (b.dataset.f) {
      if (b.dataset.f === 'custom') return chooseCustom();
      st.filter = b.dataset.f; savePrefs(); draw(); return;
    }
    const a = b.dataset.a;
    if (a === 'prev') step(-1); else if (a === 'next') step(1); else if (a === 'today') { st.date = today(); draw(); }
    else if (a === 'select') { st.selectMode = !st.selectMode; if (!st.selectMode) st.selected.clear(); draw(); }
    else if (a === 'more') moreMenu();
  });
  $('[data-a=date]', tb).onchange = (e) => { if (e.target.value) { st.date = e.target.value; draw(); } };
  const ss = $('[data-a=staff]', tb); if (ss) ss.onchange = () => { st.staffId = ss.value; savePrefs(); draw(); };
  return tb;
}
function chooseCustom() {
  const body = h(`<div class="list">${sortedStaff().map((s) => `<label class="item"><input type="checkbox" value="${s.id}" ${st.custom.includes(s.id) ? 'checked' : ''}><span class="grow">${esc(s.name)} <span class="muted small">${esc(s.job || '')}</span></span></label>`).join('')}</div>`);
  openDialog({ title: '表示するスタッフを選択', body, actions: [{ label: 'キャンセル' }, { label: '表示', primary: true, onClick: () => { st.custom = $$('input:checked', body).map((i) => i.value); st.filter = 'custom'; savePrefs(); draw(); } }] });
}
function moreMenu() {
  const items = [
    ['side', `未調整パネルを${st.side ? '隠す' : '表示'}`, () => { st.side = !st.side; savePrefs(); draw(); }],
    ['cancel', `中止した予定を${st.showCancelled ? '隠す' : '表示'}`, () => { st.showCancelled = !st.showCancelled; savePrefs(); draw(); }],
    ...(canEdit() ? [
      ['gen', '基本シフトから予定を生成', () => S.app.navigate('#/base?generate=1')],
      ['copyday', '前日のシフトをこの日にコピー', () => copyFrom(addDays(st.date, -1), [st.date])],
      ['copyweek', '前週の同じ曜日からコピー', () => copyFrom(addDays(st.date, -7), [st.date])],
      ['copyweekall', '前週1週間分を今週にコピー', () => copyWeek()],
    ] : []),
    ['zoom', '表示倍率・列幅・時間帯', zoomDialog],
    ['print', 'この日を印刷・出力', () => S.app.navigate(`#/print?date=${st.date}`)],
  ];
  const body = h(`<div class="list">${items.map(([k, l]) => `<div class="item" data-k="${k}">${esc(l)}</div>`).join('')}</div>`);
  const d = openDialog({ title: '操作', body });
  body.onclick = (e) => { const it = e.target.closest('[data-k]'); if (!it) return; d.close(); items.find((x) => x[0] === it.dataset.k)[2](); };
}
function zoomDialog() {
  const body = h(`<div class="grid2">
    <label class="field"><span>縦の倍率（1分あたりpx）</span><input type="number" step="0.1" min="0.5" max="4" name="pxPerMin" value="${cfg.pxPerMin}"></label>
    <label class="field"><span>スタッフ列の幅（px）</span><input type="number" step="4" min="60" max="300" name="colWidth" value="${cfg.colWidth}"></label>
    <label class="field"><span>表示開始</span><input type="time" name="dayStart" value="${cfg.dayStart}"></label>
    <label class="field"><span>表示終了</span><input type="time" name="dayEnd" value="${cfg.dayEnd}"></label>
    <label class="field"><span>時間軸の間隔</span><select name="slot">${[5, 10, 15, 30].map((n) => `<option ${cfg.slot == n ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>`);
  openDialog({ title: '表示設定', body, actions: [{ label: 'キャンセル' }, { label: '保存', primary: true, onClick: async () => {
    const f = Object.fromEntries($$('input,select', body).map((i) => [i.name, i.type === 'number' || i.name === 'slot' ? Number(i.value) : i.value]));
    if (toMin(f.dayEnd) <= toMin(f.dayStart)) { toast('終了は開始より後にしてください', { error: true }); return false; }
    await S.store.commit([{ c: 'settings', id: 'main', data: { ...S.store.settings(), ...f } }], { label: '表示設定' });
  } }] });
}

// ---------- 日の状態（作成中・確定など） ----------
function dayBar() {
  const day = S.store.get('days', st.date) || { state: 'draft' };
  const vs = (ctx.visitsByDate.get(st.date) || []).filter((v) => v.status === 'scheduled');
  let errors = 0, warns = 0;
  for (const v of vs) for (const i of checkVisit(v, ctx)) { if (i.level === 'error') errors++; else if (i.level === 'warn') warns++; }
  const info = S.store.info('days', st.date);
  const lastUpd = vs.map((v) => S.store.info('visits', v.id)?.updated_at).filter(Boolean).sort().pop();
  const staffCount = new Set(vs.map((v) => v.staffId)).size;
  const bar = h(`<div class="daybar">
    <span class="badge ${day.state === 'confirmed' ? 'ok' : day.state === 'changed' ? 'warn' : 'info'}">${day.state === 'confirmed' ? '✔ ' : day.state === 'changed' ? '⚠ ' : ''}${DAY_STATUS[day.state]}</span>
    <span>訪問 ${vs.length}件 / ${staffCount}名</span>
    ${errors ? `<span class="badge err">⚠ 重大 ${errors}</span>` : ''}${warns ? `<span class="badge warn">注意 ${warns}</span>` : ''}
    <span class="muted small hide-sm">最終更新 ${lastUpd ? fmtDateTime(lastUpd) : '—'}</span>
    <span class="right row nw">
      ${day.state === 'changed' ? '<button class="btn sm" data-a="diff">変更箇所</button>' : ''}
      ${canEdit() ? (day.state === 'confirmed' ? '<button class="btn sm" data-a="unconfirm">確定を解除</button>' : `<select data-a="state" aria-label="状態"><option value="draft" ${day.state === 'draft' ? 'selected' : ''}>作成中</option><option value="adjusting" ${day.state === 'adjusting' ? 'selected' : ''}>調整中</option></select><button class="btn sm primary" data-a="confirm">${day.state === 'changed' ? '再確定' : '確定する'}</button>`) : ''}
    </span></div>`);
  bar.onclick = async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    try {
      if (a === 'confirm') {
        if (errors && !(await confirmDialog('確定の確認', `重大な問題が ${errors} 件あります（重複・勤務時間外など）。\nこのまま確定しますか？`, { ok: '確認のうえ確定', danger: true }))) return;
        await S.store.commit([{ c: 'days', id: st.date, data: { ...day, id: st.date, state: 'confirmed', confirmedAt: new Date().toISOString(), confirmedSeq: S.store.seq + 1, by: S.user.name } }], { label: `${fmtDate(st.date)} シフト確定` });
      } else if (a === 'unconfirm') {
        await S.store.commit([{ c: 'days', id: st.date, data: { ...day, id: st.date, state: 'adjusting' } }], { label: '確定解除' });
      } else if (a === 'diff') showDiff(day);
    } catch (err) { showError(err); }
  };
  const sel = $('[data-a=state]', bar);
  if (sel) sel.onchange = () => S.store.commit([{ c: 'days', id: st.date, data: { ...day, id: st.date, state: sel.value } }], { label: '状態変更' }).catch(showError);
  void info;
  return bar;
}
async function showDiff(day) {
  try {
    const r = await S.store.backend.history({ collection: 'visits', since: (day.confirmedSeq || 1) - 1, limit: 2000 });
    const rows = r.history.filter((x) => x.before?.date === st.date || x.after?.date === st.date).reverse();
    const fmt = (v) => v ? `${esc(ctx.clientName(v.clientId))} ${v.date === st.date ? '' : fmtDate(v.date)} ${v.start || ''}〜 ${esc(ctx.staffName(v.staffId))} ${v.status !== 'scheduled' ? `[${VISIT_STATUS[v.status]}]` : ''}` : '—';
    openDialog({ title: `確定後の変更（${fmtDate(st.date)}）`, wide: true, body: rows.length ? `<div class="tblwrap"><table class="tbl"><tr><th>日時</th><th>変更者</th><th>変更前</th><th>変更後</th></tr>
      ${rows.map((x) => `<tr><td class="nowrap">${fmtDateTime(x.at)}</td><td>${esc(x.user)}</td><td class="diff-del">${fmt(x.before)}</td><td class="diff-add">${fmt(x.after)}</td></tr>`).join('')}</table></div>` : '<div class="empty">変更はありません</div>' });
  } catch (e) { showError(e); }
}

// ---------- タイムテーブル ----------
function laneLayout(vs) {
  // 同じ列で時間が重なる予定を横に並べる
  const sorted = vs.slice().sort((a, b) => toMin(a.start) - toMin(b.start));
  const lanes = []; const res = new Map(); let group = []; let groupEnd = -1;
  const flush = () => { const n = Math.max(1, ...group.map((g) => res.get(g.id).lane + 1)); group.forEach((g) => { res.get(g.id).lanes = n; }); group = []; };
  for (const v of sorted) {
    const s = toMin(v.start), e = s + Number(v.duration);
    if (s >= groupEnd && group.length) { flush(); lanes.length = 0; }
    let lane = lanes.findIndex((end) => end <= s);
    if (lane < 0) { lane = lanes.length; lanes.push(e); } else lanes[lane] = e;
    res.set(v.id, { lane }); group.push(v); groupEnd = Math.max(groupEnd, e);
  }
  if (group.length) flush();
  return res;
}
function visitHtml(v, top, height, lay) {
  const c = ctx.clientMap.get(v.clientId);
  const issues = checkVisit(v, ctx);
  const err = issues.some((i) => i.level === 'error'), warn = issues.some((i) => i.level === 'warn');
  const s = ctx.staffMap.get(v.staffId);
  const w = 100 / (lay?.lanes || 1), l = (lay?.lane || 0) * w;
  const cls = ['vb', v.status, err ? 'conflict' : warn ? 'warn' : '', st.selected.has(v.id) ? 'sel' : '', v.origin === 'moved' ? 'moved' : v.origin === 'manual' ? 'manual' : ''].join(' ');
  const tip = `${c?.name || ''} ${v.start}〜${endTime(v.start, v.duration)}${issues.length ? '\n' + issues.map((i) => '・' + i.msg).join('\n') : ''}`;
  return `<div class="${cls}" data-id="${v.id}" style="top:${top}px;height:${Math.max(height, 16)}px;left:calc(${l}% + 2px);width:calc(${w}% - 4px);right:auto;--c:${s?.color || '#1d6fb8'}" title="${esc(tip)}" tabindex="0">
    <div class="n">${err ? '⚠' : ''}${v.status === 'paused' ? '【休】' : ''}${esc(c?.name || '（不明）')}</div>
    <div class="t">${v.start}〜${endTime(v.start, v.duration)}</div>
    ${c?.area ? `<div class="a">${esc(c.area)}</div>` : ''}${v.kind ? `<div class="a">${esc(v.kind)}</div>` : ''}
    ${v.note ? `<div class="x">${esc(v.note)}</div>` : ''}${v.origin === 'moved' && v.movedFrom ? `<div class="a">変更:${esc(fmtDate(v.movedFrom.date, false))} ${esc(v.movedFrom.start || '')}</div>` : ''}
    ${canEdit() ? '<div class="rs" data-rs></div>' : ''}</div>`;
}
function positionNow(el) {
  const m = new Date().getHours() * 60 + new Date().getMinutes();
  el.style.top = (m - toMin(cfg.dayStart)) * cfg.pxPerMin + 'px';
}

function grid(cols) {
  const ds = toMin(cfg.dayStart), de = toMin(cfg.dayEnd), ppm = cfg.pxPerMin, slot = cfg.slot;
  const H = (de - ds) * ppm, W = cfg.colWidth;
  const wrap = h(`<div class="tt-scroll" tabindex="0" aria-label="シフト表"></div>`);
  if (!cols.length) { wrap.innerHTML = '<div class="empty">表示するスタッフがいません。スタッフ登録または絞り込みを確認してください。</div>'; return wrap; }
  let lines = '';
  for (let m = ds; m <= de; m += slot) {
    const cls = m % 60 === 0 ? 'hour' : m % 30 === 0 ? 'half' : '';
    lines += `<div class="tt-line ${cls}" style="top:${(m - ds) * ppm}px"></div>`;
  }
  let times = '';
  for (let m = Math.ceil(ds / 30) * 30; m <= de; m += 30) times += `<div style="top:${(m - ds) * ppm}px">${m % 60 === 0 ? '<b>' + toHHMM(m) + '</b>' : toHHMM(m)}</div>`;
  let html = `<div class="tt" style="grid-template-columns:52px repeat(${cols.length}, ${W}px);grid-template-rows:42px ${H}px;width:${52 + cols.length * W}px">`;
  html += `<div class="tt-corner"></div>`;
  for (const c of cols) {
    const cnt = (ctx.visitsByDate.get(c.date) || []).filter((v) => v.staffId === c.staffId && v.status === 'scheduled');
    const mins = cnt.reduce((a, v) => a + Number(v.duration || 0), 0);
    html += `<div class="tt-head ${c.off ? 'off' : ''}" style="${c.hol ? 'color:var(--danger)' : ''}"><span class="sw" style="background:${c.color || '#999'}"></span>${esc(c.label)}<span class="cat">${esc(c.sub)}${c.off ? ' 休' : ''} ${cnt.length}件/${Math.round(mins / 6) / 10}h</span></div>`;
  }
  html += `<div class="tt-time" style="height:${H}px;position:sticky">${times}</div>`;
  for (const c of cols) {
    const s = ctx.staffMap.get(c.staffId);
    let off = '';
    const blk = (a, b, label) => { a = Math.max(a, ds); b = Math.min(b, de); if (b > a) off += `<div class="offblk" style="top:${(a - ds) * ppm}px;height:${(b - a) * ppm}px"><span>${label}</span></div>`; };
    if (c.off) blk(ds, de, '休日');
    else if (s) {
      if (s.start) blk(ds, toMin(s.start), '勤務外');
      if (s.end) blk(toMin(s.end), de, '勤務外');
      if (s.breakStart && s.breakEnd) blk(toMin(s.breakStart), toMin(s.breakEnd), '休憩');
    }
    const vs = (ctx.visitsByDate.get(c.date) || []).filter((v) => v.staffId === c.staffId && v.start && (v.status !== 'cancelled' || st.showCancelled) && v.status !== 'pending');
    const lay = laneLayout(vs);
    const vhtml = vs.map((v) => visitHtml(v, (toMin(v.start) - ds) * ppm, Number(v.duration) * ppm, lay.get(v.id))).join('');
    const now = c.date === today() ? '<div class="tt-now"></div>' : '';
    html += `<div class="tt-col" data-staff="${c.staffId}" data-date="${c.date}" style="height:${H}px">${off}${lines}${now}${vhtml}</div>`;
  }
  html += '</div>';
  wrap.innerHTML = html;
  const n = $('.tt-now', wrap); if (n) positionNow(n);
  attachDrag(wrap);
  return wrap;
}

// ---------- ドラッグ＆ドロップ・タップ操作 ----------
let drag = null;
function attachDrag(wrap) {
  // ドラッグ中はスクロールさせない（iOS/Android）
  wrap.addEventListener('touchmove', (e) => { if (drag?.active) e.preventDefault(); }, { passive: false });
  wrap.addEventListener('pointerdown', (e) => onDown(e, wrap));
  wrap.addEventListener('keydown', (e) => { const vb = e.target.closest('.vb'); if (vb && e.key === 'Enter') openVisit(S.store.get('visits', vb.dataset.id)); });
}
function onDown(e, wrap, pendingId) {
  if (e.button && e.button !== 0) return;
  const vb = e.target.closest('.vb');
  const col = e.target.closest('.tt-col');
  const id = pendingId || vb?.dataset.id;
  const startX = e.clientX, startY = e.clientY;
  const touch = e.pointerType !== 'mouse';
  const d = { id, vb, wrap, startX, startY, resize: !!e.target.closest('[data-rs]'), active: false, moved: false, pointerId: e.pointerId, pending: !!pendingId, src: e.target.closest('.pend') };
  drag = d;
  if (id && canEdit()) {
    const v = S.store.get('visits', id);
    const r = (d.vb || d.src).getBoundingClientRect();
    d.grabOff = pendingId ? 0 : (startY - r.top) / cfg.pxPerMin;
    d.v = v;
    if (touch) d.timer = setTimeout(() => { if (!d.moved) { begin(d, e); navigator.vibrate?.(30); } }, d.resize ? 150 : 380);
  }
  const move = (ev) => {
    const dx = ev.clientX - startX, dy = ev.clientY - startY;
    if (!d.active) {
      if (Math.abs(dx) + Math.abs(dy) > (touch ? 10 : 5)) {
        d.moved = true;
        if (!touch && id && canEdit()) begin(d, ev); else { clearTimeout(d.timer); }
      }
      if (!d.active) return;
    }
    ev.preventDefault();
    track(d, ev);
  };
  const up = (ev) => {
    window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel);
    clearTimeout(d.timer);
    if (d.active) { finish(d, ev); return; }
    drag = null;
    if (d.moved) return;
    // タップ
    if (pendingId) return openVisit(S.store.get('visits', pendingId));
    if (vb) {
      if (st.selectMode || ev.shiftKey || ev.ctrlKey || ev.metaKey) { st.selected.has(id) ? st.selected.delete(id) : st.selected.add(id); st.selectMode = st.selectMode || st.selected.size > 0; draw(); }
      else openVisit(S.store.get('visits', id));
    } else if (col && canEdit()) {
      const rect = col.getBoundingClientRect();
      const m = snap(toMin(cfg.dayStart) + (ev.clientY - rect.top) / cfg.pxPerMin, cfg.slot);
      addVisitAt(col.dataset.staff, col.dataset.date, toHHMM(m));
    }
  };
  const cancel = () => { clearTimeout(d.timer); cleanup(d); drag = null; window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  window.addEventListener('pointermove', move, { passive: false });
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
}
const snap = (m, s) => Math.round(m / s) * s;
function begin(d, e) {
  d.active = true;
  const srcEl = d.vb || d.src;
  if (!d.resize) {
    d.ghost = srcEl.cloneNode(true);
    d.ghost.classList.add('dragghost');
    const r = srcEl.getBoundingClientRect();
    d.ghost.style.width = (d.pending ? cfg.colWidth - 4 : r.width) + 'px';
    d.ghost.style.height = (d.pending ? Number(d.v.duration) * cfg.pxPerMin : r.height) + 'px';
    d.ghost.style.left = r.left + 'px'; d.ghost.style.top = r.top + 'px';
    d.dx = d.startX - r.left; d.dy = d.pending ? 8 : d.startY - r.top; // 押した位置を基準にする
    document.body.appendChild(d.ghost);
    srcEl.style.opacity = '.35';
  }
  d.tip = h('<div class="droptip"></div>'); document.body.appendChild(d.tip);
  track(d, e);
}
function target(d, e) {
  if (d.resize) {
    const col = d.vb.closest('.tt-col'); const rect = col.getBoundingClientRect();
    const end = snap(toMin(cfg.dayStart) + (e.clientY - rect.top) / cfg.pxPerMin, cfg.slot);
    return { duration: Math.max(cfg.slot, end - toMin(d.v.start)) };
  }
  const el = document.elementFromPoint(e.clientX, e.clientY);
  const col = el?.closest('.tt-col');
  if (!col) return null;
  const rect = col.getBoundingClientRect();
  const top = e.clientY - d.dy;
  const m = snap(toMin(cfg.dayStart) + (top - rect.top) / cfg.pxPerMin, cfg.slot);
  return { staffId: col.dataset.staff, date: col.dataset.date, start: toHHMM(Math.max(0, m)), col };
}
function track(d, e) {
  // 端に近づいたら自動スクロール
  const sr = d.wrap.getBoundingClientRect();
  if (e.clientY > sr.bottom - 40) d.wrap.scrollTop += 12; else if (e.clientY < sr.top + 60) d.wrap.scrollTop -= 12;
  if (e.clientX > sr.right - 40) d.wrap.scrollLeft += 12; else if (e.clientX < sr.left + 70) d.wrap.scrollLeft -= 12;
  const t = target(d, e);
  $$('.tt-col.dropok', d.wrap).forEach((c) => c.classList.remove('dropok'));
  if (d.ghost) { d.ghost.style.left = e.clientX - d.dx + 'px'; d.ghost.style.top = e.clientY - d.dy + 'px'; }
  if (d.resize && t) { d.vb.style.height = t.duration * cfg.pxPerMin + 'px'; d.tip.textContent = `${d.v.start}〜${endTime(d.v.start, t.duration)}（${t.duration}分）`; }
  else if (t) { t.col.classList.add('dropok'); d.tip.textContent = `${ctx.staffName(t.staffId)} ${t.date !== d.v.date ? fmtDate(t.date) + ' ' : ''}${t.start}〜${endTime(t.start, d.v.duration)}`; }
  else d.tip.textContent = 'ここには置けません';
  d.tip.style.left = e.clientX + 14 + 'px'; d.tip.style.top = e.clientY + 14 + 'px';
}
function cleanup(d) { d.ghost?.remove(); d.tip?.remove(); if (d.vb) d.vb.style.opacity = ''; if (d.src) d.src.style.opacity = ''; $$('.tt-col.dropok').forEach((c) => c.classList.remove('dropok')); }
async function finish(d, e) {
  const t = target(d, e);
  cleanup(d);
  drag = null;
  if (!t) { draw(); return; }
  try {
    if (d.resize) { if (t.duration !== Number(d.v.duration)) await changeVisit(d.v, { duration: t.duration }, { label: '訪問時間の変更' }); draw(); return; }
    const changes = { staffId: t.staffId, start: t.start, date: t.date };
    if (d.pending) { await saveVisits([{ ...d.v, ...changes, status: 'scheduled' }], { label: '未調整の予定を配置' }); draw(); return; }
    if (changes.staffId === d.v.staffId && changes.start === d.v.start && changes.date === d.v.date) { draw(); return; }
    // 複数選択中ならまとめて移動
    if (st.selected.has(d.v.id) && st.selected.size > 1) {
      const delta = toMin(t.start) - toMin(d.v.start);
      const vs = [...st.selected].map((id) => S.store.get('visits', id)).filter(Boolean).map((x) => ({ ...x, start: toHHMM(toMin(x.start) + delta), staffId: t.staffId !== d.v.staffId ? t.staffId : x.staffId, date: t.date,
        origin: x.origin === 'manual' ? 'manual' : 'moved', movedFrom: x.movedFrom || { date: x.date, start: x.start, staffId: x.staffId } }));
      await saveVisits(vs, { label: `一括移動（${vs.length}件）` });
    } else await changeVisit(d.v, changes, { label: '訪問の移動' });
  } catch (err) { showError(err); }
  draw();
}

// ---------- 予定の追加・編集 ----------
async function addVisitAt(staffId, date, start) {
  const c = await pickClient({ title: `${ctx.staffName(staffId)} ${fmtDate(date)} ${start}〜 に訪問を追加` });
  if (!c) return;
  const v = { id: uid('v'), clientId: c.id, staffId, date, start, duration: cfg.defaultDuration || 40, status: 'scheduled', origin: 'manual', kind: '', note: '' };
  openVisit(v, true);
}
export function openVisit(v0, isNew = false) {
  if (!v0) return;
  const v = { ...v0 };
  const c = S.store.get('clients', v.clientId);
  const rule = v.ruleId ? S.store.get('rules', v.ruleId) : null;
  const ro = !canEdit();
  const body = h(`<div class="stack">
    <div class="row"><b style="font-size:17px">${esc(c?.name || '（不明）')}</b>${c?.status && c.status !== 'active' ? `<span class="badge warn">${CLIENT_STATUS[c.status]}</span>` : ''}
      ${rule ? `<span class="badge info" title="基本シフト">定期：${esc(describeRule(rule))}</span>` : '<span class="badge">単発</span>'}
      ${v.movedFrom ? `<span class="badge warn">変更前 ${fmtDate(v.movedFrom.date)} ${esc(v.movedFrom.start || '')} ${esc(ctx.staffName(v.movedFrom.staffId))}</span>` : ''}</div>
    ${c?.note ? `<div class="warnbox small">特記事項：${esc(c.note)}</div>` : ''}
    <div class="grid2">
      <label class="field"><span>訪問日</span><input type="date" name="date" value="${v.date || ''}"></label>
      <label class="field"><span>開始時間</span><input type="time" name="start" step="300" value="${v.start || ''}"></label>
      <label class="field"><span>担当スタッフ</span><select name="staffId">${staffOptions(v.staffId, { blank: '未定' })}</select></label>
      <label class="field"><span>訪問区分</span><input type="text" name="kind" value="${esc(v.kind || '')}" placeholder="例：看護、リハ、緊急" list="kinds"></label>
    </div>
    <datalist id="kinds"><option>看護</option><option>リハ</option><option>緊急</option><option>同行</option><option>初回</option></datalist>
    <div><div class="small muted">訪問時間（終了 <b class="endt">${v.start ? endTime(v.start, v.duration) : '—'}</b>）</div><div class="dur"></div></div>
    <div><div class="small muted">状態</div><div class="stat-chips"></div></div>
    <label class="field"><span>変更・注意事項</span><input type="text" name="note" value="${esc(v.note || '')}" placeholder="例：家族不在のため時間変更"></label>
    <div class="issues"></div>
    <div class="slots"></div>
  </div>`);
  const durs = [...new Set([...(cfg.durations || [20, 30, 40, 60, 90]), Number(v.duration)])].sort((a, b) => a - b);
  const durEl = chipGroup(durs.map((d) => ({ value: d, label: d + '分' })), Number(v.duration), (x) => { v.duration = x; refresh(); });
  $('.dur', body).appendChild(durEl);
  const custom = h(`<input type="number" min="5" max="480" step="5" value="${v.duration}" style="width:90px;margin-top:6px" aria-label="訪問時間（分）">`);
  custom.oninput = () => { v.duration = Number(custom.value) || v.duration; durEl.set(v.duration); refresh(); };
  $('.dur', body).appendChild(custom);
  $('.stat-chips', body).appendChild(chipGroup(Object.entries(VISIT_STATUS).map(([k, l]) => ({ value: k, label: l })), v.status, (x) => { v.status = x; refresh(); }));
  const read = () => { for (const i of $$('input[name],select[name]', body)) v[i.name] = i.value || (i.name === 'staffId' ? null : i.name === 'date' || i.name === 'start' ? null : ''); };
  function refresh() {
    read();
    $('.endt', body).textContent = v.start ? endTime(v.start, v.duration) : '—';
    const iss = v.status === 'scheduled' ? checkVisit({ ...v }, ctx) : [];
    $('.issues', body).innerHTML = iss.length ? `<div class="${iss.some((i) => i.level === 'error') ? 'errbox' : 'warnbox'} small">${iss.map((i) => `<div>${i.level === 'error' ? '⚠ ' : i.level === 'warn' ? '△ ' : 'ℹ '}${esc(i.msg)}</div>`).join('')}</div>` : '';
  }
  body.addEventListener('change', refresh);
  refresh();
  const slotBtn = h(`<button class="btn sm">🔍 空き時間の候補を探す</button>`);
  slotBtn.onclick = () => showSlots(v, body);
  $('.slots', body).appendChild(slotBtn);
  if (ro) $$('input,select,button.chip', body).forEach((i) => { i.disabled = true; });
  const actions = ro ? [{ label: '閉じる' }] : [
    ...(isNew ? [] : [{ label: '削除', danger: true, onClick: async () => {
      if (!(await confirmDialog('訪問予定の削除', `${visitTitle(v0)} を削除しますか？${v0.ruleId ? '\n（基本シフトは残ります。休みの場合は「休止」を選ぶと記録が残ります）' : ''}`, { ok: '削除する', danger: true }))) return false;
      await saveVisits([], { deletes: [v0.id], label: '訪問削除', skipCheck: true });
      toast('削除しました', { action: { label: '元に戻す', fn: () => S.store.undo().catch(showError) } });
    } },
    { label: 'コピー', onClick: async () => {
      const d = await new Promise((res) => { const b = h(`<div><label class="field"><span>コピー先の日付</span><input type="date" value="${addDays(v.date || today(), 7)}"></label></div>`); openDialog({ title: '予定をコピー', body: b, actions: [{ label: 'キャンセル', onClick: () => res(null) }, { label: 'コピー', primary: true, onClick: () => res($('input', b).value) }], onClose: () => res(null) }); });
      if (!d) return false;
      read();
      await saveVisits([{ ...v, id: uid('v'), date: d, ruleId: null, origDate: null, origin: 'manual', movedFrom: null }], { label: '予定のコピー' });
      toast(`${fmtDate(d)} にコピーしました`);
    } }]),
    { label: 'キャンセル' },
    { label: isNew ? '追加' : '保存', primary: true, onClick: async () => {
      read();
      if (!v.date && v.status !== 'pending') v.status = 'pending';
      if (isNew) { if (!(await saveVisits([v], { label: '訪問追加' }))) return false; toast('追加しました'); return; }
      const changes = {};
      for (const k of ['date', 'start', 'staffId', 'duration', 'kind', 'note', 'status']) if ((v[k] ?? null) !== (v0[k] ?? null)) changes[k] = v[k];
      if (!Object.keys(changes).length) return;
      if (changes.status === 'pending' && !v.note) changes.note = '未調整';
      const ok = await changeVisit(v0, changes, { label: '訪問変更' });
      if (!ok) return false;
    } },
  ];
  openDialog({ title: isNew ? '訪問予定の追加' : '訪問予定', body, actions });
}
function showSlots(v, body) {
  const box = $('.slots', body);
  const date = $('[name=date]', body).value || v.date;
  if (!date) { toast('日付を入力してください', { error: true }); return; }
  const c = S.store.get('clients', v.clientId);
  let list = sortedStaff().filter((s) => !c?.jobType || c.jobType === 'any' || jobCategory(s.job) === c.jobType);
  const res = findSlots({ date, duration: Number(v.duration), staffList: list, ctx, preferred: toMin(v.start || '10:00'), excludeVisitId: v.id, clientId: v.clientId, step: cfg.slot });
  const seen = new Set(); const top = [];
  for (const r of res) { const k = r.staffId + r.start; if (seen.has(k)) continue; seen.add(k); top.push(r); if (top.length >= 12) break; }
  box.innerHTML = `<div class="small muted">${fmtDate(date)} の空き候補（${Number(v.duration)}分・担当職種・勤務時間・休憩・重複を考慮。移動時間は考慮していません）</div>`;
  const l = h('<div class="chips" style="margin-top:6px"></div>');
  for (const r of top) {
    const b = h(`<button class="chip sm">${esc(ctx.staffName(r.staffId))} ${r.start}〜${r.unknown ? ' (勤務時間未設定・要確認)' : ''}</button>`);
    b.onclick = () => { $('[name=staffId]', body).value = r.staffId; $('[name=start]', body).value = r.start; $('[name=date]', body).value = date; body.dispatchEvent(new Event('change')); };
    l.appendChild(b);
  }
  if (!top.length) l.innerHTML = '<span class="muted small">条件に合う空き時間が見つかりません</span>';
  box.appendChild(l);
}

// ---------- 未調整パネル ----------
function pendingVisits() {
  return S.store.all('visits').filter((v) => v.status === 'pending' && (!v.date || v.date === st.date));
}
function sidePanel() {
  const ps = pendingVisits();
  const el = h(`<aside class="side"><h3>未調整 <span class="badge ${ps.length ? 'err' : ''}">${ps.length}</span></h3>
    <div class="small muted" style="padding:0 12px">シフト表へドラッグして配置できます</div></aside>`);
  for (const v of ps) {
    const c = ctx.clientMap.get(v.clientId);
    const p = h(`<div class="pend" data-pid="${v.id}"><b>${esc(c?.name || '')}</b> ${v.duration}分<div class="small muted">${v.date ? fmtDate(v.date) : '日付未定'} ${v.start || '時間未定'} ${esc(ctx.staffName(v.staffId))}</div>${v.note ? `<div class="small">${esc(v.note)}</div>` : ''}</div>`);
    p.addEventListener('pointerdown', (e) => { const wrap = $('.tt-scroll', root); if (wrap) onDown(e, wrap, v.id); });
    el.appendChild(p);
  }
  const others = S.store.all('visits').filter((v) => v.status === 'pending' && v.date && v.date !== st.date).length;
  if (others) el.appendChild(h(`<a class="small" style="display:block;padding:8px 12px" href="#/todo">他の日の未調整 ${others}件 →</a>`));
  const memos = S.store.all('memos').filter((m) => m.status === 'unread');
  if (memos.length) el.appendChild(h(`<a class="small" style="display:block;padding:0 12px 10px" href="#/todo">未確認のメモ ${memos.length}件 →</a>`));
  if (canEdit()) { const add = h(`<button class="btn sm" style="margin:8px 10px">＋ 未調整の予定を追加</button>`); add.onclick = addPending; el.appendChild(add); }
  return el;
}
async function addPending() {
  const c = await pickClient(); if (!c) return;
  openVisit({ id: uid('v'), clientId: c.id, staffId: null, date: st.date, start: null, duration: cfg.defaultDuration || 40, status: 'pending', origin: 'manual', note: '' }, true);
}

// ---------- 複数選択 ----------
function selBar() {
  const n = st.selected.size;
  const bar = h(`<div class="selbar"><b>${n}件選択中</b>
    <button class="btn sm" data-a="move" ${n ? '' : 'disabled'}>一括移動・変更</button>
    <button class="btn sm" data-a="pause" ${n ? '' : 'disabled'}>一括休止</button>
    <button class="btn sm" data-a="restore" ${n ? '' : 'disabled'}>予定に戻す</button>
    <button class="btn sm" data-a="copy" ${n ? '' : 'disabled'}>別日にコピー</button>
    <button class="btn sm" data-a="del" ${n ? '' : 'disabled'}>削除</button>
    <span class="right"><button class="btn sm" data-a="clear">選択解除</button></span></div>`);
  bar.onclick = async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
    const vs = [...st.selected].map((id) => S.store.get('visits', id)).filter(Boolean);
    try {
      if (a === 'clear') { st.selected.clear(); st.selectMode = false; draw(); }
      else if (a === 'pause' || a === 'restore') {
        const ok = await saveVisits(vs.map((v) => ({ ...v, status: a === 'pause' ? 'paused' : 'scheduled' })), { label: a === 'pause' ? `一括休止（${vs.length}件）` : `一括で予定に戻す（${vs.length}件）`, skipCheck: a === 'pause' });
        if (ok) { st.selected.clear(); draw(); }
      } else if (a === 'del') bulkDelete();
      else if (a === 'move') bulkMove(vs);
      else if (a === 'copy') {
        const b = h(`<div><label class="field"><span>コピー先の日付</span><input type="date" value="${addDays(st.date, 7)}"></label></div>`);
        openDialog({ title: `${vs.length}件をコピー`, body: b, actions: [{ label: 'キャンセル' }, { label: 'コピー', primary: true, onClick: async () => {
          const d = $('input', b).value; if (!d) return false;
          await saveVisits(vs.map((v) => ({ ...v, id: uid('v'), date: d, ruleId: null, origDate: null, origin: 'manual', movedFrom: null })), { label: `一括コピー（${vs.length}件）` });
        } }] });
      }
    } catch (err) { showError(err); }
  };
  return bar;
}
async function bulkDelete() {
  const vs = [...st.selected].map((id) => S.store.get('visits', id)).filter(Boolean);
  if (!vs.length) return;
  if (!(await confirmDialog('一括削除', `選択した ${vs.length} 件の訪問予定を削除しますか？\n${vs.slice(0, 10).map(visitTitle).join('\n')}${vs.length > 10 ? '\n…' : ''}`, { ok: '削除する', danger: true }))) return;
  await saveVisits([], { deletes: vs.map((v) => v.id), label: `一括削除（${vs.length}件）`, skipCheck: true }).catch(showError);
  st.selected.clear(); draw();
}
function bulkMove(vs) {
  const body = h(`<div class="stack"><div class="small muted">対象：${vs.length}件（${vs.slice(0, 5).map((v) => esc(visitTitle(v))).join('、')}${vs.length > 5 ? '…' : ''}）</div>
    <div class="grid2">
      <label class="field"><span>時間をずらす（分）</span><input type="number" name="delta" step="5" value="0"></label>
      <label class="field"><span>担当スタッフを変更</span><select name="staff">${staffOptions('', { blank: '変更しない' })}</select></label>
      <label class="field"><span>日付を変更（振替）</span><input type="date" name="date"></label>
      <label class="field"><span>訪問時間を変更（分）</span><input type="number" name="dur" min="0" step="5" placeholder="変更しない"></label>
      <label class="field"><span>注意事項を追記</span><input type="text" name="note"></label>
    </div></div>`);
  openDialog({ title: '一括移動・変更', body, actions: [{ label: 'キャンセル' }, { label: '内容を確認して保存', primary: true, onClick: async () => {
    const f = Object.fromEntries($$('[name]', body).map((i) => [i.name, i.value]));
    const out = vs.map((v) => ({ ...v,
      start: v.start ? toHHMM(toMin(v.start) + Number(f.delta || 0)) : v.start, staffId: f.staff || v.staffId, date: f.date || v.date, duration: f.dur ? Number(f.dur) : v.duration,
      note: f.note ? ((v.note ? v.note + ' ' : '') + f.note) : v.note, origin: v.origin === 'manual' ? 'manual' : 'moved', movedFrom: v.movedFrom || { date: v.date, start: v.start, staffId: v.staffId } }));
    if (!(await saveVisits(out, { label: `一括変更（${out.length}件）` }))) return false;
    st.selected.clear();
  } }] });
}

async function copyFrom(src, dests) {
  const srcVs = (ctx.visitsByDate.get(src) || []).filter((v) => ['scheduled', 'pending'].includes(v.status));
  const out = [];
  for (const d of dests) {
    const exist = new Set((ctx.visitsByDate.get(d) || []).map((v) => v.clientId));
    for (const v of srcVs) if (!exist.has(v.clientId)) out.push({ ...v, id: uid('v'), date: d, ruleId: null, origDate: null, origin: 'manual', movedFrom: null, note: v.note });
  }
  if (!out.length) { toast('コピーできる予定はありません（同じ利用者の予定がすでにあります）'); return; }
  if (!(await confirmDialog('シフトのコピー', `${fmtDate(src)} の予定から ${out.length} 件を ${dests.map((d) => fmtDate(d)).join('・')} にコピーします。\n（すでに予定がある利用者は除外します）`, { ok: 'コピーする' }))) return;
  await saveVisits(out, { label: `シフトコピー（${out.length}件）` }).catch(showError);
}
async function copyWeek() {
  const ws = startOfWeek(st.date, cfg.weekStart);
  const out = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(ws, i), s = addDays(d, -7);
    const exist = new Set((ctx.visitsByDate.get(d) || []).map((v) => v.clientId));
    for (const v of (ctx.visitsByDate.get(s) || []).filter((x) => ['scheduled', 'pending'].includes(x.status))) if (!exist.has(v.clientId)) out.push({ ...v, id: uid('v'), date: d, ruleId: null, origDate: null, origin: 'manual', movedFrom: null });
  }
  if (!out.length) { toast('コピーできる予定はありません'); return; }
  if (!(await confirmDialog('前週のコピー', `前週の予定から ${out.length} 件を今週（${fmtDate(ws)}〜）にコピーします。\n既に予定がある利用者の日は除外します。`, { ok: 'コピーする' }))) return;
  await saveVisits(out, { label: `前週コピー（${out.length}件）` }).catch(showError);
}

// ---------- 週間表示（全スタッフ × 7日） ----------
function weekTable() {
  const ws = startOfWeek(st.date, cfg.weekStart);
  const days = dateRange(ws, addDays(ws, 6));
  const staff = staffForView();
  const wrap = h(`<div class="scrollbox" style="overflow:auto;flex:1"></div>`);
  let html = `<table class="wk"><tr><th class="sticky">スタッフ</th>${days.map((d) => `<th class="${holidayName(d) || dow(d) === 0 ? 'hol' : ''}"><a href="#/shift?date=${d}&mode=day">${fmtDate(d)}</a>${holidayName(d) ? '<br><span class="small">' + esc(holidayName(d)) + '</span>' : ''}</th>`).join('')}</tr>`;
  for (const s of staff) {
    html += `<tr><td class="sticky">${esc(s.name)}<div class="small muted">${esc(s.job || '')}</div></td>`;
    for (const d of days) {
      const vs = (ctx.visitsByDate.get(d) || []).filter((v) => v.staffId === s.id && v.status !== 'cancelled' && v.status !== 'pending').sort((a, b) => (a.start || '').localeCompare(b.start || ''));
      html += `<td class="${staffWorks(s, d) ? '' : 'offday'}" data-staff="${s.id}" data-date="${d}">${vs.map((v) => { const err = checkVisit(v, ctx).some((i) => i.level === 'error'); return `<span class="mini ${v.status}" data-id="${v.id}" style="--c:${s.color || '#1d6fb8'}">${err ? '⚠' : ''}${v.start || ''} ${esc(ctx.clientName(v.clientId))}</span>`; }).join('')}
        <div class="small muted">${vs.length ? vs.length + '件' : staffWorks(s, d) ? '' : '休'}</div></td>`;
    }
    html += '</tr>';
  }
  wrap.innerHTML = html + '</table>';
  wrap.onclick = (e) => {
    const m = e.target.closest('.mini'); if (m) return openVisit(S.store.get('visits', m.dataset.id));
    const td = e.target.closest('td[data-staff]');
    if (td && canEdit()) { st.date = td.dataset.date; st.mode = 'day'; draw(); }
  };
  return wrap;
}

// ---------- スタッフ個人の月間表示 ----------
function monthTable() {
  const s = S.store.get('staff', st.staffId) || staffForView()[0];
  if (!s) return h('<div class="empty">スタッフを登録してください</div>');
  st.staffId = s.id;
  const ms = monthStart(st.date), me = monthEnd(st.date);
  const start = startOfWeek(ms, cfg.weekStart);
  const wrap = h(`<div class="scrollbox" style="overflow:auto;flex:1;padding:8px"></div>`);
  let total = 0, mins = 0;
  let html = `<table class="cal"><tr>${[0, 1, 2, 3, 4, 5, 6].map((i) => `<th>${WD[(i + cfg.weekStart) % 7]}</th>`).join('')}</tr>`;
  for (let d = start; d <= me; ) {
    html += '<tr>';
    for (let i = 0; i < 7; i++, d = addDays(d, 1)) {
      const vs = (ctx.visitsByDate.get(d) || []).filter((v) => v.staffId === s.id && v.status === 'scheduled').sort((a, b) => a.start.localeCompare(b.start));
      if (d >= ms && d <= me) { total += vs.length; mins += vs.reduce((a, v) => a + Number(v.duration), 0); }
      html += `<td class="${d < ms || d > me ? 'other' : ''} ${d === today() ? 'today' : ''}" data-date="${d}" style="height:auto;min-height:80px">
        <span class="dn ${holidayName(d) || dow(d) === 0 ? 'hol' : ''}">${Number(d.slice(8))}</span>${staffWorks(s, d) ? '' : '<span class="small muted">休</span>'}
        ${vs.map((v) => `<div class="small" style="padding:0 3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${v.start} ${esc(ctx.clientName(v.clientId))}</div>`).join('')}</td>`;
    }
    html += '</tr>';
  }
  wrap.innerHTML = `<div class="row" style="margin-bottom:6px"><b>${esc(s.name)}</b><span class="muted">${Number(ms.slice(5, 7))}月：訪問 ${total}件・合計 ${Math.round(mins / 6) / 10}時間</span></div>` + html + '</table>';
  wrap.onclick = (e) => { const td = e.target.closest('td[data-date]'); if (td) { st.date = td.dataset.date; st.mode = 'staffweek'; draw(); } };
  return wrap;
}

// ---------- リスト表示（スマートフォン向け） ----------
function listView() {
  const staff = staffForView();
  const wrap = h(`<div class="scrollbox" style="overflow:auto;flex:1;padding:10px"></div>`);
  const all = (ctx.visitsByDate.get(st.date) || []).filter((v) => v.status !== 'cancelled' || st.showCancelled);
  const pend = pendingVisits();
  if (pend.length) {
    const sec = h(`<div class="card" style="border-color:#e0b25a;margin-bottom:10px"><h3>未調整 ${pend.length}件</h3><div class="list" style="margin-top:6px"></div></div>`);
    for (const v of pend) { const it = h(`<div class="item"><span class="badge warn">未調整</span><div class="grow"><div class="title">${esc(ctx.clientName(v.clientId))}</div><div class="sub">${v.start || '時間未定'} ${v.duration}分 ${esc(v.note || '')}</div></div><span>›</span></div>`); it.onclick = () => openVisit(v); $('.list', sec).appendChild(it); }
    wrap.appendChild(sec);
  }
  for (const s of staff) {
    const vs = all.filter((v) => v.staffId === s.id && v.status !== 'pending').sort((a, b) => (a.start || '').localeCompare(b.start || ''));
    const works = staffWorks(s, st.date);
    if (!vs.length && !works) continue;
    const sec = h(`<div class="card" style="margin-bottom:10px;padding:0;overflow:hidden">
      <div class="row" style="padding:8px 12px;background:#f3f5f8;border-left:5px solid ${s.color || '#999'}"><b>${esc(s.name)}</b><span class="small muted">${esc(s.job || '')} ${works ? `${s.start || ''}〜${s.end || ''}` : '休日'}</span><span class="right small">${vs.length}件</span>
      ${canEdit() ? `<button class="btn sm add">＋</button>` : ''}</div><div class="list" style="border:0;border-radius:0"></div></div>`);
    for (const v of vs) {
      const iss = checkVisit(v, ctx);
      const err = iss.some((i) => i.level === 'error');
      const c = ctx.clientMap.get(v.clientId);
      const it = h(`<div class="item"><div style="width:86px" class="nowrap"><b>${v.start || '--:--'}</b><div class="sub">〜${v.start ? endTime(v.start, v.duration) : ''}</div></div>
        <div class="grow"><div class="title">${err ? '⚠ ' : ''}${v.status === 'paused' ? '【休止】' : ''}${esc(c?.name || '')}</div><div class="sub">${esc(c?.area || '')} ${esc(v.kind || '')} ${v.note ? '・' + esc(v.note) : ''}${err ? `<span style="color:var(--danger)"> ${esc(iss.find((i) => i.level === 'error').msg)}</span>` : ''}</div></div><span>›</span></div>`);
      it.onclick = () => openVisit(v);
      $('.list', sec).appendChild(it);
    }
    const add = $('.add', sec);
    if (add) add.onclick = () => addVisitAt(s.id, st.date, nextFree(s, vs));
    wrap.appendChild(sec);
  }
  if (!staff.length) wrap.appendChild(h('<div class="empty">スタッフが登録されていません</div>'));
  return wrap;
}
function nextFree(s, vs) {
  let t = toMin(s.start || '09:00');
  for (const v of vs) if (v.status === 'scheduled' && toMin(v.start) <= t && toMin(v.start) + Number(v.duration) > t) t = toMin(v.start) + Number(v.duration);
  return toHHMM(snap(t, cfg.slot));
}

// ---------- 利用者個人の訪問予定 ----------
function clientView() {
  const c = S.store.get('clients', st.clientId);
  const wrap = h(`<div class="scrollbox" style="overflow:auto;flex:1;padding:12px"></div>`);
  const btn = h(`<button class="btn">${c ? '利用者を変更' : '利用者を選択'}</button>`);
  btn.onclick = async () => { const x = await pickClient({ includeEnded: true }); if (x) { st.clientId = x.id; draw(); } };
  wrap.appendChild(h(`<div class="row" style="margin-bottom:10px"><h2>${c ? esc(c.name) + ' さんの訪問予定' : '利用者別の訪問予定'}</h2></div>`));
  $('.row', wrap).appendChild(btn);
  if (!c) return wrap;
  const t = today();
  const rules = S.store.all('rules').filter((r) => r.clientId === c.id);
  const evs = S.store.all('events').filter((e) => e.clientId === c.id && (!e.end || e.end >= addDays(t, -30))).sort((a, b) => a.start.localeCompare(b.start));
  const vs = S.store.all('visits').filter((v) => v.clientId === c.id && (!v.date || v.date >= addDays(t, -14))).sort((a, b) => (a.date || '9').localeCompare(b.date || '9') || (a.start || '').localeCompare(b.start || ''));
  wrap.appendChild(h(`<div class="card stack">
    <div class="row"><span class="badge ${c.status === 'active' ? 'ok' : 'warn'}">${CLIENT_STATUS[c.status || 'active']}</span><span class="muted">${esc(c.kana || '')}</span><span>${esc(c.area || '')}</span><a href="#/clients?id=${c.id}" class="right">利用者情報</a></div>
    <div><b>基本シフト</b>${rules.length ? rules.map((r) => `<div class="small">・${esc(describeRule(r))} ${esc(ctx.staffName(r.staffId))}${r.active === false ? '（停止中）' : ''}</div>`).join('') : '<div class="small muted">なし（<a href="#/base">基本シフトに登録</a>）</div>'}</div>
    <div><b>イベント</b>${evs.length ? evs.map((e) => `<div class="small">・${fmtDate(e.start)}${eventType(cfg, e.type).period ? '〜' + (e.end ? fmtDate(e.end) : '未定') : ''} ${esc(eventType(cfg, e.type).label)}${e.confirmed ? '' : '（予定）'} ${esc(e.note || '')}</div>`).join('') : '<div class="small muted">なし</div>'}</div></div>`));
  const list = h(`<div class="list" style="margin-top:12px"></div>`);
  let lastMonth = '';
  for (const v of vs) {
    const mm = v.date ? v.date.slice(0, 7) : '日付未定';
    if (mm !== lastMonth) { list.appendChild(h(`<div class="section-h">${mm === '日付未定' ? mm : `${mm.slice(0, 4)}年${Number(mm.slice(5))}月`}</div>`)); lastMonth = mm; }
    const it = h(`<div class="item" style="${v.date && v.date < t ? 'opacity:.6' : ''}"><div style="width:100px"><b>${fmtDate(v.date)}</b></div><div class="grow"><div>${v.start || '時間未定'}${v.start ? '〜' + endTime(v.start, v.duration) : ''} ${esc(ctx.staffName(v.staffId))}</div><div class="sub">${esc(v.note || '')}</div></div><span class="badge ${v.status === 'scheduled' ? 'ok' : 'warn'}">${VISIT_STATUS[v.status]}</span></div>`);
    it.onclick = () => openVisit(v);
    list.appendChild(it);
  }
  if (!vs.length) list.appendChild(h('<div class="empty">予定がありません</div>'));
  wrap.appendChild(list);
  return wrap;
}
