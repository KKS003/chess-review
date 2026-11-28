import { analyzePositions } from './engine.js';
import { parseUci, winPercent } from './classify.js';

const chessUrl = 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/dist/esm/chess.js';
const boardPackage = 'https://cdn.jsdelivr.net/npm/cm-chessboard@8.15.8/';
const get = id => document.getElementById(id);
const library = get('lesson-library');
const boardElement = get('lesson-board');
const fileInput = get('lesson-files');
const importStatus = get('lesson-import-status');

const promptText = `Create exactly 3 chess lessons. Output only a valid JSON object with a "lessons" array. No Markdown fences or other text.

Each lesson has a "title" string and a "sections" array. A text section is {"type":"text","text":"Explanation"}.

A puzzle or guided section has:
- "type": "puzzle" or "guided"
- "text": the goal
- "startFen": optional FEN. Omit it to start from the regular initial position.
- "setupMoves": optional array of SAN moves played automatically before the exercise.
- "userColor": "white" or "black"
- "line": an array of steps played in actual turn order
- "summary": the key takeaway

A user step is {"move":"SAN","side":"user","alternatives":[],"hint":"A clue without the answer","why":"Why this move works","wrong":{"OTHER SAN":"Why that move fails"}}.
An opponent step is {"move":"SAN","side":"opponent","why":"Explain the reply"}.

Use only simple, well-known positions you are certain about. Replay every setup move and every step from the chosen start position before returning the JSON. Mark each step as user or opponent based on whose turn it is and the section's userColor. Use SAN only for every move, including alternatives and keys in wrong. Include check, checkmate, promotion, and disambiguation notation when applicable.

Use 2 to 4 user moves per puzzle. Give at least 2 distinct legal wrong moves with specific reasons per user step where possible. Keep each why to 1 to 2 sentences. Omit alternatives unless the remaining line, including later wrong choices, still works after that alternative. Wrong moves must be different from the move and any accepted alternatives.`;

let Chess;
let Chessboard;
let BORDER_TYPE;
let board;
let boardColor;
let active;
let gesture;
let progressDatabase;
const lessons = [];
const progressMemory = new Map();
const entries = new Map();

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function describe(value) {
  return typeof value === 'string' ? value : JSON.stringify(value) ?? '(missing move)';
}

function invalid(step, move, reason) {
  throw new Error(`Invalid at step ${step}: ${describe(move)}. ${reason}`);
}

function trySan(chess, san) {
  if (typeof san !== 'string' || !san.trim()) return null;

  try {
    const move = chess.move(san.trim(), { strict: true });
    if (move.san === san.trim()) return move;
    chess.undo();
  } catch {
    // Illegal SAN leaves the position unchanged.
  }

  return null;
}

function requiredSan(chess, san, index, description) {
  const move = trySan(chess, san);
  if (!move) invalid(index, san, `${description} must be legal SAN in this position.`);
  return move;
}

function validate(raw) {
  if (typeof raw === 'string') {
    return { type: 'text', goal: raw };
  }

  const section = isObject(raw) ? raw : {};
  const type = section.type ?? 'text';
  const goal = text(section.text);

  if (type === 'text') {
    if (!goal) invalid(1, raw, 'A text section needs text.');
    return { type, goal };
  }

  if (type !== 'puzzle' && type !== 'guided') {
    invalid(1, type, 'Use text, puzzle, or guided.');
  }

  if (section.userColor !== 'white' && section.userColor !== 'black') {
    invalid(1, section.userColor, 'Set userColor to white or black.');
  }

  const color = section.userColor === 'white' ? 'w' : 'b';
  let start;

  try {
    start = section.startFen === undefined ? new Chess() : new Chess(section.startFen);
  } catch {
    invalid(0, section.startFen, 'The starting FEN is invalid.');
  }

  const setup = section.setupMoves === undefined ? [] : section.setupMoves;
  if (!Array.isArray(setup)) invalid(0, setup, 'setupMoves must be an array of SAN moves.');

  setup.forEach((san, index) => {
    requiredSan(start, san, index + 1, 'Setup move');
  });

  const line = section.line;
  if (!Array.isArray(line) || !line.length) invalid(1, line, 'Provide a nonempty line.');

  // Check the main line and every accepted branch. Each path resumes at
  // the next authored step, so replies and later choices must work on it.
  let positions = new Set([start.fen()]);

  line.forEach((step, index) => {
    const number = index + 1;
    if (!isObject(step)) invalid(number, step, 'Each step must be an object.');
    if (step.side !== 'user' && step.side !== 'opponent') {
      invalid(number, step.move, 'Set side to user or opponent.');
    }

    const alternatives = step.alternatives === undefined ? [] : step.alternatives;
    const wrong = step.wrong === undefined ? {} : step.wrong;

    if (!Array.isArray(alternatives) || !isObject(wrong)) {
      invalid(number, step.move, 'alternatives must be an array and wrong must be an object.');
    }

    if (step.side === 'opponent' && (alternatives.length || Object.keys(wrong).length)) {
      invalid(number, step.move, 'Only user steps can have alternatives or wrong moves.');
    }

    const accepted = [step.move, ...alternatives];
    const nextPositions = new Set();

    for (const fen of positions) {
      const chess = new Chess(fen);
      const expected = chess.turn() === color ? 'user' : 'opponent';

      if (step.side !== expected) {
        invalid(number, step.move, `It is the ${expected}'s turn.`);
      }

      for (const san of accepted) {
        const move = requiredSan(chess, san, number, 'Line move');
        nextPositions.add(move.after);
        chess.undo();

        if (nextPositions.size > 512) {
          invalid(number, san, 'Too many alternative positions. Reduce the number of alternatives.');
        }
      }

      for (const san of Object.keys(wrong)) {
        requiredSan(chess, san, number, 'Wrong move');
        chess.undo();

        if (accepted.includes(san)) {
          invalid(number, san, 'A wrong move cannot also be accepted.');
        }

        if (!text(wrong[san])) invalid(number, san, 'Give a reason for this wrong move.');
      }
    }

    positions = nextPositions;
  });

  if (!line.some(step => step.side === 'user')) {
    invalid(1, line[0].move, 'Include a move for the learner.');
  }

  return {
    type,
    goal: goal || 'Play through the position.',
    color,
    startFen: start.fen(),
    line,
    summary: text(section.summary, 'Section complete.'),
  };
}

function normalizeLessons(json) {
  if (Array.isArray(json)) return json;
  if (isObject(json) && Array.isArray(json.lessons)) return json.lessons;
  if (isObject(json) && Array.isArray(json.sections)) return [json];
  throw new Error('Use a lesson with a sections array, an array of lessons, or an object with a lessons array.');
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (!isObject(value)) return JSON.stringify(value);
  const fields = Object.keys(value).sort().map(key =>
    `${JSON.stringify(key)}:${stableJson(value[key])}`,
  );
  return `{${fields.join(',')}}`;
}

async function progressKey(title, section, index) {
  const source = stableJson([title, index, section]);
  if (!globalThis.crypto?.subtle) return source;

  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return source;
  }
}

function database() {
  if (progressDatabase) return progressDatabase;

  progressDatabase = new Promise((resolve, reject) => {
    const request = indexedDB.open('replay-chess-lessons', 1);
    let blocked = false;

    request.onupgradeneeded = () => request.result.createObjectStore('progress');
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Lesson storage is blocked.'));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }

      db.onversionchange = () => {
        db.close();
        progressDatabase = undefined;
      };
      resolve(db);
    };
  }).catch(error => {
    progressDatabase = undefined;
    throw error;
  });

  return progressDatabase;
}

const emptyProgress = { completed: false, wrong: 0 };

async function readProgress(key) {
  if (progressMemory.has(key)) return progressMemory.get(key);

  try {
    const db = await database();
    const saved = await new Promise((resolve, reject) => {
      const request = db.transaction('progress').objectStore('progress').get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    if (!progressMemory.has(key)) progressMemory.set(key, saved || { ...emptyProgress });
    return progressMemory.get(key);
  } catch {
    return { ...emptyProgress, temporary: true };
  }
}

function updateProgress(section, changes) {
  const key = section.key;
  const previous = progressMemory.get(key) || section.progress || emptyProgress;
  const updated = {
    completed: previous.completed || Boolean(changes.completed),
    wrong: previous.wrong + (changes.wrong || 0),
  };

  progressMemory.set(key, updated);
  section.progress = updated;
  refreshLibraryEntry(section);
  if (active?.section === section) refreshAttempts(active);

  // Each transaction increments the stored count. Serializing writes from
  // this tab also keeps their completion callbacks in the same order.
  const write = async () => {
    try {
      const db = await database();
      await new Promise((resolve, reject) => {
        const transaction = db.transaction('progress', 'readwrite');
        const store = transaction.objectStore('progress');
        const request = store.get(key);

        request.onsuccess = () => {
          const saved = request.result || previous;
          store.put({
            completed: saved.completed || Boolean(changes.completed),
            wrong: saved.wrong + (changes.wrong || 0),
          }, key);
        };

        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error);
      });
    } catch {
      section.progress.temporary = true;
      if (active?.section === section) refreshAttempts(active);
    }
  };

  section.pendingWrite = (section.pendingWrite || Promise.resolve()).then(write);
}

function refreshLibraryEntry(section) {
  const button = entries.get(section);
  if (!button) return;

  const suffix = section.error ? ` — ${section.error}`
    : section.progress.completed ? ' ✓' : '';

  button.textContent = `${section.name}${suffix}`;
  button.dataset.invalid = String(Boolean(section.error));
}

function addLesson(lesson) {
  const group = document.createElement('li');
  group.className = 'lesson-group';
  const title = document.createElement('strong');
  title.textContent = lesson.title;
  group.append(title);

  const list = document.createElement('ul');
  list.className = 'lesson-sections';

  if (!lesson.sections.length) {
    const message = document.createElement('li');
    message.className = 'error';
    message.textContent = 'This lesson has no sections.';
    list.append(message);
  }

  for (const section of lesson.sections) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.addEventListener('click', () => openSection(lesson, section, true));
    entries.set(section, button);
    refreshLibraryEntry(section);
    item.append(button);
    list.append(item);
  }

  group.append(list);
  library.append(group);
}

async function importFiles(files) {
  const messages = [];
  let firstImported;

  fileInput.disabled = true;
  importStatus.textContent = 'Checking lesson moves…';

  try {
    for (const file of files) {
      try {
        const source = (await file.text()).replace(/^\uFEFF/, '');
        const records = normalizeLessons(JSON.parse(source));
        if (!records.length) throw new Error('The lessons array is empty.');

        let imported = 0;
        let invalidCount = 0;
        let duplicates = 0;

        for (const [lessonIndex, raw] of records.entries()) {
          if (!isObject(raw) || !Array.isArray(raw.sections)) {
            messages.push(`${file.name} · lesson ${lessonIndex + 1}: Missing a sections array.`);
            continue;
          }

          const title = text(raw.title, text(raw.name, `Lesson ${lessonIndex + 1}`));
          const key = stableJson([title, raw.sections]);
          if (lessons.some(lesson => lesson.key === key)) {
            duplicates++;
            continue;
          }

          const lesson = { title, key, sections: [] };

          for (const [index, original] of raw.sections.entries()) {
            const name = text(original?.title, `Section ${index + 1}`);
            const key = await progressKey(title, original, index);

            try {
              const validated = validate(original);
              lesson.sections.push({ ...validated, key, name, progress: await readProgress(key) });
            } catch (error) {
              invalidCount++;
              lesson.sections.push({
                key,
                name,
                goal: text(original?.text, typeof original === 'string' ? original : ''),
                error: error.message,
                original,
                progress: { ...emptyProgress },
              });
            }
          }

          lessons.push(lesson);
          addLesson(lesson);
          imported++;

          if (!firstImported && lesson.sections.length) {
            firstImported = {
              lesson,
              section: lesson.sections.find(section => !section.error) || lesson.sections[0],
            };
          }
        }

        const result = [`${file.name} · ${imported} lesson${imported === 1 ? '' : 's'} imported`];
        if (duplicates) result.push(`${duplicates} already in the library`);
        if (invalidCount) result.push(`${invalidCount} invalid section${invalidCount === 1 ? '' : 's'} marked in red`);
        messages.push(result.join(' · '));
      } catch (error) {
        messages.push(`${file.name} · ${error.message}`);
      }
    }
  } finally {
    importStatus.textContent = messages.join('\n');
    fileInput.value = '';
    fileInput.disabled = false;
  }

  if (!active && firstImported) openSection(firstImported.lesson, firstImported.section, false);
}

function isCurrent(state) {
  return active === state && !state.controller.signal.aborted;
}

function pause(state, ms) {
  const { signal } = state.controller;
  if (signal.aborted) return Promise.resolve();

  return new Promise(resolve => {
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });

    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
  });
}

function message(state, value, tone = 'info') {
  if (!isCurrent(state)) return;
  get('lesson-message').textContent = value;
  get('lesson-explanation').dataset.tone = tone;
}

function setHint(value) {
  const hint = get('lesson-hint');
  hint.textContent = value ? `Hint · ${value}` : '';
  hint.hidden = !value;
}

function refreshAttempts(state) {
  const { progress } = state.section;
  get('lesson-attempts').textContent = state.chess
    ? `${progress.wrong} wrong attempt${progress.wrong === 1 ? '' : 's'} on this section` +
      (progress.completed ? ' · Completed' : '') +
      (progress.temporary ? ' · Saving unavailable in this browser' : '')
    : '';
}

function following(state) {
  const index = state.lesson.sections.indexOf(state.section);
  if (index + 1 < state.lesson.sections.length) {
    return { lesson: state.lesson, section: state.lesson.sections[index + 1] };
  }

  const lessonIndex = lessons.indexOf(state.lesson);
  for (const lesson of lessons.slice(lessonIndex + 1)) {
    if (lesson.sections.length) return { lesson, section: lesson.sections[0] };
  }

  return null;
}

function promptForTurn(state) {
  return `Your turn as ${state.section.color === 'w' ? 'White' : 'Black'}.`;
}

function syncControls(state) {
  const { section } = state;
  const interactive = Boolean(state.chess);
  const complete = interactive && state.index === section.line.length;
  const practice = state.practice;
  const step = interactive ? section.line[state.index] : null;
  const playable = interactive && practice && !state.locked && step?.side === 'user';

  boardElement.dataset.playable = String(Boolean(playable));
  get('lesson-san-form').hidden = !playable;
  get('lesson-practice-label').hidden = section.type !== 'guided';
  get('lesson-practice').checked = practice;
  get('lesson-back').hidden = !interactive || practice;
  get('lesson-back').disabled = state.locked || state.index === 0;
  get('lesson-next').hidden = !interactive || practice || complete;
  get('lesson-next').disabled = state.locked;
  get('lesson-solution').hidden = !playable || state.misses < 3;
  get('lesson-retry').hidden = !interactive || (!complete && state.misses === 0);
  get('lesson-next-section').hidden = !(complete || !interactive) || !following(state);

  if (interactive) {
    const number = practice && !complete ? state.index + 1 : state.index;
    get('lesson-progress').textContent = `Step ${number} of ${section.line.length}`;
  } else {
    get('lesson-progress').textContent = '';
  }

  refreshAttempts(state);
}

function squareOrigin(square, color) {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  return color === 'w' ? { x: file, y: 7 - rank } : { x: 7 - file, y: rank };
}

function highlight(state, square) {
  const marker = get('lesson-highlight');
  marker.toggleAttribute('hidden', !square);
  if (!square) return;

  const { x, y } = squareOrigin(square, state.section.color);
  marker.setAttribute('x', x);
  marker.setAttribute('y', y);
}

function replyArrow(state, uci) {
  const arrow = get('lesson-reply-arrow');
  const move = parseUci(uci);
  arrow.toggleAttribute('hidden', !move);
  if (!move) return;

  const from = squareOrigin(move.from, state.section.color);
  const to = squareOrigin(move.to, state.section.color);
  arrow.setAttribute('x1', from.x + .5);
  arrow.setAttribute('y1', from.y + .5);
  arrow.setAttribute('x2', to.x + .5);
  arrow.setAttribute('y2', to.y + .5);
}

function showBoard(state) {
  const color = state.section.color;
  if (!board || boardColor !== color) {
    board?.destroy();
    board = new Chessboard(boardElement, {
      position: state.chess.fen(),
      orientation: color,
      assetsUrl: `${boardPackage}assets/`,
      style: {
        borderType: BORDER_TYPE.none,
        pieces: { file: 'pieces/staunty.svg', tileSize: 40 },
      },
    });
    boardColor = color;
  } else {
    board.setPosition(state.chess.fen(), false);
  }
}

function openSection(lesson, section, scroll, practice = section.type === 'puzzle') {
  active?.controller.abort();
  gesture = undefined;

  const state = {
    lesson, section, practice,
    controller: new AbortController(),
    index: 0, misses: 0, locked: false,
    selected: null,
    chess: section.startFen ? new Chess(section.startFen) : null,
    referenceScores: new Map(),
  };

  active = state;
  if (board) {
    board.destroy();
    board = undefined;
  }

  for (const [entry, button] of entries) {
    if (entry === section) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }

  get('lesson-view').hidden = false;
  get('lesson-title').textContent = `${lesson.title} · ${section.name}`;
  get('lesson-goal').textContent = section.goal;
  get('lesson-play-area').hidden = !state.chess;
  get('lesson-san').value = '';
  setHint('');
  highlight(state, null);
  replyArrow(state, null);

  if (section.error) {
    message(state, section.error, 'wrong');
  } else if (!state.chess) {
    message(state, '');
  } else {
    showBoard(state);
    message(state, practice ? promptForTurn(state) : 'Select Next to play the first move.');
  }

  syncControls(state);
  if (scroll) get('lesson-view').scrollIntoView({ block: 'nearest' });
  if (state.chess && practice) playOpponent(state);
}

async function commitMove(state, move, step, tone) {
  // The chess position has already advanced. The history is used by Back.
  state.index++;
  state.selected = null;
  state.misses = 0;
  setHint('');
  replyArrow(state, null);
  highlight(state, move.to);
  const prefix = tone === 'correct' ? 'Correct. ' : '';
  message(state, `${prefix}${move.san} · ${text(step.why, 'The lesson continues from here.')}`, tone);
  syncControls(state);
  await board.setPosition(state.chess.fen(), true);
}

function finishSection(state) {
  if (!isCurrent(state)) return;
  state.locked = false;
  setHint('');

  const previous = get('lesson-message').textContent;
  message(state, previous ? `${previous}\n\n${state.section.summary}` : state.section.summary, 'correct');
  updateProgress(state.section, { completed: true });
  syncControls(state);
}

async function playOpponent(state) {
  if (!isCurrent(state)) return;
  state.locked = true;
  syncControls(state);

  while (state.section.line[state.index]?.side === 'opponent') {
    await pause(state, 650);
    if (!isCurrent(state)) return;

    const step = state.section.line[state.index];
    const move = requiredSan(state.chess, step.move, state.index + 1, 'Opponent move');
    await commitMove(state, move, step, 'info');
    if (!isCurrent(state)) return;
  }

  if (state.index === state.section.line.length) {
    finishSection(state);
  } else {
    state.locked = false;
    const previous = get('lesson-message').textContent;

    if (!previous.endsWith(promptForTurn(state))) {
      message(state, `${previous}\n${promptForTurn(state)}`,
        get('lesson-explanation').dataset.tone);
    }

    syncControls(state);
  }
}

async function guidedNext(state) {
  const step = state.section.line[state.index];
  if (!step || state.locked || state.practice) return;

  state.locked = true;
  const move = requiredSan(state.chess, step.move, state.index + 1, 'Guided move');
  await commitMove(state, move, step, 'info');
  if (!isCurrent(state)) return;

  state.locked = false;
  if (state.index === state.section.line.length) finishSection(state);
  else syncControls(state);
}

function guidedBack(state) {
  if (!state.index || state.locked || state.practice) return;

  state.chess.undo();
  state.index--;
  board.setPosition(state.chess.fen(), false);
  const previous = state.chess.history({ verbose: true }).at(-1);
  highlight(state, previous?.to);
  replyArrow(state, null);

  const step = state.section.line[state.index - 1];
  const explanation = step
    ? `${previous.san} · ${text(step.why, 'The lesson continues from here.')}`
    : 'Select Next to play the first move.';

  message(state, explanation);
  syncControls(state);
}

async function evaluatePosition(fen, signal) {
  const chess = new Chess(fen);

  if (chess.isCheckmate()) {
    return { kind: 'mate', value: chess.turn() === 'w' ? -1 : 1, bestMove: null };
  }

  if (chess.isDraw()) return { kind: 'cp', value: 0, bestMove: null };

  const [score] = await analyzePositions({
    positions: [fen],
    moves: [],
    depth: 9,
    signal,
    onScore() {},
  });

  return score;
}

async function compareWrongMove(state, wrong, lessonMove) {
  const controller = new AbortController();
  const { signal } = state.controller;
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, 4500);
  signal.addEventListener('abort', abort, { once: true });

  try {
    const referenceFen = new Chess(wrong.before).move(lessonMove, { strict: true }).after;
    let reference = state.referenceScores.get(referenceFen);

    if (!reference) {
      reference = await evaluatePosition(referenceFen, controller.signal);
      state.referenceScores.set(referenceFen, reference);
    }

    const candidate = await evaluatePosition(wrong.after, controller.signal);
    const color = state.section.color;

    return {
      loss: winPercent(reference, color) - winPercent(candidate, color),
      reply: candidate.bestMove,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

async function rejectMove(state, move, step) {
  state.misses++;
  state.selected = null;
  updateProgress(state.section, { wrong: 1 });

  const reason = Object.hasOwn(step.wrong || {}, move.san) ? step.wrong[move.san] : '';
  message(state, reason || 'Not the move from this lesson.', 'wrong');
  setHint(state.misses >= 2
    ? text(step.hint, 'Check which squares your pieces attack and what your opponent can do next.')
    : '');
  highlight(state, move.to);

  // Start the optional comparison while the board shows the attempted move.
  const comparison = reason ? null : compareWrongMove(state, move, step.move);
  await board.setPosition(move.after, true);
  await pause(state, 300);
  if (!isCurrent(state)) return;

  if (comparison) {
    const result = await comparison;
    if (!isCurrent(state)) return;

    if (result?.loss >= 8) {
      const reply = parseUci(result.reply);
      let replySan = '';

      if (reply) {
        try {
          replySan = new Chess(move.after).move(reply).san;
        } catch {
          // Keep the explanation if the engine supplied no legal reply.
        }
      }

      replyArrow(state, replySan ? result.reply : null);
      message(state, replySan ? `This loses ground. Stockfish can reply ${replySan}.`
        : 'This loses ground.', 'wrong');

      if (replySan) await pause(state, 1100);
    } else if (result && result.loss > 0) {
      message(state, 'Playable, but the lesson’s move is stronger. Try again.', 'wrong');
    } else if (result) {
      message(state, 'Playable. Try to find the move this lesson teaches.', 'wrong');
    }
  }

  if (!isCurrent(state)) return;
  replyArrow(state, null);
  highlight(state, null);
  await board.setPosition(state.chess.fen(), true);
  if (!isCurrent(state)) return;

  state.locked = false;
  syncControls(state);
}

async function submitMove(state, input) {
  if (!state?.chess || !state.practice || state.locked) return;
  const step = state.section.line[state.index];
  if (step?.side !== 'user') return;

  let move;
  if (typeof input === 'string') {
    move = trySan(state.chess, input);
  } else {
    try {
      move = state.chess.move(input);
    } catch {
      move = null;
    }
  }

  if (!move) {
    state.selected = null;
    highlight(state, null);
    message(state, 'That move is illegal in this position. Try again.', 'wrong');
    return;
  }

  state.locked = true;
  syncControls(state);
  get('lesson-san').value = '';

  if (move.san === step.move || (step.alternatives || []).includes(move.san)) {
    await commitMove(state, move, step, 'correct');
    if (isCurrent(state)) await playOpponent(state);
  } else {
    state.chess.undo();
    await rejectMove(state, move, step);
  }
}

async function showSolution(state) {
  if (!state.practice || state.locked || state.misses < 3) return;

  state.locked = true;
  syncControls(state);

  while (state.index < state.section.line.length) {
    const step = state.section.line[state.index];
    const move = requiredSan(state.chess, step.move, state.index + 1, 'Solution move');
    await commitMove(state, move, step, 'info');
    if (!isCurrent(state)) return;

    await pause(state, 850);
    if (!isCurrent(state)) return;
  }

  finishSection(state);
}

function eventSquare(state, event) {
  const box = boardElement.getBoundingClientRect();
  const file = Math.floor((event.clientX - box.left) * 8 / box.width);
  const row = Math.floor((event.clientY - box.top) * 8 / box.height);
  if (file < 0 || file > 7 || row < 0 || row > 7) return null;

  return state.section.color === 'w'
    ? `${'abcdefgh'[file]}${8 - row}`
    : `${'hgfedcba'[file]}${row + 1}`;
}

function selectSquare(state, square) {
  state.selected = square;
  highlight(state, square);
}

function playSquares(state, from, to) {
  const piece = state.chess.get(from);
  const promotes = piece?.type === 'p' && (to[1] === '8' || to[1] === '1');
  const move = { from, to };

  if (promotes) {
    const choices = state.chess.moves({ square: from, verbose: true })
      .filter(candidate => candidate.to === to && candidate.promotion);

    if (choices.length) {
      const choice = window.prompt('Promote to queen, rook, bishop, or knight? Enter q, r, b, or n.', 'q');
      if (choice === null) return;
      const promotion = choice.trim().toLowerCase();

      if (!['q', 'r', 'b', 'n'].includes(promotion)) {
        message(state, 'Enter q, r, b, or n to choose a promotion.', 'wrong');
        return;
      }

      move.promotion = promotion;
    }
  }

  submitMove(state, move);
}

boardElement.addEventListener('pointerdown', event => {
  const state = active;
  if (!event.isPrimary || event.button !== 0 || boardElement.dataset.playable !== 'true') return;

  const square = eventSquare(state, event);
  if (!square) return;

  gesture = {
    id: event.pointerId,
    state,
    square,
    from: state.chess.get(square)?.color === state.section.color ? square : null,
  };

  boardElement.setPointerCapture(event.pointerId);
});

boardElement.addEventListener('pointerup', event => {
  if (gesture?.id !== event.pointerId) return;
  const { state, from, square } = gesture;
  gesture = undefined;
  if (!isCurrent(state) || state.locked) return;

  const to = eventSquare(state, event);
  if (!to) return;

  if (from && to !== square) {
    playSquares(state, from, to);
  } else if (state.chess.get(to)?.color === state.section.color) {
    selectSquare(state, state.selected === to ? null : to);
  } else if (state.selected) {
    playSquares(state, state.selected, to);
  }
});

for (const type of ['pointercancel', 'lostpointercapture']) {
  boardElement.addEventListener(type, event => {
    if (gesture?.id === event.pointerId) gesture = undefined;
  });
}

get('lesson-copy').addEventListener('click', async () => {
  const field = get('lesson-prompt');
  field.value = promptText;

  try {
    await navigator.clipboard.writeText(promptText);
    field.hidden = true;
    importStatus.textContent = 'Prompt copied. Paste it into your AI chat.';
  } catch {
    field.hidden = false;
    field.focus();
    field.select();
    importStatus.textContent = 'Select and copy the prompt from the text box.';
  }
});

fileInput.addEventListener('change', () => {
  if (fileInput.files.length) importFiles([...fileInput.files]);
});

get('lesson-practice').addEventListener('change', event => {
  if (active?.section.type === 'guided') {
    openSection(active.lesson, active.section, false, event.target.checked);
  }
});

get('lesson-san-form').addEventListener('submit', event => {
  event.preventDefault();
  submitMove(active, get('lesson-san').value.trim());
});

get('lesson-next').addEventListener('click', () => guidedNext(active));
get('lesson-back').addEventListener('click', () => guidedBack(active));
get('lesson-solution').addEventListener('click', () => showSolution(active));

get('lesson-retry').addEventListener('click', () => {
  if (active) openSection(active.lesson, active.section, false, active.practice);
});

get('lesson-next-section').addEventListener('click', () => {
  if (!active) return;
  const next = following(active);

  if (next) {
    if (active.section.type === 'text') updateProgress(active.section, { completed: true });
    openSection(next.lesson, next.section, true);
  }
});

// Keep the review's document-level arrow-key shortcut out of lesson controls.
get('lessons').addEventListener('keydown', event => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') event.stopPropagation();
});

async function start() {
  try {
    const [chessModule, boardModule] = await Promise.all([
      import(chessUrl),
      import(`${boardPackage}src/Chessboard.js`),
    ]);

    Chess = chessModule.Chess;
    ({ Chessboard, BORDER_TYPE } = boardModule);
    fileInput.disabled = false;
    importStatus.textContent = 'Import a JSON lesson file, or copy the prompt to generate one.';
  } catch (error) {
    console.error(error);
    importStatus.textContent = 'The lesson libraries could not load. Check your connection and refresh.';
  }
}

start();