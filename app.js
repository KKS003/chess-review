import { analyzePositions, cacheKey, readAnalysis, saveAnalysis } from './engine.js';
import { classifyMove, parseUci, toUci, winPercent } from './classify.js';

const chessUrl = 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/dist/esm/chess.js';
const boardUrl = 'https://cdn.jsdelivr.net/npm/cm-chessboard@8.15.8/';
const samplePgn = `[Event "Sample game"]
[White "White"]
[Black "Black"]
[Result "*"]

1. e4 e5 2. f3 d5 3. g4 dxe4 4. fxe4 *`;

const get = id => document.getElementById(id);
const boardElement = get('board');
const pgnInput = get('pgn');
const moveList = get('move-list');
const depthInput = get('depth');
const progress = get('progress');
const status = get('analysis-status');
const canvas = get('graph');
const navigation = ['first', 'previous', 'next', 'last'].map(get);

let Chess;
let board;
let game;
let ply = 0;
let moveEntries = [];
let selectedButton;
let evaluations = [];
let classifications = [];
let showAlternative = true;
let run;
let swipe;

function parseGame(pgn) {
  const text = pgn.replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Error('Paste a PGN first.');

  const chess = new Chess();
  try {
    chess.loadPgn(text);
  } catch {
    throw new Error('Could not read this PGN. Paste one complete game from Chess.com.');
  }

  const moves = chess.history({ verbose: true });
  if (!moves.length) throw new Error('This PGN has no moves to review.');

  return {
    text,
    headers: chess.getHeaders(),
    moves,
    positions: [moves[0].before, ...moves.map(move => move.after)],
  };
}

function showError(message) {
  const error = get('import-error');
  error.textContent = message;
  error.hidden = !message;

  if (message) {
    pgnInput.setAttribute('aria-invalid', 'true');
    pgnInput.setAttribute('aria-describedby', 'import-error');
  } else {
    pgnInput.removeAttribute('aria-invalid');
    pgnInput.removeAttribute('aria-describedby');
  }
}

function moveNumber(move) {
  return move.before.split(' ')[5];
}

function moveLabel(move) {
  return `${moveNumber(move)}${move.color === 'w' ? '.' : '...'} ${move.san}`;
}

function renderMoves() {
  const rows = new Map();
  moveEntries = [];
  selectedButton = undefined;

  game.moves.forEach((move, index) => {
    const number = moveNumber(move);
    if (!rows.has(number)) rows.set(number, {});
    rows.get(number)[move.color] = { move, index: index + 1 };
  });

  const fragment = document.createDocumentFragment();

  for (const [number, entries] of rows) {
    const row = document.createElement('div');
    row.className = 'move-row';

    const numberLabel = document.createElement('span');
    numberLabel.className = 'move-number';
    numberLabel.textContent = `${number}.`;
    row.append(numberLabel);

    for (const color of ['w', 'b']) {
      const entry = entries[color];
      if (!entry) {
        row.append(document.createElement('span'));
        continue;
      }

      const button = document.createElement('button');
      button.type = 'button';
      const label = moveLabel(entry.move);
      button.setAttribute('aria-label', label);
      button.addEventListener('click', () => goTo(entry.index));

      const san = document.createElement('span');
      san.textContent = entry.move.san;
      const badge = document.createElement('span');
      badge.className = 'grade';
      badge.hidden = true;

      button.append(san, badge);
      row.append(button);
      moveEntries[entry.index] = { button, label, badge };
    }

    fragment.append(row);
  }

  moveList.replaceChildren(fragment);
  moveList.scrollTop = 0;
}

function updateGrade(index) {
  const entry = moveEntries[index];
  const classification = classifications[index];
  entry.badge.hidden = !classification;
  entry.button.setAttribute('aria-label', classification
    ? `${entry.label}, ${classification.label}`
    : entry.label);

  if (classification) {
    entry.badge.dataset.grade = classification.label.toLowerCase();
    entry.badge.textContent = `${classification.icon} ${classification.label}`;
  }
}

function recordScore(score, index) {
  evaluations[index] = score;

  if (index > 0) {
    classifications[index] = classifyMove(
      Chess, game.moves[index - 1], evaluations[index - 1], score,
    );
    updateGrade(index);
  }
}

function goTo(index) {
  if (!game) return;

  const total = game.moves.length;
  const next = Math.max(0, Math.min(total, index));
  if (next !== ply) showAlternative = true;
  ply = next;

  selectedButton?.removeAttribute('aria-current');
  selectedButton = moveEntries[ply]?.button;

  if (selectedButton) {
    selectedButton.setAttribute('aria-current', 'step');
    const item = selectedButton.getBoundingClientRect();
    const list = moveList.getBoundingClientRect();

    if (item.bottom > list.bottom) {
      moveList.scrollTop += item.bottom - list.bottom;
    } else if (item.top < list.top) {
      moveList.scrollTop -= list.top - item.top;
    }
  } else {
    moveList.scrollTop = 0;
  }

  navigation[0].disabled = ply === 0;
  navigation[1].disabled = ply === 0;
  navigation[2].disabled = ply === total;
  navigation[3].disabled = ply === total;
  renderPosition();
}

function squareCenter(square) {
  return {
    x: square.charCodeAt(0) - 'a'.charCodeAt(0) + 0.5,
    y: 8.5 - Number(square[1]),
  };
}

function drawArrow(move) {
  get('best-arrow').toggleAttribute('hidden', !move);
  if (!move) return;

  const from = squareCenter(move.from);
  const to = squareCenter(move.to);
  const line = get('arrow-line');

  line.setAttribute('x1', from.x);
  line.setAttribute('y1', from.y);
  line.setAttribute('x2', to.x);
  line.setAttribute('y2', to.y);
}

function getAlternative(move, classification) {
  const alternative = parseUci(classification?.alternative);
  if (!move || !alternative) return null;

  try {
    return new Chess(move.before).move(alternative);
  } catch {
    return null;
  }
}

function renderPosition() {
  const move = game.moves[ply - 1];
  const classification = classifications[ply];
  const alternative = getAlternative(move, classification);
  const previewing = Boolean(alternative && showAlternative);
  const displayedPly = previewing ? ply - 1 : ply;

  board.setPosition(game.positions[displayedPly], false);
  drawArrow(previewing ? alternative : null);

  const label = move ? moveLabel(move) : 'Starting position';
  get('position').textContent = previewing
    ? `${label} · Position before move`
    : `${label} · ${ply}/${game.moves.length}`;

  get('move-review').hidden = !classification;
  const toggle = get('toggle-alternative');
  toggle.hidden = !alternative;

  if (classification) {
    const loss = `${classification.loss.toFixed(1)} percentage points lost`;
    const recommendation = alternative ? ` · Stockfish prefers ${alternative.san}` : '';
    get('move-summary').textContent =
      `${classification.icon} ${classification.label} · ${loss}${recommendation}`;
  }

  if (alternative) toggle.textContent = previewing ? 'Show played move' : 'Show best move';

  renderEvaluation(displayedPly);
}

function scoreText(score) {
  if (score.kind === 'mate') {
    const winner = score.value > 0 ? 'White' : 'Black';
    const distance = Math.abs(score.value) - 1;
    return distance ? `${winner} mate in ${distance}` : `${winner} wins by mate`;
  }

  const value = `${score.value > 0 ? '+' : ''}${(score.value / 100).toFixed(2)}`;
  return `Engine score · ${value} from White’s perspective`;
}

function graphValue(score) {
  if (score.kind === 'mate') return Math.sign(score.value);
  return Math.max(-1, Math.min(1, score.value / 800));
}

function renderEvaluation(displayedPly) {
  const score = evaluations[displayedPly];
  const white = score ? Math.round(winPercent(score, 'w')) : 0;
  const black = score ? 100 - white : 0;
  const text = score ? scoreText(score) : 'Awaiting evaluation';

  get('white-chance').textContent = score ? `White ${white}%` : 'White —';
  get('black-chance').textContent = score ? `Black ${black}%` : 'Black —';
  get('white-bar').classList.toggle('pending', !score);
  get('black-bar').classList.toggle('pending', !score);
  get('white-fill').style.height = `${white}%`;
  get('black-fill').style.height = `${black}%`;
  get('score').textContent = text;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const { width, height } = canvas;
  const pad = 14;
  const middle = height / 2;
  const x = index => pad + index * (width - 2 * pad) / game.moves.length;
  const y = evaluation => middle - graphValue(evaluation) * (middle - pad);

  ctx.fillStyle = '#f6f9f3';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#aab9a4';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pad, middle);
  ctx.lineTo(width - pad, middle);
  ctx.stroke();

  ctx.strokeStyle = '#31583a';
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.beginPath();

  evaluations.forEach((evaluation, index) => {
    if (index === 0) ctx.moveTo(x(index), y(evaluation));
    else ctx.lineTo(x(index), y(evaluation));
  });

  ctx.stroke();

  const marker = score ? displayedPly : evaluations.length === 1 ? 0 : null;
  if (marker !== null) {
    ctx.fillStyle = '#31583a';
    ctx.beginPath();
    ctx.arc(x(marker), y(evaluations[marker]), 7, 0, 2 * Math.PI);
    ctx.fill();
  }

  canvas.setAttribute('aria-label', evaluations.length
    ? `Evaluation graph. ${evaluations.length} positions analyzed. ${text}.`
    : 'Evaluation graph. No evaluations yet.');
}

function setBusy(busy) {
  depthInput.disabled = busy;
  get('analyze').disabled = busy || !game;
  get('cancel').disabled = !busy;
}

function loadGame(text, startPly = 0) {
  let next;
  try {
    next = parseGame(text);
  } catch (error) {
    showError(error.message);
    return;
  }

  run?.abort();
  run = undefined;
  showError('');
  game = next;
  evaluations = [];
  classifications = [];
  showAlternative = true;

  for (const color of ['White', 'Black']) {
    const name = game.headers[color];
    get(`${color.toLowerCase()}-name`).textContent =
      name && name !== '?' ? name : color;
  }

  const count = game.moves.length;
  get('move-count').textContent = `${count} ${count === 1 ? 'ply' : 'plies'}`;
  progress.max = game.positions.length;
  progress.value = 0;
  status.textContent = 'Select Analyze game to evaluate and classify the moves.';
  setBusy(false);
  renderMoves();
  goTo(startPly);
}

async function analyze() {
  if (!game || run) return;

  const depth = depthInput.valueAsNumber;
  if (!Number.isInteger(depth) || depth < 1 || depth > 20) return;

  const currentGame = game;
  const controller = new AbortController();
  const { signal } = controller;
  run = controller;
  evaluations = [];
  classifications = [];
  showAlternative = true;
  moveEntries.forEach((_entry, index) => updateGrade(index));

  progress.value = 0;
  setBusy(true);
  renderPosition();
  status.textContent = 'Checking saved analysis…';

  try {
    const key = await cacheKey(currentGame.text, depth).catch(() => null);
    signal.throwIfAborted();

    const saved = key ? await readAnalysis(key).catch(() => null) : null;
    signal.throwIfAborted();

    if (Array.isArray(saved) && saved.length === currentGame.positions.length) {
      saved.forEach(recordScore);
      progress.value = saved.length;
      renderPosition();
      status.textContent = `Loaded saved analysis at depth ${depth}.`;
      return;
    }

    status.textContent = 'Starting Stockfish…';

    const results = await analyzePositions({
      positions: currentGame.positions,
      moves: currentGame.moves.map(toUci),
      depth,
      signal,
      onScore(score, index) {
        recordScore(score, index);
        progress.value = index + 1;
        status.textContent =
          `Depth ${depth} · ${index + 1} of ${currentGame.positions.length} positions`;
        renderPosition();
      },
    });

    signal.throwIfAborted();
    const stored = key
      ? await saveAnalysis(key, results).then(() => true, () => false)
      : false;

    signal.throwIfAborted();
    status.textContent = stored
      ? `Depth ${depth} complete. Results saved in this browser.`
      : `Depth ${depth} complete. Browser storage was unavailable.`;
  } catch (error) {
    if (run === controller && !signal.aborted) {
      status.textContent = error.message || 'Stockfish analysis failed.';
    }
  } finally {
    if (run === controller) {
      run = undefined;
      setBusy(false);
    }
  }
}

function bindControls() {
  const steps = [
    () => goTo(0),
    () => goTo(ply - 1),
    () => goTo(ply + 1),
    () => goTo(game.moves.length),
  ];

  navigation.forEach((button, index) => button.addEventListener('click', steps[index]));

  get('import-form').addEventListener('submit', event => {
    event.preventDefault();
    loadGame(pgnInput.value);
  });

  get('sample').addEventListener('click', () => loadGame(samplePgn, 5));

  get('analysis-form').addEventListener('submit', event => {
    event.preventDefault();
    analyze();
  });

  get('cancel').addEventListener('click', () => {
    if (!run) return;
    run.abort();
    run = undefined;
    setBusy(false);
    status.textContent = `Cancelled. ${evaluations.length} positions available in this session.`;
  });

  get('toggle-alternative').addEventListener('click', () => {
    showAlternative = !showAlternative;
    renderPosition();
  });

  document.addEventListener('keydown', event => {
    if (
      event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
      event.target.closest('input, textarea, select, [contenteditable]')
    ) return;

    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      goTo(ply + (event.key === 'ArrowRight' ? 1 : -1));
    }
  });

  boardElement.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.pointerType === 'mouse') return;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
    boardElement.setPointerCapture(event.pointerId);
  });

  for (const type of ['pointercancel', 'lostpointercapture']) {
    boardElement.addEventListener(type, event => {
      if (swipe?.id === event.pointerId) swipe = undefined;
    });
  }

  boardElement.addEventListener('pointerup', event => {
    if (swipe?.id !== event.pointerId) return;

    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    swipe = undefined;

    if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      goTo(ply + (dx < 0 ? 1 : -1));
    }
  });
}

async function start() {
  try {
    const [chessModule, boardModule] = await Promise.all([
      import(chessUrl),
      import(`${boardUrl}src/Chessboard.js`),
    ]);

    Chess = chessModule.Chess;
    const { Chessboard, BORDER_TYPE } = boardModule;

    board = new Chessboard(boardElement, {
      assetsUrl: `${boardUrl}assets/`,
      style: {
        borderType: BORDER_TYPE.none,
        pieces: { file: 'pieces/staunty.svg', tileSize: 40 },
      },
    });

    bindControls();
    loadGame(samplePgn, 5);
    get('load').disabled = false;
    get('sample').disabled = false;
  } catch (error) {
    console.error(error);
    get('position').textContent =
      'Could not load the chess libraries. Check your internet connection and refresh.';
  }
}

start();