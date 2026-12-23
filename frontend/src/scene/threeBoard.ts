import {
  AmbientLight, BoxGeometry, CanvasTexture, CircleGeometry, DirectionalLight, Group, LinearFilter,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, RingGeometry, Scene,
  SphereGeometry, SRGBColorSpace, WebGLRenderer,
} from 'three';
import { demoMoves, GRID_SIZE, gridToWorld, SPACING, STARS, winLine } from './replay';
import type { BoardRenderer } from './replay';

const TOP = .255;

function texture(size: number, paint: (ctx: CanvasRenderingContext2D) => void) {
  const tile = document.createElement('canvas');
  tile.width = tile.height = size;
  const context = tile.getContext('2d');
  if (!context) throw new Error('Canvas texture unavailable');
  paint(context);
  const map = new CanvasTexture(tile);
  map.colorSpace = SRGBColorSpace;
  return map;
}

function wood() {
  return texture(512, ctx => {
    const glaze = ctx.createLinearGradient(0, 0, 512, 420);
    glaze.addColorStop(0, '#a77243');
    glaze.addColorStop(.4, '#c48e59');
    glaze.addColorStop(1, '#9d6537');
    ctx.fillStyle = glaze;
    ctx.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 352; i++) {
      const x = i * 1.47;
      const grain = Math.sin(i * 2.41) * .58 + Math.sin(i * .24) * .42;
      ctx.strokeStyle = grain > 0
        ? `rgba(255,223,171,${.04 + grain * .18})`
        : `rgba(64,29,10,${.04 - grain * .20})`;
      ctx.lineWidth = .6 + Math.abs(grain) * 1.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      for (let y = 0; y <= 512; y += 8) {
        const curve = Math.sin(y * .012 + i * .18) * 1.9 + Math.sin(y * .032 + i * .14) * .8;
        ctx.lineTo(x + curve, y);
      }
      ctx.stroke();
    }
  });
}

function contact() {
  const map = texture(64, ctx => {
    const shadow = ctx.createRadialGradient(32, 32, 3, 32, 32, 32);
    shadow.addColorStop(0, '#251505b8');
    shadow.addColorStop(.48, '#25150566');
    shadow.addColorStop(1, '#25150500');
    ctx.fillStyle = shadow;
    ctx.fillRect(0, 0, 64, 64);
  });
  map.minFilter = LinearFilter;
  return map;
}

export function createThreeBoard(canvas: HTMLCanvasElement): BoardRenderer {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setClearColor(0x000000, 0);
  const scene = new Scene();
  const camera = new PerspectiveCamera(40, 1, .1, 80);

  const ambient = new AmbientLight(0xe7e8d8, 1.46);
  const key = new DirectionalLight(0xffedd7, 2.26);
  key.position.set(-4.5, 8.8, 6);
  const fill = new DirectionalLight(0xcde5de, 1.22);
  fill.position.set(8, 4.3, -5.5);
  scene.add(ambient, key, fill);

  const box = new BoxGeometry();
  const disc = new CircleGeometry(1, 36);
  const sphere = new SphereGeometry(1, 28, 18);
  const ringGeometry = new RingGeometry(.89, 1, 40);
  disc.rotateX(-Math.PI / 2);
  ringGeometry.rotateX(-Math.PI / 2);
  const woodMap = wood();
  woodMap.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const shadowMap = contact();
  const top = new MeshStandardMaterial({ map: woodMap, roughness: .73 });
  const edge = new MeshStandardMaterial({ map: woodMap, color: 0x836752, roughness: .78 });
  const plinth = new MeshStandardMaterial({ color: 0x282c29, roughness: .87 });
  const grid = new MeshBasicMaterial({ color: 0x38251a, transparent: true, opacity: .84 });
  const black = new MeshStandardMaterial({ color: 0x181c1a, roughness: .29, metalness: .16 });
  const white = new MeshStandardMaterial({ color: 0xe8e4d8, roughness: .34 });
  const recent = new MeshBasicMaterial({ color: 0xc6aa61, transparent: true, opacity: .78, depthWrite: false });
  const winning = new MeshBasicMaterial({ color: 0xf07632 });
  const softShadow = new MeshBasicMaterial({ map: shadowMap, transparent: true, depthWrite: false });

  const base = new Mesh(box, plinth);
  base.position.y = -.50;
  base.scale.set(9.04, .36, 9.04);
  const board = new Mesh(box, [edge, edge, top, edge, edge, edge]);
  board.position.y = TOP - .29;
  board.scale.set(8.7, .58, 8.7);
  scene.add(base, board);
  const boardGrid = new Group();
  const extent = gridToWorld(GRID_SIZE - 1);
  for (let i = 0; i < GRID_SIZE; i++) {
    const coordinate = gridToWorld(i);
    const horizontal = new Mesh(box, grid);
    horizontal.scale.set(extent * 2, .001, .017);
    horizontal.position.set(0, TOP + .003, coordinate);
    const vertical = new Mesh(box, grid);
    vertical.scale.set(.017, .001, extent * 2);
    vertical.position.set(coordinate, TOP + .003, 0);
    boardGrid.add(horizontal, vertical);
  }
  for (const [x, y] of STARS) {
    const star = new Mesh(disc, grid);
    star.position.set(gridToWorld(x), TOP + .008, gridToWorld(y));
    star.scale.setScalar(.064);
    boardGrid.add(star);
  }
  scene.add(boardGrid);

  const pieces = demoMoves.map(move => {
    const piece = new Mesh(sphere, move.black ? black : white);
    piece.scale.set(.235, .115, .235);
    piece.position.set(move.x, TOP + .115, move.z);
    const shadow = new Mesh(disc, softShadow.clone());
    shadow.position.set(move.x + .045, TOP + .014, move.z - .025);
    shadow.scale.setScalar(.41);
    scene.add(piece, shadow);
    return { piece, shadow };
  });
  const marker = new Mesh(ringGeometry, recent);
  marker.scale.setScalar(.295);
  const line = new Mesh(box, winning);
  const [fromX, fromY] = winLine[0];
  const [toX, toY] = winLine[winLine.length - 1];
  const dx = (toX - fromX) * SPACING;
  const dz = (toY - fromY) * SPACING;
  line.position.set(gridToWorld((fromX + toX) / 2), TOP + .249, gridToWorld((fromY + toY) / 2));
  line.rotation.y = -Math.atan2(dz, dx);
  line.scale.set(Math.hypot(dx, dz) + .06, .018, .053);
  scene.add(marker, line);

  return {
    resize(width, height, dpr) {
      renderer.setPixelRatio(dpr);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
    },
    draw({ stones, count, pose, winning: showWin }) {
      const { yaw, pitch, distance, fov } = pose;
      const horizontal = distance * Math.cos(pitch);
      camera.fov = fov * 180 / Math.PI;
      camera.position.set(Math.sin(yaw) * horizontal, Math.sin(pitch) * distance, Math.cos(yaw) * horizontal);
      camera.lookAt(0, -.04, 0);
      camera.updateProjectionMatrix();
      for (let i = 0; i < pieces.length; i++) {
        const { piece, shadow } = pieces[i];
        const { drop } = stones[i];
        piece.visible = shadow.visible = i < count;
        if (piece.visible) {
          piece.position.y = TOP + .115 + Math.abs(drop);
          shadow.scale.setScalar(.43 + Math.max(0, drop) * .085);
          shadow.material.opacity = Math.max(0, 1 - Math.max(0, drop) / 2.05) * .82;
        }
      }
      const last = stones[count - 1];
      marker.visible = Boolean(last && last.drop < .20);
      if (last && marker.visible) marker.position.set(last.x, TOP + .018, last.z);
      line.visible = showWin;
      renderer.render(scene, camera);
    },
    dispose() {
      scene.clear();
      for (const geometry of [box, disc, sphere, ringGeometry]) geometry.dispose();
      for (const material of [top, edge, plinth, grid, black, white, recent, winning, softShadow]) material.dispose();
      for (const { shadow } of pieces) shadow.material.dispose();
      woodMap.dispose();
      shadowMap.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
