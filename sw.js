// アプリのファイルを端末に保存する。中身を直したら VERSION を上げる
// 同じドメインの他のアプリの保存分は消さないよう、名前の頭を 'geotag-' にそろえる
const PREFIX = 'geotag-';
const VERSION = PREFIX + 'v6';
const FILES = ['./', './index.html', './exif-gps.js', './manifest.webmanifest', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png',
  './manual.html', './manual_img/1_start.jpg', './manual_img/2_photos.jpg', './manual_img/3_place.jpg', './manual_img/4_saved.jpg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// まずネットから最新を取り、つながらないときは保存分を使う。地図の画像(他のサイト)は扱わない
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then(res => {
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(VERSION).then(c => c.put(e.request, copy)));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
