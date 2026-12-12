export const BOARD_SIZE = 15;

export function emptyBoard() {
  return Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(0));
}

export function replayPosition(record, step) {
  const opening = record.initial_moves.map((move, index) => ({
    ...move,
    color: (index % 2) + 1,
  }));
  const moves = opening.concat(record.moves.slice(0, step));
  const board = emptyBoard();
  for (const { x, y, color } of moves) {
    board[y][x] = color;
  }
  return {
    board,
    lastMove: moves.at(-1) ?? null,
    result: step === record.moves.length ? record.result : null,
  };
}
