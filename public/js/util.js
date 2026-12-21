// 共通ユーティリティ：日付・時刻・祝日・かな・ID・HTML
export const WD = ['日', '月', '火', '水', '木', '金', '土'];

export function uid(prefix = '') {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a); // 非HTTPS環境でも利用可（randomUUID は不可）
  return prefix + Array.from(a, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- 日付 ----------
export const pad = (n) => String(n).padStart(2, '0');
export function ymd(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
export function parseYmd(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
export function today() { return ymd(new Date()); }
export function addDays(s, n) { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); }
export function dow(s) { return parseYmd(s).getDay(); }
export function diffDays(a, b) { return Math.round((parseYmd(b) - parseYmd(a)) / 86400000); }
export function startOfWeek(s, weekStart = 1) { const w = dow(s); return addDays(s, -((w - weekStart + 7) % 7)); }
export function monthStart(s) { return s.slice(0, 8) + '01'; }
export function monthEnd(s) { const d = parseYmd(monthStart(s)); d.setMonth(d.getMonth() + 1); d.setDate(0); return ymd(d); }
export function addMonths(s, n) { const d = parseYmd(monthStart(s)); d.setMonth(d.getMonth() + n); return ymd(d); }
export function fmtDate(s, withWd = true) {
  if (!s) return '未定';
  const d = parseYmd(s);
  return `${d.getMonth() + 1}/${d.getDate()}${withWd ? `(${WD[d.getDay()]})` : ''}`;
}
export function fmtDateLong(s) {
  const d = parseYmd(s);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${WD[d.getDay()]}）`;
}
export function nthWeekdayOfMonth(s) { return Math.floor((parseYmd(s).getDate() - 1) / 7) + 1; }
export function dateRange(from, to) { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; }
export function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ---------- 時刻 ----------
export function toMin(t) { if (!t) return null; const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); }
export function toHM(min) { if (min == null) return ''; const h = Math.floor(min / 60), m = min % 60; return `${h}:${pad(m)}`; }
export function toHHMM(min) { if (min == null) return ''; return `${pad(Math.floor(min / 60))}:${pad(min % 60)}`; }
export function endTime(start, dur) { return start ? toHHMM(toMin(start) + Number(dur || 0)) : ''; }
export function overlaps(aS, aE, bS, bE) { return aS < bE && bS < aE; }

// ---------- 祝日（内閣府の規則に基づく計算。2000〜2099年） ----------
const holidayCache = new Map();
function equinox(y, spring) {
  const base = spring ? 20.8431 : 23.2488;
  return Math.floor(base + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
}
function nthMonday(y, m, n) { const d = new Date(y, m - 1, 1); const off = (8 - d.getDay()) % 7; return 1 + off + (n - 1) * 7; }
export function holidaysOf(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const h = new Map();
  const add = (m, d, name) => h.set(`${y}-${pad(m)}-${pad(d)}`, name);
  add(1, 1, '元日'); add(1, nthMonday(y, 1, 2), '成人の日'); add(2, 11, '建国記念の日');
  if (y >= 2020) add(2, 23, '天皇誕生日');
  add(3, equinox(y, true), '春分の日'); add(4, 29, '昭和の日'); add(5, 3, '憲法記念日'); add(5, 4, 'みどりの日'); add(5, 5, 'こどもの日');
  if (y === 2020) add(7, 23, '海の日'); else if (y === 2021) add(7, 22, '海の日'); else add(7, nthMonday(y, 7, 3), '海の日');
  if (y === 2020) add(8, 10, '山の日'); else if (y === 2021) add(8, 8, '山の日'); else add(8, 11, '山の日');
  add(9, nthMonday(y, 9, 3), '敬老の日'); add(9, equinox(y, false), '秋分の日');
  if (y === 2020) add(7, 24, 'スポーツの日'); else if (y === 2021) add(7, 23, 'スポーツの日'); else add(10, nthMonday(y, 10, 2), 'スポーツの日');
  add(11, 3, '文化の日'); add(11, 23, '勤労感謝の日');
  // 国民の休日（前後が祝日の平日）
  const keys = [...h.keys()].sort();
  for (const k of keys) {
    const n2 = addDays(k, 2);
    if (h.has(n2) && !h.has(addDays(k, 1)) && dow(addDays(k, 1)) !== 0) h.set(addDays(k, 1), '国民の休日');
  }
  // 振替休日
  for (const k of [...h.keys()].sort()) {
    if (dow(k) === 0) { let d = addDays(k, 1); while (h.has(d)) d = addDays(d, 1); h.set(d, '振替休日'); }
  }
  holidayCache.set(y, h);
  return h;
}
export function holidayName(s) { return holidaysOf(Number(s.slice(0, 4))).get(s) || null; }

// ---------- かな・名前 ----------
export function kataToHira(s) { return String(s || '').replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)); }
export function hiraToKata(s) { return String(s || '').replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)); }
export function normSearch(s) { return kataToHira(String(s || '').normalize('NFKC')).replace(/[\s\u3000・･]/g, '').toLowerCase(); }
export const isKanaOnly = (s) => /^[\u3041-\u3096\u30a1-\u30fcー\s\u3000]+$/.test(String(s || '').normalize('NFKC'));
const HONORIFIC = /(様|さま|サマ|さん|サン|殿|どの|氏|君|くん|ちゃん)$/;
export function cleanName(raw) {
  let s = String(raw ?? '').normalize('NFKC').replace(/[\r\n\t]/g, ' ').trim();
  s = s.replace(/^[★☆●○◎※*＊・\-\s]+/, '').replace(/[\s]+/g, ' ').trim();
  s = s.replace(HONORIFIC, '').trim();
  s = s.replace(/[（(][^）)]*[）)]$/, '').trim(); // 末尾の括弧書き（例：山田 花子(新)）
  return s;
}
export const nameKey = (s) => cleanName(s).replace(/\s/g, '');
const ROWS = [['あ', 'あいうえおぁぃぅぇぉゔ'], ['か', 'かきくけこがぎぐげご'], ['さ', 'さしすせそざじずぜぞ'], ['た', 'たちつてとだぢづでどっ'], ['な', 'なにぬねの'],
  ['は', 'はひふへほばびぶべぼぱぴぷぺぽ'], ['ま', 'まみむめも'], ['や', 'やゆよゃゅょ'], ['ら', 'らりるれろ'], ['わ', 'わをんゎ']];
export const KANA_ROWS = ROWS.map((r) => r[0]);
export function kanaRow(kana) {
  const c = kataToHira(String(kana || '').normalize('NFKC').trim())[0];
  if (!c) return '他';
  for (const [k, chars] of ROWS) if (chars.includes(c)) return k;
  return '他';
}
export function sortKey(p) { return kataToHira(p.kana || '').normalize('NFKC') || '\uffff' + (p.name || ''); }
export function byKana(a, b) { return sortKey(a).localeCompare(sortKey(b), 'ja'); }

// 検索：氏名・ひらがな・カタカナ・部分一致
export function matchPerson(p, q) {
  const n = normSearch(q);
  if (!n) return true;
  return normSearch(p.name).includes(n) || normSearch(p.kana).includes(n);
}

// ---------- 文字コード ----------
export async function decodeText(buf) {
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(u8.subarray(3)), encoding: 'UTF-8 (BOM付き)' };
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(u8), encoding: 'UTF-8' }; } catch {}
  return { text: new TextDecoder('shift_jis').decode(u8), encoding: 'Shift-JIS' };
}

// CSV / TSV / 貼り付けデータの解析（引用符・改行入りセルに対応）
export function parseDelimited(text) {
  text = text.replace(/\r\n?/g, '\n');
  const first = text.split('\n').find((l) => l.trim()) || '';
  const delim = first.includes('\t') ? '\t' : first.includes(',') ? ',' : first.includes('，') ? '，' : null;
  if (!delim) return text.split('\n').map((l) => [l]);
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export function download(filename, data, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
export function csvCell(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
export function toCsv(rows) { return '\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n'); }

export function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
export async function sha1(s) {
  if (crypto.subtle) { const b = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s)); return Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join(''); }
  let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return 'h' + h;
}
