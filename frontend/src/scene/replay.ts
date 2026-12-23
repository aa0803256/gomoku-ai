import gsap from 'gsap';
import { demoCoordinates } from './moves';

export type Point = readonly [column: number, row: number];
export const GRID_SIZE = 15;
export const SPACING = .54;
export const gridToWorld = (point: number) => (point - (GRID_SIZE - 1) / 2) * SPACING;
export const STARS: readonly Point[] = [[3, 3], [11, 3], [7, 7], [3, 11], [11, 11]];
export const FIRST_MOVE = .42;
export const MOVE_INTERVAL = .42;
export const SETTLE_TIME = .5;
export const END = FIRST_MOVE + (demoCoordinates.length - 1) * MOVE_INTERVAL + SETTLE_TIME;
export const WIN_SHOWS = END - .1;

export const positionName = ([column, row]: Point) => String.fromCharCode(65 + column) + (row + 1);
export const demoMoves = demoCoordinates.map((point, index) => ({
  point,
  index,
  black: index % 2 === 0,
  x: gridToWorld(point[0]),
  z: gridToWorld(point[1]),
  time: FIRST_MOVE + index * MOVE_INTERVAL,
}));

export function findWin(points: readonly Point[]): Point[] {
  const last = points.at(-1);
  if (!last) return [];
  const player = (points.length - 1) % 2;
  const occupied = new Set(points.filter((_, index) => index % 2 === player).map(positionName));
  const contains = (x: number, y: number) =>
    x >= 0 && x < GRID_SIZE && y >= 0 && y < GRID_SIZE && occupied.has(positionName([x, y]));

  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    const [x, y] = last;
    const line: Point[] = [last];
    for (let i = 1; contains(x - i * dx, y - i * dy); i++) line.unshift([x - i * dx, y - i * dy]);
    for (let i = 1; contains(x + i * dx, y + i * dy); i++) line.push([x + i * dx, y + i * dy]);
    if (line.length >= 5) return line;
  }
  return [];
}

export const winLine = findWin(demoCoordinates);
export const winLabel = winLine.map(positionName).filter((_, i) => i === 0 || i === winLine.length - 1).join(' – ');
export type Stone = (typeof demoMoves)[number] & { drop: number };
export type Pose = { yaw: number; pitch: number; distance: number; fov: number };
export type SceneFrame = {
  stones: readonly Stone[];
  count: number;
  pose: Pose;
  winning: boolean;
};

export interface BoardRenderer {
  resize(width: number, height: number, dpr: number): void;
  draw(frame: SceneFrame): void;
  dispose(): void;
}

export function createReplay(reducedMotion: boolean) {
  const stones = demoMoves.map(move => ({ ...move, drop: reducedMotion ? 0 : 2.05 }));
  const camera = { intro: reducedMotion ? 0 : 1, orbit: 0 };
  const timeline = gsap.timeline({ paused: true });
  if (!reducedMotion) {
    timeline.to(camera, { intro: 0, duration: 2.85, ease: 'power2.out' }, 0);
    timeline.to(camera, { orbit: 1, duration: 9, ease: 'sine.inOut' }, 8);
    for (const stone of stones) {
      timeline
        .to(stone, { drop: 0, duration: .28, ease: 'power1.in' }, stone.time)
        .to(stone, { drop: -.064, duration: .0525, ease: 'sine.out' }, stone.time + .28)
        .to(stone, { drop: 0, duration: .0525, ease: 'sine.in' }, stone.time + .3325);
    }
  }

  return {
    seek(seconds: number, aspect: number, yaw: number, pitch: number): SceneFrame {
      timeline.time(Math.max(0, seconds));
      const count = stones.findIndex(stone => stone.time > seconds);
      return {
        stones,
        count: count === -1 ? stones.length : count,
        pose: {
          yaw: yaw - .31 * camera.intro + .26 * camera.orbit,
          pitch: pitch - .24 * camera.intro,
          distance: 17.9 / Math.min(1, aspect) + 2.2 * camera.intro,
          fov: aspect < 1 ? .78 : .70,
        },
        winning: seconds >= WIN_SHOWS,
      };
    },
    dispose: () => { timeline.kill(); },
  };
}
