// 未調整・未反映リスト／メモ・対応状況管理
import { esc, today, addDays, fmtDate, fmtDateTime, uid, byKana } from '../util.js';
import { checkVisit, makeCtx, MEMO_STATUS, MEMO_OPEN, eventType, defaultSettings, CLIENT_STATUS, VISIT_STATUS } from '../logic.js';
import { S, h, $, $$, toast, showError, openDialog, confirmDialog, pickClient, chipGroup, canEdit } from '../ui.js';
import { openVisit } from './shift.js';
import { editEvent } from './events.js';
import { prefillFromParsed } from './quick.js';

let filter = 'all';
export function render(main) {
  const root = h(`<div class="page"></div>`);
  main.appendChild(root);
  const draw = () => {
    const ctx = makeCtx(S.store);
    const cfg = ctx.settings;
    const t = today();
    const visits = S.store.all('visits');
    const groups = [];
    const pend = visits.filter((v) => v.status === 'pending');
    groups.push({ key: 'nostaff', title: '担当スタッフ未定', items: pend.filter((v) => !v.staffId && v.date).map((v) => vItem(v, ctx)) });
    groups.push({ key: 'notime', title: '訪問日時未定', items: pend.filter((v) => v.staffId && (!v.start || !v.date) || (!v.date && !v.staffId)).map((v) => vItem(v, ctx)) });
    groups.push({ key: 'transfer', title: '振替先未定・その他の未調整', items: pend.filter((v) => v.date && v.start && v.staffId).map((v) => vItem(v, ctx)) });
    // 重複（今後14日）
    const dup = [];
    for (let d = t; d <= addDays(t, 14); d = addDays(d, 1)) for (const v of ctx.visitsByDate.get(d) || []) {
      const iss = checkVisit(v, ctx).filter((i) => i.level === 'error');
      if (iss.length) dup.push({ ...vItem(v, ctx), sub: iss.map((i) => i.msg).join(' / ') });
    }
    groups.push({ key: 'dup', title: '重複・勤務条件違反（今後14日）', items: dup });
    const memos = S.store.all('memos');
    const openMemos = memos.filter((m) => MEMO_OPEN.includes(m.status));
    groups.push({ key: 'memo', title: 'スケジュール未反映のメモ', items: openMemos.sort((a, b) => (a.due || '9').localeCompare(b.due || '9') || b.createdAt.localeCompare(a.createdAt)).map((m) => mItem(m, ctx)) });
    groups.push({ key: 'overdue', title: '対応期限超過', items: openMemos.filter((m) => m.due && m.due < t).map((m) => mItem(m, ctx)) });
    const clients = S.store.all('clients');
    const ev = S.store.all('events').filter((e) => e.status !== 'done' && e.status !== 'cancelled');
    groups.push({ key: 'hosp', title: '入院中・休止中の利用者', items: clients.filter((c) => ['hospital', 'paused'].includes(c.status)).sort(byKana).map((c) => cItem(c, ev, cfg)) });
    groups.push({ key: 'discharge', title: '退院予定の利用者', items: ev.filter((e) => e.type === 'discharge' && e.start >= addDays(t, -3)).map((e) => eItem(e, ctx)) });
    const resumeEv = ev.filter((e) => e.type === 'resume' && (!e.confirmed || e.start >= t)).map((e) => eItem(e, ctx));
    const resumeUndecided = clients.filter((c) => c.status === 'resume' && !ev.some((e) => e.clientId === c.id && e.type === 'resume')).map((c) => ({ ...cItem(c, ev, cfg), sub: '訪問再開日が未定です' }));
    groups.push({ key: 'resume', title: '訪問再開予定・再開日未定', items: [...resumeUndecided, ...resumeEv] });
    groups.push({ key: 'planned', title: '予定（未確定）の情報', items: ev.filter((e) => !e.confirmed && e.type !== 'discharge' && e.type !== 'resume').map((e) => eItem(e, ctx)) });

    root.innerHTML = '';
    root.appendChild(h(`<div class="row" style="margin-bottom:10px"><h2>未調整・未反映リスト</h2>${canEdit() ? '<button class="btn right" data-a="memo">＋ メモ追加</button>' : ''}<button class="btn" data-a="allmemos">メモ一覧（全件）</button></div>`));
    const chips = h(`<div class="chips" style="margin-bottom:10px"><button class="chip sm ${filter === 'all' ? 'on' : ''}" data-f="all">すべて</button>${groups.map((g) => `<button class="chip sm ${filter === g.key ? 'on' : ''}" data-f="${g.key}">${esc(g.title)} ${g.items.length ? `<span class="badge ${['dup', 'overdue'].includes(g.key) ? 'err' : 'warn'}">${g.items.length}</span>` : ''}</button>`).join('')}</div>`);
    root.appendChild(chips);
    for (const g of groups) {
      if (filter !== 'all' && filter !== g.key) continue;
      if (filter === 'all' && !g.items.length) continue;
      const sec = h(`<div class="list" style="margin-bottom:12px"><div class="section-h">${esc(g.title)}（${g.items.length}）</div></div>`);
      for (const it of g.items) sec.appendChild(h(`<div class="item" data-k="${it.kind}" data-id="${it.id}">${it.badge || ''}<div class="grow"><div class="title">${esc(it.title)}</div><div class="sub">${esc(it.sub || '')}</div></div>${it.extra || ''}<span>›</span></div>`));
      if (!g.items.length) sec.appendChild(h('<div class="empty">ありません</div>'));
      root.appendChild(sec);
    }
    if (filter === 'all' && groups.every((g) => !g.items.length)) root.appendChild(h('<div class="okbox">未調整・未反映の項目はありません</div>'));
    root.onclick = (e) => {
      const f = e.target.closest('[data-f]'); if (f) { filter = f.dataset.f; return draw(); }
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'memo') return editMemo(null);
      if (a === 'allmemos') return memoList();
      const it = e.target.closest('.item[data-k]'); if (!it) return;
      const k = it.dataset.k, id = it.dataset.id;
      if (k === 'visit') openVisit(S.store.get('visits', id));
      else if (k === 'memo') editMemo(S.store.get('memos', id));
      else if (k === 'event') editEvent(S.store.get('events', id));
      else if (k === 'client') S.app.navigate(`#/shift?client=${id}`);
    };
  };
  draw();
  return { update: draw };
}
function vItem(v, ctx) {
  return { kind: 'visit', id: v.id, badge: `<span class="badge warn">${VISIT_STATUS[v.status]}</span>`, title: `${ctx.clientName(v.clientId)}　${fmtDate(v.date)} ${v.start || '時間未定'}`, sub: `${ctx.staffName(v.staffId)} ${v.duration}分 ${v.note || ''}` };
}
function mItem(m, ctx) {
  const pr = { high: '<span class="badge err">高</span>', normal: '', low: '<span class="badge">低</span>' }[m.priority || 'normal'];
  return { kind: 'memo', id: m.id, badge: `<span class="badge ${m.status === 'unread' ? 'err' : 'warn'}">${MEMO_STATUS[m.status]}</span>${pr}`, title: `${m.clientId ? ctx.clientName(m.clientId) + '：' : ''}${m.text.slice(0, 60)}`,
    sub: `${fmtDateTime(m.createdAt)} ${m.by || ''}${m.due ? ' ・期限 ' + fmtDate(m.due) : ''}${m.assignee ? ' ・担当 ' + m.assignee : ''}` };
}
function eItem(e, ctx) {
  const t = eventType(ctx.settings, e.type);
  return { kind: 'event', id: e.id, badge: `<span class="badge" style="background:${t.color};color:#fff">${esc(t.label)}</span>`, title: `${ctx.clientName(e.clientId)}　${fmtDate(e.start)}${e.end ? '〜' + fmtDate(e.end) : ''}`, sub: `${e.confirmed ? '確定' : '予定（未確定）'} ${e.note || ''}` };
}
function cItem(c, ev, cfg) {
  const e = ev.filter((x) => x.clientId === c.id && eventType(cfg, x.type).suspend).sort((a, b) => b.start.localeCompare(a.start))[0];
  return { kind: 'client', id: c.id, badge: `<span class="badge warn">${CLIENT_STATUS[c.status]}</span>`, title: c.name, sub: e ? `${eventType(cfg, e.type).label} ${fmtDate(e.start)}〜${e.end ? fmtDate(e.end) : '未定'}${e.lastChecked ? ' ・最終確認 ' + fmtDate(e.lastChecked) : ''}` : '' };
}

export function editMemo(m0) {
  const isNew = !m0;
  const m = m0 ? { ...m0 } : { id: uid('m'), clientId: null, text: '', status: 'unread', priority: 'normal', source: 'manual', createdAt: new Date().toISOString(), by: S.user.name };
  const ctx = makeCtx(S.store);
  const body = h(`<div class="stack">
    <div class="row"><button class="btn sm pc">${m.clientId ? '利用者：' + esc(ctx.clientName(m.clientId)) : '利用者を選択（任意）'}</button>
      ${m.clientId ? `<a class="small" href="#/shift?client=${m.clientId}">訪問予定へ</a><a class="small" href="#/clients?id=${m.clientId}">利用者情報へ</a>` : ''}</div>
    <label class="field"><span>内容</span><textarea name="text">${esc(m.text)}</textarea></label>
    ${m.original && m.original !== m.text ? `<div class="small muted">元の文章：${esc(m.original)}</div>` : ''}
    <div><div class="small muted">対応状況</div><div class="st"></div></div>
    <div class="grid2"><label class="field"><span>対応期限</span><input type="date" name="due" value="${m.due || ''}"></label>
      <label class="field"><span>担当者</span><input type="text" name="assignee" value="${esc(m.assignee || '')}"></label>
      <label class="field"><span>優先度</span><select name="priority"><option value="high" ${m.priority === 'high' ? 'selected' : ''}>高</option><option value="normal" ${m.priority === 'normal' ? 'selected' : ''}>通常</option><option value="low" ${m.priority === 'low' ? 'selected' : ''}>低</option></select></label></div>
    ${m.before || m.after ? `<div class="small"><b>反映前後の比較</b><div class="diff-del">変更前：${m.before ? esc(`${fmtDate(m.before.date)} ${m.before.start || ''} ${ctx.staffName(m.before.staffId)} [${VISIT_STATUS[m.before.status]}]`) : '—'}</div><div class="diff-add">変更後：${m.after ? esc(`${fmtDate(m.after.date)} ${m.after.start || ''} ${ctx.staffName(m.after.staffId)} [${VISIT_STATUS[m.after.status]}]`) : '—'}</div></div>` : ''}
    ${!isNew ? `<div class="small muted">登録：${fmtDateTime(m.createdAt)} ${esc(m.by || '')}</div>` : ''}</div>`);
  $('.st', body).appendChild(chipGroup(Object.entries(MEMO_STATUS).map(([k, v]) => ({ value: k, label: v })), m.status, (v) => { m.status = v; }));
  $('.pc', body).onclick = async () => { const c = await pickClient(); if (c) { m.clientId = c.id; $('.pc', body).textContent = '利用者：' + c.name; } };
  if (!canEdit()) $$('input,select,textarea,button', body).forEach((i) => { i.disabled = true; });
  const acts = !canEdit() ? [{ label: '閉じる' }] : [
    ...(isNew ? [] : [{ label: '削除', danger: true, onClick: async () => { if (!(await confirmDialog('メモの削除', 'このメモを削除しますか？', { ok: '削除', danger: true }))) return false; await S.store.commit([{ c: 'memos', id: m.id, data: null }], { label: 'メモ削除' }); } }]),
    ...(isNew || !m.clientId || !MEMO_OPEN.includes(m.status) ? [] : [{ label: 'シフトに反映（クイック登録）', onClick: async () => {
      const draft = prefillFromParsed({ clientId: m.clientId, type: m.parsed?.type || null, text: m.original || m.text, dates: m.parsed?.dates || [], times: m.parsed?.times || [] });
      draft.memoId = m.id;
      localStorage.setItem('houmon-shift-quick-draft', JSON.stringify(draft));
      await S.store.commit([{ c: 'memos', id: m.id, data: { ...m, status: 'adjusting' } }], { label: 'メモ調整中' });
      location.hash = '#/quick?tab=select&r=' + Date.now();
    } }]),
    { label: 'キャンセル' },
    { label: '保存', primary: true, onClick: async () => {
      for (const i of $$('[name]', body)) m[i.name] = i.value;
      if (!m.text.trim()) { toast('内容を入力してください', { error: true }); return false; }
      await S.store.commit([{ c: 'memos', id: m.id, data: m }], { label: isNew ? 'メモ追加' : 'メモ更新' });
    } }];
  openDialog({ title: isNew ? 'メモの追加' : 'メモ', body, wide: true, actions: acts });
}

function memoList() {
  const ctx = makeCtx(S.store);
  let st = '';
  const body = h(`<div class="stack"><div class="chips"></div><div class="list" style="max-height:60vh;overflow:auto"></div></div>`);
  const draw = () => {
    const list = S.store.all('memos').filter((m) => !st || m.status === st).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    $('.list', body).innerHTML = list.map((m) => { const it = mItem(m, ctx); return `<div class="item" data-id="${m.id}">${it.badge}<div class="grow"><div class="title">${esc(it.title)}</div><div class="sub">${esc(it.sub)}</div></div></div>`; }).join('') || '<div class="empty">メモはありません</div>';
  };
  $('.chips', body).appendChild(chipGroup([{ value: '', label: 'すべて' }, ...Object.entries(MEMO_STATUS).map(([k, v]) => ({ value: k, label: v }))], '', (v) => { st = v; draw(); }));
  draw();
  const d = openDialog({ title: 'メモ一覧', body, wide: true });
  $('.list', body).onclick = (e) => { const it = e.target.closest('[data-id]'); if (it) { d.close(); editMemo(S.store.get('memos', it.dataset.id)); } };
}
