import { describe, expect, it } from 'vitest';
import { isTap, trackMovement } from './gesture';
import type { Press } from './gesture';

const sample = (time: number, x = 0, y = 0) => ({ time, x, y });
const start = (): Press => ({ start: sample(0), last: sample(0), moved: false });

describe('board pointer intent', () => {
  it('accepts 299ms and rejects 300ms including a stationary hold', () => {
    expect(isTap(start(), sample(299, 7))).toBe(true);
    expect(isTap(start(), sample(300))).toBe(false);
  });

  it('rejects a drag that moves outside 7px then returns', () => {
    const press = start();
    expect(trackMovement(press, sample(110, 6, 6))).toBeNull();
    expect(trackMovement(press, sample(200, 0, 0))).toBeNull();
    expect(isTap(press, sample(299))).toBe(false);
  });

  it('returns rotation deltas only after the hold threshold', () => {
    const press = start();
    expect(trackMovement(press, sample(299, 1))).toBeNull();
    expect(trackMovement(press, sample(300, 4, 5))).toEqual({ dx: 3, dy: 5 });
  });
});
