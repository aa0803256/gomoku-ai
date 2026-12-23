import { describe, expect, it } from 'vitest';
import { cleanPairs, pairs, percent, quantile, standings } from './model';
import type { Game } from './model';

const game = (pair: string, outcome: Game['outcome'], reverse = false, reason = 'FIVE'): Game => ({
  id: pair + String(reverse),
  tournament: 'test',
  pair,
  outcome,
  reason,
  seq: reverse ? 2 : 1,
  black: reverse ? 'E' : 'M8',
  white: reverse ? 'M8' : 'E',
  blackId: '1',
  whiteId: '2',
  opening: 'empty',
  limit: 2000,
  initial: 0,
  moves: 10,
  seeds: null,
});

describe('research statistics', () => {
  it('credits white correctly and counts a draw as half a point', () => {
    const rows = standings([
      game('1', 'BLACK_WIN'),
      game('1', 'DRAW', true, 'BOARD_FULL'),
      game('2', 'WHITE_WIN', true),
    ]);
    expect(rows[0]).toMatchObject({ name: 'M8', wins: 2, draws: 1, losses: 0, total: 3, points: 2.5 });
    expect(percent(rows[0].wins, 3)).toBe('66.67%');
    expect(percent(rows[0].points, 3)).toBe('83.33%');
    expect(percent(0, 0)).toBe('—');
  });
  it('removes both colors of a timeout pair without changing the source', () => {
    const games = [
      game('1', 'BLACK_WIN'),
      game('1', 'WHITE_WIN', true, 'MOVE_TIMEOUT'),
      game('2', 'WHITE_WIN'),
      game('2', 'BLACK_WIN', true),
    ];
    expect(cleanPairs(games)).toEqual(games.slice(2));
    expect(pairs(games)).toBe(2);
  });
  it('uses nearest rank and preserves measured zero and missing values', () => {
    expect(quantile([5, 0, 0, 21], 0.5)).toBe(0);
    expect(quantile([5, 0, 0, 21], 0.99)).toBe(21);
    expect(quantile([], 0.95)).toBeUndefined();
  });
});
