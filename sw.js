// Service Worker（PWA 8-b）
// 方針：ネット優先。つながっていれば新しいファイルを読み、ついでに保存しておく。
// つながらないときだけ、保存しておいたファイルで動かす（オフラインでも遊べる）。
// ファイルを増やしたら PRECACHE に足し、作りを大きく変えたら CACHE の番号を上げる。

const CACHE = 'gateball-v21';

const PRECACHE = [
  './',
  'index.html',
  'manifest.webmanifest',
  'privacy.html',
  'css/style.css',
  'js/config.js',
  'js/physics.js',
  'js/game.js',
  'js/renderer.js',
  'js/behind.js',
  'js/cpu.js',
  'js/cpu-worker.js',
  'js/input.js',
  'js/effects.js',
  'js/sound.js',
  'js/ads.js',
  'js/net.js',
  'audio/bgm-title.dat',
  'audio/bgm-game.dat',
  'js/main.js',
  'img/title-bg-portrait.jpg',
  'img/title-bg-landscape.jpg',
  'img/char1.png',
  'img/char2.png',
  'img/char3.png',
  'img/char4.png',
  'img/char5.png',
  'img/char6.png',
  'img/title-logo.png',
  'img/title-chars.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
];

// 入れたとき：一式を保存しておく
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

// 有効になったとき：古い番号の保存分を消す
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith('gateball-') && k !== CACHE)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// 読み込み：ネット優先 → だめなら保存分
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 外のサイトは触らない

  event.respondWith(
    fetch(req)
      .then((res) => {
        // 音の一部だけの返事（206、曲を少しずつ読むとき）は保存できないので、そのまま返す
        if (res && res.ok && res.status !== 206) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: true }).then((hit) => {
          if (hit) return hit;
          // ページを開こうとして保存分もないときは、トップのページを返す
          if (req.mode === 'navigate') return caches.match('index.html');
          return Response.error();
        })
      )
  );
});
