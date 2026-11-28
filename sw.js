const version = 'replay-chess-offline-v2';
const scope = self.registration.scope;
const cachePrefix = `replay-chess:${scope}:`;
const cacheName = cachePrefix + version;

const files = [
  'index.html', 'style.css', 'app.js', 'engine.js', 'classify.js',
  'lessons.css', 'lessons.js', 'offline.js', 'manifest.json', 'icon.svg', 'sw.js',
  'vendor/local-chessboard.js',
  'vendor/chess/chess.js',
  'vendor/chess/chess.js.map',
  'vendor/chess/LICENSE',
  'vendor/cm-chessboard/LICENSE',
  'vendor/cm-chessboard/src/Chessboard.js',
  'vendor/cm-chessboard/src/lib/Svg.js',
  'vendor/cm-chessboard/src/lib/Utils.js',
  'vendor/cm-chessboard/src/model/ChessboardState.js',
  'vendor/cm-chessboard/src/model/Extension.js',
  'vendor/cm-chessboard/src/model/Position.js',
  'vendor/cm-chessboard/src/view/ChessboardView.js',
  'vendor/cm-chessboard/src/view/PositionAnimationsQueue.js',
  'vendor/cm-chessboard/src/view/VisualMoveInput.js',
  'vendor/cm-chessboard/assets/chessboard.css',
  'vendor/cm-chessboard/assets/chessboard.css.map',
  'vendor/cm-chessboard/assets/chessboard.scss',
  'vendor/cm-chessboard/assets/_chessboard-theme.scss',
  'vendor/cm-chessboard/assets/pieces/staunty.svg',
  'vendor/stockfish/stockfish-18-lite-single.js',
  'vendor/stockfish/stockfish-18-lite-single.wasm',
  'vendor/stockfish/Copying.txt',
];

const urlFor = path => new URL(path, scope).href;
const precached = new Set(files.map(urlFor));
const indexUrl = urlFor('index.html');

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    try {
      const responses = await Promise.all(files.map(async file => {
        const url = urlFor(file);
        const response = await fetch(url, { cache: 'reload' });
        const mime = (response.headers.get('Content-Type') || '').split(';')[0].trim();

        if (!response.ok || (file !== 'index.html' && mime === 'text/html')) {
          throw new Error(`Cannot cache ${file} (HTTP ${response.status}, ${mime || 'no content type'}).`);
        }

        if (file.endsWith('.wasm') && mime !== 'application/wasm') {
          throw new Error(`${file} must be served as application/wasm.`);
        }

        return [url, response];
      }));

      const cache = await caches.open(cacheName);
      await Promise.all(responses.map(([url, response]) => cache.put(url, response)));
    } catch (error) {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clients) {
        if (client.url.startsWith(scope)) {
          client.postMessage({ type: 'replay-cache-error', message: error.message });
        }
      }
      throw error;
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const legacyPrefix = `chess-review:${scope}:`;
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name !== cacheName &&
        (name.startsWith(cachePrefix) || name.startsWith(legacyPrefix)))
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'replay-offline-status') {
    event.ports[0]?.postMessage({ version });
  }
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  const path = url.origin + url.pathname;
  const isAppPage = event.request.mode === 'navigate' &&
    (path === scope || path === indexUrl);

  if (!isAppPage && !precached.has(path)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(isAppPage ? indexUrl : path);
    return cached || fetch(event.request);
  })());
});