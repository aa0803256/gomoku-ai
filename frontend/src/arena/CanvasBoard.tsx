import { memo, useLayoutEffect, useRef } from 'react';
import type { CanvasHTMLAttributes } from 'react';
import { paintBoard } from './boardPaint';
import { coordinate } from './playback';
import type { View } from './playback';
import type { Point } from './protocol';
import styles from './Arena.module.css';

export const CanvasBoard = memo(function CanvasBoard({ view, numbers, animate, settle, input, preview }: {
  view: View | null; numbers: boolean; animate: boolean; settle: boolean;
  input?: CanvasHTMLAttributes<HTMLCanvasElement>; preview?: Point & { white: boolean };
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const data = useRef({ view, numbers, arrival: 1, victory: 1, feedback: 1 });
  const marker = useRef(preview);
  const interactive = Boolean(input);
  const render = useRef<(() => void) | null>(null);
  const gameId = useRef(view?.gameId);
  useLayoutEffect(() => {
    const previous = gameId.current;
    gameId.current = view?.gameId;
    if (!previous || !view?.gameId || previous === view.gameId || !animate ||
      matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (interactive && canvas.current) {
      const element = canvas.current;
      const old = document.createElement('canvas');
      old.width = element.width;
      old.height = element.height;
      old.getContext('2d')?.drawImage(element, 0, 0);
      old.setAttribute('aria-hidden', 'true');
      old.className = styles.retiredBoard;
      old.style.inset = `${element.offsetTop}px auto auto ${element.offsetLeft}px`;
      old.style.width = `${element.clientWidth}px`;
      element.after(old);
      const exit = old.animate([{ opacity: .92 }, { opacity: 0 }], { duration: 175, easing: 'ease-in', fill: 'forwards' });
      exit.onfinish = () => old.remove();
      return () => { exit.cancel(); old.remove(); };
    }
    const animation = canvas.current?.animate([{ opacity: .57 }, { opacity: 1 }], { duration: 230, easing: 'ease-out' });
    return () => animation?.cancel();
  }, [view?.gameId, animate, interactive]);
  useLayoutEffect(() => {
    const element = canvas.current!;
    const draw = () => {
      const current = data.current;
      paintBoard(element, current.view, current.numbers, current.arrival, current.victory, marker.current, interactive, current.feedback);
    };
    render.current = draw;
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    let pixels: MediaQueryList | undefined;
    function watchPixels() {
      pixels?.removeEventListener('change', watchPixels);
      pixels = matchMedia('(resolution: ' + devicePixelRatio + 'dppx)');
      pixels.addEventListener('change', watchPixels);
      draw();
    }
    watchPixels();
    return () => {
      observer.disconnect();
      pixels?.removeEventListener('change', watchPixels);
      render.current = null;
    };
  }, [interactive]);
  useLayoutEffect(() => { marker.current = preview; render.current?.(); }, [preview]);
  useLayoutEffect(() => {
    const previous = data.current.view;
    const unchanged = previous === view && data.current.numbers === numbers;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const motion = animate && !reduced.matches && previous?.gameId === view?.gameId;
    const drop = motion && settle && previous && view?.step === previous.step + 1;
    const line = motion && (!interactive || settle) && !previous?.result && view?.result?.reason === 'FIVE';
    const lineDuration = interactive ? 360 : 400;
    const traceDelay = drop ? 100 : 0;
    const duration = line ? traceDelay + lineDuration : drop ? 180 : 0;
    const redraw = !unchanged || data.current.arrival < 1 || data.current.victory < 1 || data.current.feedback < 1;
    data.current = { view, numbers, arrival: drop ? 0 : 1, victory: line ? 0 : 1, feedback: drop ? 0 : 1 };
    if (redraw) render.current?.();
    if (!duration) return;

    let frame = 0;
    const start = performance.now();
    const paint = (now: number) => {
      const elapsed = Math.max(0, now - start);
      data.current.arrival = drop ? elapsed < 105 ? Math.pow(elapsed / 105, 2)
        : 1 + .16 * Math.sin(Math.PI * Math.min(1, (elapsed - 105) / 75)) : 1;
      data.current.victory = line ? 1 - Math.pow(1 - Math.max(0, Math.min(1, (elapsed - traceDelay) / lineDuration)), 2) : 1;
      data.current.feedback = drop ? Math.min(1, elapsed / 180) : 1;
      render.current?.();
      if (elapsed < duration) frame = requestAnimationFrame(paint);
    };
    frame = requestAnimationFrame(paint);
    const finish = () => {
      cancelAnimationFrame(frame);
      data.current.arrival = data.current.victory = data.current.feedback = 1;
      render.current?.();
    };
    reduced.addEventListener('change', finish);
    return () => {
      cancelAnimationFrame(frame);
      reduced.removeEventListener('change', finish);
    };
  }, [view, numbers, animate, settle, interactive]);

  const line = view?.result?.reason === 'FIVE' ? view.result.winning_line.map(coordinate).join(' ') : undefined;
  return (
    <div className={styles.wood} data-testid="arena-board" data-game={view?.gameId} data-step={view?.step ?? 0}
      data-result={view?.result?.outcome} data-win-line={line}
      data-position={view?.board.map(row => row.join('')).join('') ?? undefined}>
      <canvas ref={canvas} role="img" aria-label={view?.lastMove ? '15 × 15 棋盘，最近一手 ' + coordinate(view.lastMove) : '15 × 15 空棋盘'} {...input} />
    </div>
  );
});
