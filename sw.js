const scope = self.registration.scope;
const prefix = `replay-chess:${scope}:`;
const cacheName = `${prefix}rewrite-v1`;
const urlFor = path => new URL(path, scope).href;
const catalogUrl = urlFor('lesson-catalog.json');
const lessonPattern = /^lessons\/(?:[\w-]+\/)*[\w.-]+\.json$/i;

const files = [
  'index.html', 'lessons.html', 'play.html', 'style.css',
  'app.js', 'board-ui.js', 'engine.js', 'storage.js',
  'review.js', 'lessons.js', 'play.js', 'sw.js',
  'lesson-catalog.json', 'manifest.json', 'icon.svg',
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

const staticUrls = new Set(files.map(urlFor));

async function refreshJson(cache, url) {
  let response;

  try {
    response = await fetch(url, { cache: 'no-cache' });
  } catch {
    return (await cache.match(url)) || new Response('', { status: 503 });
  }

  if (response.ok) {
    try {
      await response.clone().json();
      await cache.put(url, response.clone());
    } catch {
      // Return the original response so the page can report invalid JSON.
    }
  }

  return response;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    try {
      const responses = await Promise.all(files.map(async file => {
        const url = urlFor(file);
        const response = await fetch(url, { cache: 'reload' });
        const mime = (response.headers.get('Content-Type') || '').split(';')[0].trim();

        if (!response.ok || (!file.endsWith('.html') && mime === 'text/html')) {
          throw new Error(`Could not cache ${file}. HTTP ${response.status}.`);
        }

        if (file.endsWith('.wasm') && mime !== 'application/wasm') {
          throw new Error(`The server must serve ${file} as application/wasm.`);
        }

        return [url, response];
      }));

      const cache = await caches.open(cacheName);
      await Promise.all(responses.map(([url, response]) => cache.put(url, response)));

      const catalog = await (await cache.match(catalogUrl)).json().catch(() => null);
      if (Array.isArray(catalog?.files)) {
        await Promise.all([...new Set(catalog.files)]
          .filter(file => typeof file === 'string' && lessonPattern.test(file))
          .map(file => refreshJson(cache, urlFor(file))));
      }
    } catch (error) {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clients) {
        if (client.url.startsWith(scope)) {
          client.postMessage({ type: 'replay-install-error', message: error.message });
        }
      }
      throw error;
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name !== cacheName &&
      (name.startsWith(prefix) || name.startsWith(`chess-review:${scope}:`)))
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  const path = url.origin + url.pathname;
  if (!path.startsWith(scope)) return;

  const key = event.request.mode === 'navigate' && path === scope ? urlFor('index.html') : path;
  const dynamic = key === catalogUrl || lessonPattern.test(key.slice(scope.length));
  if (!dynamic && !staticUrls.has(key)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    if (dynamic) return refreshJson(cache, key);
    return (await cache.match(key)) || fetch(event.request);
  })());
});