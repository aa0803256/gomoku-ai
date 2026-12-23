import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fromRecord, renderPosition } from '../arena/playback';
import { recordSchema } from '../arena/protocol';
import { analyzeTurn, keySteps, legalPath } from './analysisModel';
import { caseStudy } from './caseStudy';
import { parseImported } from './replayImport';
import { replaySession } from './replaySession';
import { solve, tactics } from './teaching';

const make = (moves: unknown[], initial_moves: unknown[] = []) => ({ black: '黑棋', white: '白棋', initial_moves, moves });
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

describe('Replay archive validation', () => {
  it('accepts compatibility coordinates and counts opening stones separately', async () => {
    const { record } = await parseImported(make(['I9', { x: 8, y: 7, color: 'white' }], ['H8', [6, 7]]));
    expect(renderPosition(fromRecord(record), 0).board.flat().filter(Boolean)).toEqual([2, 1]);
    expect(renderPosition(fromRecord(record), 1).board[8][8]).toBe(1);
    expect(record.moves[1].color).toBe(2);
  });

  it('rejects illegal moves, wrong result and malformed positions independently', async () => {
    await expect(parseImported(make(['H8', 'H8']))).rejects.toThrow(/占位/);
    await expect(parseImported(make(['P8']))).rejects.toThrow(/格式/);
    await expect(parseImported(make([{ x: 7, y: 7, color: 2 }]))).rejects.toThrow(/颜色/);
    await expect(parseImported({ ...make(['H8']), result: { outcome: 'BLACK_WIN', reason: 'FIVE' } })).rejects.toThrow(/结果/);
    await expect(parseImported(make([], [{ x: 7, y: 7, color: 2 }]))).rejects.toThrow(/预置/);
  });

  it('preserves missing metrics and exact recorded zero', async () => {
    const { record } = await parseImported({ ...make(['H8']), black: { name: 'MCTS', algo_tag: 'mcts' } });
    expect(analyzeTurn(record.moves[0], record, 1).data.simulations).toBeUndefined();
    expect(analyzeTurn(record.moves[0], record, 1).frames).toHaveLength(1);
    const zero = { ...record.moves[0], telemetry: { simulations: 0 } };
    expect(analyzeTurn(zero, record, 1).data.simulations).toBe(0);
  });
});

describe('Replay analysis isolation', () => {
  it('compares the same minimax tree across both orderings and leaves the board intact', async () => {
    const { record } = await parseImported(make(['H8', 'G7', 'I9', 'F6']));
    const board = renderPosition(fromRecord(record), 4).board.flat();
    const before = board.slice();
    const plain = solve(board, 1, false), normal = solve(board, 1), reverse = solve(board, 1, true, true);
    expect(normal.value).toBe(plain.value);
    expect(reverse.value).toBe(plain.value);
    expect(normal.visits).toBeLessThanOrEqual(plain.visits);
    expect(reverse.visits).toBeLessThanOrEqual(plain.visits);
    expect(board).toEqual(before);
    expect(legalPath(board, [112, 7], 1)).toEqual([]);
    expect(tactics(board, 1).answers.every(p => board[p] === 0)).toBe(true);
  });

  it('starts a different replay session without stale playback or overlays', () => {
    const first = replaySession();
    first.setState({ mode: 'tactics', preview: [113], player: 'analysis', frames: { active: 9 } });
    expect(replaySession().getState()).toMatchObject({ mode: 'record', player: null, preview: undefined, frames: {} });
  });
});

it('keeps partial telemetry, validates win ratios, and does not copy final totals into earlier snapshots', () => {
  const record = recordSchema.parse({
    game_id: '1'.repeat(32), tournament_id: '2'.repeat(32), initial_moves: [],
    black: { player_id: '3'.repeat(32), name: 'M8', algo_tag: 'mcts', version: '1.2', config: { profile: 'correctness' } },
    white: { player_id: '4'.repeat(32), name: '本地玩家', algo_tag: 'human' }, result: null,
    moves: [{ x: 0, y: 0, color: 1, turn: 1, elapsed_ms: 600,
      snapshots: [{ turn: 1, elapsed_ms: 200, analysis: { simulations: 0 } }],
      telemetry: { depth: 3, simulations: 9, analysis: { mcts: [[0, 0, 4, -10000], [1, 0, 0, 0], [2, 0, 5, 2000]], wins: [[0, 0, 0], [1, 0, 0], [2, 0, 6]] } } }],
  });
  const { data, frames } = analyzeTurn(record.moves[0], record, 1);
  expect(data).toMatchObject({ version: '1.2', profile: 'correctness', depth: 3 });
  expect(data.mcts.map(row => row.winRate)).toEqual([0, undefined, undefined]);
  expect(data.mcts[0].reward).toBe(-1);
  expect(frames[0]).toMatchObject({ kind: 'sample', visits: 0, depth: undefined });
  expect(analyzeTurn({ x: 1, y: 0, color: 2 }, record, 2).algorithm).toBeUndefined();
});

const sampleDir = process.env.GOMOKU_P4_SAMPLES;
const localDir = process.env.GOMOKU_P4_ARCHIVES;
const casePath = process.env.GOMOKU_P4_CASE;

async function audit(path: string) {
  let count = 0, games = 0;
  for (const file of readdirSync(path).filter(name => name.endsWith('.json'))) {
    const source = read(resolve(path, file));
    const { record } = await parseImported(source);
    const entry = fromRecord(record);
    const board = Array.from({ length: 15 }, () => Array<number>(15).fill(0));
    for (const [{ x, y }, i] of record.initial_moves.map((point, i) => [point, i] as const)) board[y][x] = 1 + i % 2;
    expect(renderPosition(entry, 0).board).toEqual(board);
    for (const [i, move] of record.moves.entries()) {
      expect(board[move.y][move.x]).toBe(0);
      expect(move.color).toBe(1 + (i + record.initial_moves.length) % 2);
      board[move.y][move.x] = move.color;
      const restored = renderPosition(entry, i + 1);
      expect(restored.board).toEqual(board);
      expect(restored.lastMove).toMatchObject({ x: move.x, y: move.y, color: move.color });
      expect(restored.result).toEqual(i === record.moves.length - 1 ? record.result : null);
      expect(analyzeTurn(move, record, i + 1).frames.at(-1)?.kind).toBe('final');
      count++;
    }
    if (source.final_board) expect(board).toEqual(source.final_board);
    if (record.result?.reason === 'FIVE') expect(keySteps(record).has(record.moves.length)).toBe(true);
    games++;
  }
  return { games, count };
}

it.skipIf(!sampleDir)('checks every position and final result in the 13 reference games', async () => {
  const result = await audit(sampleDir!);
  expect(result).toEqual({ games: 13, count: 423 });
  const { record } = await parseImported(read(resolve(sampleDir!, '2d3a630a1d2147d3b249c2a3da1e3798.json')));
  const alpha = analyzeTurn(record.moves[4], record, 5), mcts = analyzeTurn(record.moves[5], record, 6);
  expect(alpha.data.nodes).toBe(191);
  expect(alpha.data.cuts).toHaveLength(8);
  expect(mcts.frames.filter(frame => frame.kind === 'sample')).toHaveLength(7);
  expect(mcts.data.simulations).toBe(334);
  const board = renderPosition(fromRecord(record), 19).board.flat();
  expect(tactics(board, 2).proof?.moves).toEqual([78, 77, 126]);
  const greedy = await parseImported(read(resolve(sampleDir!, '109de1e3b01c4079aea7f5bf5a31da80.json')));
  expect(analyzeTurn(greedy.record.moves[2], greedy.record, 3).data.greedy[0]).toMatchObject({ p: 111, rank: 1 });
});

it.skipIf(!localDir)('checks every position in the current local archives', async () => {
  const result = await audit(localDir!);
  expect(result.games).toBeGreaterThan(0);
  console.info('Local archives:', result);
});

it.skipIf(!casePath)('verifies both case 23 positions without guessing a fixture ID', async () => {
  const { record } = await parseImported(read(casePath!));
  for (const step of [24, 32]) {
    const board = renderPosition(fromRecord(record), step - 1).board.flat();
    await expect(caseStudy(record, board, step, 2)).resolves.toMatchObject({ moves: [94, 95, 110, 142, 82] });
    await expect(caseStudy({ ...record, game_id: '0'.repeat(32) }, board, step, 2)).resolves.toBeUndefined();
  }
});
