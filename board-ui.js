import { Chessboard, BORDER_TYPE } from './vendor/cm-chessboard/src/Chessboard.js';

const spriteRoot = new URL('./vendor/cm-chessboard/assets/', import.meta.url).href;

export function createBoard(frame, { onMove, onSwipe, canPlay } = {}) {
  const element = document.createElement('div');
  element.className = onSwipe ? 'board review-board' : 'board';
  element.setAttribute('aria-label', 'Chessboard');

  const ns = 'http://www.w3.org/2000/svg';
  const overlay = document.createElementNS(ns, 'svg');
  const arrow = document.createElementNS(ns, 'path');
  overlay.setAttribute('viewBox', '0 0 8 8');
  overlay.setAttribute('class', 'board-overlay');
  overlay.setAttribute('aria-hidden', 'true');
  arrow.setAttribute('fill', '#55e4ae');
  arrow.setAttribute('stroke', '#12291f');
  arrow.setAttribute('stroke-width', '.045');
  arrow.setAttribute('stroke-linejoin', 'round');
  overlay.append(arrow);
  frame.replaceChildren(element, overlay);

  let view;
  let chess;
  let paintedFen;
  let color = 'w';
  let selected;
  let gesture;

  function draw(position, orientation = color) {
    chess = position;
    const fen = position.fen();

    if (!view || orientation !== color) {
      view?.destroy();
      color = orientation;
      view = new Chessboard(element, {
        position: fen,
        orientation: color,
        assetsUrl: spriteRoot,
        style: {
          borderType: BORDER_TYPE.none,
          pieces: { file: 'pieces/staunty.svg', tileSize: 40 },
        },
      });
    } else if (fen !== paintedFen) {
      view.setPosition(fen, false);
    }

    paintedFen = fen;
    select(null);
  }

  function select(square) {
    selected = square;

    for (const node of element.querySelectorAll('.square.selected, .square.legal')) {
      node.classList.remove('selected', 'legal');
    }

    if (!square) return;

    element.querySelector(`.square[data-square="${square}"]`)?.classList.add('selected');

    for (const move of chess.moves({ square, verbose: true })) {
      element.querySelector(`.square[data-square="${move.to}"]`)?.classList.add('legal');
    }
  }

  function coords(square) {
    const file = square.charCodeAt(0) - 97;
    const rank = Number(square[1]) - 1;
    return color === 'w' ? [file + .5, 7.5 - rank] : [7.5 - file, rank + .5];
  }

  function showArrow(move) {
    arrow.removeAttribute('d');
    if (!move || move.from === move.to) return;

    const [x, y] = coords(move.from);
    const [tx, ty] = coords(move.to);
    const length = Math.hypot(tx - x, ty - y);
    const ux = (tx - x) / length;
    const uy = (ty - y) / length;
    const point = (distance, offset) =>
      `${x + ux * distance - uy * offset} ${y + uy * distance + ux * offset}`;
    const tip = length - .08;
    const neck = tip - .36;

    arrow.setAttribute('d', [
      `M ${point(.23, .095)}`, `L ${point(neck, .095)}`,
      `L ${point(neck, .23)}`, `L ${point(tip, 0)}`,
      `L ${point(neck, -.23)}`, `L ${point(neck, -.095)}`,
      `L ${point(.23, -.095)}`, 'Z',
    ].join(' '));
  }

  function squareAt(event) {
    const box = element.getBoundingClientRect();
    const x = Math.floor((event.clientX - box.left) * 8 / box.width);
    const y = Math.floor((event.clientY - box.top) * 8 / box.height);
    if (x < 0 || x > 7 || y < 0 || y > 7) return null;
    return color === 'w' ? `${'abcdefgh'[x]}${8 - y}` : `${'hgfedcba'[x]}${y + 1}`;
  }

  element.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    if (!onSwipe && !canPlay?.()) return;

    gesture = {
      id: event.pointerId,
      square: squareAt(event),
      x: event.clientX,
      y: event.clientY,
    };
    element.setPointerCapture(event.pointerId);
  });

  element.addEventListener('pointerup', event => {
    if (gesture?.id !== event.pointerId) return;
    const start = gesture;
    gesture = undefined;

    if (onSwipe) {
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.3) onSwipe(dx < 0 ? 1 : -1);
      return;
    }

    if (!canPlay?.()) return;
    const to = squareAt(event);
    if (!to) return;

    const own = square => Boolean(square && chess.get(square)?.color === chess.turn());

    if (start.square !== to && own(start.square)) {
      onMove(start.square, to);
    } else if (own(to)) {
      select(selected === to ? null : to);
    } else if (selected) {
      onMove(selected, to);
    }
  });

  for (const event of ['lostpointercapture', 'pointercancel']) {
    element.addEventListener(event, ({ pointerId }) => {
      if (gesture?.id === pointerId) gesture = undefined;
    });
  }

  return { draw, showArrow };
}

export function chooseMove(chess, from, to, dialog, signal) {
  const legal = chess.moves({ square: from, verbose: true }).filter(move => move.to === to);
  if (!legal.length) return Promise.resolve(null);
  if (!legal[0].promotion) return Promise.resolve({ from, to });
  if (signal?.aborted || dialog.open) return Promise.resolve(null);

  return new Promise(resolve => {
    function cancel() {
      dialog.close('');
    }

    dialog.addEventListener('close', () => {
      signal?.removeEventListener('abort', cancel);
      const promotion = dialog.returnValue;
      resolve(!signal?.aborted && ['q', 'r', 'b', 'n'].includes(promotion)
        ? { from, to, promotion }
        : null);
    }, { once: true });

    signal?.addEventListener('abort', cancel, { once: true });
    dialog.returnValue = '';
    dialog.showModal();
  });
}