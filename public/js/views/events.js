// 利用者イベントカレンダー（入院・退院・休止・再開など）とシフト連動
import { esc, uid, today, addDays, fmtDate, monthStart, monthEnd, startOfWeek, addMonths, dateRange, holidayName, dow, WD, byKana } from '../util.js';
import { eventType, defaultSettings, CLIENT_STATUS } from '../logic.js';
import { S, h, $, $$, toast, showError, openDialog, confirmDialog, pickClient, chipGroup, staffOptions, canEdit } from '../ui.js';
import { suspendVisitsDialog, resumeVisitsDialog } from '../actions.js';

const es = { date: today(), mode: 'month', type: '', client: '', staff: '', status: 'open' };

export function render(main, params) {
  if (params.client) es.client = params.client;
  const root = h(`<div class="page" style="max-width:1300px"></div>`);
  main.appendChild(root);
  const cfg = () => ({ ...defaultSettings(), ...S.store.settings() });
  const filtered = () => {
    let list = S.store.all('events').filter((e) => e.status !== 'cancelled');
    if (es.type) list = list.filter((e) => e.type === es.type);
    if (es.client) list = list.filter((e) => e.clientId === es.client);
    if (es.staff) { const ids = new Set(S.store.all('rules').filter((r) => r.staffId === es.staff).map((r) => r.clientId)); S.store.all('clients').forEach((c) => (c.staffIds || []).includes(es.staff) && ids.add(c.id)); list = list.filter((e) => ids.has(e.clientId)); }
    if (es.status === 'open') list = list.filter((e) => e.status !== 'done');
    if (es.status === 'planned') list = list.filter((e) => !e.confirmed);
    return list;
  };
  const draw = () => {
    const c = cfg();
    const types = c.eventTypes.filter((t) => !t.hidden);
    root.innerHTML = '';
    const head = h(`<div class="stack"><div class="row"><h2>イベントカレンダー</h2>
      <div class="row nw"><button class="btn icon" data-a="prev">◀</button><b>${es.mode === 'week' ? `${fmtDate(startOfWeek(es.date))}〜` : `${es.date.slice(0, 4)}年${Number(es.date.slice(5, 7))}月`}</b><button class="btn icon" data-a="next">▶</button><button class="btn sm" data-a="today">今日</button></div>
      <div class="seg">${[['month', '月間'], ['week', '週間'], ['day', '日別'], ['list', '一覧']].map(([k, l]) => `<button data-m="${k}" class="${es.mode === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${canEdit() ? '<button class="btn primary right" data-a="add">＋ イベント登録</button>' : ''}</div>
      <div class="row small">
        <select data-f="type"><option value="">すべての種類</option>${types.map((t) => `<option value="${t.key}" ${es.type === t.key ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select>
        <button class="btn sm" data-a="client">${es.client ? '利用者：' + esc(S.store.get('clients', es.client)?.name || '') + ' ✕' : '利用者で絞り込み'}</button>
        <select data-f="staff">${staffOptions(es.staff, { blank: '担当スタッフ：すべて' })}</select>
        <select data-f="status"><option value="open" ${es.status === 'open' ? 'selected' : ''}>未完了</option><option value="planned" ${es.status === 'planned' ? 'selected' : ''}>予定（未確定）のみ</option><option value="all" ${es.status === 'all' ? 'selected' : ''}>すべて</option></select>
      </div>
      <div class="chips small">${types.map((t) => `<span class="badge" style="background:${t.color};color:#fff">${esc(t.label)}</span>`).join('')}<span class="badge" style="opacity:.6">斜線＝予定（未確定）</span><span class="badge">→＝終了日未定</span></div></div>`);
    root.appendChild(head);
    head.onclick = async (e) => {
      const m = e.target.closest('[data-m]'); if (m) { es.mode = m.dataset.m; return draw(); }
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'prev') { es.date = es.mode === 'month' || es.mode === 'list' ? addMonths(es.date, -1) : addDays(es.date, es.mode === 'week' ? -7 : -1); draw(); }
      if (a === 'next') { es.date = es.mode === 'month' || es.mode === 'list' ? addMonths(es.date, 1) : addDays(es.date, es.mode === 'week' ? 7 : 1); draw(); }
      if (a === 'today') { es.date = today(); draw(); }
      if (a === 'add') editEvent(null, { start: es.mode === 'day' ? es.date : today() });
      if (a === 'client') { if (es.client) es.client = ''; else { const x = await pickClient({ includeEnded: true }); if (x) es.client = x.id; } draw(); }
    };
    head.onchange = (e) => { const f = e.target.dataset.f; if (f) { es[f] = e.target.value; draw(); } };
    const list = filtered();
    if (es.mode === 'month') root.appendChild(calendar(list, startOfWeek(monthStart(es.date), 0), monthEnd(es.date), c));
    else if (es.mode === 'week') root.appendChild(calendar(list, startOfWeek(es.date, 0), addDays(startOfWeek(es.date, 0), 6), c));
    else if (es.mode === 'day') root.appendChild(listOf(list.filter((e) => e.start <= es.date && (e.end ? e.end >= es.date : (eventType(c, e.type).period || e.start === es.date))), c, `${fmtDate(es.date)} のイベント`));
    else root.appendChild(listOf(list.filter((e) => (e.end || (eventType(c, e.type).period ? '9999' : e.start)) >= monthStart(es.date) && e.start <= monthEnd(es.date)), c, '一覧'));
  };
  function calendar(list, from, monthEndDate, c) {
    const ms = monthStart(es.date);
    let to = es.mode === 'month' ? addDays(startOfWeek(monthEndDate, 0), 6) : monthEndDate;
    const name = (id) => S.store.get('clients', id)?.name || '';
    const wrap = h(`<div style="overflow:auto;margin-top:10px"></div>`);
    let html = `<table class="cal"><tr>${WD.map((w, i) => `<th class="${i === 0 ? 'hol' : ''}">${w}</th>`).join('')}</tr>`;
    for (let ws = from; ws <= to; ws = addDays(ws, 7)) {
      const we = addDays(ws, 6);
      // 週ごとにレーン（段）を割り当てて帯状に表示
      const evs = list.filter((e) => e.start <= we && (e.end ? e.end >= ws : eventType(c, e.type).period ? true : e.start >= ws))
        .sort((a, b) => a.start.localeCompare(b.start) || (b.end || '9').localeCompare(a.end || '9'));
      const lanes = [];
      const placed = evs.map((e) => {
        const s = e.start < ws ? ws : e.start;
        const endD = e.end ? (e.end > we ? we : e.end) : eventType(c, e.type).period ? we : e.start;
        let lane = lanes.findIndex((l) => l < s);
        if (lane < 0) { lane = lanes.length; lanes.push(endD); } else lanes[lane] = endD;
        return { e, s, en: endD, lane };
      });
      html += '<tr>';
      for (let i = 0; i < 7; i++) {
        const d = addDays(ws, i);
        const cls = [es.mode === 'month' && d.slice(0, 7) !== ms.slice(0, 7) ? 'other' : '', d === today() ? 'today' : ''].join(' ');
        html += `<td class="${cls}" data-date="${d}"><span class="dn ${holidayName(d) || dow(d) === 0 ? 'hol' : ''}">${Number(d.slice(8))}</span>${holidayName(d) ? `<span class="small hol">${esc(holidayName(d))}</span>` : ''}`;
        const maxLane = Math.max(-1, ...placed.map((p) => p.lane));
        for (let ln = 0; ln <= Math.min(maxLane, 4); ln++) {
          const p = placed.find((x) => x.lane === ln && x.s <= d && x.en >= d);
          if (!p) { html += '<span class="band spacer">.</span>'; continue; }
          const t = eventType(c, p.e.type);
          const showText = d === p.s;
          const open = !p.e.end && t.period && d === p.en;
          html += `<span class="band ${d === p.e.start ? 's' : ''} ${p.e.end === d || !t.period ? 'e' : ''} ${p.e.confirmed ? '' : 'planned'} ${open ? 'open' : ''}" data-ev="${p.e.id}" style="background:${t.color}" title="${esc(name(p.e.clientId) + ' ' + t.label + (p.e.confirmed ? '' : '（予定）'))}">${showText ? `${p.e.confirmed ? '' : '予'}${esc(t.label)} ${esc(name(p.e.clientId))}` : '&nbsp;'}</span>`;
        }
        if (maxLane > 4) { const more = placed.filter((x) => x.lane > 4 && x.s <= d && x.en >= d).length; if (more) html += `<div class="more">他${more}件</div>`; }
        html += '</td>';
      }
      html += '</tr>';
    }
    wrap.innerHTML = html + '</table>';
    wrap.onclick = (e) => {
      const b = e.target.closest('[data-ev]'); if (b) return editEvent(S.store.get('events', b.dataset.ev));
      const td = e.target.closest('td[data-date]'); if (td && canEdit()) editEvent(null, { start: td.dataset.date });
    };
    return wrap;
  }
  function listOf(list, c, title) {
    const name = (id) => S.store.get('clients', id)?.name || '';
    const wrap = h(`<div class="list" style="margin-top:10px"><div class="section-h">${esc(title)}（${list.length}件）</div></div>`);
    for (const e of list.sort((a, b) => a.start.localeCompare(b.start))) {
      const t = eventType(c, e.type);
      wrap.appendChild(h(`<div class="item" data-ev="${e.id}"><span class="badge" style="background:${t.color};color:#fff">${esc(t.label)}</span>
        <div class="grow"><div class="title">${esc(name(e.clientId))} ${e.confirmed ? '<span class="badge ok">確定</span>' : '<span class="badge warn">予定</span>'} ${e.status === 'done' ? '<span class="badge">対応完了</span>' : ''}</div>
        <div class="sub">${fmtDate(e.start)}${e.time ? ' ' + esc(e.time) : ''}${t.period ? '〜' + (e.end ? fmtDate(e.end) : '終了日未定') : ''} ${esc(e.note || '')}</div></div><span>›</span></div>`));
    }
    if (!list.length) wrap.appendChild(h('<div class="empty">イベントはありません</div>'));
    wrap.onclick = (ev) => { const it = ev.target.closest('[data-ev]'); if (it) editEvent(S.store.get('events', it.dataset.ev)); };
    return wrap;
  }
  draw();
  if (params.focus) setTimeout(() => { const e = S.store.get('events', params.focus); if (e) editEvent(e); }, 50);
  return { update: draw };
}

/** イベントの登録・編集（シフトとの連動を含む） */
export async function editEvent(e0, preset = {}) {
  const c = { ...defaultSettings(), ...S.store.settings() };
  const isNew = !e0;
  const e = e0 ? { ...e0 } : { id: uid('e'), clientId: preset.clientId || null, type: preset.type || 'hospital', start: preset.start || today(), end: null, confirmed: true, note: '', status: 'open' };
  if (!e.clientId) { const x = await pickClient({ title: 'イベントを登録する利用者' }); if (!x) return; e.clientId = x.id; }
  const client = S.store.get('clients', e.clientId);
  const types = c.eventTypes.filter((t) => !t.hidden || t.key === e.type);
  const body = h(`<div class="stack">
    <div class="row"><b style="font-size:17px">${esc(client?.name || '')}</b><span class="badge">${CLIENT_STATUS[client?.status || 'active']}</span><a class="small right" href="#/shift?client=${e.clientId}">訪問予定</a></div>
    <div><div class="small muted">種類</div><div class="types"></div></div>
    <div><div class="small muted">確度</div><div class="conf"></div></div>
    <div class="grid2"><label class="field"><span class="l1">日付</span><input type="date" name="start" value="${e.start || ''}"></label>
      <label class="field endf"><span>終了日（空欄＝未定）</span><input type="date" name="end" value="${e.end || ''}"></label>
      <label class="field"><span>時間（任意）</span><input type="time" name="time" value="${e.time || ''}"></label>
      <label class="field"><span>対応状況</span><select name="status"><option value="open" ${e.status !== 'done' ? 'selected' : ''}>未完了</option><option value="done" ${e.status === 'done' ? 'selected' : ''}>対応完了</option></select></label></div>
    <label class="field"><span>メモ</span><input type="text" name="note" value="${esc(e.note || '')}"></label>
    ${e.source ? `<div class="small muted">元の文章：${esc(e.source)}</div>` : ''}
    <div class="hint small"></div></div>`);
  const updHint = () => {
    const t = eventType(c, e.type);
    $('.endf', body).classList.toggle('hidden', !t.period);
    $('.l1', body).textContent = t.period ? '開始日' : e.type === 'discharge' ? (e.confirmed ? '退院日（確定）' : '退院予定日') : e.type === 'resume' ? (e.confirmed ? '訪問再開日（確定）' : '訪問再開予定日') : '日付';
    let hint = '';
    if (t.suspend) hint = e.confirmed ? '保存すると、期間内の訪問予定を確認して一括で休止にできます（基本シフトは残ります）。' : '「予定」の段階では訪問予定は変更しません。確定したら「確定」に変更してください。';
    if (e.type === 'discharge') hint = '退院日と訪問再開日は別に管理します。保存後、訪問再開の調整候補を表示します。';
    if (e.type === 'resume') hint = e.confirmed ? '保存すると、休止中の予定の復元と基本シフトからの再生成を確認できます。' : '予定の段階では訪問予定は変更しません。';
    $('.hint', body).innerHTML = hint ? `<div class="infobox">${esc(hint)}</div>` : '';
  };
  $('.types', body).appendChild(chipGroup(types.map((t) => ({ value: t.key, label: t.label })), e.type, (v) => { e.type = v; updHint(); }));
  $('.conf', body).appendChild(chipGroup([{ value: true, label: '確定' }, { value: false, label: '予定（未確定）' }], !!e.confirmed, (v) => { e.confirmed = v; updHint(); }));
  updHint();
  if (!canEdit()) $$('input,select,button.chip', body).forEach((i) => { i.disabled = true; });
  openDialog({ title: isNew ? 'イベント登録' : 'イベント', body, wide: true, actions: !canEdit() ? [{ label: '閉じる' }] : [
    ...(isNew ? [] : [{ label: '削除', danger: true, onClick: async () => {
      if (!(await confirmDialog('イベントの削除', 'このイベントを削除しますか？（休止にした訪問予定は自動では戻しません）', { ok: '削除', danger: true }))) return false;
      await S.store.commit([{ c: 'events', id: e.id, data: null }], { label: 'イベント削除' });
    } }]),
    { label: 'キャンセル' },
    { label: '保存', primary: true, onClick: async () => {
      for (const i of $$('[name]', body)) e[i.name] = i.value || null;
      if (!eventType(c, e.type).period) e.end = null;
      if (!e.start) { toast('日付を入力してください', { error: true }); return false; }
      if (e.end && e.end < e.start) { toast('終了日は開始日以降にしてください', { error: true }); return false; }
      await saveEvent(e, e0);
    } },
  ] });
}

/** イベント保存とシフト連動（予定段階ではシフトを変更しない） */
export async function saveEvent(e, e0 = null) {
  const c = { ...defaultSettings(), ...S.store.settings() };
  const t = eventType(c, e.type);
  const client = S.store.get('clients', e.clientId);
  const ops = [{ c: 'events', id: e.id, data: e }];
  let newStatus = null;
  if (e.confirmed && e.status !== 'done') {
    if (e.type === 'hospital' && e.start <= addDays(today(), 0)) newStatus = 'hospital';
    if (e.type === 'pause' && e.start <= today()) newStatus = 'paused';
    if (e.type === 'discharge') newStatus = 'resume';
    if (e.type === 'end') newStatus = 'ended';
    if (e.type === 'new') newStatus = 'new';
  }
  if (e.type === 'resume' && e.confirmed) newStatus = e.start <= today() ? 'active' : 'resume';
  // 再開・退院の確定で、終了日未定の入院／休止イベントを閉じる
  if (e.confirmed && ['resume', 'discharge'].includes(e.type)) {
    for (const o of S.store.all('events').filter((x) => x.clientId === e.clientId && x.id !== e.id && eventType(c, x.type).suspend && x.confirmed && !x.end && x.start <= e.start)) {
      const endDate = e.type === 'discharge' && o.type === 'hospital' ? e.start : e.type === 'resume' ? addDays(e.start, -1) : null;
      if (endDate) ops.push({ c: 'events', id: o.id, data: { ...o, end: endDate < o.start ? o.start : endDate } });
    }
  }
  if (newStatus && client && client.status !== newStatus) ops.push({ c: 'clients', id: client.id, data: { ...client, status: newStatus } });
  await S.store.commit(ops, { label: `${t.label}登録（${client?.name || ''}）` });
  toast('保存しました');
  if (!e.confirmed || e.status === 'done') return;
  if (t.suspend) await suspendVisitsDialog({ clientId: e.clientId, from: e.start, to: e.end, eventId: e.id, reason: `${client?.name || ''}さん ${t.label}` });
  if (e.type === 'discharge') {
    const ok = await confirmDialog('訪問再開の調整', `${client?.name || ''}さんの退院（${fmtDate(e.start)}）を登録しました。\n訪問再開日は決まっていますか？`, { ok: '再開日を登録する', cancel: 'まだ決まっていない' });
    if (ok) editEvent(null, { clientId: e.clientId, type: 'resume', start: addDays(e.start, 1) });
    else toast('「再開予定」の利用者として未調整リストに表示します');
  }
  if (e.type === 'resume') await resumeVisitsDialog({ clientId: e.clientId, from: e.start });
  if (e.type === 'end') {
    const fut = S.store.all('visits').filter((v) => v.clientId === e.clientId && v.date >= e.start && ['scheduled', 'pending', 'paused'].includes(v.status));
    if (fut.length && await confirmDialog('利用終了', `${fmtDate(e.start)} 以降の訪問予定 ${fut.length} 件を「中止」にしますか？`, { ok: '中止にする' })) {
      const rules = S.store.all('rules').filter((r) => r.clientId === e.clientId && (!r.validTo || r.validTo >= e.start));
      await S.store.commit([...fut.map((v) => ({ c: 'visits', id: v.id, data: { ...v, status: 'cancelled', note: (v.note || '') + ' 利用終了' } })),
        ...rules.map((r) => ({ c: 'rules', id: r.id, data: { ...r, validTo: addDays(e.start, -1) } }))], { label: '利用終了に伴う中止' });
    }
  }
}
