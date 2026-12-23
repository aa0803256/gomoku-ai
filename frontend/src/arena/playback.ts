import { columns } from '../../../gomoku/static/board.mjs';
import { replayPosition } from '../../../gomoku/static/replay.mjs';
import type { GameRecord, LiveGame, Move, Point, Result } from './protocol';

export type Entry = {
  game_id: string;
  black_id: string;
  white_id: string;
  initial_moves: Point[];
  moves: Move[];
  result: Result | null;
};

export type Cursor = { gameId: string; step: number };
export type Ledger = { games: ReadonlyMap<string, Entry>; order: string[] };
export const newLedger = (): Ledger => ({ games: new Map(), order: [] });
export const coordinate = ({ x, y }: Point) => `${columns[x]}${y + 1}`;

export function fromRecord(record: GameRecord): Entry {
  return { ...record, black_id: record.black.player_id, white_id: record.white.player_id };
}

export type View = ReturnType<typeof renderPosition>;
export function renderPosition(game: Entry, step: number) {
  const decisions: [Move | undefined, Move | undefined] = [undefined, undefined];
  for (let i = step - 1; i >= 0 && (!decisions[0] || !decisions[1]); i--) {
    const move = game.moves[i];
    decisions[move.color - 1] ??= move;
  }
  return {
    ...replayPosition(game, step),
    gameId: game.game_id,
    blackId: game.black_id,
    whiteId: game.white_id,
    step,
    totalPlaced: game.initial_moves.length + step,
    decisions,
  };
}

export function sameBoard(a: number[][], b: number[][]) {
  return a.every((row, y) => row.every((cell, x) => cell === b[y]?.[x]));
}

export function putRecord(ledger: Ledger, entry: Entry): Ledger {
  const games = new Map(ledger.games).set(entry.game_id, entry);
  const order = ledger.games.has(entry.game_id) ? ledger.order : [...ledger.order, entry.game_id];
  return { games, order };
}

const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
const sameMove = (a: Move, b: Move) => samePoint(a, b) && a.color === b.color && a.turn === b.turn;

export function receiveGame(ledger: Ledger, game: LiveGame, full: boolean) {
  const previous = ledger.games.get(game.game_id);
  const known = previous?.moves ?? [];
  const end = game.offset + game.moves.length;
  if ((full && game.offset !== 0) || game.offset > known.length) throw new Error('缺少棋步，正在重新同步');

  if (!full && previous) {
    const overlap = Math.min(game.moves.length, known.length - game.offset);
    for (let i = 0; i < overlap; i++) {
      if (!sameMove(game.moves[i], known[game.offset + i])) throw new Error('棋步冲突，正在重新同步');
    }
    if (end < known.length) return ledger;
  }

  const sameOpening = previous?.initial_moves.length === game.initial_moves.length
    && previous.initial_moves.every((point, i) => samePoint(point, game.initial_moves[i]));
  const result = previous?.result && game.result?.reason === previous.result.reason
    && game.result.outcome === previous.result.outcome ? previous.result : game.result;
  const moves = full ? game.moves : end === known.length && previous ? known
    : known.concat(game.moves.slice(known.length - game.offset));
  if (!full && sameOpening && previous?.moves === moves && previous.result === result) return ledger;
  const entry: Entry = {
    game_id: game.game_id, black_id: game.black_id, white_id: game.white_id, result,
    initial_moves: sameOpening ? previous!.initial_moves : game.initial_moves, moves,
  };
  if (!sameBoard(renderPosition(entry, moves.length).board, game.board_state)) {
    throw new Error('棋盘快照与棋步不一致，正在重新同步');
  }
  return putRecord(ledger, entry);
}

export function backlog(ledger: Ledger, cursor: Cursor | null) {
  const index = cursor ? ledger.order.indexOf(cursor.gameId) : -1;
  return ledger.order.slice(Math.max(0, index)).reduce((n, id) => (
    n + ledger.games.get(id)!.moves.length - (id === cursor?.gameId ? cursor.step : 0)
  ), 0);
}

// A fixture keeps its own cursor and can only hand off after its local terminal frame.
export function advance(ledger: Ledger, visible: View | null): Cursor | null {
  const index = visible ? ledger.order.indexOf(visible.gameId) : -1;
  const current = visible && ledger.games.get(visible.gameId);
  if (current && visible.step < current.moves.length) return { gameId: current.game_id, step: visible.step + 1 };
  if (current?.result && !visible?.result) return { gameId: current.game_id, step: current.moves.length };
  const next = ledger.order[index + 1];
  return next && (!current || visible?.result) ? { gameId: next, step: 0 } : null;
}

export const speeds = [.5, 1, 2, 4] as const;
export type Speed = (typeof speeds)[number];
export const playbackDelay = (speed: Speed) => 750 / speed;
