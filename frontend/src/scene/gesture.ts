export const HOLD_MS = 300;
export const TAP_RADIUS = 7;

export type Sample = { x: number; y: number; time: number };
export type Press = { start: Sample; last: Sample; moved: boolean };

export function trackMovement(press: Press, next: Sample) {
  const dx = next.x - press.last.x;
  const dy = next.y - press.last.y;
  press.last = next;
  press.moved ||= Math.hypot(next.x - press.start.x, next.y - press.start.y) > TAP_RADIUS;
  return next.time - press.start.time >= HOLD_MS ? { dx, dy } : null;
}

export function isTap(press: Press, end: Sample) {
  return end.time - press.start.time < HOLD_MS && !press.moved &&
    Math.hypot(end.x - press.start.x, end.y - press.start.y) <= TAP_RADIUS;
}

export function bindBoardGestures(
  surface: HTMLElement,
  replay: () => void,
  rotate: (yaw: number, pitch: number) => void,
) {
  const abort = new AbortController();
  const options = { signal: abort.signal };
  let press: (Press & { id: number; timer: number }) | undefined;
  const pointers = new Set<number>();
  const sample = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY, time: event.timeStamp });

  function clear() {
    if (!press) return;
    const { id, timer } = press;
    press = undefined;
    window.clearTimeout(timer);
    delete surface.dataset.held;
    if (surface.hasPointerCapture(id)) surface.releasePointerCapture(id);
  }

  function finish(event: PointerEvent) {
    pointers.delete(event.pointerId);
    if (press?.id !== event.pointerId) return;
    const tap = event.type === 'pointerup' && surface.hasPointerCapture(event.pointerId) &&
      isTap(press, sample(event));
    clear();
    if (tap) replay();
  }

  // Watch secondary touches even if they begin outside the board.
  window.addEventListener('pointerdown', event => {
    pointers.add(event.pointerId);
    if (pointers.size > 1) clear();
  }, { ...options, capture: true });
  window.addEventListener('pointerup', finish, options);
  window.addEventListener('pointercancel', finish, options);
  window.addEventListener('blur', () => { pointers.clear(); clear(); }, options);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { pointers.clear(); clear(); }
  }, options);
  surface.addEventListener('lostpointercapture', event => {
    if (press?.id === event.pointerId) clear();
  }, options);

  surface.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || pointers.size !== 1 || press) return;
    surface.setPointerCapture(event.pointerId);
    const start = sample(event);
    const timer = window.setTimeout(() => { surface.dataset.held = 'true'; }, HOLD_MS);
    press = { start, last: start, moved: false, id: event.pointerId, timer };
  }, options);
  surface.addEventListener('pointermove', event => {
    if (!press || press.id !== event.pointerId) return;
    if (!surface.hasPointerCapture(event.pointerId)) { clear(); return; }
    const joined = event.getCoalescedEvents?.() ?? [];
    for (const item of joined.length ? joined : [event]) {
      const delta = trackMovement(press, sample(item));
      if (delta) rotate(-delta.dx * .0065, delta.dy * .005);
    }
  }, options);
  surface.addEventListener('contextmenu', event => event.preventDefault(), options);
  surface.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!event.repeat) replay();
      return;
    }
    const arrows = new Map([
      ['ArrowLeft', [.12, 0]], ['ArrowRight', [-.12, 0]],
      ['ArrowUp', [0, .1]], ['ArrowDown', [0, -.1]],
    ]);
    const delta = arrows.get(event.key);
    if (delta) {
      event.preventDefault();
      rotate(delta[0], delta[1]);
    }
  }, options);

  return () => {
    clear();
    abort.abort();
  };
}
