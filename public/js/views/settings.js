// 設定・ユーザー管理・バックアップ・変更履歴・初期設定ウィザード
import { esc, fmtDateTime, download, toMin } from '../util.js';
import { defaultSettings, EVENT_TYPES, typeLabel, QUICK_ORDER, CHANGE_TYPES } from '../logic.js';
import { S, h, $, $$, toast, showError, openDialog, confirmDialog, canEdit, makeSortable } from '../ui.js';
import { importDialog, editStaff } from './masters.js';
import { generateDialog, editRule } from './base.js';

const cfgOf = () => ({ ...defaultSettings(), ...S.store.settings() });
async function saveCfg(patch, label = '設定変更') { await S.store.commit([{ c: 'settings', id: 'main', data: { ...cfgOf(), ...patch } }], { label }); }

export function render(main) {
  const root = h(`<div class="page" style="max-width:900px"></div>`);
  main.appendChild(root);
  const isAdmin = S.user.role === 'admin';
  const draw = () => {
    const c = cfgOf();
    root.innerHTML = '';
    root.appendChild(h(`<div class="row" style="margin-bottom:10px"><h2>設定</h2><a class="btn sm right" href="#/wizard">🧭 初期設定ウィザード</a></div>`));
    // 基本
    const basic = h(`<div class="card stack"><h3>事業所・表示</h3><div class="grid2">
      <label class="field"><span>事業所名</span><input type="text" name="officeName" value="${esc(c.officeName)}"></label>
      <label class="field"><span>シフト表示開始</span><input type="time" name="dayStart" value="${c.dayStart}"></label>
      <label class="field"><span>シフト表示終了</span><input type="time" name="dayEnd" value="${c.dayEnd}"></label>
      <label class="field"><span>時間軸の間隔（分）</span><select name="slot">${[5, 10, 15, 30].map((n) => `<option ${c.slot == n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label class="field"><span>縦の倍率（1分あたりpx）</span><input type="number" step="0.1" min="0.5" max="4" name="pxPerMin" value="${c.pxPerMin}"></label>
      <label class="field"><span>スタッフ列の幅（px）</span><input type="number" min="60" max="300" name="colWidth" value="${c.colWidth}"></label>
      <label class="field"><span>標準の訪問時間（分）</span><input type="number" min="5" step="5" name="defaultDuration" value="${c.defaultDuration}"></label>
      <label class="field"><span>ワンタップ訪問時間（分・カンマ区切り）</span><input type="text" name="durationsText" value="${(c.durations || []).join(',')}"></label>
      <label class="field"><span>週の始まり</span><select name="weekStart"><option value="1" ${c.weekStart == 1 ? 'selected' : ''}>月曜</option><option value="0" ${c.weekStart == 0 ? 'selected' : ''}>日曜</option></select></label>
      <label class="field"><span>終了日未定の入院・休止の確認間隔（日）</span><input type="number" min="1" name="checkIntervalDays" value="${c.checkIntervalDays}"></label>
    </div>
    <label class="check"><input type="checkbox" name="excludeHolidays" ${c.excludeHolidays ? 'checked' : ''}> 祝日は基本シフトから予定を生成しない</label>
    <label class="field"><span>定型文（補足のワンタップ入力。1行に1つ）</span><textarea name="templatesText" rows="4">${esc((c.templates || []).join('\n'))}</textarea></label>
    <div class="warnbox small"><label class="check"><input type="checkbox" name="voiceAllowed" ${c.voiceAllowed ? 'checked' : ''}> アプリ内の音声認識ボタンを使用する（事業所の承認が必要）</label>
      ブラウザの音声認識（Chrome 等）は音声を Google 等の外部サーバーに送信します。許可しない場合も、スマートフォンのキーボードのマイク（OSの音声入力）で入力できます。</div>
    ${canEdit() ? '<div><button class="btn primary save1">保存</button></div>' : ''}</div>`);
    root.appendChild(basic);
    const s1 = $('.save1', basic);
    if (s1) s1.onclick = async () => {
      const f = Object.fromEntries($$('[name]', basic).map((i) => [i.name, i.type === 'checkbox' ? i.checked : i.value]));
      if (toMin(f.dayEnd) <= toMin(f.dayStart)) return toast('表示終了は開始より後にしてください', { error: true });
      const patch = { officeName: f.officeName, dayStart: f.dayStart, dayEnd: f.dayEnd, slot: Number(f.slot), pxPerMin: Number(f.pxPerMin), colWidth: Number(f.colWidth), defaultDuration: Number(f.defaultDuration),
        durations: f.durationsText.split(/[,、\s]+/).map(Number).filter((n) => n > 0).sort((a, b) => a - b), weekStart: Number(f.weekStart), checkIntervalDays: Number(f.checkIntervalDays),
        excludeHolidays: f.excludeHolidays, voiceAllowed: f.voiceAllowed, templates: f.templatesText.split('\n').map((x) => x.trim()).filter(Boolean) };
      try { await saveCfg(patch); toast('保存しました'); } catch (e) { showError(e); }
    };
    root.appendChild(typesCard(c));
    if (!S.demo) root.appendChild(accountCard());
    if (isAdmin && !S.demo) { root.appendChild(usersCard()); root.appendChild(backupCard()); root.appendChild(auditCard()); }
    if (S.demo) root.appendChild(demoCard());
    root.appendChild(historyCard());
  };
  draw();
  return { update: () => { const a = document.activeElement; if (!(root.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName))) draw(); } };
}

// クイック登録・イベントの選択項目（追加・編集・並べ替え・非表示）
function typesCard(c) {
  const card = h(`<div class="card stack"><h3>クイック登録の選択項目</h3><div class="small muted">☰ で並べ替え、名前の変更、非表示、イベント種類の追加ができます。よく使う項目はクイック登録で自動的に先頭に表示されます。</div><div class="list tl"></div>
    ${canEdit() ? '<div class="row"><input type="text" class="newt" placeholder="新しい項目名（例：退院前カンファレンス）"><input type="color" class="newc" value="#7f8c8d"><label class="check"><input type="checkbox" class="newp"> 期間あり</label><button class="btn add">追加</button></div>' : ''}</div>`);
  const qt = (c.quickTypes || []).slice().sort((a, b) => a.order - b.order);
  const list = $('.tl', card);
  for (const t of qt) {
    const et = c.eventTypes.find((x) => x.key === t.key);
    const isChange = CHANGE_TYPES.some((x) => x.key === t.key);
    list.appendChild(h(`<div class="item" data-id="${t.key}">${canEdit() ? '<span class="drag-handle">☰</span>' : ''}
      ${et ? `<input type="color" value="${et.color}" data-f="color" aria-label="色">` : '<span style="width:48px" class="small muted">変更</span>'}
      <input type="text" value="${esc(et ? et.label : typeLabel(c, t.key))}" data-f="label" ${isChange ? 'disabled' : ''} class="grow">
      <label class="check small"><input type="checkbox" data-f="hidden" ${t.hidden ? 'checked' : ''}> 非表示</label></div>`));
  }
  if (canEdit()) {
    makeSortable(list, async (ids) => { const map = new Map(qt.map((t) => [t.key, t])); await saveCfg({ quickTypes: ids.map((k, i) => ({ ...map.get(k), order: i })) }, '項目の並べ替え').catch(showError); });
    list.addEventListener('change', async (e) => {
      const it = e.target.closest('[data-id]'); const key = it.dataset.id; const f = e.target.dataset.f;
      const cur = cfgOf();
      if (f === 'hidden') await saveCfg({ quickTypes: cur.quickTypes.map((t) => (t.key === key ? { ...t, hidden: e.target.checked } : t)), eventTypes: cur.eventTypes.map((t) => (t.key === key ? { ...t, hidden: e.target.checked } : t)) }).catch(showError);
      else await saveCfg({ eventTypes: cur.eventTypes.map((t) => (t.key === key ? { ...t, [f]: e.target.value } : t)) }).catch(showError);
    });
    $('.add', card).onclick = async () => {
      const label = $('.newt', card).value.trim(); if (!label) return;
      const key = 'x' + Date.now().toString(36);
      const cur = cfgOf();
      await saveCfg({ eventTypes: [...cur.eventTypes, { key, label, color: $('.newc', card).value, period: $('.newp', card).checked, suspend: false, hidden: false, order: cur.eventTypes.length }],
        quickTypes: [...cur.quickTypes, { key, hidden: false, order: cur.quickTypes.length }] }, '項目の追加').catch(showError);
    };
  }
  return card;
}

function accountCard() {
  const card = h(`<div class="card stack"><h3>アカウント</h3><div class="small">ログイン中：${esc(S.user.name)}（${esc(S.user.username)}・${{ admin: '管理者', editor: '編集者', viewer: '閲覧者' }[S.user.role]}）</div>
    <div class="row"><input type="password" class="cur" placeholder="現在のパスワード" autocomplete="current-password"><input type="password" class="np" placeholder="新しいパスワード（8文字以上）" autocomplete="new-password"><button class="btn chg">パスワード変更</button></div></div>`);
  $('.chg', card).onclick = async () => {
    try { await S.store.backend.req('POST', '/api/password', { current: $('.cur', card).value, password: $('.np', card).value }); toast('パスワードを変更しました'); $('.cur', card).value = $('.np', card).value = ''; } catch (e) { showError(e); }
  };
  return card;
}
function usersCard() {
  const card = h(`<div class="card stack"><h3>ユーザー・権限管理</h3><div class="small muted">管理者：全機能／編集者：シフト・利用者等の編集／閲覧者：閲覧のみ。アクセス制御はサーバー側で行います。</div><div class="ul list"></div>
    <details><summary class="btn sm">＋ ユーザー追加</summary><div class="grid2" style="margin-top:8px"><input type="text" class="nu" placeholder="ユーザー名（半角英数字）" autocapitalize="off"><input type="text" class="nn" placeholder="表示名">
    <input type="password" class="npw" placeholder="初期パスワード（8文字以上）" autocomplete="new-password"><select class="nr"><option value="editor">編集者</option><option value="viewer">閲覧者</option><option value="admin">管理者</option></select></div>
    <button class="btn primary add" style="margin-top:8px">追加</button></details></div>`);
  const load = async () => {
    try {
      const r = await S.store.backend.req('GET', '/api/users');
      $('.ul', card).innerHTML = r.users.map((u) => `<div class="item" data-id="${u.id}" style="cursor:default"><div class="grow"><b>${esc(u.name)}</b> <span class="muted small">${esc(u.username)}</span> ${u.disabled ? '<span class="badge err">無効</span>' : ''}</div>
        <select class="role"><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>管理者</option><option value="editor" ${u.role === 'editor' ? 'selected' : ''}>編集者</option><option value="viewer" ${u.role === 'viewer' ? 'selected' : ''}>閲覧者</option></select>
        <button class="btn sm pw">PW再設定</button><button class="btn sm dis">${u.disabled ? '有効化' : '無効化'}</button></div>`).join('');
    } catch (e) { showError(e); }
  };
  card.addEventListener('change', async (e) => {
    if (!e.target.classList.contains('role')) return;
    const id = e.target.closest('[data-id]').dataset.id;
    try { await S.store.backend.req('PUT', `/api/users/${id}`, { role: e.target.value }); toast('権限を変更しました'); } catch (err) { showError(err); load(); }
  });
  card.addEventListener('click', async (e) => {
    const it = e.target.closest('[data-id]');
    try {
      if (e.target.closest('.add')) {
        await S.store.backend.req('POST', '/api/users', { username: $('.nu', card).value, name: $('.nn', card).value, password: $('.npw', card).value, role: $('.nr', card).value });
        toast('ユーザーを追加しました'); load();
      } else if (it && e.target.closest('.pw')) {
        const pw = prompt('新しいパスワード（8文字以上）'); if (!pw) return;
        await S.store.backend.req('PUT', `/api/users/${it.dataset.id}`, { password: pw }); toast('パスワードを再設定しました');
      } else if (it && e.target.closest('.dis')) {
        const dis = e.target.textContent === '無効化';
        if (dis && !(await confirmDialog('ユーザーの無効化', 'このユーザーをログインできないようにしますか？', { ok: '無効化', danger: true }))) return;
        await S.store.backend.req('PUT', `/api/users/${it.dataset.id}`, { disabled: dis }); load();
      }
    } catch (err) { showError(err); }
  });
  load();
  return card;
}
function backupCard() {
  const card = h(`<div class="card stack"><h3>バックアップ・復元</h3>
    <div class="small muted">サーバーは起動時と24時間ごとに自動バックアップを保存します（data/backups、30世代）。バックアップには個人情報が含まれます。保管場所に注意してください。</div>
    <div class="row"><button class="btn dl">⬇ バックアップをダウンロード</button><button class="btn run">今すぐサーバーにバックアップ</button>
    <label class="btn danger">⬆ ファイルから復元<input type="file" accept=".json" hidden></label></div><div class="bl small"></div></div>`);
  const load = async () => { try { const r = await S.store.backend.req('GET', '/api/backups'); $('.bl', card).innerHTML = '<b>サーバー上のバックアップ</b>' + r.files.slice(0, 10).map((f) => `<div class="row">${esc(f)} <button class="btn sm rs" data-f="${esc(f)}">この時点に復元</button></div>`).join(''); } catch (e) { showError(e); } };
  const restore = async (payload, label) => {
    if (!(await confirmDialog('データの復元', `${label} の内容で全データを置き換えます。\n現在のデータは復元前に自動でバックアップされます。続けますか？`, { ok: '復元する', danger: true }))) return;
    try { await S.store.backend.req('POST', '/api/restore', payload); toast('復元しました。再読み込みします。'); setTimeout(() => location.reload(), 1200); } catch (e) { showError(e); }
  };
  $('.dl', card).onclick = () => { location.href = '/api/backup'; };
  $('.run', card).onclick = async () => { try { await S.store.backend.req('POST', '/api/backups/run'); toast('バックアップしました'); load(); } catch (e) { showError(e); } };
  $('input[type=file]', card).onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { const dump = JSON.parse(await f.text()); await restore({ dump }, f.name); } catch (err) { showError(err); } };
  card.addEventListener('click', (e) => { const b = e.target.closest('.rs'); if (b) restore({ file: b.dataset.f }, b.dataset.f); });
  load();
  return card;
}
function demoCard() {
  const card = h(`<div class="card stack"><h3>体験版</h3><div class="small">この体験版のデータは、このブラウザ内にのみ保存されます（他の端末とは同期しません）。登録されている利用者・スタッフはすべて架空です。<br><b>実際の利用者情報は入力しないでください。</b>本番運用はサーバー版（README参照）で行ってください。</div>
    <div class="row"><button class="btn dl">データをJSONで保存</button><button class="btn danger reset">体験データを初期化</button></div></div>`);
  $('.dl', card).onclick = () => download('houmon-shift-demo.json', JSON.stringify(S.store.backend.db), 'application/json');
  $('.reset', card).onclick = async () => { if (await confirmDialog('初期化', '体験データを削除して作り直します。', { ok: '初期化', danger: true })) { S.store.backend.reset(); location.reload(); } };
  return card;
}
function auditCard() {
  const AL = { login: 'ログイン', login_failed: 'ログイン失敗', logout: 'ログアウト', setup: '初期設定', password_change: 'パスワード変更', user_create: 'ユーザー作成', user_update: 'ユーザー変更', backup_download: 'バックアップ取得', backup_run: 'バックアップ実行', restore: '復元' };
  const card = h(`<div class="card stack"><h3>監査ログ（管理者のみ）</h3><div class="small muted">ログイン・権限変更・バックアップ・復元などの記録です（直近500件）。</div><button class="btn sm ld">表示する</button><div class="al"></div></div>`);
  $('.ld', card).onclick = async () => {
    try {
      const r = await S.store.backend.req('GET', '/api/audit');
      $('.al', card).innerHTML = `<div class="tblwrap"><table class="tbl small"><tr><th>日時</th><th>ユーザー</th><th>操作</th><th>接続元</th><th>詳細</th></tr>${r.audit.map((x) => `<tr><td class="nowrap">${fmtDateTime(x.at)}</td><td>${esc(x.user || '')}</td><td>${esc(AL[x.action] || x.action)}</td><td>${esc(x.ip || '')}</td><td>${esc(x.detail || '')}</td></tr>`).join('')}</table></div>`;
    } catch (e) { showError(e); }
  };
  return card;
}

function historyCard() {
  const card = h(`<div class="card stack"><h3>変更履歴</h3><div class="small muted">誰が・いつ・何を変更したかを記録しています（直近200件）。</div><button class="btn sm ld">表示する</button><div class="hl"></div></div>`);
  $('.ld', card).onclick = async () => {
    try {
      const r = await S.store.backend.history({ limit: 200 });
      const name = (c, d) => (c === 'visits' ? S.store.get('clients', d?.clientId)?.name : d?.name) || '';
      const CL = { clients: '利用者', staff: 'スタッフ', rules: '基本シフト', visits: '訪問', events: 'イベント', memos: 'メモ', days: '日の状態', settings: '設定', system: 'システム' };
      $('.hl', card).innerHTML = `<div class="tblwrap"><table class="tbl small"><tr><th>日時</th><th>変更者</th><th>操作</th><th>対象</th><th>内容</th></tr>${r.history.map((x) => `<tr><td class="nowrap">${fmtDateTime(x.at)}</td><td>${esc(x.user)}</td><td>${{ create: '追加', update: '変更', delete: '削除', restore: '復元' }[x.action] || x.action}</td><td>${CL[x.collection] || x.collection} ${esc(name(x.collection, x.after || x.before))}</td><td>${esc(x.label || '')}${x.collection === 'visits' && x.before && x.after ? `<div class="muted">${esc(`${x.before.date} ${x.before.start || ''} → ${x.after.date} ${x.after.start || ''}`)}</div>` : ''}</td></tr>`).join('')}</table></div>`;
    } catch (e) { showError(e); }
  };
  return card;
}

// ============ 初期設定ウィザード ============
const STEPS = ['事業所の基本設定', '利用者マスター登録', 'スタッフマスター登録', '勤務時間・休日設定', '基本訪問シフト登録', 'シフトの自動生成', '印刷設定'];
export function renderWizard(main) {
  const root = h(`<div class="page" style="max-width:820px"></div>`);
  main.appendChild(root);
  const draw = () => {
    const c = cfgOf();
    const step = Math.min(c.wizardStep || 0, STEPS.length - 1);
    root.innerHTML = '';
    root.appendChild(h(`<div class="stack"><h2>初期設定ウィザード</h2><div class="small muted">途中で中断しても進み具合は保存されます。各設定は後から「設定」や各画面で変更できます。</div>
      <div class="wizard-steps">${STEPS.map((s, i) => `<span class="st ${i === step ? 'on' : i < step ? 'done' : ''}" data-i="${i}" style="cursor:pointer">${i + 1}. ${s}</span>`).join('')}</div></div>`));
    const body = h(`<div class="card stack"></div>`);
    root.appendChild(body);
    const nav = h(`<div class="row" style="margin-top:12px">${step > 0 ? '<button class="btn back">← 戻る</button>' : ''}<button class="btn skip">あとで設定する（終了）</button><button class="btn primary next right">${step === STEPS.length - 1 ? '完了してシフト画面へ' : '次へ →'}</button></div>`);
    root.appendChild(nav);
    const go = async (n, patch = {}) => { try { await saveCfg({ wizardStep: n, ...patch }, '初期設定の進行'); } catch (e) { showError(e); } };
    $$('.wizard-steps .st', root).forEach((el) => { el.onclick = () => go(Number(el.dataset.i)); });
    const back = $('.back', nav); if (back) back.onclick = () => go(step - 1);
    $('.skip', nav).onclick = async () => { await go(step, { wizardDone: true }); location.hash = '#/shift'; };
    let beforeNext = null;
    $('.next', nav).onclick = async () => {
      if (beforeNext && (await beforeNext()) === false) return;
      if (step === STEPS.length - 1) { await go(step, { wizardDone: true }); location.hash = '#/shift'; } else go(step + 1);
    };
    const nClients = S.store.all('clients').length, nStaff = S.store.all('staff').length, nRules = S.store.all('rules').length;
    if (step === 0) {
      body.appendChild(h(`<div class="stack"><h3>1. 事業所の基本設定</h3><label class="field"><span>事業所名</span><input type="text" name="officeName" value="${esc(c.officeName)}"></label>
        <div class="grid2"><label class="field"><span>シフト表示開始</span><input type="time" name="dayStart" value="${c.dayStart}"></label><label class="field"><span>シフト表示終了</span><input type="time" name="dayEnd" value="${c.dayEnd}"></label>
        <label class="field"><span>時間軸の間隔（分）</span><select name="slot">${[5, 10, 15, 30].map((n) => `<option ${c.slot == n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="field"><span>標準の訪問時間（分）</span><input type="number" name="defaultDuration" value="${c.defaultDuration}"></label></div>
        <label class="check"><input type="checkbox" name="excludeHolidays" ${c.excludeHolidays ? 'checked' : ''}> 祝日は定期訪問を自動生成しない</label></div>`));
      beforeNext = async () => { const f = Object.fromEntries($$('[name]', body).map((i) => [i.name, i.type === 'checkbox' ? i.checked : i.value])); await saveCfg({ ...f, slot: Number(f.slot), defaultDuration: Number(f.defaultDuration) }); };
    } else if (step === 1) {
      body.appendChild(h(`<div class="stack"><h3>2. 利用者マスター登録</h3><div>現在 <b>${nClients}</b> 名登録されています。</div>
        <div class="infobox small">Excel・CSVファイルの読み込み、またはExcelから一覧をコピーして貼り付けると、まとめて登録できます。必須は利用者名のみです。フリガナ・担当などは後から追加できます。</div>
        <div class="row"><button class="btn primary imp">📥 一括登録（Excel・CSV・貼り付け）</button><a class="btn" href="#/clients">利用者一覧を開く</a></div></div>`));
      $('.imp', body).onclick = () => importDialog('clients', draw);
    } else if (step === 2) {
      body.appendChild(h(`<div class="stack"><h3>3. スタッフマスター登録</h3><div>現在 <b>${nStaff}</b> 名登録されています。</div>
        <div class="row"><button class="btn primary imp">📥 一括登録</button><button class="btn add">＋ 1人ずつ追加</button><a class="btn" href="#/staff">スタッフ一覧（並べ替え）</a></div></div>`));
      $('.imp', body).onclick = () => importDialog('staff', draw);
      $('.add', body).onclick = () => editStaff(null);
    } else if (step === 3) {
      body.appendChild(h(`<div class="stack"><h3>4. 勤務時間・休日設定</h3><div class="small muted">スタッフをタップして勤務曜日・勤務時間・休憩・休みを設定します。シフト表では勤務時間外・休憩・休日がグレーで表示され、重複チェックに使われます。</div>
        <div class="list">${S.store.all('staff').filter((s) => !s.retired).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((s) => `<div class="item" data-id="${s.id}"><div class="grow"><b>${esc(s.name)}</b><div class="sub">${(s.workDays || []).sort().map((d) => '日月火水木金土'[d]).join('')} ${s.start || ''}〜${s.end || ''} 休憩${s.breakStart || ''}〜${s.breakEnd || ''}</div></div><span>›</span></div>`).join('') || '<div class="empty">先にスタッフを登録してください</div>'}</div></div>`));
      body.onclick = (e) => { const it = e.target.closest('[data-id]'); if (it) editStaff(S.store.get('staff', it.dataset.id)); };
    } else if (step === 4) {
      body.appendChild(h(`<div class="stack"><h3>5. 基本訪問シフト登録</h3><div>現在 <b>${nRules}</b> 件登録されています。</div>
        <div class="infobox small">利用者ごとに「曜日・開始時間・訪問時間・担当・頻度（毎週・隔週・月1回・月2回・第n週など）」を登録します。今お使いのExcelのタイムテーブルから取り込むこともできます（基本シフト画面の「Excelから取り込み」）。</div>
        <div class="row"><button class="btn primary add">＋ 基本シフトを登録</button><a class="btn" href="#/base">基本シフト画面（Excel取り込み）</a></div></div>`));
      $('.add', body).onclick = () => editRule(null);
    } else if (step === 5) {
      body.appendChild(h(`<div class="stack"><h3>6. シフトの自動生成</h3><div>基本シフトから、翌週・翌月など指定期間の訪問予定を作成します。何度実行しても重複しません。</div>
        <div><button class="btn primary gen">⚙ 予定を自動生成</button></div><div class="small muted">生成済み：${S.store.all('visits').length} 件</div></div>`));
      $('.gen', body).onclick = () => generateDialog();
    } else if (step === 6) {
      const pr = { ...defaultSettings().print, ...(c.print || {}) };
      body.appendChild(h(`<div class="stack"><h3>7. 印刷設定</h3><div class="grid2">
        <label class="field"><span>用紙</span><select name="paper"><option ${pr.paper === 'A4' ? 'selected' : ''}>A4</option><option ${pr.paper === 'A3' ? 'selected' : ''}>A3</option></select></label>
        <label class="field"><span>向き</span><select name="orientation"><option value="portrait" ${pr.orientation === 'portrait' ? 'selected' : ''}>縦</option><option value="landscape" ${pr.orientation === 'landscape' ? 'selected' : ''}>横</option></select></label>
        <label class="field"><span>印刷する時間帯（開始）</span><input type="time" name="from" value="${pr.from}"></label><label class="field"><span>（終了）</span><input type="time" name="to" value="${pr.to}"></label>
        <label class="field"><span>文字サイズ(pt)</span><input type="number" name="fontSize" value="${pr.fontSize}"></label>
        <label class="field"><span>カラー</span><select name="color"><option value="1" ${pr.color ? 'selected' : ''}>カラー</option><option value="0" ${!pr.color ? 'selected' : ''}>白黒</option></select></label></div>
        <div class="small muted">印刷・出力画面でプレビューを見ながら変更することもできます。</div></div>`));
      beforeNext = async () => { const f = Object.fromEntries($$('[name]', body).map((i) => [i.name, i.value])); await saveCfg({ print: { ...pr, ...f, fontSize: Number(f.fontSize), color: f.color === '1', fit: true } }); };
    }
  };
  draw();
  return { update: () => { const a = document.activeElement; if (!(root.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName))) draw(); } };
}
