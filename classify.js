const pieceValue = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

const icons = {
  Brilliant: '!!',
  Great: '!',
  Best: '★',
  Good: '✓',
  Inaccuracy: '?!',
  Mistake: '?',
  Blunder: '??',
};

export function toUci(move) {
  return move.from + move.to + (move.promotion || '');
}

export function parseUci(uci) {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci || '')) return null;

  const move = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
  if (uci.length === 5) move.promotion = uci[4];
  return move;
}

export function winPercent(score, color) {
  const value = score.value * (color === 'w' ? 1 : -1);
  if (score.kind === 'mate') return value > 0 ? 100 : 0;
  return 100 / (1 + Math.exp(-0.00368 * value));
}

function materialBalance(chess, color) {
  let balance = 0;

  for (const rank of chess.board()) {
    for (const piece of rank) {
      if (piece) balance += pieceValue[piece.type] * (piece.color === color ? 1 : -1);
    }
  }

  return balance;
}

function offersMaterial(Chess, move, replyUci) {
  const reply = parseUci(replyUci);
  if (!reply) return false;

  try {
    const before = new Chess(move.before);
    const after = new Chess(move.after);
    const capture = after.move(reply);
    if (!capture.captured || pieceValue[capture.captured] < 3) return false;

    const original = materialBalance(before, move.color);
    if (original - materialBalance(after, move.color) < 2) return false;

    const recaptures = after.moves({ verbose: true }).filter(
      candidate => candidate.to === capture.to && candidate.captured,
    );

    return recaptures.every(candidate =>
      original - materialBalance(new Chess(candidate.after), move.color) >= 2,
    );
  } catch {
    return false;
  }
}

export function classifyMove(Chess, move, before, after) {
  const beforeChance = winPercent(before, move.color);
  const afterChance = winPercent(after, move.color);
  const loss = Math.max(0, beforeChance - afterChance);
  const engineBest = before.bestMove === toUci(move);
  let label;

  if (engineBest && loss <= 2 && afterChance >= 48 &&
      offersMaterial(Chess, move, after.bestMove)) {
    label = 'Brilliant';
  } else if (engineBest && loss <= 2 && beforeChance >= 15 && beforeChance <= 40) {
    label = 'Great';
  } else if ((engineBest && loss <= 4) || loss < 1) {
    label = 'Best';
  } else if (loss < 5) {
    label = 'Good';
  } else if (loss < 10) {
    label = 'Inaccuracy';
  } else if (loss < 20) {
    label = 'Mistake';
  } else {
    label = 'Blunder';
  }

  const showArrow = (label === 'Mistake' || label === 'Blunder') && !engineBest;

  return {
    label,
    icon: icons[label],
    loss,
    alternative: showArrow && parseUci(before.bestMove) ? before.bestMove : null,
  };
}