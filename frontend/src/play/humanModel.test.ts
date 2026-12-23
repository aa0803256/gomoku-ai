import { describe, expect, it } from 'vitest';
import type { LiveGame } from '../arena/protocol';
import { canPlace, humanOptions, intersection, playerResult } from './humanModel';

describe('human match input', () => {
  it('maps corners and center using the real canvas rectangle', () => {
    const rect = { left: 100, top: 60, width: 300, height: 420 };
    expect(intersection(118, 85.2, rect)).toEqual({ x: 0, y: 0 });
    expect(intersection(382, 454.8, rect)).toEqual({ x: 14, y: 14 });
    expect(intersection(250, 270, rect)).toEqual({ x: 7, y: 7 });
    expect(intersection(101, 270, rect)).toBeNull();
    expect(intersection(399, 270, rect)).toBeNull();
    expect(intersection(250, 61, rect)).toBeNull();
    expect(intersection(250, 479, rect)).toBeNull();
    expect(intersection(250 + 264 / 28, 270, rect)).toBeNull();
  });

  it('draws random color once and leaves explicit choices alone', () => {
    let draws = 0;
    const roll = () => (++draws === 1 ? .49 : .50);
    expect(humanOptions({ opponent: 'a', mode: 'black' }, roll).color).toBe('black');
    expect(humanOptions({ opponent: 'a', mode: 'random' }, roll).color).toBe('black');
    expect(humanOptions({ opponent: 'a', mode: 'random' }, roll).color).toBe('white');
    expect(draws).toBe(2);
  });

  it('only permits the referee’s human turn and compares outcomes from the player side', () => {
    const turn = { human_id: 'human', current_player_id: 'human', phase: 'WAIT_MOVE', turn: 1 } as LiveGame;
    expect(canPlace(turn)).toBe(true);
    expect(canPlace({ ...turn, current_player_id: 'bot' })).toBe(false);
    expect(canPlace({ ...turn, phase: 'FINISHED' })).toBe(false);
    expect(playerResult({ outcome: 'WHITE_WIN', reason: 'FIVE', winning_line: [] }, true)).toBe('你赢了');
    expect(playerResult({ outcome: 'BLACK_WIN', reason: 'FIVE', winning_line: [] }, true)).toBe('你输了');
    expect(playerResult({ outcome: 'DRAW', reason: 'BOARD_FULL', winning_line: [] }, false)).toBe('和棋');
  });
});
