declare module '*gomoku/static/board.mjs' {
  export const columns: string;
  export const boardInset: number;
  export const boardStep: number;
}

declare module '*gomoku/static/replay.mjs' {
  export function replayPosition(record: {
    initial_moves: import('./protocol').Point[];
    moves: import('./protocol').Move[];
    result: import('./protocol').Result | null;
  }, step: number): {
    board: import('./protocol').Grid;
    moveNumbers: number[][];
    lastMove: import('./protocol').Move | null;
    result: import('./protocol').Result | null;
  };
}
