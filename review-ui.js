import { winPercent } from './classify.js';

export function renderAccuracy(moves, scores) {
  const totals = { w: 0, b: 0 };
  const counts = { w: 0, b: 0 };

  for (const [index, move] of moves.entries()) {
    const before = scores[index];
    const after = scores[index + 1];
    if (!before || !after) break;

    const color = move.color;
    const loss = Math.max(0, winPercent(before, color) - winPercent(after, color));
    totals[color] += 100 * Math.exp(-loss / 30);
    counts[color]++;
  }

  for (const [color, label] of [['w', 'white'], ['b', 'black']]) {
    const output = document.getElementById(`${label}-accuracy`);
    if (!output) continue;
    output.textContent = counts[color]
      ? `${(totals[color] / counts[color]).toFixed(1)}%`
      : '—';
  }
}

function center(square) {
  return [square.charCodeAt(0) - 97 + .5, 8.5 - Number(square[1])];
}

export function paintBestArrow(move) {
  const overlay = document.getElementById('best-arrow');
  overlay.toggleAttribute('hidden', !move);
  if (!move) return;

  const [fromX, fromY] = center(move.from);
  const [toX, toY] = center(move.to);
  const dx = toX - fromX;
  const dy = toY - fromY;
  const length = Math.hypot(dx, dy);

  if (!length) {
    overlay.hidden = true;
    return;
  }

  const ux = dx / length;
  const uy = dy / length;
  const point = (distance, offset) =>
    `${fromX + ux * distance - uy * offset} ${fromY + uy * distance + ux * offset}`;

  const start = .24;
  const tip = length - .08;
  const neck = tip - .36;

  document.getElementById('best-arrow-path').setAttribute('d',
    `M ${point(start, .095)} L ${point(neck, .095)} ` +
    `L ${point(neck, .23)} L ${point(tip, 0)} L ${point(neck, -.23)} ` +
    `L ${point(neck, -.095)} L ${point(start, -.095)} Z`);
}