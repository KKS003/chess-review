import { mountReview } from './review.js';
import { mountLessons } from './lessons.js';
import { mountPlay } from './play.js';

const page = document.body.dataset.page;
const pages = {
  review: { name: 'Review', heading: 'Game review', file: 'index.html' },
  lessons: { name: 'Lessons', heading: 'Lessons', file: 'lessons.html' },
  play: { name: 'Play', heading: 'Play against Stockfish', file: 'play.html' },
};

document.getElementById('header').innerHTML = `
  <div class="header-inner">
    <a class="brand" href="./index.html"><span aria-hidden="true">♞</span> Replay Chess</a>
    <nav aria-label="Main pages">
      ${Object.entries(pages).map(([id, item]) =>
        `<a href="./${item.file}"${id === page ? ' aria-current="page"' : ''}>${item.name}</a>`
      ).join('')}
    </nav>
  </div>`;

document.getElementById('app').innerHTML = `
  <h1>${pages[page].heading}</h1>
  <p id="offline-status" class="hint" role="status">Preparing offline files…</p>
  <div id="content"></div>
  <dialog id="promotion" aria-label="Choose a promotion piece">
    <form method="dialog">
      <p>Promote to</p>
      <div class="controls">
        <button value="q">Queen</button><button value="r">Rook</button>
        <button value="b">Bishop</button><button value="n">Knight</button>
      </div>
    </form>
  </dialog>`;

const content = document.getElementById('content');
const promotion = document.getElementById('promotion');

if (page === 'review') mountReview(content);
if (page === 'lessons') mountLessons(content, promotion);
if (page === 'play') mountPlay(content, promotion);

const status = document.getElementById('offline-status');

async function prepareOffline() {
  if (!('serviceWorker' in navigator)) {
    status.textContent = 'Use HTTPS or localhost for offline support.';
    return;
  }

  function showReady() {
    if (navigator.serviceWorker.controller) status.textContent = 'Ready for offline use.';
  }

  navigator.serviceWorker.addEventListener('controllerchange', showReady);
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data?.type === 'replay-install-error') {
      status.textContent = `Offline setup failed. ${event.data.message}`;
    }
  });

  try {
    const registration = await navigator.serviceWorker.register(
      new URL('./sw.js', import.meta.url), { updateViaCache: 'none' },
    );

    function watchUpdate() {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          status.textContent = 'Update ready. Close all Replay Chess tabs, then reopen the app.';
        }
      });
    }

    registration.addEventListener('updatefound', watchUpdate);
    watchUpdate();

    if (registration.waiting) {
      status.textContent = 'Update ready. Close all Replay Chess tabs, then reopen the app.';
    } else {
      showReady();
    }
  } catch (error) {
    status.textContent = `Offline setup failed. ${error.message}`;
  }
}

prepareOffline();