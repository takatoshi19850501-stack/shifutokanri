// アプリ本体のみキャッシュ（利用者データ・API はキャッシュしない）
const CACHE = 'houmon-shift-v1';
const ASSETS = ['./', 'index.html', 'css/app.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'vendor/exceljs.min.js',
  'js/app.js', 'js/util.js', 'js/store.js', 'js/logic.js', 'js/ui.js', 'js/demo.js',
  'js/views/shift.js', 'js/views/masters.js', 'js/views/base.js', 'js/views/events.js', 'js/views/quick.js', 'js/views/todo.js', 'js/views/print.js', 'js/views/settings.js'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // ネットワーク優先（最新版を使う）、オフライン時のみキャッシュ
  e.respondWith(fetch(e.request).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return res; })
    .catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))));
});
