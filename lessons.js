import { Chess } from './vendor/chess/chess.js';
import { createBoard, chooseMove } from './board-ui.js';
import { withEngine, fromUci, winPercent } from './engine.js';
import { hash, read, write } from './storage.js';

const validPath = /^lessons\/(?:[\w-]+\/)*[\w.-]+\.json$/i;
const normalizeText = (value, fallback = '') => typeof value === 'string' && value.trim()
  ? value.trim()
  : fallback;

function sanMove(chess, san) {
  if (typeof san !== 'string') return null;

  try {
    const move = chess.move(san, { strict: true });
    if (move.san === san) return move;
    chess.undo();
  } catch {
    // Leave the position unchanged for an invalid move.
  }

  return null;
}

function validate(raw) {
  function invalid(index, move, explanation) {
    throw new Error(`Invalid at step ${index}: ${String(move ?? '(missing move)')}. ${explanation}`);
  }

  if (typeof raw === 'string') return { type: 'text', text: raw };
  if (!raw || typeof raw !== 'object') invalid(1, raw, 'Expected a section.');

  const type = raw.type ?? 'text';
  if (type === 'text') {
    if (!normalizeText(raw.text)) invalid(1, raw.text, 'Text is missing.');
    return { type, text: raw.text };
  }

  if (!['puzzle', 'guided'].includes(type)) invalid(1, type, 'Unknown section type.');
  if (!['white', 'black'].includes(raw.userColor)) invalid(1, raw.userColor, 'Choose white or black.');

  const color = raw.userColor === 'white' ? 'w' : 'b';
  let start;

  try {
    start = raw.startFen === undefined ? new Chess() : new Chess(raw.startFen);
  } catch {
    invalid(0, raw.startFen, 'Invalid starting FEN.');
  }

  const setup = raw.setupMoves === undefined ? [] : raw.setupMoves;
  if (!Array.isArray(setup)) invalid(0, setup, 'Expected a setupMoves array.');

  setup.forEach((move, index) => {
    if (!sanMove(start, move)) invalid(index + 1, move, 'Illegal setup SAN.');
  });

  const line = raw.line;
  if (!Array.isArray(line) || !line.length) invalid(1, undefined, 'The line is empty.');
  let positions = new Set([start.fen()]);

  line.forEach((step, index) => {
    const number = index + 1;
    if (!step || !['user', 'opponent'].includes(step.side)) {
      invalid(number, step?.move, 'Set side to user or opponent.');
    }

    const alternatives = step.alternatives === undefined ? [] : step.alternatives;
    const wrong = step.wrong === undefined ? {} : step.wrong;

    if (!Array.isArray(alternatives) || !wrong || typeof wrong !== 'object' || Array.isArray(wrong)) {
      invalid(number, step.move, 'Check alternatives and wrong moves.');
    }
    if (step.side === 'opponent' && (alternatives.length || Object.keys(wrong).length)) {
      invalid(number, step.move, 'Only user steps can have alternatives and wrong moves.');
    }

    const accepted = [step.move, ...alternatives];
    const next = new Set();

    for (const fen of positions) {
      const chess = new Chess(fen);
      const expected = chess.turn() === color ? 'user' : 'opponent';
      if (step.side !== expected) invalid(number, step.move, `Expected the ${expected} to move.`);

      for (const move of accepted) {
        if (!sanMove(chess, move)) invalid(number, move, 'Illegal line SAN.');
        next.add(chess.fen());
        chess.undo();
        if (next.size > 512) invalid(number, move, 'Too many alternative continuations.');
      }

      for (const [move, reason] of Object.entries(wrong)) {
        if (!sanMove(chess, move)) invalid(number, move, 'Illegal wrong-move SAN.');
        chess.undo();
        if (accepted.includes(move)) invalid(number, move, 'An accepted move cannot also be wrong.');
        if (!normalizeText(reason)) invalid(number, move, 'A reason is required for a wrong move.');
      }
    }

    positions = next;
  });

  if (!line.some(step => step.side === 'user')) {
    invalid(1, line[0].move, 'At least one learner move is required.');
  }

  return {
    type, color, line, fen: start.fen(),
    text: normalizeText(raw.text, 'Play through the position.'),
    summary: normalizeText(raw.summary, 'Section complete.'),
  };
}

async function json(path) {
  const response = await fetch(new URL(path, import.meta.url), { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}.`);
  return response.json();
}

function delay(ms, signal) {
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

export function mountLessons(root, promotionDialog) {
  root.innerHTML = `
    <div class="layout lesson-layout">
      <section class="card">
        <h2>Lesson library</h2>
        <p id="catalog-status" class="status hint" role="status">Loading lessons…</p>
        <ul id="library"></ul>
      </section>

      <article id="lesson" class="card" hidden>
        <h2 id="lesson-title"></h2>
        <p id="step" class="hint"></p>
        <div id="lesson-board" class="board-frame"></div>
        <div id="note" class="note">
          <strong id="goal"></strong>
          <p id="explanation" aria-live="polite"></p>
          <p id="hint" class="hint" hidden></p>
        </div>
        <label id="practice-label" hidden>
          <input id="practice" type="checkbox"> Let me play my side
        </label>
        <form id="lesson-san" class="controls" hidden>
          <div>
            <label for="san">Or enter SAN</label>
            <input id="san" placeholder="e.g. Nf3" autocomplete="off" required>
          </div>
          <button>Play move</button>
        </form>
        <div class="controls">
          <button id="previous" type="button" hidden>Back</button>
          <button id="next" type="button" hidden>Next</button>
          <button id="solution" type="button" hidden>Show solution</button>
          <button id="reply" type="button" hidden>Show engine reply</button>
          <button id="retry" type="button" hidden>Retry</button>
          <button id="next-section" class="primary" type="button" hidden>Next section</button>
        </div>
        <p id="attempts" class="status hint"></p>
      </article>
    </div>`;

  const get = id => root.querySelector(`#${id}`);
  const sections = [];
  let state;

  const current = view => state === view && !view.controller.signal.aborted;
  const step = view => view.entry.section.line?.[view.index];
  const playable = view => Boolean(view && current(view) && view.practice &&
    !view.locked && !view.preview && step(view)?.side === 'user');

  const board = createBoard(get('lesson-board'), {
    canPlay: () => playable(state),
    async onMove(from, to) {
      const view = state;
      const move = await chooseMove(view.chess, from, to, promotionDialog, view.controller.signal);
      if (move) submit(view, move);
      else if (current(view) && playable(view) &&
        !view.chess.moves({ square: from, verbose: true }).some(candidate => candidate.to === to)) {
        message('That square is not a legal destination.', 'wrong');
      }
    },
  });

  function message(text, tone = 'info') {
    get('explanation').textContent = text;
    get('note').dataset.tone = tone;
  }

  function mark(view, completed = false, miss = false) {
    const entry = view.entry;
    entry.progress = {
      completed: entry.progress.completed || completed,
      wrong: entry.progress.wrong + (miss ? 1 : 0),
    };

    const snapshot = entry.progress;
    entry.pending = (entry.pending || Promise.resolve()).then(() => write(entry.key, snapshot));
    entry.button.textContent = entry.name + (snapshot.completed ? ' ✓' : '');
  }

  function controls(view) {
    const { entry, index, practice } = view;
    const section = entry.section;
    const interactive = Boolean(view.chess);
    const done = interactive && index === section.line.length;
    const next = sections[sections.indexOf(entry) + 1];

    get('step').textContent = interactive
      ? `Step ${practice && !done ? index + 1 : index} of ${section.line.length}`
      : '';

    get('practice-label').hidden = section.type !== 'guided';
    get('practice').checked = practice;
    get('lesson-san').hidden = !playable(view);
    get('previous').hidden = !interactive || practice || index === 0 || view.locked;
    get('next').hidden = !interactive || practice || done || view.locked;
    get('solution').hidden = !playable(view) || view.misses < 3;
    get('retry').hidden = !interactive || (!done && !view.misses);
    get('reply').hidden = !view.reply || (!view.preview && !playable(view));
    get('reply').textContent = view.preview ? 'Return to lesson' : 'Show engine reply';
    get('next-section').hidden = !next || view.locked || (interactive && !done);
    get('attempts').textContent = interactive
      ? `${entry.progress.wrong} wrong attempts${entry.progress.completed ? ' · Completed' : ''}`
      : '';
  }

  function open(entry, practice = entry.section.type === 'puzzle') {
    state?.controller.abort();
    state?.feedback?.abort();

    for (const item of sections) item.button.removeAttribute('aria-current');
    entry.button.setAttribute('aria-current', 'true');

    const section = entry.section;
    const view = {
      entry, practice, index: 0, misses: 0, locked: false, preview: false,
      chess: section.fen ? new Chess(section.fen) : null,
      controller: new AbortController(),
    };

    state = view;
    get('lesson').hidden = false;
    get('lesson-title').textContent = `${entry.title} · ${entry.name}`;
    get('goal').textContent = section.text || '';
    get('hint').hidden = true;
    get('san').value = '';
    get('lesson-board').hidden = !view.chess;

    if (view.chess) {
      board.draw(view.chess, section.color);
      board.showArrow(null);
      message(practice ? 'Find the lesson move.' : 'Select Next to see the first move.');
    } else {
      message(entry.error || '', entry.error ? 'wrong' : 'info');
    }

    controls(view);
    if (view.chess && practice) opponent(view);
  }

  function explain(move, lessonStep, tone) {
    message(`${move.san} · ${normalizeText(lessonStep.why, 'The lesson continues from here.')}`, tone);
  }

  function advance(view, move, lessonStep, tone) {
    view.index++;
    view.misses = 0;
    view.reply = null;
    get('hint').hidden = true;
    get('san').value = '';
    board.draw(view.chess, view.entry.section.color);
    board.showArrow(null);
    explain(move, lessonStep, tone);
  }

  function finish(view) {
    view.locked = false;
    mark(view, true);
    message(`${get('explanation').textContent}\n\n${view.entry.section.summary}`, 'correct');
    controls(view);
  }

  async function opponent(view) {
    view.locked = true;
    controls(view);

    while (step(view)?.side === 'opponent') {
      await delay(450, view.controller.signal);
      if (!current(view)) return;

      const next = step(view);
      advance(view, view.chess.move(next.move, { strict: true }), next, 'info');
      controls(view);
    }

    if (!step(view)) {
      finish(view);
    } else {
      view.locked = false;
      const previous = get('explanation').textContent;
      const turn = view.entry.section.color === 'w' ? 'White' : 'Black';
      message(`${previous}\nYour turn as ${turn}.`, get('note').dataset.tone);
      controls(view);
    }
  }

  async function feedback(view, move, correct) {
    const controller = new AbortController();
    view.feedback = controller;
    const timer = setTimeout(() => controller.abort(), 4500);

    try {
      const referenceFen = new Chess(move.before).move(correct, { strict: true }).after;
      const result = await withEngine(controller.signal, async engine => {
        const better = await engine.evaluate(`position fen ${referenceFen}`, referenceFen, 9);
        const played = await engine.evaluate(`position fen ${move.after}`, move.after, 9);
        return { better, played };
      });

      if (!current(view) || view.feedback !== controller || controller.signal.aborted) return;
      const color = view.entry.section.color;
      const loss = winPercent(result.better, color) - winPercent(result.played, color);

      if (loss >= 8) {
        const arrow = fromUci(result.played.bestMove);
        if (arrow) view.reply = { fen: move.after, arrow };
        message('This loses ground. Try again.', 'wrong');
      } else {
        message(loss > 0
          ? 'Playable, but the lesson move is stronger. Try again.'
          : 'Playable. Try to find the move this lesson teaches.', 'wrong');
      }

      controls(view);
    } catch {
      // Keep the generic explanation when Stockfish is unavailable.
    } finally {
      clearTimeout(timer);
    }
  }

  function submit(view, input) {
    if (!playable(view)) return;

    const lessonStep = step(view);
    view.feedback?.abort();
    view.reply = null;
    controls(view);

    let move;
    try {
      move = typeof input === 'string' ? sanMove(view.chess, input) : view.chess.move(input);
    } catch {
      move = null;
    }

    if (!move) {
      message('That move is not legal here. Try again.', 'wrong');
      return;
    }

    if (move.san === lessonStep.move || (lessonStep.alternatives || []).includes(move.san)) {
      advance(view, move, lessonStep, 'correct');
      opponent(view);
      return;
    }

    view.chess.undo();
    board.draw(view.chess, view.entry.section.color);
    view.misses++;
    mark(view, false, true);

    const reason = Object.hasOwn(lessonStep.wrong || {}, move.san)
      ? lessonStep.wrong[move.san]
      : '';

    message(reason || 'Not the move from this lesson. Try again.', 'wrong');
    get('hint').hidden = view.misses < 2 || !lessonStep.hint;
    get('hint').textContent = lessonStep.hint ? `Hint · ${lessonStep.hint}` : '';
    get('san').value = '';
    controls(view);

    if (!reason) feedback(view, move, lessonStep.move);
  }

  get('lesson-san').addEventListener('submit', event => {
    event.preventDefault();
    submit(state, get('san').value.trim());
  });

  get('practice').addEventListener('change', event => open(state.entry, event.target.checked));
  get('retry').addEventListener('click', () => open(state.entry, state.practice));

  get('next').addEventListener('click', () => {
    const view = state;
    const next = step(view);
    if (!next || view.practice || view.locked) return;

    advance(view, view.chess.move(next.move, { strict: true }), next, 'info');
    if (!step(view)) finish(view);
    else controls(view);
  });

  get('previous').addEventListener('click', () => {
    const view = state;
    if (view.practice || !view.index || view.locked) return;

    view.chess.undo();
    view.index--;
    board.draw(view.chess, view.entry.section.color);
    board.showArrow(null);

    if (view.index) {
      const previous = view.chess.history({ verbose: true }).at(-1);
      explain(previous, view.entry.section.line[view.index - 1], 'info');
    } else {
      message('Select Next to see the first move.');
    }

    controls(view);
  });

  get('solution').addEventListener('click', async () => {
    const view = state;
    if (!playable(view)) return;
    view.feedback?.abort();
    view.locked = true;

    while (step(view)) {
      const next = step(view);
      advance(view, view.chess.move(next.move, { strict: true }), next, 'info');
      controls(view);
      await delay(550, view.controller.signal);
      if (!current(view)) return;
    }

    finish(view);
  });

  get('reply').addEventListener('click', () => {
    const view = state;
    if (!view.reply) return;

    view.preview = !view.preview;
    board.draw(view.preview ? new Chess(view.reply.fen) : view.chess, view.entry.section.color);
    board.showArrow(view.preview ? view.reply.arrow : null);
    controls(view);
  });

  get('next-section').addEventListener('click', () => {
    if (state.entry.section.type === 'text') mark(state, true);
    const next = sections[sections.indexOf(state.entry) + 1];
    if (next) open(next);
  });

  async function loadLibrary() {
    const status = get('catalog-status');
    const errors = [];

    try {
      const catalog = await json('./lesson-catalog.json');
      if (!Array.isArray(catalog?.files)) throw new Error('The catalog needs a files array.');

      for (const path of new Set(catalog.files)) {
        if (typeof path !== 'string' || !validPath.test(path)) {
          errors.push(`Invalid lesson path: ${String(path)}`);
          continue;
        }

        try {
          const data = await json(path);
          const lessons = Array.isArray(data) ? data : Array.isArray(data?.lessons) ? data.lessons : [data];

          for (const [lessonIndex, lesson] of lessons.entries()) {
            if (!Array.isArray(lesson?.sections) || !lesson.sections.length) {
              errors.push(`${path}: lesson ${lessonIndex + 1} needs a sections array.`);
              continue;
            }

            const title = normalizeText(lesson.title, `Lesson ${lessonIndex + 1}`);
            const group = document.createElement('li');
            const heading = document.createElement('strong');
            const list = document.createElement('ul');
            heading.textContent = title;
            group.append(heading, list);
            get('library').append(group);

            for (const [index, raw] of lesson.sections.entries()) {
              const key = `lesson:${await hash(JSON.stringify([title, index, raw]))}`;
              const progress = await read(key) || { completed: false, wrong: 0 };
              const name = normalizeText(raw?.title, `Section ${index + 1}`);
              const entry = { title, name, key, progress };
              const item = document.createElement('li');
              const button = document.createElement('button');
              button.type = 'button';
              entry.button = button;

              try {
                entry.section = validate(raw);
                button.textContent = `${name}${progress.completed ? ' ✓' : ''}`;
              } catch (error) {
                entry.section = { text: normalizeText(raw?.text) };
                entry.error = error.message;
                button.textContent = `${name} · ${entry.error}`;
                button.classList.add('error');
              }

              button.addEventListener('click', () => open(entry));
              item.append(button);
              list.append(item);
              sections.push(entry);
            }
          }
        } catch (error) {
          errors.push(error.message);
        }
      }

      status.hidden = sections.length > 0 && !errors.length;
      status.style.whiteSpace = 'pre-line';
      status.textContent = errors.length
        ? errors.join('\n')
        : sections.length ? '' : 'No lessons yet. Add JSON files to lessons/ and list them in lesson-catalog.json.';
    } catch (error) {
      status.textContent = `Could not load the lesson catalog. ${error.message}`;
    }
  }

  loadLibrary();
}