// 訪問予定の変更操作（シフト画面・クイック登録・イベント連動から共通利用）
import { esc, uid, addDays, today, fmtDate, toMin, toHHMM, endTime, dow, WD } from './util.js';
import { checkVisit, makeCtx, generateVisits, describeRule, defaultSettings, VISIT_STATUS, activeSuspension } from './logic.js';
import { S, h, openDialog, confirmDialog, choiceDialog, toast } from './ui.js';

/** 確定済みの日に変更が入ったら「確定後変更あり」にする */
function dayOps(visitsBeforeAfter) {
  const dates = new Set();
  for (const [b, a] of visitsBeforeAfter) { if (b?.date) dates.add(b.date); if (a?.date) dates.add(a.date); }
  const ops = [];
  for (const d of dates) {
    const day = S.store.get('days', d);
    if (day && day.state === 'confirmed') ops.push({ c: 'days', id: d, data: { ...day, state: 'changed' } });
  }
  return ops;
}

/** 訪問予定の保存（重複・勤務条件の確認つき） */
export async function saveVisits(visits, { label, deletes = [], extraOps = [], skipCheck = false } = {}) {
  if (!skipCheck) {
    const ctx = makeCtx(S.store);
    // 保存後の状態で判定
    const changed = new Map(visits.map((v) => [v.id, v]));
    for (const id of deletes) changed.set(id, null);
    const merged = ctx.visits.filter((v) => !changed.has(v.id)).concat(visits);
    ctx.visits = merged;
    ctx.visitsByDate = new Map();
    for (const v of merged) { if (!v.date) continue; if (!ctx.visitsByDate.has(v.date)) ctx.visitsByDate.set(v.date, []); ctx.visitsByDate.get(v.date).push(v); }
    const problems = [];
    for (const v of visits) for (const i of checkVisit(v, ctx)) if (i.level !== 'info' && !['nostaff', 'notime', 'nodate'].includes(i.code)) problems.push({ v, i });
    if (problems.length) {
      const errors = problems.filter((p) => p.i.level === 'error');
      const body = h(`<div class="stack">
        <div class="${errors.length ? 'errbox' : 'warnbox'}">${errors.length ? '重大な重複・勤務条件違反があります。' : '注意が必要な点があります。'}内容を確認してください。</div>
        <div class="list">${problems.slice(0, 30).map((p) => `<div class="item"><span class="badge ${p.i.level === 'error' ? 'err' : 'warn'}">${p.i.level === 'error' ? '重大' : '注意'}</span>
          <div class="grow"><div class="title">${esc(ctx.clientName(p.v.clientId))} ${fmtDate(p.v.date)} ${p.v.start}〜 ${esc(ctx.staffName(p.v.staffId))}</div><div class="sub">${esc(p.i.msg)}</div></div></div>`).join('')}</div>
        ${errors.length ? '<label class="check"><input type="checkbox" class="ack"> 内容を確認したうえで保存する</label>' : ''}</div>`);
      const ok = await new Promise((resolve) => {
        openDialog({ title: '保存前の確認', body, actions: [
          { label: '戻って修正', onClick: () => resolve(false) },
          { label: 'このまま保存', danger: !!errors.length, primary: !errors.length, onClick: () => {
            if (errors.length && !body.querySelector('.ack').checked) { toast('確認のチェックを入れてください', { error: true }); return false; }
            resolve(true);
          } }], onClose: () => resolve(false) });
      });
      if (!ok) return false;
    }
  }
  const pairs = visits.map((v) => [S.store.get('visits', v.id), v]).concat(deletes.map((id) => [S.store.get('visits', id), null]));
  const ops = [...visits.map((v) => ({ c: 'visits', id: v.id, data: v })), ...deletes.map((id) => ({ c: 'visits', id, data: null })), ...extraOps];
  ops.push(...dayOps(pairs));
  await S.store.commit(ops, { label });
  return true;
}

const SCOPES = [
  { value: 'once', label: '今回のみ変更', sub: 'この日の訪問だけを変更します。基本シフトは変わりません。' },
  { value: 'period', label: '指定期間のみ変更', sub: '期間内の同じ定期訪問を変更します。基本シフトは変わりません。' },
  { value: 'future', label: '今回以降すべて変更', sub: 'この日以降の定期訪問を変更し、基本シフトもこの日から切り替えます。' },
  { value: 'rule', label: '基本シフトを変更', sub: '基本シフト自体を変更し、今日以降の自動生成分に反映します（個別に変更した予定は変えません）。' },
];

/**
 * 訪問の変更（時間・担当・長さ・日付）。定期訪問なら適用範囲を確認する。
 * changes: {staffId?, start?, duration?, date?, kind?, note?, status?}
 */
export async function changeVisit(v, changes, { label = '訪問変更', askScope = true } = {}) {
  const ruleChange = ['staffId', 'start', 'duration'].some((k) => k in changes && changes[k] !== v[k]);
  const dateChange = 'date' in changes && changes.date !== v.date;
  const rule = v.ruleId ? S.store.get('rules', v.ruleId) : null;
  let scope = 'once';
  if (askScope && rule && ruleChange && !dateChange && rule.active !== false) {
    scope = await choiceDialog('変更の範囲', `${S.store.get('clients', v.clientId)?.name || ''} さんの定期訪問（${describeRule(rule)}）を変更します。`, SCOPES);
    if (!scope) return false;
  }
  const patch = (x) => {
    const n = { ...x, ...changes };
    if (dateChange || ruleChange) {
      if (!x.movedFrom && (x.origin === 'generated' || x.ruleId)) n.movedFrom = { date: x.date, start: x.start, staffId: x.staffId };
      n.origin = x.origin === 'manual' ? 'manual' : 'moved';
    }
    if (n.staffId && n.start && n.date && n.status === 'pending') n.status = 'scheduled';
    return n;
  };
  if (scope === 'once') {
    const nv = patch(v);
    if (dateChange && v.date) nv.note = (v.note ? v.note + ' ' : '') + `（${fmtDate(v.date)}から振替）`;
    return saveVisits([nv], { label });
  }
  const ruleFields = {}; for (const k of ['staffId', 'start', 'duration']) if (k in changes) ruleFields[k] = changes[k];
  const all = S.store.all('visits').filter((x) => x.ruleId === rule.id && x.status !== 'cancelled');
  if (scope === 'period') {
    const to = await askDate('期間の終了日', addDays(v.date, 28));
    if (!to) return false;
    const targets = all.filter((x) => x.date >= v.date && x.date <= to && x.origin === 'generated' || x.id === v.id);
    return saveVisits(targets.map((x) => ({ ...x, ...ruleFields, note: x.note })), { label: `${label}（${fmtDate(v.date)}〜${fmtDate(to)}）` });
  }
  if (scope === 'future') {
    const newRule = { ...rule, ...ruleFields, id: uid('r'), validFrom: v.date, splitFrom: rule.id };
    const oldRule = { ...rule, validTo: addDays(v.date, -1) };
    const targets = all.filter((x) => x.date >= v.date && (x.origin === 'generated' || x.id === v.id));
    return saveVisits(targets.map((x) => ({ ...x, ...ruleFields, ruleId: newRule.id })), {
      label: `${label}（${fmtDate(v.date)}以降）`, extraOps: [{ c: 'rules', id: oldRule.id, data: oldRule }, { c: 'rules', id: newRule.id, data: newRule }],
    });
  }
  if (scope === 'rule') {
    const t = today();
    const targets = all.filter((x) => (x.date >= t && x.origin === 'generated') || x.id === v.id);
    return saveVisits(targets.map((x) => ({ ...x, ...ruleFields })), { label: `基本シフト変更`, extraOps: [{ c: 'rules', id: rule.id, data: { ...rule, ...ruleFields } }] });
  }
  return false;
}

export function askDate(title, value) {
  return new Promise((resolve) => {
    const body = h(`<div><input type="date" value="${value || ''}" style="width:100%"></div>`);
    openDialog({ title, body, actions: [{ label: 'キャンセル', onClick: () => resolve(null) }, { label: '決定', primary: true, onClick: () => resolve(body.querySelector('input').value || null) }], onClose: () => resolve(null) });
  });
}

/** 期間内の訪問を一括休止（事前に対象を確認） */
export async function suspendVisitsDialog({ clientId, from, to, eventId, reason }) {
  const targets = S.store.all('visits').filter((v) => v.clientId === clientId && v.date && v.date >= from && (!to || v.date <= to) && ['scheduled', 'pending'].includes(v.status))
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  if (!targets.length) { toast('対象期間に訪問予定はありません（基本シフトは保持されています）'); return true; }
  const ctx = makeCtx(S.store);
  const body = h(`<div class="stack"><p style="margin:0">${esc(reason)}：${fmtDate(from)}〜${to ? fmtDate(to) : '未定'} の訪問予定 ${targets.length} 件を休止にします。基本シフトは削除されません。</p>
    <div class="list" style="max-height:45vh;overflow:auto">${targets.map((v) => `<label class="item"><input type="checkbox" checked data-id="${v.id}"><span class="grow">${fmtDate(v.date)} ${v.start || '時間未定'} ${esc(ctx.staffName(v.staffId))}</span></label>`).join('')}</div></div>`);
  return new Promise((resolve) => {
    openDialog({ title: '訪問予定の一括休止', body, actions: [
      { label: '今はしない', onClick: () => resolve(false) },
      { label: '選択した予定を休止', primary: true, onClick: async () => {
        const ids = new Set([...body.querySelectorAll('input:checked')].map((i) => i.dataset.id));
        const vs = targets.filter((v) => ids.has(v.id)).map((v) => ({ ...v, status: 'paused', pausedBy: eventId || null, pausedPrev: v.status }));
        await saveVisits(vs, { label: `${reason}による一括休止（${vs.length}件）`, skipCheck: true });
        toast(`${vs.length} 件を休止にしました`);
        resolve(true);
      } }], onClose: () => resolve(false) });
  });
}

/** 訪問再開：休止中の予定を戻し、必要なら基本シフトから再生成（空き状況を確認） */
export async function resumeVisitsDialog({ clientId, from }) {
  const st = { ...defaultSettings(), ...S.store.settings() };
  const paused = S.store.all('visits').filter((v) => v.clientId === clientId && v.date >= from && v.status === 'paused').sort((a, b) => a.date.localeCompare(b.date));
  const rules = S.store.all('rules').filter((r) => r.clientId === clientId && r.active !== false && (!r.validTo || r.validTo >= from));
  const to = addDays(from, 27);
  // 休止中の予定を戻した後の状態で、生成されていない分を補う
  const events = S.store.all('events').filter((e) => !(e.clientId === clientId && e.start <= from && (!e.end || e.end >= from)));
  const gen = generateVisits({ rules, from, to, visits: S.store.all('visits'), events, clients: S.store.all('clients'), settings: st });
  const ctx = makeCtx(S.store);
  const restored = paused.map((v) => ({ ...v, status: v.staffId && v.start ? 'scheduled' : 'pending', pausedBy: null }));
  const all = [...restored, ...gen.create];
  const genIds = new Set(gen.create.map((v) => v.id));
  const tmpCtx = makeCtx(S.store);
  tmpCtx.events = events;
  const issues = new Map(all.map((v) => [v.id, checkVisit(v, tmpCtx).filter((i) => i.level === 'error' && i.code !== 'suspended')]));
  const body = h(`<div class="stack">
    <div class="infobox small">以前の基本シフト：${rules.map((r) => esc(describeRule(r)) + '（' + esc(ctx.staffName(r.staffId)) + '）').join('、') || 'なし'}</div>
    <p style="margin:0">${fmtDate(from)} から再開する予定（${all.length}件）。スタッフの空き状況を確認し、問題のある予定はチェックを外すか、後でシフト画面で調整してください。</p>
    <div class="list" style="max-height:45vh;overflow:auto">${all.sort((a, b) => a.date.localeCompare(b.date)).map((v) => {
      const is = issues.get(v.id);
      return `<label class="item"><input type="checkbox" ${is.length ? '' : 'checked'} data-id="${v.id}"><div class="grow"><div>${fmtDate(v.date)} ${v.start || ''} ${esc(ctx.staffName(v.staffId))} ${genIds.has(v.id) ? '<span class="badge info">基本シフトから</span>' : ''}</div>
      ${is.length ? `<div class="sub" style="color:var(--danger)">⚠ ${esc(is.map((i) => i.msg).join(' / '))}</div>` : ''}</div></label>`;
    }).join('') || '<div class="empty">戻す予定はありません。基本シフトを登録してください。</div>'}</div>
    <label class="check"><input type="checkbox" class="unchecked-pending" checked> チェックを外した予定は「未調整」として残す</label></div>`);
  return new Promise((resolve) => {
    openDialog({ title: '訪問再開の調整', body, wide: true, actions: [
      { label: 'キャンセル', onClick: () => resolve(false) },
      { label: '再開を反映', primary: true, onClick: async () => {
        const ids = new Set([...body.querySelectorAll('input[data-id]:checked')].map((i) => i.dataset.id));
        const keepPending = body.querySelector('.unchecked-pending').checked;
        const out = [];
        for (const v of all) {
          if (ids.has(v.id)) out.push(v);
          else if (keepPending) out.push({ ...v, status: 'pending', note: (v.note || '') + ' 再開時に要調整' });
        }
        await saveVisits(out, { label: '訪問再開', skipCheck: true });
        toast('再開を反映しました');
        resolve(true);
      } }], onClose: () => resolve(false) });
  });
}

export function visitTitle(v) {
  const c = S.store.get('clients', v.clientId);
  return `${c?.name || '（不明）'} ${fmtDate(v.date)} ${v.start || '時間未定'}${v.start ? '〜' + endTime(v.start, v.duration) : ''}`;
}
