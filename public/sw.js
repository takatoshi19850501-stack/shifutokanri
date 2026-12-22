// アプリの画面（HTML・JS・CSS）だけをこの端末に保存し、電波がなくても開けるようにする。
// 利用者データ・API（/api/）はここではキャッシュしない（オフライン利用をオンにした端末だけ、アプリ側で保存する）。
const CACHE = 'houmon-shift-v3';
const ASSETS = ['./', 'index.html', 'css/app.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'vendor/exceljs.min.js',
  'js/app.js', 'js/util.js', 'js/store.js', 'js/offline.js', 'js/logic.js', 'js/ui.js', 'js/demo.js', 'js/actions.js',
  'js/views/shift.js', 'js/views/masters.js', 'js/views/base.js', 'js/views/events.js', 'js/views/quick.js', 'js/views/todo.js', 'js/views/print.js', 'js/views/settings.js',
  'phone.html', 'js/phone.js'];
const NET_TIMEOUT = 4000; // 親機の応答をこれ以上待たない（外出先で長く待たされないように）

self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });

function fromNetwork(req) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), NET_TIMEOUT);
    fetch(req).then((res) => { clearTimeout(t); resolve(res); }, (err) => { clearTimeout(t); reject(err); });
  });
}
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname === '/ca.crt') return;
  const isPage = e.request.mode === 'navigate';
  const pageKey = url.pathname.endsWith('/phone.html') ? 'phone.html' : 'index.html';
  // 親機につながれば最新版を使って保存し直す。つながらなければ保存してある版を使う
  e.respondWith(fromNetwork(e.request).then((res) => {
    if (res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(isPage ? pageKey : e.request, copy)); }
    return res;
  }).catch(() => caches.match(isPage ? pageKey : e.request, { ignoreSearch: true })
    .then((r) => r || caches.match(e.request, { ignoreSearch: true }))
    .then((r) => r || new Response('オフラインのため表示できません', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }))));
});
