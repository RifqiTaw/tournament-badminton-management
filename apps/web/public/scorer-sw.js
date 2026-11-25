/*
 * Service worker for the court-phone (scorer) screens, scope /scorer.
 *
 * Goal: a scorer phone that loses its connection can still open, reload or reopen the
 * screens it already used. Scores themselves never pass through here — they live in the
 * page's own queue (localStorage) and go to the API, which this worker never caches.
 *
 * - Pages under /scorer: network first (so a deploy shows up at once), falling back to
 *   the copy saved on the last successful visit, else a small offline notice.
 * - Build assets (/_next/static, hashed and immutable): cache first.
 * - API, realtime, RSC payloads, other origins: untouched.
 */
const VERSION = 'v1';
const PAGES = `scorer-pages-${VERSION}`;
const ASSETS = `scorer-assets-${VERSION}`;
const KEEP = new Set([PAGES, ASSETS]);
/** A slow network should not leave the court waiting: after this, use the saved page. */
const NETWORK_TIMEOUT_MS = 4000;
const MAX_ASSETS = 300;
const START_URL = '/scorer';
const APP_FILES = ['/scorer.webmanifest', '/scorer-icon-192.png', '/scorer-icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      // Best effort: the start page and its scripts, so the first offline open works.
      await Promise.allSettled([savePage(START_URL), caches.open(ASSETS).then((cache) => cache.addAll(APP_FILES))]);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.startsWith('scorer-') && !KEEP.has(name)).map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io')) return;

  if (request.mode === 'navigate') {
    if (isScorerPath(url.pathname)) event.respondWith(page(request));
    return;
  }
  // Client-side navigation data changes with every deploy and session: never cached.
  if (request.headers.get('RSC') === '1' || url.searchParams.has('_rsc')) return;
  if (url.pathname.startsWith('/_next/static/') || APP_FILES.includes(url.pathname)) {
    event.respondWith(asset(request));
  }
});

function isScorerPath(pathname) {
  return pathname === START_URL || pathname.startsWith(`${START_URL}/`);
}

async function page(request) {
  const cache = await caches.open(PAGES);
  const key = pageKey(request.url);
  const network = fetch(request).then(async (response) => {
    if (response.ok && !response.redirected && response.type === 'basic') await cache.put(key, response.clone());
    return response;
  });
  try {
    return await withTimeout(network, NETWORK_TIMEOUT_MS);
  } catch {
    const saved = await cache.match(key);
    if (saved) {
      // Keep refreshing the saved copy in the background if the network was only slow.
      network.catch(() => undefined);
      return saved;
    }
    // Slow but alive: wait for the real answer rather than show the offline notice.
    try {
      return await network;
    } catch {
      return offlineNotice();
    }
  }
}

async function asset(request) {
  const cache = await caches.open(ASSETS);
  const saved = await cache.match(request);
  if (saved) return saved;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    await cache.put(request, response.clone());
    void trim(cache);
  }
  return response;
}

/** Fetches a page and the build files it loads, for opening it offline later. */
async function savePage(path) {
  const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok || response.redirected) return;
  const html = await response.clone().text();
  await (await caches.open(PAGES)).put(pageKey(new URL(path, self.location.origin).href), response);
  const files = [...new Set(html.match(/\/_next\/static\/[^"'\\\s)]+/g) ?? [])];
  const assets = await caches.open(ASSETS);
  await Promise.allSettled(files.map(async (file) => {
    if (!(await assets.match(file))) await assets.add(file);
  }));
}

/** One saved copy per page, whatever query string it was opened with. */
function pageKey(href) {
  const url = new URL(href);
  return `${url.origin}${url.pathname}`;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

/** Old build files pile up across deploys; keep the newest ones. */
async function trim(cache) {
  const keys = await cache.keys();
  const excess = keys.length - MAX_ASSETS;
  if (excess > 0) await Promise.all(keys.slice(0, excess).filter((key) => !APP_FILES.includes(new URL(key.url).pathname)).map((key) => cache.delete(key)));
}

function offlineNotice() {
  const html = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tidak ada koneksi</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f5f4;font-family:system-ui,sans-serif;color:#0f172a}main{max-width:22rem;padding:1.5rem;text-align:center}h1{font-size:1.25rem}p{color:#475569;line-height:1.5}button{margin-top:.5rem;min-height:3rem;width:100%;border:0;border-radius:.75rem;background:#047857;color:#fff;font-size:1rem;font-weight:600}</style></head>
<body><main><h1>Tidak ada koneksi</h1><p>Halaman ini belum pernah dibuka di HP ini, jadi belum tersimpan untuk dipakai offline. Skor yang sudah diinput tetap aman di HP dan terkirim saat koneksi kembali.</p><button onclick="location.reload()">Coba lagi</button></main></body></html>`;
  return new Response(html, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
