// オフライン利用（未送信の変更の保存・送信・競合）のテスト
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store, ConflictError, sameData } from '../public/js/store.js';

// 親機の代わり（バージョンによる競合判定あり）
function fakeServer() {
  const recs = new Map(); let seq = 0; let online = true; let loseNextResponse = false;
  const netErr = () => Object.assign(new Error('通信エラー'), { network: true });
  const api = {
    recs, setOnline(v) { online = v; }, loseNext() { loseNextResponse = true; },
    put(collection, id, data) { const k = collection + '/' + id; const cur = recs.get(k); const r = { collection, id, data: { ...data, id }, version: (cur?.version || 0) + 1, seq: ++seq, deleted: 0, updated_by: 'PC' }; recs.set(k, r); return r; },
    backend: {
      mode: 'server',
      async sync(since) { if (!online) throw netErr(); return { seq, records: [...recs.values()].filter((r) => r.seq > since) }; },
      async batch(ops) {
        if (!online) throw netErr();
        for (const op of ops) if ((recs.get(op.collection + '/' + op.id)?.version || 0) !== (op.baseVersion || 0)) throw new ConflictError('conflict');
        const results = ops.map((op) => api.put(op.collection, op.id, op.data));
        if (loseNextResponse) { loseNextResponse = false; throw netErr(); } // 親機には届いたが返事が途中で切れた
        return { seq, results };
      },
    },
  };
  return api;
}
async function setup() {
  const srv = fakeServer();
  srv.put('visits', 'v1', { date: '2026-12-24', start: '10:00', staffId: 's1' });
  const store = new Store(srv.backend);
  store.offlineCapable = true;
  let saved = 0; store.persist = async () => { saved++; };
  await store.sync();
  return { srv, store, saves: () => saved };
}

test('電波なしの変更は未送信として保存され、つながると送られる', async () => {
  const { srv, store, saves } = await setup();
  srv.setOnline(false);
  await store.sync();
  assert.equal(store.offlineMode, true);
  const r = await store.commit([{ c: 'visits', id: 'v1', data: { ...store.get('visits', 'v1'), start: '11:00' } }], { label: '時間変更' });
  assert.equal(r.queued, true);
  assert.equal(store.status, 'pending');
  assert.equal(store.get('visits', 'v1').start, '11:00', '画面には自分の変更');
  assert.equal(srv.recs.get('visits/v1').data.start, '10:00', '親機にはまだ届いていない');
  assert.ok(saves() > 0, '端末に保存した');
  // 同じ項目をもう一度変えても1件にまとまり、元のバージョンを覚えている
  await store.commit([{ c: 'visits', id: 'v1', data: { ...store.get('visits', 'v1'), start: '11:30' } }], { label: '再変更' });
  assert.equal(store.outbox.size, 1);
  assert.equal(store.outbox.get('visits/v1').baseVersion, 1);
  srv.setOnline(true);
  await store.sync();
  assert.equal(store.outbox.size, 0);
  assert.equal(srv.recs.get('visits/v1').data.start, '11:30');
  assert.equal(store.status, 'saved');
});

test('外出中に親機側でも変更されていたら、上書きせずに確認待ちにする', async () => {
  const { srv, store } = await setup();
  srv.setOnline(false); await store.sync();
  await store.commit([{ c: 'visits', id: 'v1', data: { ...store.get('visits', 'v1'), start: '11:00' } }]);
  srv.put('visits', 'v1', { date: '2026-12-24', start: '10:00', staffId: 's2' }); // PC で担当変更
  const events = []; store.on((k) => events.push(k));
  srv.setOnline(true); await store.sync();
  assert.equal(store.conflicts.length, 1);
  assert.equal(srv.recs.get('visits/v1').data.staffId, 's2', '親機の内容は守られる');
  assert.equal(store.get('visits', 'v1').staffId, 's2', '選ぶまでは親機の内容を表示');
  assert.ok(events.includes('conflicts'));
  assert.equal(store.status, 'conflict');
  await store.resolveConflict(0, 'mine');
  assert.equal(srv.recs.get('visits/v1').data.start, '11:00');
  assert.equal(store.conflicts.length, 0);
});

test('「親機の内容を残す」を選ぶと自分の変更は送らない', async () => {
  const { srv, store } = await setup();
  srv.setOnline(false); await store.sync();
  await store.commit([{ c: 'visits', id: 'v1', data: { ...store.get('visits', 'v1'), start: '11:00' } }]);
  srv.put('visits', 'v1', { date: '2026-12-24', start: '09:00', staffId: 's1' });
  srv.setOnline(true); await store.sync();
  await store.resolveConflict(0, 'theirs');
  assert.equal(srv.recs.get('visits/v1').data.start, '09:00');
  assert.equal(store.get('visits', 'v1').start, '09:00');
});

test('親機に届いたのに返事が切れた場合、二重に送らず自動で片付ける', async () => {
  const { srv, store } = await setup();
  srv.loseNext();
  await store.commit([{ c: 'visits', id: 'v1', data: { ...store.get('visits', 'v1'), start: '12:00' } }]);
  assert.equal(store.outbox.size, 1, '届いたか分からないので未送信として控える');
  await store.sync();
  assert.equal(store.outbox.size, 0);
  assert.equal(store.conflicts.length, 0, '同じ内容なので確認は不要');
  assert.equal(srv.recs.get('visits/v1').version, 2, '二重に保存していない');
});

test('端末への保存に失敗したら画面の変更も取り消す（保存済みと見せない）', async () => {
  const { srv, store } = await setup();
  srv.setOnline(false); await store.sync();
  store.persist = async () => { throw new Error('容量不足'); };
  await assert.rejects(store.commit([{ c: 'visits', id: 'v1', data: { ...store.get('visits', 'v1'), start: '15:00' } }]));
  assert.equal(store.get('visits', 'v1').start, '10:00');
  assert.equal(store.outbox.size, 0);
});

test('sameData は id とキー順の違いを無視する', () => {
  assert.ok(sameData({ id: 'a', x: 1, y: 2 }, { y: 2, x: 1 }));
  assert.ok(!sameData({ x: 1 }, { x: 2 }));
  assert.ok(sameData(null, null));
  assert.ok(!sameData(null, { x: 1 }));
});
