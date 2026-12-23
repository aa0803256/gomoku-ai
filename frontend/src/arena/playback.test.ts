import { afterEach, describe, expect, it, vi } from 'vitest';
import { createArenaStore, startArena } from './arenaStore';
import { advance, backlog, coordinate, newLedger, playbackDelay, receiveGame, renderPosition } from './playback';
import { snapshotSchema } from './protocol';
import type { LiveGame, Move } from './protocol';

const opening = [{ x: 7, y: 7 }, { x: 8, y: 7 }];
const moves: Move[] = [{ x: 6, y: 7, color: 1, turn: 3 }, { x: 6, y: 8, color: 2, turn: 4 }];
const outcome = { outcome: 'DRAW', reason: 'BOARD_FULL', winning_line: [] } as const;

function wire(game_id: string, count: number, offset = 0, finished = false): LiveGame {
  const entry: LiveGame = {
    game_id, black_id: 'b'.repeat(32), white_id: 'c'.repeat(32),
    moves: moves.slice(0, count), initial_moves: opening,
    result: finished ? { ...outcome, winning_line: [] } : null, offset,
    phase: finished ? 'FINISHED' : 'WAIT_MOVE', turn: finished ? null : count + 3,
    current_player_id: finished ? null : 'b'.repeat(32), remaining_ms: finished ? null : 1000,
    board_state: [],
  };
  entry.board_state = renderPosition(entry, count).board;
  entry.moves = entry.moves.slice(offset);
  return entry;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('arena position and spectator queue', () => {
  it('maps A–O and 1–15 with x as column, y as row and opening moves first', () => {
    expect(coordinate({ x: 0, y: 0 })).toBe('A1');
    expect(coordinate({ x: 14, y: 14 })).toBe('O15');
    const frame = renderPosition(wire('a', 2), 2);
    expect(frame.board[7][6]).toBe(1);
    expect(frame.board[8][6]).toBe(2);
    expect(frame.board[6][8]).toBe(0);
    expect(frame.moveNumbers[7][7]).toBe(1);
    expect(frame.moveNumbers[8][6]).toBe(4);
  });

  it('restores a full snapshot and merges overlapping, duplicate and authoritative reconnect frames', () => {
    let ledger = receiveGame(newLedger(), wire('a', 1), true);
    ledger = receiveGame(ledger, wire('a', 2, 1), false);
    expect(ledger.games.get('a')?.moves).toEqual(moves);
    expect(receiveGame(ledger, wire('a', 2, 1), false)).toBe(ledger);
    const recovered = receiveGame(ledger, wire('a', 2, 0, true), true);
    expect(recovered.games.get('a')?.moves).toHaveLength(2);
    expect(recovered.games.get('a')?.result?.outcome).toBe('DRAW');
  });

  it('rejects gaps and incomplete reconnect snapshots', () => {
    expect(() => receiveGame(newLedger(), wire('a', 2, 1), false)).toThrow(/缺少棋步/);
    expect(() => receiveGame(newLedger(), wire('a', 2, 1), true)).toThrow(/缺少棋步/);
    const frame = wire('a', 2);
    frame.board_state[7][6] = 2;
    expect(() => receiveGame(newLedger(), frame, true)).toThrow(/棋盘快照与棋步不一致/);
  });

  it('consumes an entire terminal fixture before showing a fresh opening for the next game', () => {
    const finished = receiveGame(newLedger(), wire('a', 2, 0, true), true);
    const ledger = receiveGame(finished, wire('b', 1), false);
    const first = ledger.games.get('a')!;
    expect(backlog(ledger, { gameId: 'a', step: 1 })).toBe(2);
    const one = renderPosition(first, 1);
    expect(one.result).toBeNull();
    expect(advance(ledger, one)).toEqual({ gameId: 'a', step: 2 });
    const end = renderPosition(first, 2);
    expect(advance(ledger, end)).toEqual({ gameId: 'b', step: 0 });
    const next = renderPosition(ledger.games.get('b')!, 0);
    expect(next.board[8][6]).toBe(0);
    expect(next.totalPlaced).toBe(2);
  });

  it('keeps optional, malformed telemetry absent and validates the actual snapshot envelope', () => {
    const game = wire('1'.repeat(32), 1);
    const frame = { type: 'SNAPSHOT', revision: 1, players: [], tournament: null, save_error: null, game };
    const parsed = snapshotSchema.parse(frame);
    expect(parsed.game?.moves[0].telemetry).toBeUndefined();
    expect(parsed.game?.moves[0].elapsed_ms).toBeUndefined();
    expect(snapshotSchema.safeParse({ ...frame, game: { ...game, board_state: [[0]] } }).success).toBe(false);
    expect(playbackDelay(.5)).toBe(1500);
    expect(playbackDelay(4)).toBe(187.5);
  });
});

it('controls a local timer without changing received moves while paused', async () => {
  vi.useFakeTimers();
  class Socket extends EventTarget {
    static sockets: Socket[] = [];
    constructor() { super(); Socket.sockets.push(this); }
    close() { this.dispatchEvent(new Event('close')); }
    feed(game: LiveGame, revision: number) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
        game, revision, type: 'SNAPSHOT', players: [], tournament: null, save_error: null,
      }) }));
    }
  }
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('location', { href: 'http://127.0.0.1:5173/arena' });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]')));
  const store = createArenaStore();
  const controls = startArena(store);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const socket = Socket.sockets[0];
    const a = 'a'.repeat(32);
    const b = 'b'.repeat(32);
    socket.feed(wire(a, 1), 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().visible?.step).toBe(1);
    controls.togglePause();
    socket.feed(wire(a, 2, 1, true), 2);
    socket.feed(wire(b, 2, 0, true), 3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getState().visible?.step).toBe(1);
    expect(store.getState().waiting).toBe(3);
    expect(store.getState().snapshot?.game?.game_id).toBe(b);
    controls.step();
    expect(store.getState().visible?.result?.outcome).toBe('DRAW');
    expect(store.getState().paused).toBe(true);
    controls.setSpeed(4);
    controls.togglePause();
    await vi.advanceTimersByTimeAsync(186);
    expect(store.getState().visible?.gameId).toBe(a);
    await vi.advanceTimersByTimeAsync(2);
    expect(store.getState().visible?.gameId).toBe(b);
    expect(store.getState().visible?.step).toBe(0);
    controls.chase();
    expect(store.getState().waiting).toBe(0);
    expect(store.getState().visible?.step).toBe(2);
    expect(store.getState().paused).toBe(false);
  } finally {
    controls.dispose();
  }
});
