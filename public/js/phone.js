// スマホの準備ページ（phone.html）
(function () {
  var ua = navigator.userAgent || '';
  var isAndroid = /Android/i.test(ua);
  function show(os) {
    document.querySelectorAll('[data-for]').forEach(function (el) { el.hidden = el.getAttribute('data-for') !== os; });
    document.querySelectorAll('[data-os]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-os') === os); b.setAttribute('aria-selected', String(b.getAttribute('data-os') === os)); });
  }
  document.querySelectorAll('[data-os]').forEach(function (b) { b.addEventListener('click', function () { show(b.getAttribute('data-os')); }); });
  show(isAndroid ? 'android' : 'ios');

  var secure = location.protocol === 'https:';
  if (secure) {
    document.getElementById('done').hidden = false;
    document.getElementById('step1').hidden = true;
  }
  fetch('/api/phone-info', { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (info) {
    var open = document.getElementById('open');
    if (!info.https) {
      document.getElementById('nohttps').hidden = false;
      document.getElementById('step1').hidden = true;
      open.href = '/';
      return;
    }
    var url = secure ? location.origin + '/' : info.url;
    open.href = url;
    document.getElementById('openurl').textContent = 'アドレス：' + url;
    if (info.fingerprint) document.getElementById('fp').textContent = '証明書の確認用の番号（SHA-256）：' + info.fingerprint;
  }).catch(function () {
    document.getElementById('openurl').textContent = '親機に接続できません。親機と同じWi-Fiにつながっているか確認してください。';
  });
})();
