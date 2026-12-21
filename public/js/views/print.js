// 印刷・PDF・Excel・CSV 出力
import { esc, today, fmtDate, fmtDateLong, fmtDateTime, toMin, toHHMM, endTime, addDays, startOfWeek, dateRange, holidayName, download, toCsv, monthStart, monthEnd, WD, dow } from '../util.js';
import { defaultSettings, staffWorks, VISIT_STATUS, DAY_STATUS, eventType, CLIENT_STATUS, MEMO_STATUS, MEMO_OPEN, makeCtx } from '../logic.js';
import { S, h, $, $$, toast, showError, sortedStaff, staffOptions, pickClient, openDialog } from '../ui.js';

const ps = { target: 'day', date: today(), staffIds: [], clientId: null, staffId: null };
const PAPER = { A4: [210, 297], A3: [297, 420] };

export function render(main, params) {
  if (params.date) ps.date = params.date;
  const cfg = { ...defaultSettings(), ...S.store.settings() };
  const pr = { ...defaultSettings().print, ...(cfg.print || {}) };
  const root = h(`<div class="page full"></div>`);
  main.appendChild(root);
  const ctl = h(`<div class="toolbar" style="align-items:flex-end;gap:10px">
    <label class="field"><span>印刷対象</span><select name="target">
      <option value="day">全スタッフの日別シフト</option><option value="nurse">看護のみ（日別）</option><option value="rehab">リハビリのみ（日別）</option><option value="custom">選択したスタッフのみ（日別）</option>
      <option value="staffweek">スタッフ別週間シフト</option><option value="weekall">全スタッフ週間一覧</option><option value="client">利用者別訪問予定</option><option value="events">イベントカレンダー（月）</option><option value="todo">未調整リスト</option></select></label>
    <label class="field"><span>日付</span><input type="date" name="date" value="${ps.date}"></label>
    <label class="field opt-staff"><span>スタッフ</span><select name="staffId">${staffOptions(ps.staffId)}</select></label>
    <button class="btn opt-custom" data-a="pickstaff">スタッフ選択</button>
    <button class="btn opt-client" data-a="pickclient">利用者選択</button>
    <label class="field"><span>用紙</span><select name="paper"><option ${pr.paper === 'A4' ? 'selected' : ''}>A4</option><option ${pr.paper === 'A3' ? 'selected' : ''}>A3</option></select></label>
    <label class="field"><span>向き</span><select name="orientation"><option value="portrait" ${pr.orientation === 'portrait' ? 'selected' : ''}>縦</option><option value="landscape" ${pr.orientation === 'landscape' ? 'selected' : ''}>横</option></select></label>
    <label class="field"><span>ページ</span><select name="fit"><option value="1" ${pr.fit ? 'selected' : ''}>1ページに収める</option><option value="0" ${!pr.fit ? 'selected' : ''}>複数ページに分割</option></select></label>
    <label class="field"><span>開始</span><input type="time" name="from" value="${pr.from}"></label>
    <label class="field"><span>終了</span><input type="time" name="to" value="${pr.to}"></label>
    <label class="field"><span>行の間隔</span><select name="rowMin">${[5, 10, 15].map((n) => `<option ${Number(pr.rowMin || 10) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <label class="field"><span>列幅(mm 0=自動)</span><input type="number" name="colWidth" min="0" max="80" value="${pr.colWidth || 0}" style="width:80px"></label>
    <label class="field"><span>文字(pt)</span><input type="number" name="fontSize" min="5" max="16" step="0.5" value="${pr.fontSize}" style="width:70px"></label>
    <label class="field"><span>色</span><select name="color"><option value="1" ${pr.color ? 'selected' : ''}>カラー</option><option value="0" ${!pr.color ? 'selected' : ''}>白黒</option></select></label>
    <span class="row"><button class="btn primary" data-a="print">🖨 印刷 / PDF保存</button><button class="btn" data-a="xlsx">Excel出力</button><button class="btn" data-a="csv">CSV出力</button><button class="btn sm" data-a="save">設定を保存</button></span>
  </div>`);
  ctl.querySelector('[name=target]').value = ps.target;
  root.appendChild(ctl);
  root.appendChild(h(`<div class="small muted" style="padding:4px 12px">PDFは印刷画面で「PDFに保存」を選んでください（スマートフォンは共有メニューの「プリント」からPDF化できます）。印刷物には作成日時と最終更新日時が入ります。</div>`));
  const pv = h(`<div class="pv" style="flex:1"></div>`);
  root.appendChild(pv);
  const opts = () => {
    const f = Object.fromEntries($$('[name]', ctl).map((i) => [i.name, i.value]));
    return { ...f, fit: f.fit === '1', color: f.color === '1', fontSize: Number(f.fontSize), colWidth: Number(f.colWidth), rowMin: Number(f.rowMin) };
  };
  const draw = () => {
    const o = opts();
    ps.target = o.target; ps.date = o.date; ps.staffId = o.staffId;
    $$('.opt-staff', ctl).forEach((e) => e.classList.toggle('hidden', o.target !== 'staffweek'));
    $$('.opt-custom', ctl).forEach((e) => e.classList.toggle('hidden', o.target !== 'custom'));
    $$('.opt-client', ctl).forEach((e) => e.classList.toggle('hidden', o.target !== 'client'));
    pv.innerHTML = '';
    try { for (const s of buildSheets(o)) pv.appendChild(s); } catch (e) { showError(e); }
  };
  ctl.addEventListener('change', draw);
  ctl.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
    const o = opts();
    try {
      if (a === 'print') doPrint(o);
      if (a === 'xlsx') await exportXlsx(o);
      if (a === 'csv') exportCsv(o);
      if (a === 'pickclient') { const c = await pickClient({ includeEnded: true }); if (c) { ps.clientId = c.id; draw(); } }
      if (a === 'pickstaff') {
        const body = h(`<div class="list">${sortedStaff().map((s) => `<label class="item"><input type="checkbox" value="${s.id}" ${ps.staffIds.includes(s.id) ? 'checked' : ''}>${esc(s.name)}</label>`).join('')}</div>`);
        openDialog({ title: '印刷するスタッフ', body, actions: [{ label: '決定', primary: true, onClick: () => { ps.staffIds = $$('input:checked', body).map((i) => i.value); draw(); } }] });
      }
      if (a === 'save') {
        const { paper, orientation, fit, from, to, colWidth, fontSize, color, rowMin } = o;
        await S.store.commit([{ c: 'settings', id: 'main', data: { ...S.store.settings(), print: { paper, orientation, fit, from, to, colWidth, fontSize, color, rowMin } } }], { label: '印刷設定' });
        toast('印刷設定を保存しました');
      }
    } catch (err) { showError(err); }
  });
  draw();
  return { update: draw };
}

function pageSize(o) { const [w, hgt] = PAPER[o.paper]; return o.orientation === 'landscape' ? [hgt, w] : [w, hgt]; }
const MM = 3.7795; // px/mm（96dpi）
function sheet(o, content, title, sub) {
  const [w, hgt] = pageSize(o);
  const margin = 7;
  const el = h(`<div class="sheet" style="width:${w}mm;height:${hgt}mm;padding:${margin}mm"></div>`);
  const cfg = S.store.settings();
  const head = h(`<div class="phead"><div><h1>${esc(title)}</h1><div>${esc(cfg.officeName || '')}</div></div><div style="text-align:right">${sub || ''}<div>印刷日時 ${fmtDateTime(new Date().toISOString())}</div></div></div>`);
  const inner = h(`<div class="inner" style="transform-origin:0 0"></div>`);
  inner.appendChild(content);
  el.appendChild(head); el.appendChild(inner);
  el._fit = () => {
    if (!o.fit) return;
    const availW = (w - margin * 2) * MM, availH = (hgt - margin * 2) * MM - head.offsetHeight - 4;
    const cw = content.scrollWidth, ch = content.scrollHeight;
    const sc = Math.min(1, availW / cw, availH / ch);
    inner.style.transform = `scale(${sc})`;
  };
  return el;
}
function lastUpdated(visits) { return visits.map((v) => S.store.info('visits', v.id)?.updated_at).filter(Boolean).sort().pop(); }

// タイムテーブル（添付のExcel形式に近い表）
function timetable(o, cols, visitsFor) {
  const ctx = makeCtx(S.store);
  const from = toMin(o.from), to = toMin(o.to), step = o.rowMin || 10;
  const rows = Math.ceil((to - from) / step);
  const [pw] = pageSize(o);
  const colW = o.colWidth || Math.max(14, Math.min(40, (pw - 14 - 12) / Math.max(1, cols.length)));
  const rowH = Math.max(3.2, o.fontSize * 0.42 * (step / 10) * 1.0);
  const tbl = h(`<table class="ptt ${o.color ? '' : 'mono'}" style="--pf:${o.fontSize}pt"></table>`);
  let html = `<colgroup><col style="width:11mm">${cols.map(() => `<col style="width:${colW}mm">`).join('')}<col style="width:11mm"></colgroup>`;
  html += `<tr><th></th>${cols.map((c) => `<th style="${c.hol ? 'color:#c00' : ''}">${esc(c.label)}</th>`).join('')}<th></th></tr>`;
  // 各列の訪問を行位置に割り当て
  const occ = cols.map(() => new Map());
  cols.forEach((c, ci) => {
    for (const v of visitsFor(c)) {
      const r0 = Math.floor((toMin(v.start) - from) / step);
      const span = Math.max(1, Math.round(Number(v.duration) / step));
      if (r0 < 0 || r0 >= rows) continue;
      if ([...Array(span)].some((_, k) => occ[ci].has(r0 + k))) { const prev = occ[ci].get(r0); if (prev?.v) prev.extra = (prev.extra || []).concat(v); continue; }
      occ[ci].set(r0, { v, span: Math.min(span, rows - r0) });
      for (let k = 1; k < span; k++) occ[ci].set(r0 + k, 'skip');
    }
  });
  for (let r = 0; r < rows; r++) {
    const m = from + r * step;
    const isHour = m % 60 === 0, isHalf = m % 30 === 0;
    html += `<tr style="height:${rowH}mm">`;
    if (isHalf) html += `<td class="tm" rowspan="${Math.min(30 / step, rows - r)}">${toHM(m)}</td>`;
    cols.forEach((c, ci) => {
      const cell = occ[ci].get(r);
      if (cell === 'skip') return;
      if (cell) {
        const v = cell.v; const cl = ctx.clientMap.get(v.clientId);
        const bg = o.color ? (ctx.staffMap.get(v.staffId)?.color || '#1d6fb8') + '22' : '#fff';
        html += `<td class="v ${v.status === 'paused' ? 'paused' : ''}" rowspan="${cell.span}" style="background:${v.status === 'paused' ? '' : bg}">
          ${v.status === 'paused' ? '【休】' : ''}<b>${esc(cl?.name || '')}</b><br>${toHM(toMin(v.start))}〜${endTime(v.start, v.duration)}${cl?.area ? '<br>' + esc(cl.area) : ''}${v.note ? `<br><span style="color:${o.color ? '#c00' : '#000'}">${esc(v.note)}</span>` : ''}${cell.extra ? `<br>＋${cell.extra.map((x) => esc(ctx.clientName(x.clientId))).join('、')}` : ''}</td>`;
        return;
      }
      const s = c.staff;
      const off = !s || c.off || (s.start && m < toMin(s.start)) || (s.end && m >= toMin(s.end)) || (s.breakStart && m >= toMin(s.breakStart) && m < toMin(s.breakEnd));
      html += `<td class="${off ? 'offc' : 'ln'} ${isHour ? 'hr' : ''}" style="${off && !o.color ? 'background:#ccc' : ''}"></td>`;
    });
    if (isHalf) html += `<td class="tm" rowspan="${Math.min(30 / step, rows - r)}">${toHM(m)}</td>`;
    html += '</tr>';
  }
  tbl.innerHTML = html;
  return tbl;
}
const toHM = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

function dayCols(o) {
  let staff = sortedStaff(['nurse', 'rehab'].includes(o.target) ? o.target : 'all');
  if (o.target === 'custom' && ps.staffIds.length) staff = staff.filter((s) => ps.staffIds.includes(s.id));
  return staff.map((s) => ({ label: s.name, staff: s, staffId: s.id, date: o.date, off: !staffWorks(s, o.date) }));
}
const visible = (v) => v.start && v.status !== 'cancelled' && v.status !== 'pending';

function buildSheets(o) {
  const out = [];
  const t = o.target;
  const visits = S.store.all('visits');
  if (['day', 'nurse', 'rehab', 'custom'].includes(t)) {
    const cols = dayCols(o);
    const day = S.store.get('days', o.date) || { state: 'draft' };
    const dv = visits.filter((v) => v.date === o.date);
    const tbl = timetable(o, cols, (c) => dv.filter((v) => v.staffId === c.staffId && visible(v)));
    const label = { day: '', nurse: '（看護）', rehab: '（リハビリ）', custom: '（選択スタッフ）' }[t];
    out.push(sheet(o, tbl, `${fmtDateLong(o.date)}${holidayName(o.date) ? ' ' + holidayName(o.date) : ''} 訪問シフト${label}`, `<div><b>${DAY_STATUS[day.state]}</b>${day.confirmedAt ? ' 確定 ' + fmtDateTime(day.confirmedAt) : ''}</div><div>最終更新 ${fmtDateTime(lastUpdated(dv)) || '—'}</div>`));
  } else if (t === 'staffweek') {
    const s = S.store.get('staff', o.staffId) || sortedStaff()[0];
    if (!s) return [h('<div class="empty">スタッフがいません</div>')];
    const ws = startOfWeek(o.date);
    const cols = dateRange(ws, addDays(ws, 6)).map((d) => ({ label: `${fmtDate(d)}`, staff: s, staffId: s.id, date: d, off: !staffWorks(s, d), hol: !!holidayName(d) || dow(d) === 0 }));
    const wv = visits.filter((v) => v.staffId === s.id && v.date >= ws && v.date <= addDays(ws, 6));
    out.push(sheet(o, timetable(o, cols, (c) => wv.filter((v) => v.date === c.date && visible(v))), `${s.name} 週間シフト ${fmtDate(ws)}〜${fmtDate(addDays(ws, 6))}`, `<div>最終更新 ${fmtDateTime(lastUpdated(wv)) || '—'}</div>`));
  } else if (t === 'weekall') {
    const ws = startOfWeek(o.date); const days = dateRange(ws, addDays(ws, 6));
    const ctx = makeCtx(S.store);
    const tbl = h(`<table class="wk" style="font-size:${o.fontSize}pt"></table>`);
    tbl.innerHTML = `<tr><th>スタッフ</th>${days.map((d) => `<th>${fmtDate(d)}</th>`).join('')}</tr>` + sortedStaff().map((s) => `<tr><td><b>${esc(s.name)}</b></td>${days.map((d) => `<td class="${staffWorks(s, d) ? '' : 'offday'}">${(ctx.visitsByDate.get(d) || []).filter((v) => v.staffId === s.id && visible(v)).sort((a, b) => a.start.localeCompare(b.start)).map((v) => `<div>${v.start} ${esc(ctx.clientName(v.clientId))}${v.status === 'paused' ? '(休)' : ''}</div>`).join('')}</td>`).join('')}</tr>`).join('');
    out.push(sheet(o, tbl, `週間シフト一覧 ${fmtDate(ws)}〜${fmtDate(addDays(ws, 6))}`, ''));
  } else if (t === 'client') {
    const c = S.store.get('clients', ps.clientId);
    if (!c) return [h('<div class="empty">「利用者選択」で利用者を選んでください</div>')];
    const ctx = makeCtx(S.store);
    const ms = monthStart(o.date), me = monthEnd(o.date);
    const vs = visits.filter((v) => v.clientId === c.id && v.date >= ms && v.date <= me && v.status !== 'cancelled').sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    const tbl = h(`<table class="tbl" style="font-size:${o.fontSize + 2}pt;width:100%"><tr><th>日付</th><th>時間</th><th>担当</th><th>状態</th><th>備考</th></tr>${vs.map((v) => `<tr><td>${fmtDate(v.date)}</td><td>${v.start || '未定'}〜${v.start ? endTime(v.start, v.duration) : ''}</td><td>${esc(ctx.staffName(v.staffId))}</td><td>${VISIT_STATUS[v.status]}</td><td>${esc(v.note || '')}</td></tr>`).join('')}</table>`);
    out.push(sheet(o, tbl, `${c.name} 様 訪問予定（${Number(ms.slice(5, 7))}月）`, ''));
  } else if (t === 'events') {
    const cfg = { ...defaultSettings(), ...S.store.settings() };
    const ms = monthStart(o.date), me = monthEnd(o.date);
    const ctx = makeCtx(S.store);
    const evs = S.store.all('events').filter((e) => e.status !== 'cancelled' && e.start <= me && (e.end || (eventType(cfg, e.type).period ? '9999' : e.start)) >= ms).sort((a, b) => a.start.localeCompare(b.start));
    const tbl = h(`<table class="tbl" style="font-size:${o.fontSize + 2}pt;width:100%"><tr><th>種類</th><th>利用者</th><th>期間・日付</th><th>確度</th><th>メモ</th></tr>${evs.map((e) => `<tr><td>${esc(eventType(cfg, e.type).label)}</td><td>${esc(ctx.clientName(e.clientId))}</td><td>${fmtDate(e.start)}${eventType(cfg, e.type).period ? '〜' + (e.end ? fmtDate(e.end) : '未定') : ''}</td><td>${e.confirmed ? '確定' : '予定'}</td><td>${esc(e.note || '')}</td></tr>`).join('')}</table>`);
    out.push(sheet(o, tbl, `利用者イベント ${ms.slice(0, 4)}年${Number(ms.slice(5, 7))}月`, ''));
  } else if (t === 'todo') {
    const ctx = makeCtx(S.store);
    const pend = visits.filter((v) => v.status === 'pending');
    const memos = S.store.all('memos').filter((m) => MEMO_OPEN.includes(m.status));
    const tbl = h(`<div><h3>未調整の訪問（${pend.length}）</h3><table class="tbl" style="font-size:${o.fontSize + 2}pt;width:100%"><tr><th>利用者</th><th>日付</th><th>時間</th><th>担当</th><th>備考</th></tr>${pend.map((v) => `<tr><td>${esc(ctx.clientName(v.clientId))}</td><td>${fmtDate(v.date)}</td><td>${v.start || '未定'}</td><td>${esc(ctx.staffName(v.staffId))}</td><td>${esc(v.note || '')}</td></tr>`).join('')}</table>
      <h3 style="margin-top:10px">未反映のメモ（${memos.length}）</h3><table class="tbl" style="font-size:${o.fontSize + 2}pt;width:100%"><tr><th>状態</th><th>利用者</th><th>内容</th><th>期限</th></tr>${memos.map((m) => `<tr><td>${MEMO_STATUS[m.status]}</td><td>${esc(m.clientId ? ctx.clientName(m.clientId) : '')}</td><td>${esc(m.text)}</td><td>${m.due ? fmtDate(m.due) : ''}</td></tr>`).join('')}</table>
      <h3 style="margin-top:10px">入院・休止中</h3><div>${S.store.all('clients').filter((c) => ['hospital', 'paused', 'resume'].includes(c.status)).map((c) => `${esc(c.name)}（${CLIENT_STATUS[c.status]}）`).join('、') || 'なし'}</div></div>`);
    out.push(sheet(o, tbl, '未調整リスト', ''));
  }
  setTimeout(() => out.forEach((s) => s._fit && s._fit()), 0);
  return out;
}

function doPrint(o) {
  const [w, hgt] = pageSize(o);
  let style = document.getElementById('print-page-style');
  if (!style) { style = document.createElement('style'); style.id = 'print-page-style'; document.head.appendChild(style); }
  style.textContent = `@page { size: ${o.paper} ${o.orientation}; margin: 0; } @media print { #print-root .sheet { width: ${w}mm !important; height: ${hgt}mm !important; } }`;
  const pr = $('#print-root');
  pr.innerHTML = '';
  const sheets = buildSheets(o);
  sheets.forEach((s) => pr.appendChild(s));
  // 1ページに収めない場合は高さ制限を外して自然に改ページ
  if (!o.fit) sheets.forEach((s) => { s.style.height = 'auto'; });
  requestAnimationFrame(() => { sheets.forEach((s) => s._fit && s._fit()); setTimeout(() => window.print(), 50); });
}

// ---------- Excel 出力（ExcelJS：結合セル・罫線・色でタイムテーブルを再現） ----------
async function exportXlsx(o) {
  if (!window.ExcelJS) throw new Error('Excel 出力機能の読み込み中です。少し待ってから再度お試しください。');
  const wb = new window.ExcelJS.Workbook();
  wb.creator = '訪問シフト調整'; wb.created = new Date();
  const ctx = makeCtx(S.store);
  const cfg = S.store.settings();
  const thin = { style: 'thin', color: { argb: 'FF555555' } };
  const addTT = (name, title, cols, visitsFor) => {
    const ws = wb.addWorksheet(name.slice(0, 31), { pageSetup: { paperSize: o.paper === 'A3' ? 8 : 9, orientation: o.orientation, fitToPage: o.fit, fitToWidth: 1, fitToHeight: o.fit ? 1 : 0, margins: { left: 0.2, right: 0.2, top: 0.3, bottom: 0.3, header: 0.1, footer: 0.1 } } });
    const step = o.rowMin || 10, from = toMin(o.from), to = toMin(o.to);
    const rows = Math.ceil((to - from) / step);
    ws.getCell(1, 1).value = title; ws.getCell(1, 1).font = { bold: true, size: 14 };
    ws.getCell(1, cols.length + 2).value = `${cfg.officeName || ''}  出力 ${fmtDateTime(new Date().toISOString())}`;
    ws.getCell(1, cols.length + 2).alignment = { horizontal: 'right' };
    const HR = 2;
    ws.getColumn(1).width = 6; ws.getColumn(cols.length + 2).width = 6;
    cols.forEach((c, i) => { const cell = ws.getCell(HR, i + 2); cell.value = c.label; cell.font = { bold: true, color: c.hol ? { argb: 'FFCC0000' } : undefined }; cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8E8E8' } }; cell.border = { top: thin, left: thin, right: thin, bottom: thin }; ws.getColumn(i + 2).width = o.colWidth ? o.colWidth / 2 : 11; });
    for (let r = 0; r < rows; r++) {
      const m = from + r * step;
      const row = ws.getRow(HR + 1 + r); row.height = 11;
      if (m % 30 === 0) { [1, cols.length + 2].forEach((ci) => { const c = row.getCell(ci); c.value = toHM(m); c.font = { size: 8, bold: m % 60 === 0 }; c.alignment = { vertical: 'top', horizontal: 'right' }; }); }
      cols.forEach((col, i) => {
        const cell = row.getCell(i + 2);
        const s = col.staff;
        const off = !s || col.off || (s.start && m < toMin(s.start)) || (s.end && m >= toMin(s.end)) || (s.breakStart && m >= toMin(s.breakStart) && m < toMin(s.breakEnd));
        if (off) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFA6A6A6' } };
        cell.border = { left: thin, right: thin, top: m % 60 === 0 ? thin : { style: 'hair', color: { argb: 'FFBBBBBB' } } };
      });
    }
    cols.forEach((col, i) => {
      const used = new Set();
      for (const v of visitsFor(col).sort((a, b) => a.start.localeCompare(b.start))) {
        const r0 = Math.floor((toMin(v.start) - from) / step);
        const span = Math.max(1, Math.round(Number(v.duration) / step));
        if (r0 < 0 || r0 >= rows) continue;
        const rs = HR + 1 + r0, re = Math.min(HR + rows, rs + span - 1);
        let clash = false; for (let r = rs; r <= re; r++) if (used.has(r)) clash = true;
        const cl = ctx.clientMap.get(v.clientId);
        const text = `${v.status === 'paused' ? '【休】' : ''}${cl?.name || ''}\n${toHM(toMin(v.start))}〜${endTime(v.start, v.duration)}${cl?.area ? '\n' + cl.area : ''}${v.note ? '\n' + v.note : ''}`;
        if (clash) { const c = ws.getCell(rs, i + 2); c.value = (c.value ? c.value + '\n' : '') + '＋' + text.replace(/\n/g, ' '); continue; }
        for (let r = rs; r <= re; r++) used.add(r);
        if (re > rs) ws.mergeCells(rs, i + 2, re, i + 2);
        const c = ws.getCell(rs, i + 2);
        c.value = text;
        c.alignment = { wrapText: true, vertical: 'top', horizontal: 'center' };
        c.font = { size: 8 };
        c.border = { top: { style: 'medium' }, left: { style: 'medium' }, right: { style: 'medium' }, bottom: { style: 'medium' } };
        const color = (ctx.staffMap.get(v.staffId)?.color || '#1d6fb8').replace('#', '');
        c.fill = { type: 'pattern', pattern: v.status === 'paused' ? 'lightUp' : 'solid', fgColor: { argb: o.color ? 'FF' + tint(color) : 'FFFFFFFF' } };
      }
    });
    ws.views = [{ state: 'frozen', xSplit: 1, ySplit: HR }];
  };
  const t = o.target;
  const visits = S.store.all('visits');
  if (['day', 'nurse', 'rehab', 'custom'].includes(t)) {
    const cols = dayCols(o);
    addTT(o.date, `${fmtDateLong(o.date)} 訪問シフト`, cols, (c) => visits.filter((v) => v.date === o.date && v.staffId === c.staffId && visible(v)));
  } else if (t === 'staffweek' || t === 'weekall') {
    const ws = startOfWeek(o.date);
    const staffList = t === 'staffweek' ? [S.store.get('staff', o.staffId) || sortedStaff()[0]].filter(Boolean) : sortedStaff();
    if (t === 'weekall') for (const d of dateRange(ws, addDays(ws, 6))) addTT(`${d.slice(5)}(${WD[dow(d)]})`, `${fmtDateLong(d)} 訪問シフト`, staffList.map((s) => ({ label: s.name, staff: s, staffId: s.id, date: d, off: !staffWorks(s, d) })), (c) => visits.filter((v) => v.date === d && v.staffId === c.staffId && visible(v)));
    else for (const s of staffList) addTT(s.name, `${s.name} 週間シフト`, dateRange(ws, addDays(ws, 6)).map((d) => ({ label: fmtDate(d), staff: s, staffId: s.id, date: d, off: !staffWorks(s, d), hol: !!holidayName(d) })), (c) => visits.filter((v) => v.date === c.date && v.staffId === s.id && visible(v)));
  } else {
    exportCsv(o); return;
  }
  const buf = await wb.xlsx.writeBuffer();
  download(`訪問シフト_${o.date}.xlsx`, new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  toast('Excelファイルを出力しました');
}
function tint(hex) {
  const n = parseInt(hex, 16); const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const t = (c) => Math.round(c + (255 - c) * 0.82).toString(16).padStart(2, '0');
  return (t(r) + t(g) + t(b)).toUpperCase();
}

function exportCsv(o) {
  const ctx = makeCtx(S.store);
  let from = o.date, to = o.date;
  if (['staffweek', 'weekall'].includes(o.target)) { from = startOfWeek(o.date); to = addDays(from, 6); }
  if (['client', 'events', 'todo'].includes(o.target)) { from = monthStart(o.date); to = monthEnd(o.date); }
  const vs = S.store.all('visits').filter((v) => (v.date >= from && v.date <= to) || (o.target === 'todo' && v.status === 'pending'))
    .sort((a, b) => ((a.date || '') + (a.start || '')).localeCompare((b.date || '') + (b.start || '')));
  const rows = [['日付', '曜日', '開始', '終了', '分', '利用者', 'フリガナ', '担当スタッフ', '職種', '状態', 'エリア', '区分', '変更・注意事項', '定期/単発']];
  for (const v of vs) {
    const c = ctx.clientMap.get(v.clientId), s = ctx.staffMap.get(v.staffId);
    rows.push([v.date || '', v.date ? WD[dow(v.date)] : '', v.start || '', v.start ? endTime(v.start, v.duration) : '', v.duration, c?.name || '', c?.kana || '', s?.name || '', s?.job || '', VISIT_STATUS[v.status], c?.area || '', v.kind || '', v.note || '', v.ruleId ? '定期' : '単発']);
  }
  download(`訪問予定_${from}_${to}.csv`, toCsv(rows), 'text/csv');
  toast(`${vs.length} 件をCSVで出力しました（Excelで開けるBOM付きUTF-8）`);
}
