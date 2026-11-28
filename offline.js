const version = 'replay-chess-offline-v4';
const status = document.getElementById('offline-status');

function reportController() {
  const worker = navigator.serviceWorker.controller;
  if (!worker) return;

  const channel = new MessageChannel();
  const timer = setTimeout(() => channel.port1.close(), 2000);

  channel.port1.onmessage = event => {
    clearTimeout(timer);
    channel.port1.close();
    if (event.data?.version === version) status.textContent = 'Ready for offline use.';
  };

  worker.postMessage('replay-offline-status', [channel.port2]);
}

async function enableOffline() {
  if (!('serviceWorker' in navigator)) {
    status.textContent = 'Offline setup requires a browser with service worker support and an HTTPS site.';
    return;
  }

  navigator.serviceWorker.addEventListener('controllerchange', reportController);
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data?.type === 'replay-cache-error') {
      status.textContent = `Offline setup failed. ${event.data.message}`;
    }
  });

  try {
    const registration = await navigator.serviceWorker.register(
      new URL('./sw.js', import.meta.url), { updateViaCache: 'none' },
    );

    function watchInstall() {
      const installing = registration.installing;
      if (!installing) return;

      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          status.textContent = 'Offline update downloaded. Close all tabs for this app, then reopen it.';
        } else if (installing.state === 'redundant' && !navigator.serviceWorker.controller &&
                   status.textContent === 'Preparing offline files…') {
          status.textContent = 'Offline setup failed. Check that all files were uploaded, then refresh online.';
        }
      });
    }

    registration.addEventListener('updatefound', watchInstall);
    watchInstall();

    if (registration.waiting) {
      status.textContent = 'Offline update downloaded. Close all tabs for this app, then reopen it.';
    } else {
      reportController();
    }
  } catch (error) {
    status.textContent = `Offline setup failed. ${error.message}`;
  }
}

enableOffline();