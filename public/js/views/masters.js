// 利用者マスター・スタッフマスター・一括取り込み
import { esc, uid, byKana, kanaRow, KANA_ROWS, matchPerson, hiraToKata, cleanName, decodeText, parseDelimited, WD, isKanaOnly, download, toCsv } from '../util.js';
import { CLIENT_STATUS, JOBS, jobCategory, detectColumns, analyzeImport, summarizeImport, CATEGORY_LABEL, describeRule } from '../logic.js';
import { S, h, $, $$, toast, showError, openDialog, confirmDialog, chipGroup, weekdayItems, sortedStaff, staffOptions, canEdit, prefs, toggleFav, makeSortable, quickAddClient } from '../ui.js';

// ============ 取り込み共通 ============
/** ファイル／貼り付けから表データ（2次元配列）を得る。Excel は複数シート選択可 */
export async function readTable(source) {
  if (typeof source === 'string') return { rows: parseDelimited(source), info: '貼り付けデータ' };
  const file = source;
  const name = file.name.toLowerCase();
  if (name.endsWith('.xlsx') || name.endsWith('.xlsm')) {
    if (!window.ExcelJS) throw new Error('Excel 読み込み機能の準備ができていません。少し待ってから再度お試しください。');
    const wb = new window.ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    const sheets = wb.worksheets.map((ws) => ws.name);
    return { workbook: wb, sheets, info: `${file.name}（${sheets.length}シート）` };
  }
  if (name.endsWith('.xls')) throw new Error('古い形式（.xls）には対応していません。Excel で「.xlsx」形式で保存し直してください。');
  const { text, encoding } = await decodeText(await file.arrayBuffer());
  return { rows: parseDelimited(text), info: `${file.name}（文字コード：${encoding}）` };
}
export function cellText(v) {
  if (v == null) return '';
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map((r) => r.text).join('');
    if (v.text != null) return String(v.text);
    if (v.result != null) return String(v.result);
    if (v instanceof Date) return `${v.getUTCHours()}:${String(v.getUTCMinutes()).padStart(2, '0')}`;
    return '';
  }
  return String(v);
}
export function sheetRows(ws) {
  const rows = [];
  ws.eachRow({ includeEmpty: true }, (row, r) => { const arr = []; row.eachCell({ includeEmpty: true }, (cell, c) => { arr[c - 1] = cellText(cell.value); }); rows[r - 1] = arr; });
  return rows.map((r) => r || []);
}

/** 取り込みウィザード（利用者・スタッフ共通） kind: 'clients' | 'staff' */
export function importDialog(kind, onDone) {
  const label = kind === 'clients' ? '利用者' : 'スタッフ';
  const st = { rows: null, wb: null, sheet: null, cols: null, items: null };
  const body = h(`<div class="stack">
    <div class="infobox small">Excel（.xlsx）・CSV（UTF-8 / BOM付き / Shift-JIS）・Excelやスプレッドシートからのコピー貼り付けに対応しています。氏名だけの一覧でも登録できます。<br>取り込み前に内容を確認・修正できます。既存データを無断で上書き・削除することはありません。</div>
    <div class="row"><label class="btn">📄 ファイルを選択<input type="file" accept=".xlsx,.xlsm,.csv,.txt,.tsv" hidden></label><span class="muted small finfo"></span></div>
    <details><summary class="btn sm">📋 一覧を貼り付ける</summary><textarea class="paste" placeholder="例：&#10;山田 花子&#9;ヤマダ ハナコ&#10;佐藤 一郎&#10;（改行・タブ・カンマ区切りに対応）" style="margin-top:6px"></textarea><button class="btn sm primary readpaste">貼り付け内容を読み込む</button></details>
    <div class="sheetsel"></div><div class="colsel"></div><div class="preview"></div></div>`);
  const d = openDialog({ title: `${label}の一括登録`, body, wide: true, actions: [{ label: '閉じる' }, { label: '確認した内容で登録', primary: true, onClick: () => commit() }] });
  $('input[type=file]', body).onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const r = await readTable(f);
      $('.finfo', body).textContent = r.info;
      if (r.workbook) {
        st.wb = r.workbook;
        const sel = h(`<label class="field"><span>対象シート</span><select>${r.sheets.map((s) => `<option>${esc(s)}</option>`).join('')}</select></label>`);
        $('.sheetsel', body).innerHTML = ''; $('.sheetsel', body).appendChild(sel);
        const pick = () => { st.rows = sheetRows(st.wb.getWorksheet($('select', sel).value)); detect(); };
        $('select', sel).onchange = pick; pick();
      } else { $('.sheetsel', body).innerHTML = ''; st.rows = r.rows; detect(); }
    } catch (err) { showError(err); }
  };
  $('.readpaste', body).onclick = () => { st.rows = parseDelimited($('.paste', body).value); $('.sheetsel', body).innerHTML = ''; $('.finfo', body).textContent = '貼り付けデータ'; detect(); };

  function detect() {
    st.cols = detectColumns(st.rows);
    renderCols();
  }
  function renderCols() {
    const width = Math.max(1, ...st.rows.slice(0, 50).map((r) => r.length));
    const header = st.cols.headerRow >= 0 ? st.rows[st.cols.headerRow] : [];
    const opt = (sel, blank) => `${blank ? '<option value="-1">なし</option>' : ''}${Array.from({ length: width }, (_, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${String.fromCharCode(65 + (i % 26))}列 ${esc(header[i] || st.rows.find((r) => r[i])?.[i] || '').slice(0, 12)}</option>`).join('')}`;
    const el = h(`<div class="grid2">
      <label class="field"><span>氏名の列（自動判定）</span><select name="name">${opt(st.cols.nameCol)}</select></label>
      <label class="field"><span>フリガナの列</span><select name="kana">${opt(st.cols.kanaCol, true)}</select></label>
      <label class="field"><span>見出し行</span><select name="hdr"><option value="-1">見出しなし</option>${st.rows.slice(0, 10).map((r, i) => `<option value="${i}" ${st.cols.headerRow === i ? 'selected' : ''}>${i + 1}行目：${esc(r.filter(Boolean).join(' / ').slice(0, 30))}</option>`).join('')}</select></label>
      ${kind === 'clients' ? `<label class="field"><span>エリアの列（任意）</span><select name="area">${opt(-1, true)}</select></label><label class="field"><span>メモ・備考の列（任意）</span><select name="note">${opt(-1, true)}</select></label>`
        : `<label class="field"><span>職種の列（任意）</span><select name="job">${opt(header.findIndex((x) => /職種|資格/.test(x || '')), true)}</select></label>`}
    </div>`);
    $('.colsel', body).innerHTML = ''; $('.colsel', body).appendChild(el);
    el.onchange = () => { const f = Object.fromEntries($$('select', el).map((s) => [s.name, Number(s.value)])); st.cols = { nameCol: f.name, kanaCol: f.kana, headerRow: f.hdr, area: f.area, note: f.note, job: f.job }; analyze(); };
    el.onchange();
  }
  function analyze() {
    const { nameCol, kanaCol, headerRow } = st.cols;
    const entries = st.rows.slice(headerRow + 1).map((r) => ({ name: r[nameCol], kana: kanaCol >= 0 ? r[kanaCol] : '', extra: { area: st.cols.area >= 0 ? r[st.cols.area] : '', note: st.cols.note >= 0 ? r[st.cols.note] : '', job: st.cols.job >= 0 ? r[st.cols.job] : '' } }))
      .filter((e) => String(e.name || '').trim());
    st.items = analyzeImport(entries, S.store.all(kind));
    renderPreview();
  }
  function renderPreview() {
    const c = summarizeImport(st.items);
    const A = { new: ['新規', 'ok'], update: ['更新', 'info'], exists: ['登録済み', ''], review: ['要確認', 'warn'], skip: ['除外', ''] };
    const el = h(`<div class="stack">
      <div class="statline"><div class="stat"><b>${c.new}</b>新規登録</div><div class="stat"><b>${c.update}</b>更新</div><div class="stat"><b>${c.review}</b>要確認・重複候補</div><div class="stat"><b>${c.exists}</b>登録済み</div><div class="stat"><b>${c.skip}</b>除外</div></div>
      ${!st.items.some((i) => i.kana) && kind === 'clients' ? '<div class="warnbox small">フリガナがありません。漢字の読みは自動では確定しません。登録後「フリガナ未確認」の一覧から入力できます（あいうえお順の並びに必要です）。</div>' : ''}
      <div class="tblwrap"><table class="tbl"><tr><th>判定</th><th>氏名</th><th>フリガナ</th><th>理由・元の値</th><th>登録</th></tr>
      ${st.items.map((it, i) => `<tr data-i="${i}"><td><span class="badge ${A[it.action][1]}">${A[it.action][0]}</span></td>
        <td><input type="text" data-f="name" value="${esc(it.name)}" style="min-width:110px;width:100%"></td>
        <td><input type="text" data-f="kana" value="${esc(it.kana)}" placeholder="${it.kanaFromName ? '' : '未入力'}" style="min-width:110px;width:100%"></td>
        <td class="small">${esc(it.reason)}${it.raw !== it.name ? `<div class="muted">元：${esc(it.raw)}</div>` : ''}</td>
        <td><select data-f="action">
          <option value="new" ${it.action === 'new' ? 'selected' : ''}>新規登録</option>
          ${it.matchId ? `<option value="update" ${it.action === 'update' ? 'selected' : ''}>既存を更新（空欄の項目のみ）</option>` : ''}
          <option value="skip" ${['skip', 'exists', 'review'].includes(it.action) ? 'selected' : ''}>登録しない</option></select></td></tr>`).join('')}
      </table></div><div class="small muted">「要確認」は初期状態で「登録しない」です。内容を確認し、必要なら「新規登録」に変更してください（同姓同名は自動で統合しません）。</div></div>`);
    el.addEventListener('change', (e) => {
      const tr = e.target.closest('tr[data-i]'); if (!tr) return;
      const it = st.items[Number(tr.dataset.i)];
      const f = e.target.dataset.f;
      if (f === 'action') it.choice = e.target.value; else it[f] = e.target.value;
    });
    $('.preview', body).innerHTML = ''; $('.preview', body).appendChild(el);
  }
  async function commit() {
    if (!st.items) { toast('ファイルを選択するか、一覧を貼り付けてください', { error: true }); return false; }
    const ops = []; let nNew = 0, nUpd = 0;
    const maxOrder = Math.max(0, ...S.store.all('staff').map((s) => s.order || 0));
    for (const it of st.items) {
      const choice = it.choice || (['new', 'update'].includes(it.action) ? it.action : 'skip');
      const name = cleanName(it.name);
      if (choice === 'skip' || !name) continue;
      const kana = it.kana ? hiraToKata(String(it.kana).trim()) : '';
      if (choice === 'update' && it.matchId) {
        const cur = S.store.get(kind, it.matchId);
        const upd = { ...cur };
        if (!cur.kana && kana) { upd.kana = kana; upd.kanaChecked = !it.kanaFromName; }
        if (kind === 'clients' && !cur.area && it.extra.area) upd.area = it.extra.area;
        ops.push({ c: kind, id: cur.id, data: upd }); nUpd++;
      } else {
        const base = { id: uid(kind === 'clients' ? 'c' : 's'), name, kana, kanaChecked: !!kana && !it.kanaFromName };
        if (kind === 'clients') Object.assign(base, { status: 'active', area: it.extra.area || '', note: it.extra.note || '', createdAt: new Date().toISOString() });
        else Object.assign(base, { job: JOBS.includes(it.extra.job) ? it.extra.job : guessJob(it.extra.job), order: maxOrder + nNew + 1, color: COLORS[(maxOrder + nNew) % COLORS.length], workDays: [1, 2, 3, 4, 5], start: '08:30', end: '17:30', breakStart: '12:00', breakEnd: '13:00' });
        ops.push({ c: kind, id: base.id, data: base }); nNew++;
      }
    }
    if (!ops.length) { toast('登録する行がありません', { error: true }); return false; }
    if (!(await confirmDialog('登録の確認', `新規 ${nNew} 件、更新 ${nUpd} 件を登録します。`, { ok: '登録する' }))) return false;
    await S.store.commit(ops, { label: `${label}一括登録（新規${nNew}・更新${nUpd}）` });
    toast(`${label}を登録しました（新規 ${nNew} 件・更新 ${nUpd} 件）`);
    onDone && onDone();
  }
  return d;
}
const COLORS = ['#1d6fb8', '#2b8a3e', '#c2255c', '#e8590c', '#5f3dc4', '#0b7285', '#a61e4d', '#5c940d', '#d6336c', '#364fc7', '#862e9c', '#087f5b', '#e67700', '#495057'];
function guessJob(s) { s = String(s || ''); if (/准/.test(s)) return '准看護師'; if (/看護|Ns|NS/.test(s)) return '看護師'; if (/PT|理学/.test(s)) return 'PT'; if (/OT|作業/.test(s)) return 'OT'; if (/ST|言語/.test(s)) return 'ST'; return '看護師'; }

// ============ 利用者 ============
const cs = { q: '', row: null, status: 'active', kanaMissing: false };
export function renderClients(main, params) {
  const root = h(`<div class="page"></div>`);
  main.appendChild(root);
  const draw = () => {
    const all = S.store.all('clients');
    const noKana = all.filter((c) => c.status !== 'ended' && (!c.kana || c.kanaChecked === false)).length;
    root.innerHTML = '';
    root.appendChild(h(`<div class="row" style="margin-bottom:10px"><h2>利用者</h2><span class="muted">${all.filter((c) => c.status !== 'ended').length}名</span>
      <span class="right row">${canEdit() ? '<button class="btn" data-a="import">📥 一括登録</button><button class="btn primary" data-a="add">＋ 追加</button>' : ''}<button class="btn" data-a="csv">CSV出力</button></span></div>`));
    const ctl = h(`<div class="card stack">
      <input type="search" placeholder="氏名・ふりがな・カタカナで検索" value="${esc(cs.q)}" style="width:100%">
      <div class="kanaidx">${[...KANA_ROWS, '他', '未'].map((k) => `<button data-k="${k}" class="${cs.row === k ? 'on' : ''}">${k}</button>`).join('')}</div>
      <div class="chips">${[['active', '利用中'], ['hospital', '入院中'], ['paused', '休止中'], ['resume', '再開予定'], ['new', '新規'], ['ended', '利用終了'], ['all', 'すべて（終了除く）']].map(([k, l]) => `<button class="chip sm ${cs.status === k && !cs.kanaMissing ? 'on' : ''}" data-s="${k}">${l}</button>`).join('')}
        <button class="chip sm ${cs.kanaMissing ? 'on' : ''}" data-s="kana">フリガナ未確認 ${noKana ? `<span class="badge warn">${noKana}</span>` : ''}</button></div></div>`);
    root.appendChild(ctl);
    $('input', ctl).oninput = (e) => { cs.q = e.target.value; drawList(); };
    ctl.onclick = (e) => {
      const k = e.target.closest('[data-k]'); if (k) { cs.row = cs.row === k.dataset.k ? null : k.dataset.k; draw(); return; }
      const s = e.target.closest('[data-s]'); if (s) { if (s.dataset.s === 'kana') cs.kanaMissing = !cs.kanaMissing; else { cs.status = s.dataset.s; cs.kanaMissing = false; } draw(); }
    };
    const listEl = h(`<div class="list" style="margin-top:12px"></div>`);
    root.appendChild(listEl);
    const drawList = () => {
      let list = all;
      if (cs.kanaMissing) list = list.filter((c) => c.status !== 'ended' && (!c.kana || c.kanaChecked === false));
      else if (cs.status === 'all') list = list.filter((c) => c.status !== 'ended');
      else list = list.filter((c) => (c.status || 'active') === cs.status);
      if (cs.q) list = list.filter((c) => matchPerson(c, cs.q));
      if (cs.row) list = list.filter((c) => (c.kana ? kanaRow(c.kana) : '未') === cs.row);
      list.sort(byKana);
      const fav = new Set(prefs().fav || []);
      listEl.innerHTML = list.length ? '' : '<div class="empty">該当する利用者がいません</div>';
      if (cs.kanaMissing && list.length && canEdit()) {
        listEl.appendChild(h(`<div class="item" style="cursor:default;background:#fffaf0"><span class="small">フリガナを入力して Enter（または「確定」）で保存できます。自動で読みを確定することはありません。</span></div>`));
      }
      for (const c of list.slice(0, 500)) {
        const staffNames = [...new Set(S.store.all('rules').filter((r) => r.clientId === c.id && r.active !== false).map((r) => S.store.get('staff', r.staffId)?.name).filter(Boolean))];
        const it = h(`<div class="item" data-id="${c.id}"><span>${fav.has(c.id) ? '★' : ''}</span><div class="grow"><div class="title">${esc(c.name)} ${c.status && c.status !== 'active' ? `<span class="badge warn">${CLIENT_STATUS[c.status]}</span>` : ''}</div>
          <div class="sub">${esc(c.kana || 'フリガナ未登録')}${c.kanaChecked === false && c.kana ? '（未確認）' : ''} ${c.area ? '・' + esc(c.area) : ''} ${staffNames.length ? '・担当 ' + esc(staffNames.join('、')) : ''}</div></div>
          ${cs.kanaMissing && canEdit() ? `<input type="text" class="kin" placeholder="フリガナ" value="${esc(c.kana || '')}" style="width:150px"><button class="btn sm kok">確定</button>` : '<span>›</span>'}</div>`);
        listEl.appendChild(it);
      }
    };
    listEl.addEventListener('click', async (e) => {
      const it = e.target.closest('[data-id]'); if (!it) return;
      const c = S.store.get('clients', it.dataset.id);
      if (e.target.closest('.kin')) return;
      if (e.target.closest('.kok')) { await saveKana(c, $('.kin', it).value); return; }
      editClient(c);
    });
    listEl.addEventListener('keydown', async (e) => { if (e.key === 'Enter' && e.target.classList.contains('kin')) { const c = S.store.get('clients', e.target.closest('[data-id]').dataset.id); await saveKana(c, e.target.value); } });
    drawList();
    root.onclick = (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'import') importDialog('clients');
      else if (a === 'add') editClient(null);
      else if (a === 'csv') download(`利用者一覧.csv`, toCsv([['利用者ID', '氏名', 'フリガナ', '状況', 'エリア', '特記事項'], ...all.sort(byKana).map((c) => [c.id, c.name, c.kana, CLIENT_STATUS[c.status || 'active'], c.area, c.note])]), 'text/csv');
    };
  };
  async function saveKana(c, kana) {
    kana = hiraToKata(String(kana || '').trim());
    if (!kana) { toast('フリガナを入力してください', { error: true }); return; }
    await S.store.commit([{ c: 'clients', id: c.id, data: { ...c, kana, kanaChecked: true } }], { label: 'フリガナ確定' }).catch(showError);
  }
  draw();
  if (params.id) setTimeout(() => editClient(S.store.get('clients', params.id)), 50);
  if (params.import) setTimeout(() => importDialog('clients'), 50);
  return { update: draw };
}

export function editClient(c0) {
  const isNew = !c0;
  const c = c0 ? structuredClone(c0) : { id: uid('c'), name: '', kana: '', status: 'new', staffIds: [], prefDays: [], ngDays: [] };
  const ro = !canEdit();
  const body = h(`<div class="stack">
    <div class="grid2">
      <label class="field"><span>利用者名（必須）</span><input type="text" name="name" value="${esc(c.name)}"></label>
      <label class="field"><span>フリガナ</span><input type="text" name="kana" value="${esc(c.kana || '')}" placeholder="ヤマダ ハナコ"></label>
      <label class="field"><span>利用状況</span><select name="status">${Object.entries(CLIENT_STATUS).map(([k, v]) => `<option value="${k}" ${c.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="field"><span>訪問先エリア</span><input type="text" name="area" value="${esc(c.area || '')}"></label>
      <label class="field"><span>担当職種</span><select name="jobType"><option value="">指定なし</option><option value="nurse" ${c.jobType === 'nurse' ? 'selected' : ''}>看護</option><option value="rehab" ${c.jobType === 'rehab' ? 'selected' : ''}>リハビリ</option><option value="any" ${c.jobType === 'any' ? 'selected' : ''}>どちらも</option></select></label>
      <label class="field"><span>スタッフ指定</span><select name="designatedStaffId">${staffOptions(c.designatedStaffId, { blank: '指定なし' })}</select></label>
      <label class="field"><span>希望時間帯</span><select name="prefTime">${[['', '指定なし'], ['am', '午前希望'], ['pm', '午後希望'], ['time', '時間指定あり']].map(([k, v]) => `<option value="${k}" ${c.prefTime === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="field"><span>希望時間・訪問不可の時間帯など</span><input type="text" name="prefNote" value="${esc(c.prefNote || '')}" placeholder="例：16:30以降、火曜午前不可"></label>
    </div>
    <div><div class="small muted">担当スタッフ</div><div class="staffs"></div></div>
    <div><div class="small muted">希望曜日</div><div class="pref"></div></div>
    <div><div class="small muted">訪問不可曜日</div><div class="ng"></div></div>
    <label class="field"><span>特記事項（シフト表に表示）</span><input type="text" name="note" value="${esc(c.note || '')}"></label>
    <label class="field"><span>メモ</span><textarea name="memo">${esc(c.memo || '')}</textarea></label>
    ${!isNew ? `<div class="small muted">利用者ID：${esc(c.id)}　<a href="#/shift?client=${c.id}">訪問予定を見る</a>　<a href="#/base?client=${c.id}">基本シフト</a>　<a href="#/events?client=${c.id}">イベント</a></div>` : ''}
  </div>`);
  $('.staffs', body).appendChild(chipGroup(sortedStaff().map((s) => ({ value: s.id, label: s.name })), c.staffIds || [], (v) => { c.staffIds = v; }, { multi: true }));
  $('.pref', body).appendChild(chipGroup(weekdayItems(), c.prefDays || [], (v) => { c.prefDays = v; }, { multi: true }));
  $('.ng', body).appendChild(chipGroup(weekdayItems(), c.ngDays || [], (v) => { c.ngDays = v; }, { multi: true }));
  const fav = h(`<button class="btn sm">${(prefs().fav || []).includes(c.id) ? '★ お気に入り解除' : '☆ お気に入り'}</button>`);
  fav.onclick = () => { const on = toggleFav(c.id); fav.textContent = on ? '★ お気に入り解除' : '☆ お気に入り'; };
  if (!isNew) body.prepend(fav);
  if (ro) $$('input,select,textarea,.chip', body).forEach((i) => { i.disabled = true; });
  openDialog({ title: isNew ? '利用者の追加' : '利用者情報', body, wide: true, actions: ro ? [{ label: '閉じる' }] : [
    { label: 'キャンセル' },
    { label: '保存', primary: true, onClick: async () => {
      for (const i of $$('[name]', body)) c[i.name] = i.value;
      c.name = cleanName(c.name);
      if (!c.name) { toast('利用者名を入力してください', { error: true }); return false; }
      if (c.kana) c.kana = hiraToKata(c.kana.trim());
      if (c.kana !== (c0?.kana || '')) c.kanaChecked = !!c.kana;
      if (isNew) {
        const dup = S.store.all('clients').find((x) => x.name.replace(/\s/g, '') === c.name.replace(/\s/g, ''));
        if (dup && !(await confirmDialog('同名の利用者', `「${c.name}」は登録済みです。同姓同名の別の方として登録しますか？`, { ok: '別人として登録' }))) return false;
        c.createdAt = new Date().toISOString();
      }
      if (c0 && c.status === 'ended' && c0.status !== 'ended') {
        const fut = S.store.all('visits').filter((v) => v.clientId === c.id && v.date >= new Date().toISOString().slice(0, 10) && v.status === 'scheduled');
        if (fut.length && await confirmDialog('利用終了', `今後の訪問予定 ${fut.length} 件を「中止」にしますか？（履歴は残ります）`, { ok: '中止にする' })) {
          await S.store.commit([{ c: 'clients', id: c.id, data: c }, ...fut.map((v) => ({ c: 'visits', id: v.id, data: { ...v, status: 'cancelled', note: (v.note || '') + ' 利用終了' } }))], { label: '利用終了' });
          return;
        }
      }
      await S.store.commit([{ c: 'clients', id: c.id, data: c }], { label: isNew ? '利用者追加' : '利用者情報更新' });
      toast('保存しました');
    } },
  ] });
}

// ============ スタッフ ============
export function renderStaff(main) {
  const root = h(`<div class="page"></div>`);
  main.appendChild(root);
  const draw = () => {
    const list = sortedStaff();
    const retired = S.store.all('staff').filter((s) => s.retired);
    root.innerHTML = '';
    root.appendChild(h(`<div class="row" style="margin-bottom:10px"><h2>スタッフ</h2><span class="muted">${list.length}名</span>
      <span class="right row">${canEdit() ? '<button class="btn" data-a="import">📥 一括登録</button><button class="btn primary" data-a="add">＋ 追加</button>' : ''}</span></div>`));
    root.appendChild(h(`<p class="small muted" style="margin-top:0">☰ をドラッグすると、シフト表の列の並び順を変更できます。</p>`));
    const l = h(`<div class="list"></div>`);
    for (const s of list) {
      l.appendChild(h(`<div class="item" data-id="${s.id}">${canEdit() ? '<span class="drag-handle" aria-label="並べ替え">☰</span>' : ''}<span style="width:14px;height:14px;border-radius:3px;background:${s.color || '#999'}"></span>
        <div class="grow"><div class="title">${esc(s.name)} <span class="badge">${esc(s.job || '')}</span> <span class="badge">${CATEGORY_LABEL[jobCategory(s.job)]}</span></div>
        <div class="sub">${(s.workDays || []).slice().sort().map((d) => WD[d]).join('')} ${esc(s.start || '')}〜${esc(s.end || '')}${s.breakStart ? ` 休憩${s.breakStart}〜${s.breakEnd}` : ''} ${esc(s.employment || '')}</div></div>
        ${canEdit() ? '<button class="btn sm up" aria-label="上へ">▲</button><button class="btn sm dn" aria-label="下へ">▼</button>' : ''}</div>`));
    }
    if (!list.length) l.innerHTML = '<div class="empty">スタッフが登録されていません</div>';
    root.appendChild(l);
    if (retired.length) root.appendChild(h(`<details style="margin-top:12px"><summary>退職・非表示のスタッフ（${retired.length}）</summary><div class="list">${retired.map((s) => `<div class="item" data-id="${s.id}">${esc(s.name)}</div>`).join('')}</div></details>`));
    if (canEdit()) makeSortable(l, (ids) => saveOrder(ids));
    root.onclick = (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'import') return importDialog('staff');
      if (a === 'add') return editStaff(null);
      const it = e.target.closest('[data-id]'); if (!it || e.target.closest('.drag-handle')) return;
      const ids = list.map((s) => s.id); const i = ids.indexOf(it.dataset.id);
      if (e.target.closest('.up') && i > 0) { [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; return saveOrder(ids); }
      if (e.target.closest('.dn') && i < ids.length - 1) { [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]]; return saveOrder(ids); }
      if (!e.target.closest('button')) editStaff(S.store.get('staff', it.dataset.id));
    };
  };
  async function saveOrder(ids) {
    const ops = ids.map((id, i) => ({ c: 'staff', id, data: { ...S.store.get('staff', id), order: i } })).filter((o, i) => S.store.get('staff', o.id).order !== i);
    if (ops.length) await S.store.commit(ops, { label: '表示順の変更' }).catch(showError);
  }
  draw();
  return { update: draw };
}
export function editStaff(s0) {
  const isNew = !s0;
  const s = s0 ? structuredClone(s0) : { id: uid('s'), name: '', kana: '', job: '看護師', workDays: [1, 2, 3, 4, 5], start: '08:30', end: '17:30', breakStart: '12:00', breakEnd: '13:00', order: S.store.all('staff').length, color: COLORS[S.store.all('staff').length % COLORS.length], offDates: [] };
  const body = h(`<div class="stack"><div class="grid2">
    <label class="field"><span>氏名（必須）</span><input type="text" name="name" value="${esc(s.name)}"></label>
    <label class="field"><span>フリガナ</span><input type="text" name="kana" value="${esc(s.kana || '')}"></label>
    <label class="field"><span>職種</span><select name="job">${JOBS.map((j) => `<option ${s.job === j ? 'selected' : ''}>${j}</option>`).join('')}</select></label>
    <label class="field"><span>雇用形態</span><input type="text" name="employment" value="${esc(s.employment || '')}" list="emp"><datalist id="emp"><option>常勤</option><option>非常勤</option><option>パート</option></datalist></label>
    <label class="field"><span>勤務開始</span><input type="time" name="start" value="${s.start || ''}"></label>
    <label class="field"><span>勤務終了</span><input type="time" name="end" value="${s.end || ''}"></label>
    <label class="field"><span>休憩開始</span><input type="time" name="breakStart" value="${s.breakStart || ''}"></label>
    <label class="field"><span>休憩終了</span><input type="time" name="breakEnd" value="${s.breakEnd || ''}"></label>
    <label class="field"><span>担当可能エリア</span><input type="text" name="areasText" value="${esc((s.areas || []).join('、'))}" placeholder="東町、西町"></label>
    <label class="field"><span>表示色</span><input type="color" name="color" value="${s.color || '#1d6fb8'}"></label>
  </div>
  <div><div class="small muted">勤務曜日（選択していない曜日は休日）</div><div class="wd"></div></div>
  <label class="field"><span>休み（日付指定、カンマ区切り 例：2026-12-29,2026-12-30）</span><input type="text" name="offText" value="${esc((s.offDates || []).join(','))}"></label>
  <label class="field"><span>訪問可能条件・メモ</span><input type="text" name="conditions" value="${esc(s.conditions || '')}"></label>
  <label class="check"><input type="checkbox" name="retired" ${s.retired ? 'checked' : ''}> 退職・非表示（過去の記録は残ります）</label></div>`);
  $('.wd', body).appendChild(chipGroup(weekdayItems(), s.workDays || [], (v) => { s.workDays = v; }, { multi: true }));
  if (!canEdit()) $$('input,select', body).forEach((i) => { i.disabled = true; });
  openDialog({ title: isNew ? 'スタッフの追加' : 'スタッフ情報', body, wide: true, actions: !canEdit() ? [{ label: '閉じる' }] : [{ label: 'キャンセル' }, { label: '保存', primary: true, onClick: async () => {
    for (const i of $$('[name]', body)) s[i.name] = i.type === 'checkbox' ? i.checked : i.value;
    s.name = cleanName(s.name);
    if (!s.name) { toast('氏名を入力してください', { error: true }); return false; }
    s.kana = hiraToKata(s.kana || '');
    s.areas = s.areasText.split(/[、,]/).map((x) => x.trim()).filter(Boolean); delete s.areasText;
    s.offDates = s.offText.split(/[,、\s]+/).map((x) => x.trim()).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)); delete s.offText;
    await S.store.commit([{ c: 'staff', id: s.id, data: s }], { label: isNew ? 'スタッフ追加' : 'スタッフ情報更新' });
    toast('保存しました');
  } }] });
}
export { quickAddClient };
