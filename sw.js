'use strict';

// Bound cache names to this Pages subpath. Increment the shell version on release.
const scope = self.registration.scope;
const prefix = 'skazki:' + scope;
const shell = prefix + 'shell-v4';
const recordings = prefix + 'audio-v1';
const files = [
  './', './index.html', './styles.css', './audio-engine.js', './stories-data.js',
  './app.js', './manifest.json', './icons/icon.svg', './audio/README.txt',
  ...['tractor', 'bear', 'cloud', 'newyear', 'train', 'custom'].flatMap(theme =>
    [1, 2, 3, 4].map(page => './icons/scenes/' + theme + '_' + page + '.webp'))
];
const urls = new Set(files.map(file => new URL(file, scope).href));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(shell);
    await cache.addAll([...urls].map(url => new Request(url, {cache:'reload'})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter(name => name.startsWith(prefix + 'shell-') && name !== shell);
    await Promise.all(old.map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

// Media elements often request a two-byte range before they start playback.
// Cache the complete file and answer subsequent byte-range seeks locally.
async function recording(request) {
  const cache = await caches.open(recordings);
  const url = request.url;
  let response = await cache.match(url);
  if (request.method === 'HEAD') {
    try {
      const online = await fetch(request);
      if (!response || !online.ok) return online;
      if (['etag','last-modified','content-length'].some(key =>
        online.headers.has(key) && online.headers.get(key) !== response.headers.get(key))) {
        await cache.delete(url);
      }
      return online;
    } catch {
      return response ? new Response(null, {headers:response.headers}) : new Response(null, {status:404});
    }
  }
  if (!response) {
    response = await fetch(url);
    if (response.status !== 200 || !/^audio\//i.test(response.headers.get('Content-Type') || '')) return response;
    try { await cache.put(url, response.clone()); } catch {}
  }
  const range = request.headers.get('Range');
  if (!range) return response;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  const data = await response.blob();
  const size = data.size;
  const start = match?.[1] ? Number(match[1]) : Math.max(0, size - Number(match?.[2]));
  const end = match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (!match || start > end || start >= size) {
    return new Response(null, { status:416, headers:{ 'Content-Range':'bytes */' + size } });
  }
  return new Response(data.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': data.type || 'audio/mpeg', 'Accept-Ranges': 'bytes',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
      'Content-Length': String(end - start + 1)
    }
  });
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (!req.url.startsWith(scope) || !['GET', 'HEAD'].includes(req.method)) return;
  const url = new URL(req.url);
  url.search = '';
  if (req.method === 'GET' && urls.has(url.href)) {
    event.respondWith(caches.open(shell).then(async cache => (await cache.match(url.href)) || fetch(req)));
  } else if (/^audio\/(?:papa|mama)_(?:tractor|bear|cloud|newyear|train)\.mp3$/.test(url.href.slice(scope.length))) {
    event.respondWith(recording(req).catch(() => new Response(null, {status:503})));
  }
});
