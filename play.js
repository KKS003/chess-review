import { Chess } from './vendor/chess/chess.js';
import { createBoard, chooseMove } from './board-ui.js';
import { withEngine, fromUci, toUci } from './engine.js';

export function mountPlay(root, promotionDialog) {
  root.innerHTML = `
    <div class="layout">
      <section class="card">
        <div class="controls">
          <div>
            <label for="side">Your side</label>
            <select id="side"><option value="w">White</option><option value="b">Black</option></select>
          </div>
          <div>
            <label for="level">Stockfish level <output id="level-value">5</output> / 20</label>
            <input id="level" type="range" min="0" max="20" value="5">
          </div>
          <button id="restart" type="button" class="primary">New game</button>
        </div>
        <div class="board-frame" id="play-board" style="margin-top:12px"></div>
        <p id="play-status" class="status" role="status"></p>
        <button id="retry-engine" type="button" hidden>Retry engine move</button>
        <form id="play-san" class="controls" hidden>
          <div>
            <label for="san">Or enter SAN</label>
            <input id="san" placeholder="e.g. Nf3" autocomplete="off" required>
          </div>
          <button>Play move</button>
        </form>
      </section>
      <section class="card">
        <h2>Moves</h2>
        <ol id="bot-moves"></ol>
      </section>
    </div>`;

  const get = id => root.querySelector(`#${id}`);
  let game;

  function playable(state) {
    return Boolean(state && state === game && !state.thinking &&
      !state.chess.isGameOver() && state.chess.turn() === state.color);
  }

  const board = createBoard(get('play-board'), {
    canPlay: () => playable(game),
    async onMove(from, to) {
      const state = game;
      const move = await chooseMove(state.chess, from, to, promotionDialog, state.controller.signal);
      if (move) human(state, move);
      else if (state === game && playable(state) && !state.chess.moves({ square: from, verbose: true })
        .some(candidate => candidate.to === to)) {
        get('play-status').textContent = 'That square is not a legal destination.';
      }
    },
  });

  function render(state) {
    board.draw(state.chess, state.color);

    const list = get('bot-moves');
    const moves = state.chess.history();
    list.replaceChildren();

    for (let index = 0; index < moves.length; index += 2) {
      const item = document.createElement('li');
      item.textContent = moves.slice(index, index + 2).join('  ');
      list.append(item);
    }

    get('play-san').hidden = !playable(state);

    let status;
    if (state.chess.isCheckmate()) {
      status = state.chess.turn() === state.color ? 'Stockfish wins by checkmate.' : 'You win by checkmate.';
    } else if (state.chess.isDraw()) {
      status = 'Game drawn.';
    } else if (state.thinking) {
      status = `Stockfish level ${state.level} is thinking…`;
    } else {
      status = playable(state) ? 'Your turn.' : 'Stockfish to move.';
      if (state.chess.isCheck()) status += ' Check.';
    }

    get('play-status').textContent = status;
  }

  async function bot(state) {
    if (state !== game || state.thinking || state.chess.isGameOver() ||
        state.chess.turn() === state.color) return;

    state.thinking = true;
    state.level = Number(get('level').value);
    get('retry-engine').hidden = true;
    render(state);

    try {
      const moves = state.chess.history({ verbose: true }).map(toUci);
      const uci = await withEngine(state.controller.signal, engine => engine.play(moves, state.level));
      if (state !== game) return;
      const move = fromUci(uci);
      if (!move) throw new Error('Stockfish returned no move.');

      state.chess.move(move);
      state.thinking = false;
      render(state);
    } catch (error) {
      if (state !== game) return;
      state.thinking = false;
      render(state);
      get('retry-engine').hidden = false;
      get('play-status').textContent = error.message || 'Stockfish could not move.';
    }
  }

  function human(state, move) {
    if (!playable(state)) return;

    try {
      state.chess.move(move);
    } catch {
      get('play-status').textContent = 'That move is not legal here.';
      return;
    }

    get('san').value = '';
    render(state);
    bot(state);
  }

  function start() {
    game?.controller.abort();
    game = {
      chess: new Chess(),
      color: get('side').value,
      controller: new AbortController(),
      thinking: false,
    };
    get('retry-engine').hidden = true;
    get('san').value = '';
    render(game);
    bot(game);
  }

  get('play-san').addEventListener('submit', event => {
    event.preventDefault();
    human(game, get('san').value.trim());
  });
  get('level').addEventListener('input', event => { get('level-value').value = event.target.value; });
  get('side').addEventListener('change', start);
  get('restart').addEventListener('click', start);
  get('retry-engine').addEventListener('click', () => bot(game));
  start();
}