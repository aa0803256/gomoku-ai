import { replayPosition } from "./replay.mjs";

// Keep one mutable move list per fixture. Network speed never sets the display cursor.
export class Spectator {
  queue = [];
  seen = new Map();
  frame = null;

  push(game) {
    if (!game || game.human_id) return;
    let entry = this.seen.get(game.game_id);
    if (!entry) {
      entry = { game, step: 0, moves: [], initial_moves: game.initial_moves || [] };
      this.seen.set(game.game_id, entry);
      this.queue.push(entry);
    }
    entry.game = game;
    entry.result = game.result;
    const offset = game.offset || 0;
    if (offset > entry.moves.length) throw Error("缺少棋步");
    entry.moves.push(...(game.moves || []).slice(entry.moves.length - offset));
  }

  advance() {
    const item = this.queue[0];
    if (!item) return;
    if (item.step < item.moves.length) item.step++;
    else if (!item.result && this.frame?.game_id === item.game.game_id) return;
    const pos = replayPosition(item, item.step);
    this.frame = { ...item.game, phase: pos.result ? "FINISHED" : "WATCH",
      board_state: pos.board, last_move: pos.lastMove, result: pos.result,
      move_history: item.initial_moves.concat(item.moves.slice(0,item.step)) };
    if (pos.result) this.queue.shift();
    return this.frame;
  }
}
