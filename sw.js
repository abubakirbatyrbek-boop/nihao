/* Нихао service worker: the site opens and works without internet.
   - pages, scripts, styles, icons: stored on install (the list and version are filled in by tools\nihao-build.ps1)
   - pages: network first, stored copy when offline;  ?rev= files: stored copy first (they never change)
   - audio (zh.bin, fetched in byte ranges): every clip heard once is kept; "download all" on the
     "Менің оқуым" page stores the whole file, then every clip works offline
   - fonts, supabase-js, hanzi-writer and its stroke data from CDNs: stored copy, refreshed in the background */
const VERSION = 'b07a2136e5';
const SHELL = ['index.html','courses.html','course.html','lesson.html','test.html','me.html','auth.html','feedback.html','about.html','styles.css?rev=ba8989716f','app.js?rev=f3fe17bcd6','data.js?rev=143ead6ab3','speech.js?rev=da3dd2edbc','supabase-config.js?rev=e63734d8fe','index.json','site.webmanifest','icon.svg','icon-192.png','apple-touch-icon.png'];
const SHELL_CACHE = 'nh-shell-' + VERSION, AUDIO = 'nh-audio', EXT = 'nh-ext';
const EXT_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const BASE = new URL('./', self.location).pathname; // '/' on the site, '/nh/' on the local test server

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL_CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('nh-shell-') && k !== SHELL_CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (!url.pathname.startsWith(BASE)) return;
    const file = url.pathname.slice(BASE.length);
    if (file.startsWith('api/') || file.startsWith('_vercel/')) return;
    if (file === 'zh.bin') return e.respondWith(audio(req));
    if (file === 'index.json') return e.respondWith(indexJson(req));
    if (req.mode === 'navigate' || file === '' || file.endsWith('.html')) return e.respondWith(page(req, file || 'index.html'));
    if (url.searchParams.has('rev') || /\.(png|svg|jpg|webmanifest)$/.test(file)) return e.respondWith(stored(req, SHELL_CACHE));
    return;
  }
  if (EXT_HOSTS.includes(url.hostname)) e.respondWith(refreshing(req));
});

async function page(req, file) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await Promise.race([fetch(req), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 5000))]);
    if (res.ok) cache.put(file, res.clone()); // query strings only pick the lesson; one copy per page
    return res;
  } catch {
    return (await cache.match(file)) || (await caches.match(file, { ignoreSearch: true })) || (await cache.match('index.html')) || new Response('offline', { status: 503 });
  }
}
async function stored(req, name) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) (await caches.open(name)).put(req, res.clone());
  return res;
}
async function refreshing(req) {
  const cache = await caches.open(EXT), hit = await cache.match(req);
  const net = fetch(req).then(res => { if (res.ok || res.type === 'opaque') cache.put(req, res.clone()); return res; }).catch(() => null);
  return hit || (await net) || new Response('', { status: 504 });
}
// index.json says where each clip sits in zh.bin; when its size changes, the stored audio is from an old build.
async function indexJson(req) {
  const cache = await caches.open(AUDIO);
  try {
    const res = await fetch(req, { cache: 'no-cache' });
    if (res.ok) {
      const fresh = await res.clone().json().catch(() => null), old = await cache.match('index.json');
      const size = j => j && j._size && j._size['zh.bin'];
      if (old && size(await old.json().catch(() => null)) !== size(fresh)) {
        for (const k of await cache.keys()) await cache.delete(k);
      }
      await cache.put('index.json', res.clone());
    }
    return res;
  } catch {
    return (await cache.match('index.json')) || new Response('{}', { headers: { 'Content-Type': 'application/json' } });
  }
}
// Byte ranges of zh.bin. The Cache API cannot hold 206 answers, so clips are kept as 200 + their Content-Range.
async function audio(req) {
  const cache = await caches.open(AUDIO), m = /bytes=(\d+)-(\d*)/.exec(req.headers.get('range') || '');
  const full = await cache.match('zh.bin');
  if (!m) return full || fetch(req);
  const start = +m[1], end = m[2] === '' ? null : +m[2];
  const part = (blob, a, b, total) => new Response(blob, { status: 206, headers: { 'Content-Type': 'application/octet-stream', 'Content-Range': `bytes ${a}-${b}/${total}`, 'Content-Length': String(b - a + 1) } });
  if (full) {
    const blob = await full.blob(), last = Math.min(end == null ? blob.size - 1 : end, blob.size - 1);
    return part(blob.slice(start, last + 1), start, last, blob.size);
  }
  const key = `zh.bin?r=${start}-${end ?? ''}`, hit = await cache.match(key);
  if (hit) { const [a, b, total] = hit.headers.get('X-Range').split(/[-/]/).map(Number); return part(await hit.blob(), a, b, total); }
  try {
    const res = await fetch(req);
    if (res.status === 206) {
      const cr = /bytes (\d+)-(\d+)\/(\d+)/.exec(res.headers.get('Content-Range') || '');
      if (cr) cache.put(key, new Response(await res.clone().blob(), { headers: { 'X-Range': `${cr[1]}-${cr[2]}/${cr[3]}` } }));
    }
    return res;
  } catch {
    return new Response('', { status: 503 });
  }
}
