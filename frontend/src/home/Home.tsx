import gsap from 'gsap';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { startBoard } from '../scene/boardSession';
import { demoMoves, positionName, winLabel } from '../scene/replay';
import { Algorithms } from './Algorithms';
import { Navigation } from '../Navigation';
import styles from './Home.module.css';
import { createPlaybackStore } from './playbackStore';
import type { PlaybackStore } from './playbackStore';

function Board({ playback }: { playback: PlaybackStore }) {
  const count = useStore(playback, state => state.count);
  const winning = useStore(playback, state => state.winning);
  const surface = useRef<HTMLDivElement>(null);
  const gl = useRef<HTMLCanvasElement>(null);
  const flat = useRef<HTMLCanvasElement>(null);
  useEffect(() => startBoard(surface.current!, gl.current!, flat.current!, playback), [playback]);
  const last = demoMoves[count - 1];
  const position = winning ? `黑胜 · ${winLabel}` : last
    ? `${last.black ? '黑' : '白'} ${positionName(last.point)}`
    : '空盘';
  return (
    <div ref={surface} className={styles.board} role="button" tabIndex={0}
      aria-label="棋谱回放。点击或按回车重播，长按拖动或用方向键旋转。"
      title="点击重播，长按拖动旋转" data-enter="board">
      <canvas ref={gl} className={styles.glCanvas} aria-hidden="true" />
      <canvas ref={flat} className={styles.flatCanvas} aria-hidden="true" />
      <div className={styles.counter}>
        <span data-testid="move-count">{String(count).padStart(2, '0')}</span>
        <span className={styles.total}> / {demoMoves.length}</span>
        <small data-testid="position">{position}</small>
      </div>
      <span className={styles.srOnly} role="status">{winning ? position : ''}</span>
      <span className={styles.boardError}>此浏览器暂时无法绘制棋盘</span>
    </div>
  );
}

export function Home() {
  const [playback] = useState(createPlaybackStore);
  const hero = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const motion = gsap.matchMedia(hero.current!);
    motion.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.timeline({ defaults: { clearProps: 'opacity,transform' } })
        .from('[data-enter="title"]', { opacity: 0, y: 23, duration: .86, stagger: .16, ease: 'power3.out' }, 0)
        .from('[data-enter="action"]', { opacity: 0, y: 23, duration: .8, ease: 'power3.out' }, .48)
        .from('[data-enter="board"]', { opacity: 0, duration: 1.1, ease: 'power2.out' }, .12);
    });
    return () => motion.revert();
  }, []);

  return (
    <>
      <Navigation home />
      <main id="top">
        <section className={styles.hero} aria-labelledby="hero-heading" ref={hero}>
          <div className={styles.copy}>
            <p className={styles.eyebrow}>五子棋 · AI 博弈</p>
            <h1 id="hero-heading">
              <span data-enter="title">落子之间<em>，</em></span>
              <span data-enter="title">探索<span className={styles.jade}>智能</span><em>。</em></span>
            </h1>
            <div className={styles.actions} data-enter="action">
              <a href="#algorithms">探索算法</a>
            </div>
          </div>
          <Board playback={playback} />
        </section>
        <Algorithms />
      </main>
    </>
  );
}
