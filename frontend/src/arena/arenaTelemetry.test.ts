import { expect, it } from 'vitest';
import { decisionTelemetry } from './arenaTelemetry';
import { renderPosition } from './playback';
import type { Move } from './protocol';

const moves: Move[] = [
  { x: 7, y: 7, color: 1 },
  { x: 7, y: 6, color: 2, telemetry: { simulations: 0 } },
  { x: 6, y: 6, color: 1, telemetry: { depth: 5 } },
];

it('reads each side from the same cursor and excludes opening and future decisions', () => {
  const position = renderPosition({ game_id: '1', black_id: '2', white_id: '3',
    initial_moves: [{ x: 8, y: 8 }, { x: 8, y: 9 }], moves, result: null }, 2);
  expect(position.decisions).toEqual(moves.slice(0, 2));
  expect(decisionTelemetry(position.decisions[0]).depth).toBeUndefined();
  expect(decisionTelemetry(position.decisions[1]).simulations).toBe(0);
});

it('keeps unrecorded charts empty and uses the archived Greedy score and tactical markers', () => {
  expect(decisionTelemetry().branches).toEqual([]);
  const summary = decisionTelemetry({
    ...moves[0], telemetry: { analysis: { greedy: [[6, 7, 10, 20], [8, 8, 12, -1], [-1, 1, 2, 3]] } },
  });
  expect(summary.greedy).toEqual([
    { point: 'G8', score: 50, attack: 10, defense: 20, label: undefined },
    { point: 'I9', score: 12, attack: 12, defense: -1, label: '成五' },
  ]);
});

it('keeps actual MCTS visits and Alpha-Beta cutoffs without filling missing data', () => {
  const summary = decisionTelemetry({ ...moves[0], telemetry: { nodes: 112, analysis: {
    mcts: [[7, 7, 19], [7, 8, 0], [9, 9, '16']],
    cutoffs: 4, cuts: [[0, 0, 1, 1, 20, 14, 2]], pv: [[7, 7], [7, 8]],
  } } });
  expect(summary.branches).toEqual([{ point: 'H8', visits: 19, reward: undefined }]);
  expect(summary.cuts).toEqual(['A1 → B2']);
  expect(summary.principal).toEqual(['H8', 'H9']);
  expect(summary.cutoffs).toBe(4);
  expect(summary.simulations).toBeUndefined();
});
