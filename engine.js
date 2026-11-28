import { Chess } from './vendor/chess/chess.js';

const workerUrl = new URL('./vendor/stockfish/stockfish-18-lite-single.js', import.meta.url);
workerUrl.hash = encodeURIComponent(
  new URL('./vendor/stockfish/stockfish-18-lite-single.wasm', import.meta.url).href,
);

export function toUci(move) {
  return move.from + move.to + (move.promotion || '');
}

export function fromUci(uci) {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci || '')) return null;
  const move = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
  if (uci.length === 5) move.promotion = uci[4];
  return move;
}

export async function withEngine(signal, task) {
  signal.throwIfAborted();
  const worker = new Worker(workerUrl);
  let pending;
  let failure;

  function close(error = new Error('Stockfish closed.')) {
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
  worker.onerror = () => close(new Error('Stockfish could not load. Check vendor/stockfish.'));
  worker.onmessageerror = () => close(new Error('Could not read the Stockfish response.'));

  worker.onmessage = ({ data }) => {
    if (typeof data !== 'string') return;

    for (const raw of data.split(/\r?\n/)) {
      const line = raw.trim();
      if (!pending) continue;

      if (pending.matches(line)) {
        const request = pending;
        pending = undefined;
        clearTimeout(request.timer);
        request.resolve(line);
      } else {
        pending.observe?.(line);
      }
    }
  };

  function send(text) {
    if (failure) throw failure;
    worker.postMessage(text);
  }

  function command(text, matches, timeout, observe) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => close(new Error('Stockfish took too long to respond.')), timeout);
      pending = { matches, observe, resolve, reject, timer };

      try {
        send(text);
      } catch (error) {
        clearTimeout(timer);
        pending = undefined;
        reject(error);
      }
    });
  }

  const ready = () => command('isready', line => line === 'readyok', 15000);

  async function search(position, limit, observe) {
    send(position);
    const line = await command(`go ${limit}`, line => line.startsWith('bestmove '), 120000, observe);
    const value = line.split(/\s+/)[1];
    return fromUci(value) ? value : null;
  }

  try {
    await command('uci', line => line === 'uciok', 45000);
    await ready();

    return await task({
      async play(moves, level) {
        const skill = Math.max(0, Math.min(20, Math.trunc(level)));
        send(`setoption name Skill Level value ${skill}`);
        await ready();
        const history = moves.length ? ` moves ${moves.join(' ')}` : '';
        return search(`position startpos${history}`, 'movetime 600');
      },

      async evaluate(position, fen, depth) {
        const chess = new Chess(fen);
        const sign = chess.turn() === 'w' ? 1 : -1;

        if (chess.isCheckmate()) return { kind: 'mate', value: -sign, bestMove: null };
        if (chess.isDraw()) return { kind: 'cp', value: 0, bestMove: null };

        let exact;
        let bound;

        const bestMove = await search(position, `depth ${depth}`, line => {
          if (!line.startsWith('info ')) return;

          const match = line.match(/\bscore (cp|mate) (-?\d+)(?: (upperbound|lowerbound))?/);
          if (!match) return;

          const value = Number(match[2]);
          const score = {
            kind: match[1],
            value: sign * (match[1] === 'mate'
              ? (value > 0 ? 1 : -1) * (Math.abs(value) + 1)
              : value),
          };

          if (match[3]) bound = score;
          else exact = score;
        });

        const score = exact || bound;
        if (!score) throw new Error('Stockfish returned no evaluation for a position.');
        return { ...score, bestMove };
      },
    });
  } finally {
    close();
  }
}

export function winPercent(score, color) {
  const value = score.value * (color === 'w' ? 1 : -1);
  if (score.kind === 'mate') return value > 0 ? 100 : 0;
  return 100 / (1 + Math.exp(-0.00368 * value));
}

export function winLoss(before, after, color) {
  return Math.max(0, winPercent(before, color) - winPercent(after, color));
}