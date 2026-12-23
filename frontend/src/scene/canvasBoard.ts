import { gridToWorld, GRID_SIZE, STARS, winLine } from './replay';
import type { BoardRenderer, Pose } from './replay';

type Vec3 = readonly [number, number, number];
type Vec2 = readonly [number, number];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];
function normalize([x, y, z]: Vec3): Vec3 {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
}

function perspective({ yaw, pitch, distance, fov }: Pose, width: number, height: number) {
  const horizontal = distance * Math.cos(pitch);
  const eye: Vec3 = [Math.sin(yaw) * horizontal, Math.sin(pitch) * distance, Math.cos(yaw) * horizontal];
  const forward = normalize([eye[0], eye[1] + .04, eye[2]]);
  const right = normalize(cross([0, 1, 0], forward));
  const up = cross(forward, right);
  const focal = height / (2 * Math.tan(fov / 2));
  return (x: number, y: number, z: number) => {
    const vector: Vec3 = [x - eye[0], y - eye[1], z - eye[2]];
    const depth = -dot(vector, forward);
    const scale = focal / depth;
    return { point: [width / 2 + dot(vector, right) * scale, height / 2 - dot(vector, up) * scale] as Vec2, depth, scale };
  };
}

export function createCanvasBoard(canvas: HTMLCanvasElement): BoardRenderer | undefined {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  let width = 1, height = 1, dpr = 1;
  const top = .255;

  function polygon(points: Vec2[], fill?: string) {
    ctx!.beginPath();
    ctx!.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx!.lineTo(...point);
    ctx!.closePath();
    if (fill) { ctx!.fillStyle = fill; ctx!.fill(); }
  }

  return {
    resize(w, h, ratio) {
      width = w;
      height = h;
      dpr = ratio;
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
    },
    draw({ stones, count, pose, winning }) {
      const project = perspective(pose, width, height);
      const P = (x: number, y: number, z: number) => project(x, y, z).point;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      function slab(radius: number, surface: number, underside: number, colors: string[]) {
        const corners = [[-radius, -radius], [radius, -radius], [radius, radius], [-radius, radius]];
        const sides = corners.map(([ax, az], i) => {
          const [bx, bz] = corners[(i + 1) % corners.length];
          return {
            depth: project((ax + bx) / 2, surface, (az + bz) / 2).depth,
            points: [P(ax, surface, az), P(bx, surface, bz), P(bx, underside, bz), P(ax, underside, az)],
            color: colors[i],
          };
        }).sort((a, b) => b.depth - a.depth);
        for (const side of sides) polygon(side.points, side.color);
        polygon(corners.map(([x, z]) => P(x, surface, z)), colors[4]);
      }

      slab(4.5, -.32, -.68, ['#171f19', '#202821', '#111713', '#192019', '#283129']);
      slab(4.35, top, -.32, ['#784e28', '#83582f', '#77502c', '#80512b', '#be8e55']);
      ctx.save();
      polygon([P(-4.35, top, -4.35), P(4.35, top, -4.35), P(4.35, top, 4.35), P(-4.35, top, 4.35)]);
      ctx.clip();
      for (let i = 0; i < 160; i++) {
        const x = -4.35 + i * .056;
        const tone = (Math.sin(i * 2.41) + Math.sin(i * .29)) / 2;
        ctx.strokeStyle = tone > 0 ? `rgba(255,218,161,${.025 + tone * .065})` : `rgba(83,45,19,${.035 - tone * .085})`;
        ctx.lineWidth = .75;
        ctx.beginPath();
        ctx.moveTo(...P(x, top, -4.4));
        for (let j = 1; j <= 16; j++) {
          const z = -4.4 + j * .55;
          ctx.lineTo(...P(x + .025 * Math.sin(z * 1.5 + i * .22), top, z));
        }
        ctx.stroke();
      }
      const glaze = ctx.createLinearGradient(width * .14, height * .19, width * .83, height * .79);
      glaze.addColorStop(0, '#53230a77');
      glaze.addColorStop(.43, '#ffdf9c44');
      glaze.addColorStop(1, '#39160678');
      ctx.fillStyle = glaze;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();

      const extent = gridToWorld(GRID_SIZE - 1);
      ctx.strokeStyle = '#614020';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < GRID_SIZE; i++) {
        const a = gridToWorld(i);
        ctx.moveTo(...P(a, top, -extent)); ctx.lineTo(...P(a, top, extent));
        ctx.moveTo(...P(-extent, top, a)); ctx.lineTo(...P(extent, top, a));
      }
      ctx.stroke();

      function disc(x: number, z: number, radius: number, fill?: string) {
        polygon(Array.from({ length: 32 }, (_, i) => {
          const angle = i * Math.PI / 16;
          return P(x + Math.cos(angle) * radius, top + .01, z + Math.sin(angle) * radius);
        }), fill);
      }

      for (const [x, z] of STARS) disc(gridToWorld(x), gridToWorld(z), .065, '#593519');
      const visible = stones.slice(0, count);
      for (const { x, z } of visible) {
        for (let i = 5; i > 0; i--) disc(x + .04, z - .04, .18 + i * .03, 'rgb(25 17 9 / 5%)');
      }
      const last = visible.at(-1);
      if (last && last.drop < .20) {
        disc(last.x, last.z, .30);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#eac785';
        ctx.stroke();
      }

      const ordered = visible.map(stone => ({ ...stone, ...project(stone.x, top + .115 + Math.abs(stone.drop), stone.z) }))
        .sort((a, b) => b.depth - a.depth);
      for (const { point: [x, y], scale, black } of ordered) {
        const radius = .235 * scale;
        const height = radius * Math.hypot(Math.sin(pose.pitch), .48 * Math.cos(pose.pitch));
        const glaze = ctx.createRadialGradient(x - radius * .31, y - height * .42, radius * .04, x, y, radius * 1.07);
        glaze.addColorStop(0, black ? '#656c65' : '#fffff3');
        glaze.addColorStop(.42, black ? '#303833' : '#e8e4d4');
        glaze.addColorStop(.72, black ? '#151917' : '#c5c3b1');
        glaze.addColorStop(1, black ? '#090d0b' : '#949789');
        ctx.fillStyle = glaze;
        ctx.beginPath();
        ctx.ellipse(x, y, radius, height, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (winning) {
        const [firstX, firstZ] = winLine[0];
        const [lastX, lastZ] = winLine[winLine.length - 1];
        ctx.beginPath();
        ctx.moveTo(...P(gridToWorld(firstX), top + .249, gridToWorld(firstZ)));
        ctx.lineTo(...P(gridToWorld(lastX), top + .249, gridToWorld(lastZ)));
        ctx.strokeStyle = '#ec7531';
        ctx.lineWidth = Math.max(2, width * .004);
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    },
    dispose() { canvas.width = canvas.height = 1; },
  };
}
