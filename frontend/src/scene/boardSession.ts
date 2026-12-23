import type { PlaybackStore } from '../home/playbackStore';
import { createCanvasBoard } from './canvasBoard';
import { bindBoardGestures } from './gesture';
import { createReplay, END } from './replay';
import type { BoardRenderer } from './replay';

export function startBoard(
  surface: HTMLDivElement,
  glCanvas: HTMLCanvasElement,
  flatCanvas: HTMLCanvasElement,
  store: PlaybackStore,
) {
  const abort = new AbortController();
  const options = { signal: abort.signal };
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let replay = createReplay(motion.matches);
  let webgl: BoardRenderer | undefined;
  let fallback: BoardRenderer | undefined;
  let renderer: BoardRenderer | undefined;
  let pending = 0;
  let previousTime: number | undefined;
  let elapsed = -.15;
  let yaw = .57, pitch = .70;
  let targetYaw = yaw, targetPitch = pitch;
  let width = 1, height = 1, dpr = 1;
  let pixelQuery: MediaQueryList | undefined;

  function schedule() {
    if (!pending && !document.hidden && renderer) pending = requestAnimationFrame(draw);
  }

  function draw(now: number) {
    pending = 0;
    const before = store.getState();
    const delta = previousTime === undefined ? 0 : Math.max(0, (now - previousTime) / 1000);
    previousTime = now;
    if (before.phase === 'playing') elapsed = Math.min(END, elapsed + delta);
    const moving = Math.abs(yaw - targetYaw) + Math.abs(pitch - targetPitch) > .0005;
    const ease = moving && !motion.matches ? 1 - Math.exp(-13 * Math.min(.05, delta || 1 / 120)) : 1;
    yaw += (targetYaw - yaw) * ease;
    pitch += (targetPitch - pitch) * ease;
    const frame = replay.seek(elapsed, width / height, yaw, pitch);
    renderer?.draw(frame);
    const phase = elapsed >= END ? 'finished' : before.phase;
    if (frame.count !== before.count || phase !== before.phase || frame.winning !== before.winning) {
      store.setState({ count: frame.count, phase, winning: frame.winning });
    }
    if (phase === 'playing' || moving) schedule();
    else previousTime = undefined;
  }

  function measure() {
    width = Math.max(1, surface.clientWidth);
    height = Math.max(1, surface.clientHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 1.75, Math.sqrt(1_360_000 / (width * height)));
    renderer?.resize(width, height, dpr);
    schedule();
  }

  function watchDpr() {
    pixelQuery?.removeEventListener('change', watchDpr);
    pixelQuery = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    pixelQuery.addEventListener('change', watchDpr, options);
    measure();
  }

  function selectRenderer(useWebgl: boolean) {
    if (!useWebgl) fallback ??= createCanvasBoard(flatCanvas);
    renderer = useWebgl ? webgl : fallback;
    surface.dataset.renderer = renderer ? (useWebgl ? 'webgl' : 'canvas') : 'unavailable';
    measure();
  }

  const unbind = bindBoardGestures(surface, () => {
    if (!renderer) return;
    elapsed = 0;
    previousTime = undefined;
    store.setState({ phase: 'playing', count: 0, winning: false });
    schedule();
  }, (x, y) => {
    targetYaw = (targetYaw + x) % (Math.PI * 2);
    // Keep the damped path continuous across a full turn.
    if (targetYaw - yaw > Math.PI) yaw += Math.PI * 2;
    if (targetYaw - yaw < -Math.PI) yaw -= Math.PI * 2;
    targetPitch = Math.min(1.42, Math.max(.36, targetPitch + y));
    schedule();
  });
  const unsubscribe = store.subscribe((next, previous) => {
    if (next.phase !== previous.phase) {
      previousTime = undefined;
      schedule();
    }
  });

  const resize = new ResizeObserver(measure);
  resize.observe(surface);
  watchDpr();
  motion.addEventListener('change', () => {
    replay.dispose();
    replay = createReplay(motion.matches);
    schedule();
  }, options);
  document.addEventListener('visibilitychange', () => {
    previousTime = undefined;
    if (document.hidden) { cancelAnimationFrame(pending); pending = 0; }
    else schedule();
  }, options);
  glCanvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    if (webgl) selectRenderer(false);
  }, options);

  // Loading Three separately keeps the introduction usable while the 3D code is fetched.
  void import('./threeBoard').then(({ createThreeBoard }) => {
    if (!abort.signal.aborted) webgl = createThreeBoard(glCanvas);
  }).catch(() => {
    // WebGL can be disabled by browser settings or unavailable on the current GPU.
  }).finally(() => {
    if (abort.signal.aborted) return;
    // Three registers its own restoration handler during creation. Redraw after it runs.
    glCanvas.addEventListener('webglcontextrestored', () => {
      if (webgl) selectRenderer(true);
    }, options);
    selectRenderer(Boolean(webgl));
    if (renderer) store.setState({ phase: 'playing' });
  });

  return () => {
    abort.abort();
    unsubscribe();
    unbind();
    resize.disconnect();
    cancelAnimationFrame(pending);
    replay.dispose();
    fallback?.dispose();
    webgl?.dispose();
    store.setState({ phase: 'loading', count: 0, winning: false });
  };
}
