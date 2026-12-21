// 業務ロジック（画面に依存しない純粋関数。node のテストからも利用）
import { dow, addDays, startOfWeek, nthWeekdayOfMonth, diffDays, toMin, toHHMM, overlaps, holidayName, uid,
  cleanName, nameKey, isKanaOnly, hiraToKata, kataToHira, normSearch, parseYmd, ymd, WD } from './util.js';

// ---------- 初期設定値 ----------
export const EVENT_TYPES = [
  { key: 'hospital', label: '入院', color: '#d9534f', period: true, suspend: true },
  { key: 'discharge', label: '退院', color: '#2e8b57', period: false },
  { key: 'pause', label: '訪問休止', color: '#8a6d3b', period: true, suspend: true },
  { key: 'resume', label: '訪問再開', color: '#1f77b4', period: false },
  { key: 'short', label: 'ショートステイ', color: '#9467bd', period: true, suspend: true },
  { key: 'respite', label: 'レスパイト', color: '#c45ab3', period: true, suspend: true },
  { key: 'hospital_visit', label: '病院受診', color: '#17a2b8', period: false },
  { key: 'conference', label: '担当者会議', color: '#e67e22', period: false },
  { key: 'contract', label: '契約', color: '#6c757d', period: false },
  { key: 'first', label: '初回訪問', color: '#20a060', period: false },
  { key: 'new', label: '新規利用', color: '#20a060', period: false },
  { key: 'end', label: '利用終了', color: '#343a40', period: false },
  { key: 'other', label: 'その他', color: '#7f8c8d', period: false },
];
export const CHANGE_TYPES = [
  { key: 'time_change', label: '時間変更' },
  { key: 'date_change', label: '日付変更' },
  { key: 'transfer', label: '振替' },
  { key: 'staff_change', label: '担当スタッフ変更' },
  { key: 'cancel_once', label: '今回のみ休み' },
];
export const QUICK_ORDER = ['hospital', 'discharge', 'pause', 'resume', 'time_change', 'date_change', 'transfer', 'cancel_once', 'staff_change',
  'new', 'end', 'short', 'respite', 'hospital_visit', 'conference', 'contract', 'first', 'other'];
export const CLIENT_STATUS = { active: '利用中', hospital: '入院中', paused: '休止中', resume: '再開予定', new: '新規', ended: '利用終了' };
export const VISIT_STATUS = { scheduled: '予定', paused: '休止', cancelled: '中止', pending: '未調整' };
export const MEMO_STATUS = { unread: '未確認', checked: '確認済み', adjusting: '調整中', applied: '反映済み', hold: '保留', done: '対応完了', none: '対応不要' };
export const MEMO_OPEN = ['unread', 'checked', 'adjusting', 'hold'];
export const DAY_STATUS = { draft: '作成中', adjusting: '調整中', confirmed: '確定済み', changed: '確定後変更あり' };
export const JOBS = ['看護師', '准看護師', '保健師', 'PT', 'OT', 'ST', '事務', 'その他'];
export const jobCategory = (job) => (['看護師', '准看護師', '保健師'].includes(job) ? 'nurse' : ['PT', 'OT', 'ST'].includes(job) ? 'rehab' : 'other');
export const CATEGORY_LABEL = { nurse: '看護', rehab: 'リハ', other: 'その他' };
export const FREQ = { weekly: '毎週', biweekly: '隔週', monthly_nth: '毎月第n週', irregular: '不定期' };

export function defaultSettings() {
  return {
    id: 'main', officeName: '', dayStart: '08:00', dayEnd: '20:00', slot: 10, colWidth: 104, pxPerMin: 1.3, weekStart: 1,
    durations: [20, 30, 40, 60, 90], defaultDuration: 40,
    eventTypes: EVENT_TYPES.map((t, i) => ({ ...t, hidden: false, order: i })),
    quickTypes: QUICK_ORDER.map((k, i) => ({ key: k, hidden: false, order: i })),
    excludeHolidays: false, voiceAllowed: false, wizardStep: 0, wizardDone: false,
    print: { paper: 'A3', orientation: 'portrait', fit: true, fontSize: 9, color: true, from: '08:00', to: '19:30', colWidth: 0 },
    templates: ['家族より連絡', '本人より連絡', 'ケアマネより連絡', '時間は追って連絡', '担当者調整中'],
    checkIntervalDays: 7,
  };
}
export function typeLabel(settings, key) {
  return (settings.eventTypes || EVENT_TYPES).find((t) => t.key === key)?.label || CHANGE_TYPES.find((t) => t.key === key)?.label || key;
}
export function eventType(settings, key) {
  return (settings.eventTypes || EVENT_TYPES).find((t) => t.key === key) || EVENT_TYPES.find((t) => t.key === key) || { key, label: key, color: '#7f8c8d' };
}
export const isSuspendType = (settings, key) => !!eventType(settings, key).suspend;

// ---------- 基本シフト（定期訪問ルール） ----------
export function ruleOccursOn(rule, date) {
  if (rule.active === false) return false;
  if (rule.validFrom && date < rule.validFrom) return false;
  if (rule.validTo && date > rule.validTo) return false;
  if (!(rule.weekdays || []).includes(dow(date))) return false;
  switch (rule.freq || 'weekly') {
    case 'weekly': return true;
    case 'biweekly': {
      const anchor = rule.anchorDate || rule.validFrom || '2026-01-05';
      return Math.abs(diffDays(startOfWeek(anchor), startOfWeek(date)) / 7) % 2 === 0;
    }
    case 'monthly_nth': return (rule.nths || []).includes(nthWeekdayOfMonth(date));
    default: return false; // 不定期は自動生成しない
  }
}
export function describeRule(rule) {
  const days = (rule.weekdays || []).slice().sort().map((d) => WD[d]).join('・');
  let f = FREQ[rule.freq || 'weekly'];
  if (rule.freq === 'monthly_nth') f = `毎月第${(rule.nths || []).join('・')}`;
  let s = `${f} ${days}曜 ${rule.start || ''}〜${rule.start ? toHHMM(toMin(rule.start) + Number(rule.duration || 0)) : ''}`;
  if (rule.validFrom || rule.validTo) s += `（${rule.validFrom || ''}〜${rule.validTo || ''}）`;
  return s;
}

// 有効な休止系イベント（入院・休止・ショート・レスパイト。確定のみ）
export function activeSuspension(clientId, date, events, settings) {
  return events.find((e) => e.clientId === clientId && e.confirmed && isSuspendType(settings, e.type) && e.status !== 'cancelled'
    && e.start <= date && (!e.end || date <= e.end)) || null;
}

/** 基本シフトから日別の訪問予定を生成 */
export function generateVisits({ rules, from, to, visits, events, clients, settings, ruleIds }) {
  const existing = new Set(visits.filter((v) => v.ruleId).map((v) => v.ruleId + '|' + v.origDate));
  const clientMap = new Map(clients.map((c) => [c.id, c]));
  const create = []; const skipped = { existing: 0, holiday: 0, ended: 0 }; let paused = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const hol = holidayName(d);
    for (const r of rules) {
      if (ruleIds && !ruleIds.includes(r.id)) continue;
      if (!ruleOccursOn(r, d)) continue;
      if (existing.has(r.id + '|' + d)) { skipped.existing++; continue; }
      const c = clientMap.get(r.clientId);
      if (!c || c.status === 'ended') { skipped.ended++; continue; }
      if (hol && settings.excludeHolidays && !r.includeHolidays) { skipped.holiday++; continue; }
      const sus = activeSuspension(r.clientId, d, events, settings);
      const v = { id: uid('v'), clientId: r.clientId, staffId: r.staffId || null, date: d, origDate: d, start: r.start || null, duration: Number(r.duration) || 40,
        ruleId: r.id, kind: r.kind || '', note: '', status: r.staffId && r.start ? 'scheduled' : 'pending', origin: 'generated' };
      if (sus) { v.status = 'paused'; v.pausedBy = sus.id; paused++; }
      create.push(v);
    }
  }
  return { create, skipped, paused };
}

// ---------- 勤務・重複チェック ----------
export function staffWorks(staff, date) {
  if (!staff) return false;
  if ((staff.offDates || []).includes(date)) return false;
  if (staff.workDays && staff.workDays.length) return staff.workDays.includes(dow(date));
  return true;
}
export function visitRange(v) { const s = toMin(v.start); return [s, s + Number(v.duration || 0)]; }

/** 訪問1件の問題点を列挙。level: error（確認なしに確定不可）/ warn / info */
export function checkVisit(v, ctx) {
  const issues = [];
  if (v.status !== 'scheduled') return issues;
  if (!v.date) issues.push({ level: 'warn', code: 'nodate', msg: '訪問日が未定です' });
  if (!v.start) issues.push({ level: 'warn', code: 'notime', msg: '開始時間が未定です' });
  if (!v.staffId) issues.push({ level: 'warn', code: 'nostaff', msg: '担当スタッフが未定です' });
  if (!v.date || !v.start) return issues;
  const [s, e] = visitRange(v);
  const sameDay = ctx.visitsByDate ? (ctx.visitsByDate.get(v.date) || []) : ctx.visits.filter((x) => x.date === v.date);
  for (const o of sameDay) {
    if (o.id === v.id || o.status !== 'scheduled' || !o.start) continue;
    const [os, oe] = visitRange(o);
    if (!overlaps(s, e, os, oe)) continue;
    if (v.staffId && o.staffId === v.staffId) issues.push({ level: 'error', code: 'staff_overlap', msg: `スタッフの訪問が重複（${ctx.clientName(o.clientId)} ${o.start}〜）`, other: o.id });
    if (o.clientId === v.clientId) issues.push({ level: 'error', code: 'client_overlap', msg: `利用者の予定が重複（${ctx.staffName(o.staffId)} ${o.start}〜）`, other: o.id });
  }
  const st = v.staffId ? ctx.staffMap.get(v.staffId) : null;
  if (st) {
    if (!staffWorks(st, v.date)) issues.push({ level: 'error', code: 'off', msg: `${st.name}さんの休日です` });
    else {
      if (st.start && st.end && (s < toMin(st.start) || e > toMin(st.end))) issues.push({ level: 'error', code: 'outside', msg: `勤務時間外です（${st.start}〜${st.end}）` });
      if (st.breakStart && st.breakEnd && overlaps(s, e, toMin(st.breakStart), toMin(st.breakEnd))) issues.push({ level: 'warn', code: 'break', msg: `休憩時間と重なっています（${st.breakStart}〜${st.breakEnd}）` });
    }
  }
  const c = ctx.clientMap.get(v.clientId);
  if (c) {
    const sus = activeSuspension(c.id, v.date, ctx.events, ctx.settings);
    if (sus) issues.push({ level: 'error', code: 'suspended', msg: `${eventType(ctx.settings, sus.type).label}期間中です` });
    if (c.status === 'ended') issues.push({ level: 'error', code: 'ended', msg: '利用終了の利用者です' });
    if (c.designatedStaffId && v.staffId && c.designatedStaffId !== v.staffId) issues.push({ level: 'warn', code: 'designated', msg: `スタッフ指定あり（${ctx.staffName(c.designatedStaffId)}）` });
    if (c.prefTime === 'am' && e > 12 * 60) issues.push({ level: 'info', code: 'pref', msg: '午前希望の利用者です' });
    if (c.prefTime === 'pm' && s < 12 * 60) issues.push({ level: 'info', code: 'pref', msg: '午後希望の利用者です' });
    if ((c.ngDays || []).includes(dow(v.date))) issues.push({ level: 'warn', code: 'ngday', msg: `${WD[dow(v.date)]}曜は訪問不可の利用者です` });
    if (st && c.jobType && c.jobType !== 'any' && jobCategory(st.job) !== c.jobType && jobCategory(st.job) !== 'other') issues.push({ level: 'warn', code: 'job', msg: `担当職種が異なります（${CATEGORY_LABEL[c.jobType]}）` });
  }
  return issues;
}
export function makeCtx(store) {
  const staffMap = new Map(store.all('staff').map((s) => [s.id, s]));
  const clientMap = new Map(store.all('clients').map((c) => [c.id, c]));
  const visits = store.all('visits');
  const visitsByDate = new Map();
  for (const v of visits) { if (!v.date) continue; if (!visitsByDate.has(v.date)) visitsByDate.set(v.date, []); visitsByDate.get(v.date).push(v); }
  return {
    staffMap, clientMap, visits, visitsByDate, events: store.all('events'), settings: { ...defaultSettings(), ...store.settings() },
    clientName: (id) => clientMap.get(id)?.name || '（不明）', staffName: (id) => staffMap.get(id)?.name || '未定',
  };
}

/** 空き時間の候補。必要な情報が不足するスタッフは「要確認」として返す */
export function findSlots({ date, duration, staffList, ctx, preferred, excludeVisitId, clientId, step = 10 }) {
  const out = [];
  const dayVisits = (ctx.visitsByDate.get(date) || []).filter((v) => v.status === 'scheduled' && v.start && v.id !== excludeVisitId);
  const clientBusy = dayVisits.filter((v) => v.clientId === clientId).map(visitRange);
  for (const st of staffList) {
    if (!staffWorks(st, date)) continue;
    const unknown = !st.start || !st.end;
    const ws = toMin(st.start || '08:30'), we = toMin(st.end || '17:30');
    const busy = dayVisits.filter((v) => v.staffId === st.id).map(visitRange);
    if (st.breakStart && st.breakEnd) busy.push([toMin(st.breakStart), toMin(st.breakEnd)]);
    for (let t = Math.ceil(ws / step) * step; t + duration <= we; t += step) {
      if (busy.some(([a, b]) => overlaps(t, t + duration, a, b))) continue;
      if (clientBusy.some(([a, b]) => overlaps(t, t + duration, a, b))) continue;
      out.push({ staffId: st.id, start: toHHMM(t), unknown, score: preferred != null ? Math.abs(t - preferred) : t, count: busy.length });
    }
  }
  out.sort((a, b) => a.score - b.score || a.count - b.count);
  return out;
}

// ---------- 取り込み ----------
const NAME_HEAD = /(氏名|利用者|名前|お名前|患者|name)/i;
const KANA_HEAD = /(フリガナ|ふりがな|カナ|かな|よみ|読み|kana)/i;
export function looksLikeName(s) {
  const t = cleanName(s);
  if (!t || t.length > 20 || t.length < 2) return false;
  if (/\d/.test(t) || /[:：~〜\/]/.test(t)) return false;
  return /^[\u3040-\u30ff\u4e00-\u9fff\u3005ー\s]+$/.test(t);
}
/** 表データから見出し行・氏名列・フリガナ列を推定 */
export function detectColumns(rows) {
  let headerRow = -1, nameCol = -1, kanaCol = -1;
  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const row = rows[r] || [];
    const ni = row.findIndex((c) => NAME_HEAD.test(String(c || '')) && !KANA_HEAD.test(String(c || '')));
    if (ni >= 0) { headerRow = r; nameCol = ni; kanaCol = row.findIndex((c) => KANA_HEAD.test(String(c || ''))); break; }
  }
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (nameCol < 0) {
    let best = -1, bestScore = 0;
    for (let c = 0; c < width; c++) {
      const vals = rows.slice(0, 200).map((r) => r[c]).filter((v) => v != null && String(v).trim());
      const score = vals.filter((v) => looksLikeName(v) && !isKanaOnly(v)).length + vals.filter(looksLikeName).length * 0.5;
      if (score > bestScore) { bestScore = score; best = c; }
    }
    nameCol = best;
  }
  if (kanaCol < 0 && nameCol >= 0) {
    for (let c = 0; c < width; c++) {
      if (c === nameCol) continue;
      const vals = rows.slice(headerRow + 1, 200).map((r) => r[c]).filter((v) => v != null && String(v).trim());
      if (vals.length && vals.filter(isKanaOnly).length / vals.length > 0.7) { kanaCol = c; break; }
    }
  }
  return { headerRow, nameCol, kanaCol };
}
/** 取り込み候補を既存マスターと照合して分類 */
export function analyzeImport(entries, existing) {
  const byKey = new Map();
  for (const e of existing) { const k = nameKey(e.name); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(e); }
  const seen = new Map();
  const out = [];
  for (const raw of entries) {
    const name = cleanName(raw.name);
    let kana = raw.kana ? hiraToKata(String(raw.kana).normalize('NFKC').trim()) : '';
    const item = { raw: raw.name, name, kana, kanaFromName: false, action: 'new', reason: '', matchId: null, extra: raw.extra || {} };
    if (!name) { item.action = 'skip'; item.reason = '空白'; out.push(item); continue; }
    if (!kana && isKanaOnly(name)) { kana = hiraToKata(name); item.kana = kana; item.kanaFromName = true; }
    if (name.length < 2 || name.length > 20 || /\d|[?？□■�]/.test(name)) { item.action = 'review'; item.reason = '氏名として不自然（読み取り間違いの可能性）'; }
    const k = nameKey(name);
    const kanaHit = kana && existing.find((e) => e.kana && normSearch(e.kana) === normSearch(kana) && nameKey(e.name) !== k);
    if (kanaHit) { item.action = 'review'; item.reason = `フリガナが登録済みの「${kanaHit.name}」と一致（同一人物か確認）`; }
    if (seen.has(k)) { item.action = 'review'; item.reason = `ファイル内で重複（${seen.get(k) + 1}行目と同名）`; }
    else seen.set(k, out.length);
    const ex = byKey.get(k);
    if (ex && item.action !== 'review') {
      if (ex.length > 1) { item.action = 'review'; item.reason = '同名の登録済み利用者が複数います（同姓同名の可能性）'; }
      else {
        const e = ex[0];
        item.matchId = e.id;
        if (kana && e.kana && normSearch(kana) !== normSearch(e.kana)) { item.action = 'review'; item.reason = `登録済みと同名だがフリガナが異なる（${e.kana}）。同姓同名の別人の可能性`; }
        else if (kana && !e.kana) { item.action = 'update'; item.reason = 'フリガナを追加'; }
        else { item.action = 'exists'; item.reason = '登録済み'; }
      }
    }
    out.push(item);
  }
  return out;
}
export function summarizeImport(items) {
  const c = { new: 0, update: 0, exists: 0, review: 0, skip: 0, error: 0 };
  for (const i of items) c[i.action] = (c[i.action] || 0) + 1;
  return c;
}

/** 既存Excelのタイムテーブル（横：スタッフ、縦：時間）から基本シフト候補を抽出 */
const TIME_RANGE = /(\d{1,2})\s*[:：]\s*(\d{2})\s*[~〜～\-－ー]\s*(\d{1,2})\s*[:：]\s*(\d{2})/;
export function parseTimetableCells(cells, staffNames) {
  // cells: [{row, col, text}]  — ヘッダー行のスタッフ名を探し、各セルの「氏名＋時間帯」を抜き出す
  const staffKey = new Map(staffNames.map((n) => [nameKey(n), n]));
  let headerRow = -1; const colStaff = new Map();
  const byRow = new Map();
  for (const c of cells) { if (!byRow.has(c.row)) byRow.set(c.row, []); byRow.get(c.row).push(c); }
  let bestCount = 0;
  for (const [row, list] of byRow) {
    const hits = list.filter((c) => staffKey.has(nameKey(c.text)) || (staffNames.length === 0 && looksLikeName(c.text) && c.text.length <= 4));
    if (hits.length > bestCount) { bestCount = hits.length; headerRow = row; }
  }
  if (headerRow < 0) return { headerRow, items: [] };
  for (const c of byRow.get(headerRow)) if (looksLikeName(c.text)) colStaff.set(c.col, staffKey.get(nameKey(c.text)) || cleanName(c.text));
  const items = [];
  for (const c of cells) {
    if (c.row <= headerRow || !colStaff.has(c.col)) continue;
    const text = String(c.text).replace(/\s+/g, ' ');
    const m = text.normalize('NFKC').match(TIME_RANGE);
    if (!m) continue;
    const start = toHHMM(Number(m[1]) * 60 + Number(m[2]));
    const dur = (Number(m[3]) * 60 + Number(m[4])) - (Number(m[1]) * 60 + Number(m[2]));
    const before = text.normalize('NFKC').slice(0, text.normalize('NFKC').indexOf(m[0]));
    const after = text.normalize('NFKC').slice(text.normalize('NFKC').indexOf(m[0]) + m[0].length).trim();
    const name = cleanName(before.replace(/[①-⑳]/g, '').replace(/[★☆*＊]/g, ''));
    if (!name || dur <= 0 || dur > 300) continue;
    items.push({ staffName: colStaff.get(c.col), clientName: name, start, duration: dur, area: after.slice(0, 20) });
  }
  return { headerRow, items };
}

// ---------- LINE・音声・自由入力の解析 ----------
const TYPE_WORDS = [
  ['hospital', /入院/], ['discharge', /退院/], ['resume', /再開/], ['transfer', /振替|振り替え|振りかえ/],
  ['short', /ショート/], ['respite', /レスパイト/], ['hospital_visit', /受診|通院/], ['conference', /担当者会議|担会|サ担/],
  ['contract', /契約/], ['first', /初回/], ['end', /利用終了|終了/], ['new', /新規/],
  ['pause', /休止|しばらく休み|当面休み/], ['cancel_once', /休み|キャンセル|中止|お休み/],
  ['staff_change', /担当.*(変更|交代)|(変更|交代).*担当/], ['time_change', /時間.*変更|変更|ずらし|早め|遅め/],
];
const WD_MAP = { 日: 0, 月: 1, 火: 2, 水: 3, 木: 4, 金: 5, 土: 6 };
function inferYear(base, m, d) {
  const by = Number(base.slice(0, 4)), bm = Number(base.slice(5, 7));
  let y = by;
  if (m < bm - 6) y++; else if (m > bm + 6) y--;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
export function extractDates(text, base) {
  const t = text.normalize('NFKC');
  const out = [];
  const re = /(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*日?|(今日|本日|明日|あした|明後日|あさって)|(来週|今週|再来週)\s*の?\s*([日月火水木金土])曜?|(?<![\/\d])(\d{1,2})日(?!間)/g;
  let m;
  while ((m = re.exec(t))) {
    let d = null, approx = false;
    if (m[1]) { const mm = Number(m[1]), dd = Number(m[2]); if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) d = inferYear(base, mm, dd); }
    else if (m[3]) d = addDays(base, { 今日: 0, 本日: 0, 明日: 1, あした: 1, 明後日: 2, あさって: 2 }[m[3]]);
    else if (m[4]) {
      const wk = { 今週: 0, 来週: 7, 再来週: 14 }[m[4]];
      d = addDays(startOfWeek(base, 1), wk + ((WD_MAP[m[5]] + 6) % 7));
    } else if (m[6]) {
      const dd = Number(m[6]);
      if (dd >= 1 && dd <= 31) { d = base.slice(0, 8) + String(dd).padStart(2, '0'); if (d < base) { const x = parseYmd(base); x.setMonth(x.getMonth() + 1, dd); d = ymd(x); } approx = true; }
    }
    if (d) out.push({ date: d, index: m.index, text: m[0], approx });
  }
  return out;
}
export function extractTimes(text) {
  const t = text.normalize('NFKC');
  const out = [];
  const re = /(\d{1,2})\s*[:：]\s*(\d{2})|(\d{1,2})\s*時\s*(半|(\d{1,2})\s*分)?/g;
  let m;
  while ((m = re.exec(t))) {
    const before = t.slice(Math.max(0, m.index - 1), m.index);
    if (/[\/]/.test(before)) continue;
    let h, mi;
    if (m[1] != null) { h = Number(m[1]); mi = Number(m[2]); } else { h = Number(m[3]); mi = m[4] === '半' ? 30 : Number(m[5] || 0); }
    if (h > 23 || mi > 59) continue;
    if (h < 7 && /午後|PM|pm/.test(t.slice(Math.max(0, m.index - 4), m.index))) h += 12;
    out.push({ time: toHHMM(h * 60 + mi), index: m.index });
  }
  return out;
}
function findPeople(text, people) {
  const t = normSearch(text);
  const full = []; const partial = [];
  for (const p of people) {
    const fk = normSearch(p.name);
    if (fk.length >= 2 && t.includes(fk)) { full.push({ p, index: t.indexOf(fk), len: fk.length }); continue; }
    if (p.kana && normSearch(p.kana).length >= 3 && t.includes(normSearch(p.kana))) { full.push({ p, index: t.indexOf(normSearch(p.kana)), len: normSearch(p.kana).length }); continue; }
    const sur = normSearch(String(p.name).split(/[\s\u3000]/)[0]);
    if (sur.length >= 2 && sur !== fk && t.includes(sur)) partial.push({ p, index: t.indexOf(sur), len: sur.length, surname: sur });
  }
  return { full, partial };
}
/** 貼り付け文章を利用者単位の候補に分解。曖昧な点は review に列挙し、勝手に補完しない */
export function parseMessages(text, { clients, staff, base }) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  // LINE の書き出し形式（"12:34\t名前\t本文"）や日付見出し行を整理
  const msgs = [];
  for (let line of lines) {
    line = line.trim();
    if (!line) continue;
    if (/^\d{4}[\/.]\d{1,2}[\/.]\d{1,2}\s*\(?[日月火水木金土]/.test(line)) continue;
    const lm = line.match(/^(\d{1,2}:\d{2})\s+(\S+)\s+(.+)$/);
    const sender = lm ? lm[2] : null;
    const body = lm ? lm[3] : line;
    for (const s of body.split(/(?<=[。！!])/)) if (s.trim()) msgs.push({ text: s.trim(), sender, line });
  }
  const results = [];
  let last = null;
  for (const m of msgs) {
    const { full, partial } = findPeople(m.text, clients.filter((c) => c.status !== 'ended'));
    const staffHits = findPeople(m.text, staff);
    let candidates = full.map((x) => x.p);
    let ambiguous = false;
    if (!candidates.length && partial.length) {
      const bySur = new Map();
      for (const x of partial) { if (!bySur.has(x.surname)) bySur.set(x.surname, []); bySur.get(x.surname).push(x.p); }
      const staffSur = new Set([...staffHits.full, ...staffHits.partial].map((x) => normSearch(String(x.p.name).split(/[\s\u3000]/)[0])));
      for (const [sur, list] of bySur) {
        if (staffSur.has(sur)) continue; // スタッフ名と同じ姓は利用者と断定しない
        if (list.length === 1) candidates.push(list[0]); else { ambiguous = true; candidates.push(...list); }
      }
    }
    const typeHit = TYPE_WORDS.find(([, re]) => re.test(m.text));
    const dates = extractDates(m.text, base);
    const times = extractTimes(m.text);
    const staffMatch = [...staffHits.full, ...staffHits.partial].map((x) => x.p);
    const mk = (clientIds) => ({
      id: uid('p'), text: m.text, line: m.line, sender: m.sender,
      clientId: clientIds.length === 1 && !ambiguous ? clientIds[0] : null,
      clientCandidates: clientIds,
      type: typeHit ? typeHit[0] : null,
      dates: dates.map((d) => d.date), datesApprox: dates.some((d) => d.approx),
      times: times.map((t) => t.time),
      staffId: staffMatch.length === 1 ? staffMatch[0].id : null,
      review: [],
    });
    if (candidates.length > 1 && !ambiguous) {
      // 複数利用者 → 利用者ごとに分割（本文は共通）
      for (const c of candidates) results.push(mk([c.id]));
      last = null;
    } else if (candidates.length) {
      const r = mk(candidates.map((c) => c.id));
      results.push(r); last = r;
    } else if (last && (last.line === m.line || (!typeHit && !dates.length))) {
      // 同じメッセージ内の続きの文・補足文は直前の利用者に追記
      last.text += ' ' + m.text;
      if (!last.type && typeHit) last.type = typeHit[0];
      last.dates.push(...dates.map((d) => d.date).filter((d) => !last.dates.includes(d)));
      last.times.push(...times.map((t) => t.time));
      if (/未定/.test(m.text)) last.openEnded = true;
    } else {
      results.push(mk([]));
    }
  }
  for (const r of results) {
    if (r.type === 'time_change' && new Set(r.dates).size >= 2) r.type = 'date_change';
    if (!r.clientId) r.review.push(r.clientCandidates.length > 1 ? '利用者の候補が複数あります' : '利用者を特定できません');
    if (!r.type) r.review.push('変更内容を特定できません');
    if (!r.dates.length && r.type && !['end', 'pause', 'new'].includes(r.type)) r.review.push('日付が読み取れません');
    if (r.datesApprox) r.review.push('「○日」の月を推定しています');
    if (['time_change', 'date_change', 'transfer'].includes(r.type) && (r.dates.length + r.times.length) < 2) r.review.push('変更前後の日時が揃っていません');
    if (r.type === 'discharge' && /予定|見込|予定日/.test(r.text)) r.planned = true;
    if (r.type === 'hospital' && r.dates.length >= 2) r.end = r.dates[1];
  }
  return results;
}

// ---------- リマインド ----------
export function buildReminders({ events, memos, visits, clients, settings, today, ctx }) {
  const out = [];
  const in3 = addDays(today, 3);
  const name = (id) => clients.find((c) => c.id === id)?.name || '';
  for (const e of events) {
    if (e.status === 'done' || e.status === 'cancelled') continue;
    const t = eventType(settings, e.type);
    if (e.start >= today && e.start <= in3) out.push({ level: 'info', kind: 'event', id: e.id, msg: `${name(e.clientId)}：${t.label}${e.confirmed ? '' : '（予定）'} ${e.start.slice(5).replace('-', '/')}` });
    if (e.end && e.end >= today && e.end <= in3 && t.period) out.push({ level: 'info', kind: 'event', id: e.id, msg: `${name(e.clientId)}：${t.label}終了予定 ${e.end.slice(5).replace('-', '/')}` });
    if (t.suspend && !e.end && e.start <= today) {
      const last = e.lastChecked || e.start;
      if (diffDays(last, today) >= (settings.checkIntervalDays || 7)) out.push({ level: 'warn', kind: 'check', id: e.id, msg: `${name(e.clientId)}：${t.label}中（終了日未定）— 状況を確認してください` });
    }
  }
  for (const m of memos) {
    if (MEMO_OPEN.includes(m.status) && m.due && m.due < today) out.push({ level: 'warn', kind: 'memo', id: m.id, msg: `期限超過：${m.text.slice(0, 30)}` });
  }
  const pend = visits.filter((v) => v.status === 'pending').length;
  if (pend) out.push({ level: 'warn', kind: 'pending', msg: `未調整の訪問が ${pend} 件あります` });
  return out;
}
