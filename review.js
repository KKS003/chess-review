import { Chess } from './vendor/chess/chess.js';
import { createBoard } from './board-ui.js';
import { withEngine, toUci, fromUci, winLoss, winPercent } from './engine.js';
import { hash, read, write } from './storage.js';

const sample = `[White "White"]
[Black "Black"]
[Result "*"]

1. e4 e5 2. f3 d5 3. g4 dxe4 4. fxe4 *`;

const icons = {
  Brilliant: '!!', Great: '!', Best: '★', Good: '✓',
  Inaccuracy: '?!', Mistake: '?', Blunder: '??',
};

function material(chess, color) {
  const values = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
  return chess.board().flat().reduce((sum, piece) => piece
    ? sum + values[piece.type] * (piece.color === color ? 1 : -1)
    : sum, 0);
}

function sacrifice(move, next) {
  const reply = fromUci(next.bestMove);
  if (!reply) return false;

  try {
    const after = new Chess(move.after);
    const captured = after.move(reply);
    if (!['n', 'b', 'r', 'q'].includes(captured.captured)) return false;
    const original = material(new Chess(move.before), move.color);
    if (original - material(after, move.color) < 2) return false;

    return after.moves({ square: captured.to, verbose: true }).length === 0 ||
      after.moves({ verbose: true })
        .filter(recapture => recapture.to === captured.to && recapture.captured)
        .every(recapture => original - material(new Chess(recapture.after), move.color) >= 2);
  } catch {
    return false;
  }
}

function grade(move, before, after) {
  const loss = winLoss(before, after, move.color);
  const best = toUci(move) === before.bestMove;
  const chance = winPercent(before, move.color);

  if (best && loss <= 2 && winPercent(after, move.color) >= 48 && sacrifice(move, after)) {
    return 'Brilliant';
  }
  if (best && loss <= 2 && chance >= 15 && chance <= 40) return 'Great';
  if ((best && loss <= 4) || loss < 1) return 'Best';
  if (loss < 5) return 'Good';
  if (loss < 10) return 'Inaccuracy';
  if (loss < 20) return 'Mistake';
  return 'Blunder';
}

function graph(canvas, scores, count, selected) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  const pad = 12;
  const middle = height / 2;
  const x = index => pad + (width - 2 * pad) * index / (count - 1);
  const value = score => score.kind === 'mate'
    ? Math.sign(score.value)
    : Math.max(-1, Math.min(1, score.value / 800));
  const y = score => middle - value(score) * (middle - pad);

  ctx.fillStyle = '#141920';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#697685';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pad, middle);
  ctx.lineTo(width - pad, middle);
  ctx.stroke();
  ctx.strokeStyle = '#75dbb1';
  ctx.lineWidth = 4;
  ctx.beginPath();

  scores.forEach((score, index) => {
    if (index) ctx.lineTo(x(index), y(score));
    else ctx.moveTo(x(index), y(score));
  });

  ctx.stroke();

  if (scores[selected]) {
    ctx.fillStyle = '#eafbf3';
    ctx.beginPath();
    ctx.arc(x(selected), y(scores[selected]), 6, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function mountReview(root) {
  root.innerHTML = `
    <div class="layout">
      <section class="card" aria-label="Game board">
        <p class="player" id="black-name">Black</p>
        <div class="eval-layout">
          <div class="eval-rail" aria-hidden="true"><div id="white-fill" class="eval-fill white"></div></div>
          <div id="review-board" class="board-frame"></div>
          <div class="eval-rail" aria-hidden="true"><div id="black-fill" class="eval-fill black"></div></div>
        </div>
        <p class="player" id="white-name">White</p>
        <div class="nav-moves">
          <button id="first" type="button">Start</button>
          <button id="back" type="button">Back</button>
          <button id="next" type="button">Next</button>
          <button id="last" type="button">End</button>
        </div>
        <p class="status" id="position" aria-live="polite"></p>
        <p class="hint" id="review-note"></p>
        <button id="preview-toggle" type="button" hidden></button>
      </section>

      <div class="stack">
        <section class="card">
          <h2>Import game</h2>
          <form id="pgn-form">
            <label for="pgn">PGN</label>
            <textarea id="pgn" rows="5" placeholder="Paste one complete PGN"></textarea>
            <div class="controls">
              <button class="primary">Load game</button>
              <button id="sample" type="button">Try sample</button>
            </div>
          </form>
          <p class="status error" id="pgn-error" role="alert"></p>
        </section>

        <section class="card">
          <h2>Stockfish analysis</h2>
          <form id="analysis-form" class="controls">
            <div>
              <label for="depth">Depth</label>
              <input id="depth" type="number" min="1" max="20" value="12" required>
            </div>
            <button id="analyze" class="primary">Analyze game</button>
            <button id="cancel" type="button" disabled>Cancel</button>
          </form>
          <progress id="progress" value="0" max="1" aria-label="Positions analyzed"></progress>
          <p class="hint" id="analysis-status" role="status">Depth 12 is a good starting point.</p>
          <figure>
            <figcaption>Evaluation by position</figcaption>
            <canvas id="graph" width="680" height="200" role="img"
              aria-label="Evaluation graph from White's perspective"></canvas>
            <div class="eval-labels">
              <span id="white-eval" class="white">White —</span>
              <span id="black-eval" class="black">Black —</span>
            </div>
          </figure>
          <div class="accuracy">
            <div><span class="hint">White accuracy</span><strong id="white-accuracy">—</strong></div>
            <div><span class="hint">Black accuracy</span><strong id="black-accuracy">—</strong></div>
          </div>
          <p class="hint">Replay’s accuracy estimate uses the evaluated moves so far.</p>
        </section>

        <section class="card">
          <h2>Moves</h2>
          <div id="move-list"></div>
        </section>
      </div>
    </div>`;

  const get = id => root.querySelector(`#${id}`);
  const board = createBoard(get('review-board'), { onSwipe: step => select(ply + step) });
  let game;
  let ply = 0;
  let scores = [];
  let grades = [];
  let moveButtons = [];
  let run;
  let preview = true;

  function showMoves() {
    const rows = new Map();
    moveButtons = [];

    game.moves.forEach((move, index) => {
      const number = move.before.split(' ')[5];
      if (!rows.has(number)) rows.set(number, {});
      rows.get(number)[move.color] = { move, index };
    });

    const list = get('move-list');
    list.replaceChildren();

    for (const [number, row] of rows) {
      const line = document.createElement('div');
      line.className = 'move-row';
      const label = document.createElement('span');
      label.textContent = `${number}.`;
      line.append(label);

      for (const color of ['w', 'b']) {
        const entry = row[color];
        if (!entry) {
          line.append(document.createElement('span'));
          continue;
        }

        const button = document.createElement('button');
        const san = document.createElement('span');
        const badge = document.createElement('span');
        button.type = 'button';
        san.textContent = entry.move.san;
        badge.className = 'grade';
        button.append(san, badge);
        button.addEventListener('click', () => select(entry.index + 1));
        moveButtons[entry.index] = { button, badge };
        line.append(button);
      }

      list.append(line);
    }
  }

  function setScore(score, index) {
    scores[index] = score;

    if (index > 0) {
      const label = grade(game.moves[index - 1], scores[index - 1], score);
      grades[index] = label;
      const target = moveButtons[index - 1].badge;
      target.textContent = `${icons[label]} ${label}`;
      target.dataset.grade = label.toLowerCase();
    }
  }

  function paint() {
    const move = game.moves[ply - 1];
    const label = grades[ply];
    const mistake = label === 'Mistake' || label === 'Blunder';
    const best = mistake && scores[ply - 1]?.bestMove !== toUci(move)
      ? fromUci(scores[ply - 1]?.bestMove)
      : null;
    let suggestion;

    if (best) {
      try {
        suggestion = new Chess(move.before).move(best);
      } catch {
        suggestion = null;
      }
    }

    const showing = Boolean(suggestion && preview);
    const displayed = showing ? ply - 1 : ply;
    const position = new Chess(game.positions[displayed]);
    board.draw(position);
    board.showArrow(showing ? best : null);

    get('position').textContent = move
      ? `${move.before.split(' ')[5]}${move.color === 'w' ? '.' : '...'} ${move.san} · ${
        showing ? 'Before the played move' : `${ply} of ${game.moves.length}`
      }`
      : 'Starting position';

    get('preview-toggle').hidden = !suggestion;
    get('preview-toggle').textContent = showing ? 'Show played move' : 'Show best move';
    get('review-note').textContent = label ? `${icons[label]} ${label}${
      suggestion ? ` · Stockfish prefers ${suggestion.san}` : ''
    }` : '';

    get('first').disabled = get('back').disabled = ply === 0;
    get('next').disabled = get('last').disabled = ply === game.moves.length;

    for (const [index, entry] of moveButtons.entries()) {
      if (index + 1 === ply) entry.button.setAttribute('aria-current', 'step');
      else entry.button.removeAttribute('aria-current');
    }

    const score = scores[displayed];
    const white = score ? Math.round(winPercent(score, 'w')) : 0;
    const black = score ? 100 - white : 0;
    get('white-eval').textContent = score ? `White ${white}%` : 'White —';
    get('black-eval').textContent = score ? `Black ${black}%` : 'Black —';
    get('white-fill').style.height = `${white}%`;
    get('black-fill').style.height = `${black}%`;
    graph(get('graph'), scores, game.positions.length, displayed);

    const totals = { w: 0, b: 0 };
    const counts = { w: 0, b: 0 };

    for (let index = 1; index < scores.length; index++) {
      const color = game.moves[index - 1].color;
      totals[color] += 100 * Math.exp(-winLoss(scores[index - 1], scores[index], color) / 30);
      counts[color]++;
    }

    get('white-accuracy').textContent = counts.w ? `${(totals.w / counts.w).toFixed(1)}%` : '—';
    get('black-accuracy').textContent = counts.b ? `${(totals.b / counts.b).toFixed(1)}%` : '—';
  }

  function select(index) {
    const next = Math.max(0, Math.min(index, game.moves.length));
    if (next !== ply) preview = true;
    ply = next;
    paint();
  }

  function busy(isBusy) {
    get('analyze').disabled = isBusy;
    get('depth').disabled = isBusy;
    get('cancel').disabled = !isBusy;
  }

  function load(pgn) {
    const text = pgn.replace(/\r\n?/g, '\n').trim();
    const chess = new Chess();

    try {
      chess.loadPgn(text);
      const moves = chess.history({ verbose: true });
      if (!moves.length) throw new Error('Empty game.');

      run?.abort();
      run = undefined;
      scores = [];
      grades = [];
      preview = true;
      game = { text, moves, positions: [moves[0].before, ...moves.map(move => move.after)] };
      const headers = chess.getHeaders();
      get('white-name').textContent = headers.White && headers.White !== '?' ? headers.White : 'White';
      get('black-name').textContent = headers.Black && headers.Black !== '?' ? headers.Black : 'Black';
      get('pgn-error').textContent = '';
      get('progress').value = 0;
      get('progress').max = game.positions.length;
      get('analysis-status').textContent = 'Select Analyze game to evaluate every position.';
      busy(false);
      showMoves();
      select(0);
    } catch {
      get('pgn-error').textContent = 'Paste one complete, valid PGN with at least one move.';
    }
  }

  get('analysis-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (run) return;

    const depth = get('depth').valueAsNumber;
    if (!Number.isInteger(depth) || depth < 1 || depth > 20) return;

    const controller = new AbortController();
    const { signal } = controller;
    const current = game;
    run = controller;
    scores = [];
    grades = [];
    for (const { badge } of moveButtons) badge.textContent = '';
    get('progress').value = 0;
    busy(true);
    paint();

    try {
      const key = `analysis:stockfish18-lite:${depth}:${await hash(current.text)}`;
      const cached = await read(key);
      signal.throwIfAborted();

      if (Array.isArray(cached) && cached.length === current.positions.length) {
        cached.forEach(setScore);
        get('progress').value = cached.length;
        get('analysis-status').textContent = `Loaded saved depth-${depth} analysis.`;
        paint();
        return;
      }

      get('analysis-status').textContent = 'Starting Stockfish…';
      await withEngine(signal, async engine => {
        const history = [];

        for (const [index, fen] of current.positions.entries()) {
          if (index) history.push(toUci(current.moves[index - 1]));
          const root = `position fen ${current.positions[0]}${
            history.length ? ` moves ${history.join(' ')}` : ''
          }`;
          const score = await engine.evaluate(root, fen, depth);
          signal.throwIfAborted();
          setScore(score, index);
          get('progress').value = index + 1;
          get('analysis-status').textContent = `Depth ${depth} · ${index + 1} of ${current.positions.length} positions`;
          paint();
        }
      });

      signal.throwIfAborted();
      await write(key, scores.slice());
      if (run === controller) get('analysis-status').textContent = `Depth ${depth} complete.`;
    } catch (error) {
      if (run === controller && !signal.aborted) {
        get('analysis-status').textContent = error.message || 'Analysis failed.';
      }
    } finally {
      if (run === controller) {
        run = undefined;
        busy(false);
      }
    }
  });

  get('cancel').addEventListener('click', () => {
    run?.abort();
    run = undefined;
    busy(false);
    get('analysis-status').textContent = `Cancelled · ${scores.length} positions evaluated.`;
  });
  get('pgn-form').addEventListener('submit', event => {
    event.preventDefault();
    load(get('pgn').value);
  });
  get('sample').addEventListener('click', () => load(sample));
  get('first').addEventListener('click', () => select(0));
  get('back').addEventListener('click', () => select(ply - 1));
  get('next').addEventListener('click', () => select(ply + 1));
  get('last').addEventListener('click', () => select(game.moves.length));
  get('preview-toggle').addEventListener('click', () => {
    preview = !preview;
    paint();
  });
  document.addEventListener('keydown', event => {
    if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      select(ply + (event.key === 'ArrowRight' ? 1 : -1));
    }
  });

  load(sample);
}