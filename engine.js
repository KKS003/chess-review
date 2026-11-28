const engineId = 'stockfish-18.0.0-lite-single-v1';
const workerUrl = new URL(
  './vendor/stockfish/stockfish-18-lite-single.js',
  import.meta.url,
);
const wasmUrl = new URL(
  './vendor/stockfish/stockfish-18-lite-single.wasm',
  import.meta.url,
);
const databaseName = 'replay-chess-analysis';
const storeName = 'results';

// This Stockfish build reads its WASM URL from the worker URL fragment.
workerUrl.hash = encodeURIComponent(wasmUrl.href);

export async function cacheKey(pgn, depth) {
  const bytes = new TextEncoder().encode(pgn);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0')).join('');

  return `${engineId}:${depth}:${hash}`;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    let blocked = false;

    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Analysis storage is blocked.'));
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

async function databaseOperation(mode, operation) {
  const database = await openDatabase();

  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const request = operation(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error || request.error);
    });
  } finally {
    database.close();
  }
}

export function readAnalysis(key) {
  return databaseOperation('readonly', store => store.get(key));
}

export function saveAnalysis(key, scores) {
  return databaseOperation('readwrite', store => store.put(scores, key));
}

function createEngine(signal) {
  signal.throwIfAborted();

  const worker = new Worker(workerUrl);
  let pending;
  let failure;

  function close(error = new Error('Stockfish worker closed.')) {
    if (failure) return;
    failure = error;
    worker.terminate();
    signal.removeEventListener('abort', abort);

    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      pending = undefined;
    }
  }

  function abort() {
    close(signal.reason);
  }

  signal.addEventListener('abort', abort, { once: true });

  worker.onerror = () => {
    close(new Error('Stockfish stopped or could not load. Check the offline setup status and the two Stockfish files.'));
  };

  worker.onmessageerror = () => close(new Error('Could not read the Stockfish response.'));

  worker.onmessage = event => {
    if (typeof event.data !== 'string') return;

    for (const raw of event.data.split(/\r?\n/)) {
      const line = raw.trim();
      if (!pending) continue;

      if (pending.matches(line)) {
        const command = pending;
        pending = undefined;
        clearTimeout(command.timer);
        command.resolve(line);
      } else {
        pending.read?.(line);
      }
    }
  };

  function command(text, matches, timeout, read) {
    if (failure) return Promise.reject(failure);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        close(new Error('Stockfish took too long. Try again or choose a lower depth.'));
      }, timeout);

      pending = { matches, resolve, reject, timer, read };

      try {
        worker.postMessage(text);
      } catch (error) {
        close(error);
      }
    });
  }

  return {
    async ready() {
      await command('uci', line => line === 'uciok', 45000);
      await command('isready', line => line === 'readyok', 15000);
    },

    async evaluate(position, fen, depth) {
      signal.throwIfAborted();
      if (failure) throw failure;

      let score;
      worker.postMessage(position);

      const bestLine = await command(
        `go depth ${depth}`,
        line => line.startsWith('bestmove '),
        180000,
        line => {
          if (!line.startsWith('info ')) return;
          const match = line.match(/\bscore (cp|mate) (-?\d+)(?: (lowerbound|upperbound))?/);
          if (match && !match[3]) score = { kind: match[1], value: Number(match[2]) };
        },
      );

      if (!score) throw new Error('Stockfish completed a position without an evaluation.');

      const sideToMove = fen.split(' ')[1] === 'w' ? 1 : -1;
      const bestMove = bestLine.split(/\s+/)[1];

      // An offset preserves the winner's sign for mate in zero.
      const value = score.kind === 'mate'
        ? (score.value > 0 ? 1 : -1) * (Math.abs(score.value) + 1)
        : score.value;

      return {
        kind: score.kind,
        value: value * sideToMove,
        bestMove: ['(none)', '0000'].includes(bestMove) ? null : bestMove,
      };
    },

    close,
  };
}

export async function analyzePositions({ positions, moves, depth, signal, onScore }) {
  const engine = createEngine(signal);
  const results = [];
  let history = '';

  try {
    await engine.ready();

    for (let index = 0; index < positions.length; index++) {
      signal.throwIfAborted();
      if (index > 0) history += ` ${moves[index - 1]}`;

      const root = `position fen ${positions[0]}${history ? ` moves${history}` : ''}`;
      const score = await engine.evaluate(root, positions[index], depth);

      signal.throwIfAborted();
      results.push(score);
      onScore(score, index);
    }

    return results;
  } finally {
    engine.close();
  }
}