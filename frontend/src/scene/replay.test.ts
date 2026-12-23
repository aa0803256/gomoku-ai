import { describe, expect, it } from 'vitest';
import { demoCoordinates } from './moves';
import { createReplay, demoMoves, END, findWin, FIRST_MOVE, GRID_SIZE, positionName, WIN_SHOWS } from './replay';

describe('showcase record', () => {
  it('plays 43 unique legal moves, black first, with the first five at J6', () => {
    expect(demoMoves).toHaveLength(43);
    expect(new Set(demoCoordinates.map(positionName)).size).toBe(43);
    for (const [index, move] of demoMoves.entries()) {
      expect(move.point.every(axis => Number.isInteger(axis) && axis >= 0 && axis < GRID_SIZE)).toBe(true);
      expect(move.black).toBe(index % 2 === 0);
      if (index < 42) expect(findWin(demoCoordinates.slice(0, index + 1))).toEqual([]);
    }
    expect(positionName(demoMoves[42].point)).toBe('J6');
    expect(findWin(demoCoordinates).map(positionName)).toEqual(['F6', 'G6', 'H6', 'I6', 'J6']);
  });

  it('seeks, rewinds and settles the GSAP timeline', () => {
    const reel = createReplay(false);
    const firstDrop = reel.seek(FIRST_MOVE, 1.2, .57, .70);
    expect(firstDrop.count).toBe(1);
    expect(firstDrop.stones[0].drop).toBeCloseTo(2.05);
    expect(reel.seek(FIRST_MOVE + .33, 1.2, .57, .70).stones[0].drop).toBeLessThan(0);
    expect(reel.seek(WIN_SHOWS - .01, 1.2, .57, .70).winning).toBe(false);
    const ending = reel.seek(END, 1.2, .57, .70);
    expect(ending.count).toBe(43);
    expect(ending.winning).toBe(true);
    expect(ending.stones.every(stone => Math.abs(stone.drop) < .00001)).toBe(true);
    const rewound = reel.seek(0, 1.2, .57, .70);
    expect(rewound.count).toBe(0);
    expect(rewound.pose.yaw).toBeCloseTo(.26);
    expect(ending.pose.yaw).toBeCloseTo(.83);
    reel.dispose();
  });

  it('retains move timing without cinematic motion when requested', () => {
    const reel = createReplay(true);
    const first = reel.seek(FIRST_MOVE, .9, .57, .70);
    expect(first.count).toBe(1);
    expect(first.stones[0].drop).toBe(0);
    expect(first.pose.yaw).toBe(.57);
    expect(reel.seek(END, .9, .57, .70).pose).toEqual(first.pose);
    reel.dispose();
  });
});
