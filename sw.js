const version = 'replay-chess-offline-v3';
const scope = self.registration.scope;
const cachePrefix = `replay-chess:${scope}:`;
const cacheName = cachePrefix + version;

const files = [
  'index.html', 'lessons.html', 'dark.css', 'lesson-catalog.js',
  'lesson-catalog.json', 'style.css', 'app.js', 'engine.js', 'classify.js',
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
const lessonsUrl = urlFor('lessons.html');
const catalogUrl = urlFor('lesson-catalog.json');
const validLessonPath = /^lessons\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.json$/i;

async function refreshJson(cache, url) {
  try {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) return response;

    // A host can reply with an HTML page for a missing file.
    try {
      await response.clone().json();
    } catch {
      return response;
    }
    await cache.put(url, response.clone());
    return response;
  } catch {
    return (await cache.match(url)) || new Response('', { status: 503 });
  }
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    try {
      const responses = await Promise.all(files.map(async file => {
        const url = urlFor(file);
        const response = await fetch(url, { cache: 'reload' });
        const mime = (response.headers.get('Content-Type') || '').split(';')[0].trim();

        if (!response.ok || (!file.endsWith('.html') && mime === 'text/html')) {
          throw new Error(`Cannot cache ${file} (HTTP ${response.status}, ${mime || 'no content type'}).`);
        }

        if (file.endsWith('.wasm') && mime !== 'application/wasm') {
          throw new Error(`${file} must be served as application/wasm.`);
        }

        return [url, response];
      }));

      const cache = await caches.open(cacheName);
      await Promise.all(responses.map(([url, response]) => cache.put(url, response)));
      const catalog = await (await cache.match(catalogUrl)).json().catch(() => null);
      const lessons = catalog?.files;

      if (Array.isArray(lessons)) {
        await Promise.all([...new Set(lessons)]
          .filter(path => typeof path === 'string' && validLessonPath.test(path))
          .map(path => refreshJson(cache, urlFor(path))));
      }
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
  const navigation = event.request.mode === 'navigate';
  const page = navigation && (path === scope || path === indexUrl)
    ? indexUrl
    : navigation && path === lessonsUrl ? lessonsUrl : null;
  const lessonJson = url.href.startsWith(scope) && validLessonPath.test(path.slice(scope.length));
  const refresh = path === catalogUrl || lessonJson;

  if (!page && !refresh && !precached.has(path)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    if (refresh) return refreshJson(cache, path);

    const cached = await cache.match(page || path);
    return cached || fetch(event.request);
  })());
});