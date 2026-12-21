// 業務ロジックの単体テスト
import test from 'node:test';
import assert from 'node:assert/strict';
import * as U from '../public/js/util.js';
import * as L from '../public/js/logic.js';

test('祝日（2026年）と振替休日・国民の休日', () => {
  const h = U.holidaysOf(2026);
  assert.equal(h.get('2026-05-06'), '振替休日');
  assert.equal(h.get('2026-09-22'), '国民の休日');
  assert.equal(U.holidayName('2027-01-11'), '成人の日');
});

test('定期訪問の頻度：毎週・隔週・第1第3・期間指定・不定期', () => {
  const dec = U.dateRange('2026-12-01', '2026-12-31');
  assert.deepEqual(dec.filter((d) => L.ruleOccursOn({ weekdays: [1], freq: 'weekly' }, d)), ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']);
  assert.deepEqual(dec.filter((d) => L.ruleOccursOn({ weekdays: [2], freq: 'biweekly', anchorDate: '2026-12-01' }, d)), ['2026-12-01', '2026-12-15', '2026-12-29']);
  assert.deepEqual(dec.filter((d) => L.ruleOccursOn({ weekdays: [1], freq: 'monthly_nth', nths: [1, 3] }, d)), ['2026-12-07', '2026-12-21']);
  assert.deepEqual(dec.filter((d) => L.ruleOccursOn({ weekdays: [1], freq: 'weekly', validFrom: '2026-12-10', validTo: '2026-12-20' }, d)), ['2026-12-14']);
  assert.equal(dec.filter((d) => L.ruleOccursOn({ weekdays: [1], freq: 'irregular' }, d)).length, 0);
});

test('予定の自動生成：重複生成しない・入院中は休止・利用終了は生成しない', () => {
  const settings = L.defaultSettings();
  const clients = [{ id: 'c1', name: 'A', status: 'active' }, { id: 'c2', name: 'B', status: 'ended' }];
  const rules = [{ id: 'r1', clientId: 'c1', staffId: 's1', weekdays: [1, 3], start: '10:00', duration: 40, freq: 'weekly' }, { id: 'r2', clientId: 'c2', staffId: 's1', weekdays: [1], start: '11:00', duration: 40, freq: 'weekly' }];
  const events = [{ id: 'e1', clientId: 'c1', type: 'hospital', start: '2026-12-09', end: null, confirmed: true }];
  const g1 = L.generateVisits({ rules, from: '2026-12-07', to: '2026-12-13', visits: [], events, clients, settings });
  assert.equal(g1.create.length, 2);
  assert.equal(g1.create.find((v) => v.date === '2026-12-09').status, 'paused');
  assert.equal(g1.skipped.ended, 1);
  const g2 = L.generateVisits({ rules, from: '2026-12-07', to: '2026-12-13', visits: g1.create, events, clients, settings });
  assert.equal(g2.create.length, 0);
  assert.equal(g2.skipped.existing, 2);
  // 予定（未確定）の入院では休止にしない
  const g3 = L.generateVisits({ rules, from: '2026-12-09', to: '2026-12-09', visits: [], events: [{ ...events[0], confirmed: false }], clients, settings });
  assert.equal(g3.create[0].status, 'scheduled');
});

test('重複・勤務時間外・休憩・休日の検出', () => {
  const staff = [{ id: 's1', name: '看護 一', job: '看護師', workDays: [1, 2, 3, 4, 5], start: '08:30', end: '17:30', breakStart: '12:00', breakEnd: '13:00' }];
  const clients = [{ id: 'c1', name: 'A' }, { id: 'c2', name: 'B' }];
  const v1 = { id: 'v1', clientId: 'c1', staffId: 's1', date: '2026-12-21', start: '10:00', duration: 60, status: 'scheduled' };
  const v2 = { id: 'v2', clientId: 'c2', staffId: 's1', date: '2026-12-21', start: '10:30', duration: 30, status: 'scheduled' };
  const v3 = { id: 'v3', clientId: 'c2', staffId: 's1', date: '2026-12-21', start: '17:10', duration: 40, status: 'scheduled' };
  const v4 = { id: 'v4', clientId: 'c2', staffId: 's1', date: '2026-12-26', start: '10:00', duration: 40, status: 'scheduled' };
  const v5 = { id: 'v5', clientId: 'c2', staffId: 's1', date: '2026-12-22', start: '11:40', duration: 40, status: 'scheduled' };
  const vs = [v1, v2, v3, v4, v5];
  const ctx = { staffMap: new Map(staff.map((s) => [s.id, s])), clientMap: new Map(clients.map((c) => [c.id, c])), visits: vs, events: [], settings: L.defaultSettings(), clientName: (id) => id, staffName: (id) => id };
  const codes = (v) => L.checkVisit(v, ctx).map((i) => i.code);
  assert.ok(codes(v2).includes('staff_overlap'));
  assert.ok(codes(v3).includes('outside'));
  assert.ok(codes(v4).includes('off'));
  assert.ok(codes(v5).includes('break'));
});

test('空き時間候補：勤務時間・休憩・既存予定を避ける', () => {
  const st = { id: 's1', name: 'X', job: '看護師', workDays: [1], start: '09:00', end: '12:00', breakStart: '', breakEnd: '' };
  const vs = [{ id: 'a', clientId: 'c9', staffId: 's1', date: '2026-12-21', start: '09:00', duration: 60, status: 'scheduled' }];
  const ctx = { visitsByDate: new Map([['2026-12-21', vs]]) };
  const r = L.findSlots({ date: '2026-12-21', duration: 60, staffList: [st], ctx, preferred: 9 * 60, clientId: 'c1', step: 30 });
  assert.equal(r[0].start, '10:00');
  assert.ok(!r.some((x) => x.start === '09:30'));
});

test('取り込み：敬称・空白の整理、重複候補、同姓同名を統合しない', () => {
  const existing = [{ id: 'x', name: '山田 花子', kana: 'ヤマダ ハナコ' }, { id: 'y', name: '佐藤 一郎', kana: 'サトウ イチロウ' }];
  const items = L.analyzeImport([{ name: ' 山田　花子 様 ' }, { name: '佐藤 一郎', kana: 'サトウ カズオ' }, { name: 'すずき はな' }, { name: 'すずき はな' }, { name: '' }, { name: '田中1郎' }], existing);
  assert.deepEqual(items.map((i) => i.action), ['exists', 'review', 'new', 'review', 'skip', 'review']);
  assert.equal(items[0].name, '山田 花子');
  assert.equal(items[2].kana, 'スズキ ハナ');
  const sum = L.summarizeImport(items);
  assert.equal(sum.new, 1);
});

test('氏名列の自動判定', () => {
  const rows = [['No', '利用者氏名', 'フリガナ', '住所'], ['1', '山田 花子', 'ヤマダ ハナコ', '東町1-1'], ['2', '佐藤 一郎', 'サトウ イチロウ', '西町']];
  assert.deepEqual(L.detectColumns(rows), { headerRow: 0, nameCol: 1, kanaCol: 2 });
  const noHeader = [['1', '山田 花子'], ['2', '佐藤 一郎'], ['3', '鈴木 次郎']];
  assert.equal(L.detectColumns(noHeader).nameCol, 1);
});

test('CSV / 貼り付け解析（引用符・タブ・改行区切り）', () => {
  assert.deepEqual(U.parseDelimited('a,"b,c",d\n1,2,3'), [['a', 'b,c', 'd'], ['1', '2', '3']]);
  assert.deepEqual(U.parseDelimited('山田\tヤマダ\n佐藤\tサトウ'), [['山田', 'ヤマダ'], ['佐藤', 'サトウ']]);
  assert.deepEqual(U.parseDelimited('山田 花子\n佐藤 一郎\n'), [['山田 花子'], ['佐藤 一郎'], ['']]);
});

test('LINE文章の解析：利用者ごとに分割・曖昧な点は要確認', () => {
  const clients = [{ id: 'a', name: '山田 花子' }, { id: 'b', name: '山田 太郎' }, { id: 'c', name: '佐藤 一郎' }, { id: 'd', name: '鈴木 次郎' }];
  const staff = [{ id: 's', name: '山下 由美' }];
  const r = L.parseMessages('10:12 山下 佐藤一郎さん、12/23に入院されました。退院は未定です。\n鈴木さん 12/24の14:00を12/26の10:00に変更お願いします\n山田さん明日お休みです\n佐藤一郎さんと鈴木次郎さん 12/25 担当者会議', { clients, staff, base: '2026-12-21' });
  assert.equal(r[0].clientId, 'c'); assert.equal(r[0].type, 'hospital'); assert.deepEqual(r[0].dates, ['2026-12-23']); assert.ok(r[0].openEnded);
  assert.equal(r[1].clientId, 'd'); assert.equal(r[1].type, 'date_change'); assert.deepEqual(r[1].times, ['14:00', '10:00']);
  assert.equal(r[2].clientId, null); assert.ok(r[2].review.some((m) => m.includes('候補が複数')));
  assert.equal(r[2].dates[0], '2026-12-22');
  assert.equal(r.filter((x) => x.type === 'conference').length, 2);
});

test('タイムテーブル形式のExcelセル解析', () => {
  const cells = [{ row: 1, col: 2, text: '田中' }, { row: 1, col: 3, text: '清田' }, { row: 5, col: 2, text: '山口 とし子\n9:30〜10:10\n宮町' }, { row: 6, col: 3, text: '★山田 雅代 13:00~14:00' }];
  const r = L.parseTimetableCells(cells, ['田中', '清田']);
  assert.equal(r.items.length, 2);
  assert.deepEqual([r.items[0].clientName, r.items[0].start, r.items[0].duration, r.items[0].staffName], ['山口 とし子', '09:30', 40, '田中']);
  assert.equal(r.items[1].clientName, '山田 雅代');
});
