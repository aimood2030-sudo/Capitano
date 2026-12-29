/* Capitano — Service Worker للعمل بدون إنترنت */
const CACHE = 'capitano-v26';
const ASSETS = [
  './',
  'index.html',
  'css/style.css',
  'js/app.js',
  'manifest.webmanifest',
  'icons/icon.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  // API السيرفر وبوابة الأهل: شبكة بس — ممنوع الكاش نهائياً
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/parent/')) return;
  // صفحة التطبيق: نت أولاً عشان التحديثات توصل فوراً، والكاش احتياطي للأوف لاين
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          // صفحة التطبيق بس اللي بتتكاش — صفحة تسجيل دخول السيرفر لأ (عشان الأوف لاين ميبوظش)
          if (res.headers.get('x-capitano-auth') === 'app') {
            caches.open(CACHE).then((c) => {
              c.put('./', res.clone());
              c.put('index.html', res.clone());
            }).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('index.html'))
    );
    return;
  }
  e.respondWith(
    caches.match(e.request).then((cached) => {
      if (cached) return cached;
      return fetch(e.request)
        .then((res) => {
          const copy = res.clone();
          if (new URL(e.request.url).origin === self.location.origin) {
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return res;
        })
        .catch(() => caches.match('index.html'));
    })
  );
});
