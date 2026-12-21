// 体験版用の架空データ（実在の人物とは関係ありません）
import { uid, today, addDays, startOfWeek, hiraToKata } from './util.js';
import { defaultSettings, generateVisits } from './logic.js';

const STAFF = [
  ['青木 春香', 'あおき はるか', '看護師', '#1d6fb8'], ['井上 拓真', 'いのうえ たくま', '看護師', '#2b8a3e'], ['上田 美咲', 'うえだ みさき', '看護師', '#c2255c'],
  ['遠藤 結衣', 'えんどう ゆい', '准看護師', '#e8590c'], ['岡本 大輔', 'おかもと だいすけ', 'PT', '#5f3dc4'], ['加藤 翔', 'かとう しょう', 'PT', '#0b7285'],
  ['木下 彩', 'きのした あや', 'OT', '#a61e4d'], ['久保 誠', 'くぼ まこと', 'PT', '#5c940d'], ['小林 真央', 'こばやし まお', 'ST', '#d6336c'], ['佐々木 恵', 'ささき めぐみ', '看護師', '#364fc7'],
];
const CLIENTS = ['浅野 和子|あさの かずこ', '石田 茂|いしだ しげる', '内田 キヨ|うちだ きよ', '江口 正夫|えぐち まさお', '大西 トミ|おおにし とみ', '川口 弘|かわぐち ひろし',
  '菊池 ハル|きくち はる', '工藤 勝|くどう まさる', '小松 千代|こまつ ちよ', '坂本 義男|さかもと よしお', '島田 ふみ|しまだ ふみ', '杉山 実|すぎやま みのる', '関 良子|せき よしこ',
  '高野 清|たかの きよし', '千葉 澄子|ちば すみこ', '土屋 孝|つちや たかし', '寺田 光子|てらだ みつこ', '永井 武|ながい たけし', '西村 静江|にしむら しずえ', '野口 昭|のぐち あきら',
  '原田 節子|はらだ せつこ', '平野 健一|ひらの けんいち', '福田 シズ|ふくだ しず', '本田 稔|ほんだ みのる', '松井 久子|まつい ひさこ', '宮本 進|みやもと すすむ', '村田 フミ|むらた ふみ',
  '森 和夫|もり かずお', '矢野 春江|やの はるえ', '山崎 豊|やまざき ゆたか', '吉川 アイ|よしかわ あい', '若林 修|わかばやし おさむ', '山田 花子|やまだ はなこ', '山田 太郎|やまだ たろう', '中島 恒夫|'];
const AREAS = ['東町', '西町', '南区', '北区', '中央', '川沿', '駅前', '緑区'];

export async function seedDemo(store) {
  const s = defaultSettings();
  s.officeName = '架空訪問看護ステーション（体験版）';
  s.wizardDone = true; s.wizardStep = 7;
  const staff = STAFF.map(([name, kana, job, color], i) => ({ id: uid('s'), name, kana: hiraToKata(kana), job, color, order: i, employment: i % 4 === 3 ? 'パート' : '常勤',
    workDays: i % 4 === 3 ? [1, 3, 5] : [1, 2, 3, 4, 5], start: i % 4 === 3 ? '09:00' : '08:30', end: i % 4 === 3 ? '15:00' : '17:30', breakStart: '12:00', breakEnd: '13:00', areas: [] }));
  const clients = CLIENTS.map((x, i) => { const [name, kana] = x.split('|'); return { id: uid('c'), name, kana: kana ? hiraToKata(kana) : '', kanaChecked: !!kana, status: 'active', area: AREAS[i % AREAS.length], jobType: i % 3 === 0 ? 'rehab' : 'nurse', createdAt: new Date().toISOString() }; });
  const rules = [];
  const slots = ['09:00', '10:00', '11:00', '13:30', '14:40', '15:50'];
  let n = 0;
  clients.forEach((c, i) => {
    if (i >= 32) return;
    const cand = staff.filter((st) => (c.jobType === 'rehab') === ['PT', 'OT', 'ST'].includes(st.job));
    const st = cand[i % cand.length];
    const days = [[1, 4], [2, 5], [1, 3], [1, 3, 5], [2, 4], [1, 5]][Math.floor(i / 2) % 6].filter((d) => st.workDays.includes(d));
    if (!days.length) return;
    const dur = c.jobType === 'rehab' ? 40 : [30, 60, 40][i % 3];
    rules.push({ id: uid('r'), clientId: c.id, staffId: st.id, weekdays: days, start: slots[(n++) % slots.length], duration: dur, freq: i % 9 === 4 ? 'biweekly' : 'weekly',
      anchorDate: startOfWeek(today()), kind: c.jobType === 'rehab' ? 'リハ' : '看護', active: true });
  });
  // スロットが重ならないよう、同一スタッフ・同一曜日の時間をずらす
  const used = new Map();
  for (const r of rules) for (const d of r.weekdays) {
    const k = r.staffId + d; const list = used.get(k) || []; let i = slots.indexOf(r.start);
    while (list.includes(slots[i % slots.length])) i++;
    if (r.weekdays.length === 1) r.start = slots[i % slots.length];
    list.push(r.start); used.set(k, list);
  }
  const t = today();
  const events = [
    { id: uid('e'), clientId: clients[5].id, type: 'hospital', start: addDays(t, -3), end: null, confirmed: true, note: '肺炎のため入院（架空）', status: 'open' },
    { id: uid('e'), clientId: clients[9].id, type: 'short', start: addDays(t, 2), end: addDays(t, 6), confirmed: true, note: '', status: 'open' },
    { id: uid('e'), clientId: clients[12].id, type: 'discharge', start: addDays(t, 4), end: null, confirmed: false, note: '退院予定（未確定）', status: 'open' },
    { id: uid('e'), clientId: clients[3].id, type: 'conference', start: addDays(t, 1), end: null, confirmed: true, time: '10:00', note: '', status: 'open' },
  ];
  clients[5].status = 'hospital';
  const ops = [
    { c: 'settings', id: 'main', data: s },
    ...staff.map((x) => ({ c: 'staff', id: x.id, data: x })),
    ...clients.map((x) => ({ c: 'clients', id: x.id, data: x })),
    ...rules.map((x) => ({ c: 'rules', id: x.id, data: x })),
    ...events.map((x) => ({ c: 'events', id: x.id, data: x })),
  ];
  const gen = generateVisits({ rules, from: addDays(startOfWeek(t), -7), to: addDays(startOfWeek(t), 20), visits: [], events, clients, settings: s });
  ops.push(...gen.create.map((v) => ({ c: 'visits', id: v.id, data: v })));
  ops.push({ c: 'visits', data: { id: uid('v'), clientId: clients[33].id, staffId: null, date: t, start: null, duration: 40, status: 'pending', origin: 'manual', note: '振替先未定（体験用）' } });
  ops.push({ c: 'memos', data: { id: uid('m'), clientId: clients[20].id, text: '原田さん 年末は12/30〜1/3お休み希望（架空）', source: 'manual', status: 'unread', priority: 'normal', createdAt: new Date().toISOString() } });
  await store.commit(ops, { label: '体験用データ作成', undoable: false });
}
