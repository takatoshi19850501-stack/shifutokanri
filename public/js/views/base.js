// 基本シフト（定期訪問）の登録・自動生成・Excel取り込み
import { esc, uid, WD, today, addDays, addMonths, monthStart, monthEnd, startOfWeek, fmtDate, toMin, endTime, nameKey, cleanName, parseDelimited, byKana } from '../util.js';
import { describeRule, FREQ, generateVisits, defaultSettings, parseTimetableCells, checkVisit, makeCtx } from '../logic.js';
import { S, h, $, $$, toast, showError, openDialog, confirmDialog, pickClient, staffOptions, chipGroup, weekdayItems, sortedStaff, canEdit } from '../ui.js';
import { readTable, sheetRows, cellText } from './masters.js';
import { saveVisits } from '../actions.js';

const bs = { by: 'weekday', day: 1, staff: '' };

export function render(main, params) {
  const root = h(`<div class="page"></div>`);
  main.appendChild(root);
  const draw = () => {
    const rules = S.store.all('rules');
    const clients = new Map(S.store.all('clients').map((c) => [c.id, c]));
    const staff = new Map(S.store.all('staff').map((s) => [s.id, s]));
    root.innerHTML = '';
    root.appendChild(h(`<div class="row" style="margin-bottom:10px"><h2>基本シフト（定期訪問）</h2><span class="muted">${rules.filter((r) => r.active !== false).length}件</span>
      <span class="right row">${canEdit() ? '<button class="btn" data-a="import">📥 Excelから取り込み</button><button class="btn" data-a="gen">⚙ 予定を自動生成</button><button class="btn primary" data-a="add">＋ 登録</button>' : ''}</span></div>`));
    root.appendChild(h(`<div class="infobox small" style="margin-bottom:10px">基本シフトは日別のシフトと別に管理されます。入院・休止で日別の予定を休止にしても基本シフトは削除されず、再開時に呼び出せます。</div>`));
    const tabs = h(`<div class="row" style="margin-bottom:8px"><div class="seg">${[['weekday', '曜日別'], ['staff', 'スタッフ別'], ['client', '利用者別']].map(([k, l]) => `<button data-by="${k}" class="${bs.by === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>`);
    if (bs.by === 'weekday') tabs.appendChild(h(`<div class="seg">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<button data-day="${d}" class="${bs.day === d ? 'on' : ''}">${WD[d]}</button>`).join('')}</div>`));
    if (bs.by === 'staff') tabs.appendChild(h(`<select data-staff>${staffOptions(bs.staff, { blank: 'スタッフを選択' })}</select>`));
    root.appendChild(tabs);
    let list = rules.slice();
    if (params.client) list = list.filter((r) => r.clientId === params.client);
    else if (bs.by === 'weekday') list = list.filter((r) => (r.weekdays || []).includes(bs.day));
    else if (bs.by === 'staff') list = bs.staff ? list.filter((r) => r.staffId === bs.staff) : [];
    const sortFn = bs.by === 'client' ? (a, b) => byKana(clients.get(a.clientId) || {}, clients.get(b.clientId) || {}) : (a, b) => (staff.get(a.staffId)?.order ?? 999) - (staff.get(b.staffId)?.order ?? 999) || (a.start || '').localeCompare(b.start || '');
    list.sort(sortFn);
    const l = h(`<div class="list"></div>`);
    let lastKey = null;
    for (const r of list) {
      const key = bs.by === 'client' ? '' : staff.get(r.staffId)?.name || '担当未定';
      if (bs.by === 'weekday' && key !== lastKey) { l.appendChild(h(`<div class="section-h">${esc(key)}</div>`)); lastKey = key; }
      const c = clients.get(r.clientId);
      l.appendChild(h(`<div class="item" data-id="${r.id}" style="${r.active === false || (r.validTo && r.validTo < today()) ? 'opacity:.5' : ''}"><div style="width:90px"><b>${esc(r.start || '時間未定')}</b><div class="sub">${r.duration}分</div></div>
        <div class="grow"><div class="title">${esc(c?.name || '（不明）')} ${r.kind ? `<span class="badge">${esc(r.kind)}</span>` : ''} ${r.active === false ? '<span class="badge">停止中</span>' : ''} ${c && c.status !== 'active' ? `<span class="badge warn">${esc(c.status === 'hospital' ? '入院中' : c.status === 'paused' ? '休止中' : '')}</span>` : ''}</div>
        <div class="sub">${esc(describeRule(r))}・${esc(staff.get(r.staffId)?.name || '担当未定')}</div></div><span>›</span></div>`));
    }
    if (!list.length) l.innerHTML = `<div class="empty">${bs.by === 'staff' && !bs.staff ? 'スタッフを選択してください' : '登録がありません'}</div>`;
    root.appendChild(l);
    root.onclick = (e) => {
      const t = e.target;
      if (t.closest('[data-by]')) { bs.by = t.closest('[data-by]').dataset.by; return draw(); }
      if (t.closest('[data-day]')) { bs.day = Number(t.closest('[data-day]').dataset.day); return draw(); }
      const a = t.closest('[data-a]')?.dataset.a;
      if (a === 'add') return editRule(null, { weekdays: bs.by === 'weekday' ? [bs.day] : [], staffId: bs.staff || null, clientId: params.client || null });
      if (a === 'gen') return generateDialog();
      if (a === 'import') return importRules();
      const it = t.closest('[data-id]'); if (it) editRule(S.store.get('rules', it.dataset.id));
    };
    const ss = $('[data-staff]', root); if (ss) ss.onchange = () => { bs.staff = ss.value; draw(); };
  };
  draw();
  if (params.generate) setTimeout(generateDialog, 50);
  return { update: draw };
}

export async function editRule(r0, preset = {}) {
  const isNew = !r0;
  const cfg = { ...defaultSettings(), ...S.store.settings() };
  const r = r0 ? structuredClone(r0) : { id: uid('r'), clientId: preset.clientId, staffId: preset.staffId || null, weekdays: preset.weekdays || [], start: '10:00', duration: cfg.defaultDuration || 40, freq: 'weekly', nths: [1, 3], anchorDate: startOfWeek(today()), active: true, kind: '' };
  if (isNew && !r.clientId) { const c = await pickClient({ title: '基本シフトを登録する利用者' }); if (!c) return; r.clientId = c.id; }
  const c = S.store.get('clients', r.clientId);
  const body = h(`<div class="stack">
    <div class="row"><b style="font-size:17px">${esc(c?.name || '')}</b><button class="btn sm chg">利用者を変更</button></div>
    <div class="grid2">
      <label class="field"><span>担当スタッフ</span><select name="staffId">${staffOptions(r.staffId, { blank: '未定' })}</select></label>
      <label class="field"><span>開始時間</span><input type="time" name="start" step="300" value="${r.start || ''}"></label>
      <label class="field"><span>訪問区分</span><input type="text" name="kind" value="${esc(r.kind || '')}" placeholder="看護・リハ など"></label>
      <label class="field"><span>開始日（この日から有効）</span><input type="date" name="validFrom" value="${r.validFrom || ''}"></label>
      <label class="field"><span>終了日（指定期間のみの場合）</span><input type="date" name="validTo" value="${r.validTo || ''}"></label>
    </div>
    <div><div class="small muted">訪問時間（終了 <b class="endt"></b>）</div><div class="dur"></div></div>
    <div><div class="small muted">曜日（複数選択可）</div><div class="wd"></div></div>
    <div><div class="small muted">頻度</div><div class="freq"></div></div>
    <div class="freqopt"></div>
    <label class="check"><input type="checkbox" name="active" ${r.active !== false ? 'checked' : ''}> 有効（自動生成の対象にする）</label>
    <label class="check"><input type="checkbox" name="includeHolidays" ${r.includeHolidays ? 'checked' : ''}> 祝日も訪問する（設定で祝日を除外している場合）</label>
  </div>`);
  const durs = [...new Set([...(cfg.durations || []), Number(r.duration)])].sort((a, b) => a - b);
  const upd = () => { $('.endt', body).textContent = $('[name=start]', body).value ? endTime($('[name=start]', body).value, r.duration) : '—'; };
  $('.dur', body).appendChild(chipGroup(durs.map((d) => ({ value: d, label: d + '分' })), Number(r.duration), (v) => { r.duration = v; upd(); }));
  $('.wd', body).appendChild(chipGroup(weekdayItems(), r.weekdays, (v) => { r.weekdays = v; }, { multi: true }));
  const freqItems = [{ value: 'weekly', label: '毎週' }, { value: 'biweekly', label: '隔週' }, { value: 'm1', label: '月1回' }, { value: 'm2', label: '月2回' }, { value: 'monthly_nth', label: '毎月第n週' }, { value: 'irregular', label: '不定期' }];
  const curF = r.freq === 'monthly_nth' ? (r.nths?.length === 1 ? 'm1' : r.nths?.length === 2 && r.nthPreset ? 'm2' : 'monthly_nth') : r.freq;
  const renderOpt = (f) => {
    const o = $('.freqopt', body); o.innerHTML = '';
    if (f === 'biweekly') o.appendChild(h(`<label class="field"><span>基準日（この日を含む週に訪問）</span><input type="date" name="anchorDate" value="${r.anchorDate || today()}"></label>`));
    if (['m1', 'm2', 'monthly_nth'].includes(f)) {
      if (f === 'm1' && (r.nths || []).length !== 1) r.nths = [1];
      if (f === 'm2' && (r.nths || []).length !== 2) r.nths = [1, 3];
      o.appendChild(h(`<div class="small muted">第何週（${f === 'm1' ? '1つ' : f === 'm2' ? '2つ' : '複数可'}選択）</div>`));
      o.appendChild(chipGroup([1, 2, 3, 4, 5].map((n) => ({ value: n, label: `第${n}` })), r.nths, (v) => { r.nths = v; }, { multi: true }));
    }
    if (f === 'irregular') o.appendChild(h(`<div class="small muted">不定期は自動生成しません。シフト画面で都度追加してください。</div>`));
  };
  $('.freq', body).appendChild(chipGroup(freqItems, curF, (v) => { r.freqUi = v; renderOpt(v); }));
  r.freqUi = curF; renderOpt(curF);
  body.addEventListener('input', upd); upd();
  $('.chg', body).onclick = async () => { const x = await pickClient(); if (x) { r.clientId = x.id; $('b', body).textContent = x.name; } };
  if (!canEdit()) $$('input,select,button', body).forEach((i) => { i.disabled = true; });
  openDialog({ title: isNew ? '基本シフトの登録' : '基本シフト', body, wide: true, actions: !canEdit() ? [{ label: '閉じる' }] : [
    ...(isNew ? [] : [{ label: '削除', danger: true, onClick: async () => {
      const fut = S.store.all('visits').filter((v) => v.ruleId === r.id && v.date >= today() && v.origin === 'generated');
      const ans = await confirmDialog('基本シフトの削除', `この基本シフトを削除します。\n今日以降に自動生成された予定 ${fut.length} 件も削除しますか？\n（キャンセルすると何も削除しません。一時的に止める場合は「有効」のチェックを外してください）`, { ok: `基本シフトと予定${fut.length}件を削除`, danger: true });
      if (!ans) return false;
      await saveVisits([], { deletes: fut.map((v) => v.id), extraOps: [{ c: 'rules', id: r.id, data: null }], label: '基本シフト削除', skipCheck: true });
    } }]),
    { label: 'キャンセル' },
    { label: '保存', primary: true, onClick: async () => {
      for (const i of $$('[name]', body)) r[i.name] = i.type === 'checkbox' ? i.checked : i.value || null;
      if (!r.weekdays.length && r.freqUi !== 'irregular') { toast('曜日を選択してください', { error: true }); return false; }
      if (['m1', 'm2'].includes(r.freqUi)) { r.freq = 'monthly_nth'; r.nthPreset = r.freqUi; } else { r.freq = r.freqUi; delete r.nthPreset; }
      if (r.freq === 'monthly_nth' && !(r.nths || []).length) { toast('第何週かを選択してください', { error: true }); return false; }
      delete r.freqUi;
      r.duration = Number(r.duration);
      await S.store.commit([{ c: 'rules', id: r.id, data: r }], { label: isNew ? '基本シフト登録' : '基本シフト更新' });
      if (!isNew && ['staffId', 'start', 'duration'].some((k) => r[k] !== r0[k])) {
        const fut = S.store.all('visits').filter((v) => v.ruleId === r.id && v.date >= today() && v.origin === 'generated' && v.status !== 'cancelled');
        if (fut.length && await confirmDialog('生成済みの予定', `今日以降に生成済みの予定 ${fut.length} 件にも変更（担当・時間）を反映しますか？\n個別に変更した予定は変更しません。`, { ok: '反映する' })) {
          await saveVisits(fut.map((v) => ({ ...v, staffId: r.staffId, start: r.start, duration: r.duration })), { label: '基本シフト変更の反映' });
        }
      }
      toast('保存しました');
      if (isNew && await confirmDialog('予定の生成', 'この基本シフトから訪問予定を生成しますか？', { ok: '生成画面へ' })) generateDialog([r.id]);
    } },
  ] });
}

/** 期間を指定して基本シフトから予定を生成 */
export function generateDialog(ruleIds) {
  const t = today();
  const ws = startOfWeek(t);
  const presets = [['翌週', addDays(ws, 7), addDays(ws, 13)], ['今週', ws, addDays(ws, 6)], ['今月', monthStart(t), monthEnd(t)], ['翌月', addMonths(t, 1), monthEnd(addMonths(t, 1))], ['4週間', t, addDays(t, 27)]];
  const cfg = { ...defaultSettings(), ...S.store.settings() };
  const body = h(`<div class="stack">
    <div class="chips">${presets.map(([l, a, b]) => `<button class="chip" data-a="${a}" data-b="${b}">${l}（${fmtDate(a)}〜${fmtDate(b)}）</button>`).join('')}</div>
    <div class="row"><label class="field grow"><span>開始日</span><input type="date" name="from" value="${addDays(ws, 7)}"></label><label class="field grow"><span>終了日</span><input type="date" name="to" value="${addDays(ws, 13)}"></label></div>
    <label class="check"><input type="checkbox" name="hol" ${cfg.excludeHolidays ? 'checked' : ''}> 祝日は生成しない</label>
    ${ruleIds ? `<div class="small muted">対象：選択した基本シフト ${ruleIds.length} 件</div>` : ''}
    <div class="result"></div></div>`);
  let plan = null;
  const calc = () => {
    const from = $('[name=from]', body).value, to = $('[name=to]', body).value;
    if (!from || !to || to < from) { $('.result', body).innerHTML = '<div class="errbox small">期間を正しく指定してください</div>'; plan = null; return; }
    if ((new Date(to) - new Date(from)) / 864e5 > 92) { $('.result', body).innerHTML = '<div class="errbox small">一度に生成できるのは3か月までです</div>'; plan = null; return; }
    plan = generateVisits({ rules: S.store.all('rules'), from, to, visits: S.store.all('visits'), events: S.store.all('events'), clients: S.store.all('clients'), settings: { ...cfg, excludeHolidays: $('[name=hol]', body).checked }, ruleIds });
    const ctx = makeCtx(S.store);
    ctx.visits = ctx.visits.concat(plan.create);
    for (const v of plan.create) { if (!ctx.visitsByDate.has(v.date)) ctx.visitsByDate.set(v.date, []); ctx.visitsByDate.get(v.date).push(v); }
    const conflicts = plan.create.filter((v) => checkVisit(v, ctx).some((i) => i.level === 'error' && i.code !== 'suspended'));
    $('.result', body).innerHTML = `<div class="statline"><div class="stat"><b>${plan.create.length}</b>生成する予定</div><div class="stat"><b>${plan.paused}</b>うち入院・休止中で「休止」</div>
      <div class="stat"><b>${plan.skipped.existing}</b>生成済みのためスキップ</div><div class="stat"><b>${plan.skipped.holiday}</b>祝日でスキップ</div><div class="stat"><b>${conflicts.length}</b>重複・勤務外</div></div>
      ${conflicts.length ? `<div class="warnbox small" style="margin-top:8px">重複・勤務時間外などがある予定：${conflicts.slice(0, 8).map((v) => esc(ctx.clientName(v.clientId) + ' ' + fmtDate(v.date) + ' ' + v.start)).join('、')}${conflicts.length > 8 ? '…' : ''}<br>生成後、シフト画面で ⚠ 表示を確認・調整してください。</div>` : ''}
      <div class="small muted" style="margin-top:6px">すでに生成された予定・個別に変更した予定は上書きしません。何度実行しても重複しません。</div>`;
  };
  body.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b) { $('[name=from]', body).value = b.dataset.a; $('[name=to]', body).value = b.dataset.b; calc(); } });
  body.addEventListener('change', calc);
  calc();
  openDialog({ title: '基本シフトから予定を自動生成', body, wide: true, actions: [{ label: 'キャンセル' }, { label: '生成する', primary: true, onClick: async () => {
    if (!plan || !plan.create.length) { toast('生成する予定はありません'); return; }
    await saveVisits(plan.create, { label: `予定の自動生成（${plan.create.length}件）`, skipCheck: true });
    toast(`${plan.create.length} 件の予定を生成しました`);
  } }] });
}

/** Excelから基本シフトを取り込む（①一覧表形式 ②タイムテーブル形式） */
function importRules() {
  const st = { items: [] };
  const body = h(`<div class="stack">
    <div class="infobox small">
      <b>① 一覧表形式</b>：列に「利用者」「スタッフ」「曜日」「開始」「時間（分）」または「終了」がある表。<br>
      <b>② タイムテーブル形式</b>：今お使いのシフト表のように、上にスタッフ名、セルに「氏名 9:30〜10:10」と書かれた表（1シート＝1曜日として取り込みます）。<br>
      利用者名・スタッフ名は登録済みのマスターと照合します。見つからない利用者は新規登録候補になります。元ファイルは変更しません。</div>
    <div class="row"><label class="btn">📄 Excel / CSV を選択<input type="file" accept=".xlsx,.xlsm,.csv,.txt" hidden></label><span class="finfo small muted"></span></div>
    <div class="opts"></div><div class="preview"></div></div>`);
  openDialog({ title: '基本シフトの取り込み', body, wide: true, actions: [{ label: '閉じる' }, { label: '確認した内容で登録', primary: true, onClick: () => commit() }] });
  let src = null;
  $('input[type=file]', body).onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { src = await readTable(f); $('.finfo', body).textContent = src.info; renderOpts(); } catch (err) { showError(err); }
  };
  function renderOpts() {
    const o = $('.opts', body);
    o.innerHTML = '';
    const el = h(`<div class="grid2">
      ${src.workbook ? `<label class="field"><span>シート</span><select name="sheet">${src.sheets.map((s) => `<option>${esc(s)}</option>`).join('')}</select></label>` : ''}
      <label class="field"><span>形式</span><select name="fmt"><option value="tt">タイムテーブル形式</option><option value="list">一覧表形式</option></select></label>
      <label class="field"><span>曜日（タイムテーブル形式）</span><select name="wd">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<option value="${d}">${WD[d]}曜</option>`).join('')}</select></label></div>`);
    o.appendChild(el);
    if (src.workbook) {
      // シート名やタイトルに曜日があれば自動選択
      const guess = () => { const n = $('[name=sheet]', el).value; const m = n.match(/[月火水木金土日]/); if (m) $('[name=wd]', el).value = WD.indexOf(m[0]); };
      $('[name=sheet]', el).onchange = () => { guess(); parse(); }; guess();
    }
    el.onchange = parse;
    parse();
  }
  function parse() {
    const fmt = $('[name=fmt]', body).value;
    const wd = Number($('[name=wd]', body).value);
    const clients = S.store.all('clients'), staff = S.store.all('staff');
    const findClient = (n) => clients.filter((c) => nameKey(c.name) === nameKey(n));
    const findStaff = (n) => { const k = nameKey(n); return staff.find((s) => nameKey(s.name) === k) || staff.find((s) => nameKey(s.name).startsWith(k) && k.length >= 2); };
    let raw = [];
    if (fmt === 'tt') {
      const cells = [];
      if (src.workbook) {
        const ws = src.workbook.getWorksheet($('[name=sheet]', body).value);
        ws.eachRow({ includeEmpty: false }, (row, r) => row.eachCell({ includeEmpty: false }, (cell, c) => { if (cell.isMerged && cell.master !== cell) return; const t = cellText(cell.value).trim(); if (t) cells.push({ row: r, col: c, text: t }); }));
      } else src.rows.forEach((row, r) => row.forEach((t, c) => { if (t && t.trim()) cells.push({ row: r, col: c, text: t.trim() }); }));
      const res = parseTimetableCells(cells, staff.map((s) => s.name));
      raw = res.items.map((i) => ({ ...i, weekdays: [wd] }));
      if (!res.items.length) $('.preview', body).innerHTML = '<div class="warnbox small">スタッフ名の見出し行、または「氏名 9:30〜10:10」形式のセルが見つかりませんでした。先にスタッフを登録すると認識しやすくなります。</div>';
    } else {
      const rows = src.workbook ? sheetRows(src.workbook.getWorksheet($('[name=sheet]', body).value)) : src.rows;
      const hdr = rows.findIndex((r) => r.some((x) => /利用者|氏名/.test(x || '')));
      const H = rows[hdr] || [];
      const col = (re) => H.findIndex((x) => re.test(x || ''));
      const ci = { c: col(/利用者|氏名/), s: col(/スタッフ|担当/), w: col(/曜日/), st: col(/開始|時間$|時刻/), en: col(/終了/), du: col(/分|訪問時間|長さ/), f: col(/頻度/) };
      for (const r of rows.slice(hdr + 1)) {
        if (!r[ci.c]) continue;
        const wds = String(r[ci.w] || '').split('').map((ch) => WD.indexOf(ch)).filter((x) => x >= 0);
        const start = String(r[ci.st] || '').normalize('NFKC').match(/(\d{1,2}):(\d{2})/);
        const endM = ci.en >= 0 ? String(r[ci.en] || '').normalize('NFKC').match(/(\d{1,2}):(\d{2})/) : null;
        const s = start ? `${start[1].padStart(2, '0')}:${start[2]}` : null;
        let dur = ci.du >= 0 ? Number(String(r[ci.du]).replace(/[^\d]/g, '')) : 0;
        if (!dur && endM && s) dur = Number(endM[1]) * 60 + Number(endM[2]) - toMin(s);
        raw.push({ clientName: cleanName(r[ci.c]), staffName: r[ci.s] || '', start: s, duration: dur || 40, weekdays: wds, freqText: r[ci.f] || '' });
      }
      if (hdr < 0) $('.preview', body).innerHTML = '<div class="warnbox small">「利用者」または「氏名」の見出しが見つかりません</div>';
    }
    st.items = raw.map((i) => {
      const cs = findClient(i.clientName);
      const s = findStaff(i.staffName);
      const dup = cs.length === 1 && S.store.all('rules').some((r) => r.clientId === cs[0].id && r.start === i.start && (r.weekdays || []).some((d) => i.weekdays.includes(d)));
      return { ...i, clientId: cs.length === 1 ? cs[0].id : null, ambiguous: cs.length > 1, staffId: s?.id || null, dup, use: !dup && cs.length <= 1 && i.weekdays.length > 0,
        freq: /隔週/.test(i.freqText) ? 'biweekly' : 'weekly' };
    });
    if (raw.length) renderPreview();
  }
  function renderPreview() {
    const nNew = st.items.filter((i) => !i.clientId && !i.ambiguous).length;
    $('.preview', body).innerHTML = `<div class="small">${st.items.length} 件を認識（新規利用者候補 ${nNew} 名）</div>
      <div class="tblwrap"><table class="tbl"><tr><th>登録</th><th>利用者</th><th>スタッフ</th><th>曜日</th><th>時間</th><th>確認</th></tr>
      ${st.items.map((i, k) => `<tr data-k="${k}"><td><input type="checkbox" ${i.use ? 'checked' : ''}></td><td>${esc(i.clientName)}</td><td>${esc(i.staffName)}${i.staffId ? '' : ' <span class="badge warn">未登録</span>'}</td>
        <td>${i.weekdays.map((d) => WD[d]).join('')}</td><td>${esc(i.start || '')} ${i.duration}分</td>
        <td class="small">${i.dup ? '<span class="badge">登録済み</span>' : i.ambiguous ? '<span class="badge err">同名が複数</span>' : !i.clientId ? '<span class="badge info">利用者を新規登録</span>' : '<span class="badge ok">OK</span>'}${i.area ? ' ' + esc(i.area) : ''}</td></tr>`).join('')}</table></div>`;
    $('.preview', body).onchange = (e) => { const tr = e.target.closest('tr[data-k]'); if (tr) st.items[Number(tr.dataset.k)].use = e.target.checked; };
  }
  async function commit() {
    const use = st.items.filter((i) => i.use && !i.ambiguous);
    if (!use.length) { toast('登録する行がありません', { error: true }); return false; }
    const ops = []; const newClients = new Map();
    for (const i of use) {
      let cid = i.clientId;
      if (!cid) {
        const k = nameKey(i.clientName);
        if (!newClients.has(k)) { const c = { id: uid('c'), name: i.clientName, kana: '', kanaChecked: false, status: 'active', area: i.area || '', createdAt: new Date().toISOString() }; newClients.set(k, c); ops.push({ c: 'clients', id: c.id, data: c }); }
        cid = newClients.get(k).id;
      }
      const r = { id: uid('r'), clientId: cid, staffId: i.staffId, weekdays: i.weekdays, start: i.start, duration: i.duration, freq: i.freq, anchorDate: startOfWeek(today()), active: true, kind: '' };
      ops.push({ c: 'rules', id: r.id, data: r });
    }
    if (!(await confirmDialog('取り込みの確認', `基本シフト ${use.length} 件${newClients.size ? `、新規利用者 ${newClients.size} 名` : ''}を登録します。`, { ok: '登録する' }))) return false;
    await S.store.commit(ops, { label: `基本シフト取り込み（${use.length}件）` });
    toast('取り込みました。「予定を自動生成」で日別の予定を作成できます。');
  }
}
