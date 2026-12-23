import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CanvasHTMLAttributes } from 'react';
import { CanvasBoard } from '../arena/CanvasBoard';
import { coordinate } from '../arena/playback';
import type { View } from '../arena/playback';
import type { Point } from '../arena/protocol';
import { intersection, isEmpty } from './humanModel';
import arena from '../arena/Arena.module.css';
import styles from './Play.module.css';

const center = { x: 7, y: 7 };
const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export function PlayBoard({ view, white, playable, settle, sound, setSound, move, resign, canResign, hideBoard }: {
  view: View | null; white: boolean; playable: boolean; settle: boolean; sound: boolean; setSound: (enabled: boolean) => void;
  move: (point: Point) => void; resign: () => void; canResign: boolean; hideBoard: boolean;
}) {
  const panel = useRef<HTMLElement>(null);
  const gesture = useRef<{ id: number; x: number; y: number } | null>(null);
  const cursor = useRef(center);
  const [marker, setMarker] = useState<Point>();
  const [numbers, setNumbers] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullError, setFullError] = useState(false);
  useLayoutEffect(() => { setMarker(undefined); gesture.current = null; }, [playable, view?.gameId, view?.step]);
  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === panel.current);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  async function toggleFull() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen(); else await panel.current?.requestFullscreen();
      setFullError(false);
    } catch { setFullError(true); }
  }
  const preview = playable && marker && isEmpty(view?.board, marker) ? { ...marker, white } : undefined;
  const input: CanvasHTMLAttributes<HTMLCanvasElement> = {
    tabIndex: 0, role: 'group', 'aria-label': '人机棋盘', 'aria-describedby': 'play-board-instructions play-board-cursor',
    'aria-disabled': !playable,
    className: styles.inputBoard,
    onPointerDown: event => {
      if (playable && event.isPrimary && event.button === 0) gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    },
    onPointerMove: event => {
      const start = gesture.current;
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 9) gesture.current = null;
      if (!playable || event.pointerType !== 'mouse') return;
      const point = intersection(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());
      setMarker(old => point && isEmpty(view?.board, point) ? old?.x === point.x && old.y === point.y ? old : point : undefined);
    },
    onPointerUp: event => {
      const start = gesture.current;
      gesture.current = null;
      if (!playable || !start || start.id !== event.pointerId || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 9) return;
      const point = intersection(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());
      if (point && isEmpty(view?.board, point)) { setMarker(undefined); move(point); }
    },
    onPointerLeave: () => { setMarker(undefined); gesture.current = null; },
    onPointerCancel: () => { setMarker(undefined); gesture.current = null; },
    onFocus: event => { if (playable && event.currentTarget.matches(':focus-visible')) setMarker(cursor.current); },
    onBlur: () => setMarker(undefined),
    onKeyDown: event => {
      if (!playable) return;
      const direction = arrows[event.key];
      if (direction) {
        event.preventDefault();
        const [dx, dy] = direction;
        const next = { x: Math.min(14, Math.max(0, cursor.current.x + dx)), y: Math.min(14, Math.max(0, cursor.current.y + dy)) };
        cursor.current = next;
        setMarker(next);
      } else if (event.key === 'Enter' && !event.repeat) {
        event.preventDefault();
        if (isEmpty(view?.board, cursor.current)) { setMarker(undefined); move(cursor.current); }
      }
    },
  };
  return <section className={`${arena.boardPanel} ${styles.boardPanel}`} ref={panel} aria-label="对局棋盘" data-play-panel>
    <span className={arena.srOnly} id="play-board-instructions">用方向键选择交点，按 Enter 落子。</span>
    <span className={arena.srOnly} id="play-board-cursor" data-preview={preview && coordinate(preview)} aria-live="polite">
      {playable && marker && `${coordinate(marker)}${isEmpty(view?.board, marker) ? '，空点' : '，已有棋子'}`}
    </span>
    <CanvasBoard view={hideBoard ? null : view} animate settle={settle} numbers={numbers} input={input} preview={preview} />
    <div className={styles.tools} aria-label="棋盘工具">
      <button type="button" aria-pressed={numbers} onClick={() => setNumbers(value => !value)}><span aria-hidden="true">#</span> 显示手数</button>
      <button type="button" aria-label="落子音效" aria-pressed={sound} title="落子音效" onClick={() => setSound(!sound)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9h4l5-4v14l-5-4H3z" />
          {sound ? <path d="M15 8c3 2 3 6 0 8m3-10c5 4 5 8 0 12" /> : <path d="m16 9 5 6m0-6-5 6" />}</svg>
      </button>
      {document.fullscreenEnabled && <button type="button" title={fullscreen ? '退出全屏' : '全屏棋盘'}
        aria-label={fullscreen ? '退出全屏' : '全屏棋盘'} onClick={() => void toggleFull()}>⛶</button>}
      {view && !view.result && !hideBoard && <button type="button" className={styles.resign} onClick={resign} disabled={!canResign}>认输</button>}
    </div>
    {fullError && <p role="status">当前浏览器无法进入全屏。</p>}
  </section>;
}
