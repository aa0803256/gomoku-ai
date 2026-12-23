import type { ReactNode } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { CanvasBoard } from '../arena/CanvasBoard';
import { Stone } from '../arena/Decisions';
import { coordinate, fromRecord, renderPosition } from '../arena/playback';
import type { GameRecord, Tournament } from '../arena/protocol';

import { AnalysisPane, analysisView } from './AnalysisPane';
import { keySteps } from './analysisModel';
import { caseStudy, studyId, studySteps } from './caseStudy';
import { PlaybackControls } from './PlaybackControls';
import { ReplayOverlay } from './ReplayOverlay';
import { elapsed, replayPlayerLabel } from './replayModel';
import { replaySession } from './replaySession';
import { useOffline } from './useOffline';
import { useTeaching } from './useTeaching';
import styles from './Replay.module.css';

const outcomes = { BLACK_WIN: '黑方胜', WHITE_WIN: '白方胜', DRAW: '和棋', NO_CONTEST: '未开赛' };
const reasons: Record<string, string> = { FIVE: '五连', RESIGN: '认输', BOARD_FULL: '满盘', MOVE_TIMEOUT: '落子超时', DISCONNECT: '选手断线', ILLEGAL_MOVE: '非法落子' };

export function ReplayDesk({ record, event, step, seek, study, source }: {
  source: ReactNode;
  record: GameRecord; event?: Tournament; step: number; seek: (step: number, study?: boolean) => void; study: boolean;
}) {
  const entry = useMemo(() => fromRecord(record), [record]);
  const [store] = useState(replaySession);
  const state = useStore(store);
  const update = store.setState;
  const [numbers, setNumbers] = useState(true);
  const [onlyKey, setOnlyKey] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullError, setFullError] = useState('');
  const [proof, setProof] = useState<{ step: number; result: Awaited<ReturnType<typeof caseStudy>> }>();
  const [manualStep, setManualStep] = useState<number>();
  const list = useRef<HTMLOListElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const boardPanel = useRef<HTMLElement>(null);
  const total = record.moves.length, move = record.moves[step - 1], side = move?.color ?? 1;
  const previous = useMemo(() => renderPosition(entry, Math.max(0, step - 1)), [entry, step]);
  const before = useMemo(() => previous.board.flat(), [previous]);
  const actions = useMemo(() => keySteps(record), [record]);
  const teaching = useTeaching(before, side, !!move && (state.mode === 'teaching' || state.mode === 'tactics'));
  const offline = useOffline(record, step, !!move && state.mode === 'offline');
  const verified = proof?.step === step ? proof.result : undefined;
  const view = useMemo(() => analysisView(state, record, move, step, teaching.result, verified, offline.rows), [state, record, move, step, teaching.result, verified, offline.rows]);
  const restored = useMemo(() => renderPosition(entry, step), [entry, step]);
  const beforeMove = !!move && !view.showingActual;
  const position = useMemo(() => {
    const view = beforeMove ? previous : restored;
    const openingCount = record.initial_moves.length;
    return openingCount ? { ...view, moveNumbers: view.moveNumbers.map(row => row.map(n => Math.max(0, n - openingCount))) } : view;
  }, [beforeMove, previous, restored, record.initial_moves.length]);
  const overlayBoard = useMemo(() => position.board.flat(), [position]);
  const opening = event?.openings.find(item => item.opening_id === (record.opening_id ?? event.fixtures.find(game => game.game_id === record.game_id)?.opening_id));
  const names = [record.black, record.white].map(player => replayPlayerLabel(player.player_id, [player]));

  function player(index: number) {
    const [name, ...variant] = names[index].split(' ');
    return <b>{name}{variant.length > 0 && <small>{variant.join(' ')}</small>}</b>;
  }

  useEffect(() => {
    const node = active.current, rail = list.current;
    if (!node || !rail) return;
    const outer = rail.getBoundingClientRect(), inner = node.getBoundingClientRect();
    if (inner.top < outer.top) rail.scrollTop += inner.top - outer.top;
    else if (inner.bottom > outer.bottom) rail.scrollTop += inner.bottom - outer.bottom;
  }, [step, onlyKey]);

  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === boardPanel.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  useEffect(() => {
    if (record.game_id !== studyId) return;
    let active = true;
    void caseStudy(record, before, step, side).then(result => {
      if (!active) return;
      setProof({ step, result });
      if (study && result) update({ mode: 'tactics', player: null });
    }).catch(() => {});
    return () => { active = false; };
  }, [record, before, step, side, study, update]);

  useEffect(() => {
    const { player, speed, analysisSpeed } = state;
    if (!player) return;
    const game = player === 'game';
    if (game ? step >= total : view.index >= view.count - 1) {
      // Leave the final Canvas animation time to settle.
      const finish = setTimeout(() => update({ player: null }), game ? 430 : 0);
      return () => clearTimeout(finish);
    }
    const timer = setTimeout(() => {
      if (game) seek(step + 1);
      else update({ frames: { ...store.getState().frames, [view.key]: view.index + 1 }, preview: undefined, hover: undefined, focus: undefined });
    }, game ? 650 / speed : 480 / analysisSpeed);
    return () => clearTimeout(timer);
  }, [state.player, state.speed, state.analysisSpeed, step, total, view.count, view.index, view.key, seek, store, update]);

  function jump(value: number, openStudy?: boolean) {
    setManualStep(value === step + 1 && !openStudy ? value : undefined);
    update({ player: null, preview: undefined, focus: undefined, hover: undefined, heat: false });
    seek(Math.min(total, Math.max(0, value)), openStudy);
  }
  function frame(index: number) {
    update(current => ({ frames: { ...current.frames, [view.key]: index }, player: null, preview: undefined, focus: undefined, hover: undefined }));
  }
  function playGame() {
    if (state.player === 'game') { update({ player: null }); return; }
    update({ mode: 'record', frames: {}, player: 'game', preview: undefined, focus: undefined, hover: undefined });
    if (step >= total) seek(0);
  }
  function playAnalysis() {
    if (state.player === 'analysis') { update({ player: null }); return; }
    if (view.index === view.count - 1) frame(0);
    update({ player: 'analysis', preview: undefined, focus: undefined, hover: undefined });
  }
  function toggleFullscreen() {
    const action = fullscreen ? document.exitFullscreen() : boardPanel.current?.requestFullscreen();
    void action?.then(() => setFullError('')).catch(() => setFullError('当前浏览器无法切换全屏。'));
  }

  return <div className={styles.desk} onKeyDown={event => {
    if (event.target instanceof Element && event.target.closest('input,select,button,a,[role="button"],summary') || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', ' '].includes(event.key)) return;
    event.preventDefault();
    if (event.key === ' ') playGame();
    else jump(event.key === 'Home' ? 0 : event.key === 'End' ? total : step + (event.key === 'ArrowLeft' ? -1 : 1));
  }}>
    <aside className={styles.log} aria-labelledby="replay-moves-title">
      <div className={styles.railHead}><h2 id="replay-moves-title">逐手棋谱</h2><span>{total} 手</span></div>
      <div className={styles.filters} role="group" aria-label="棋谱筛选">
        <button aria-pressed={!onlyKey} onClick={() => setOnlyKey(false)}>全部棋谱</button><button aria-pressed={onlyKey} onClick={() => setOnlyKey(true)}>关键手 {actions.size}</button>
      </div>
      {record.game_id === studyId && record.sequence === 23 && record.initial_moves.length === 4 && <div className={styles.study}>
        <small>历史第 23 局 · 含开局编号</small>
        {studySteps.map(n => <button key={n} aria-current={step === n ? 'step' : undefined} onClick={() => jump(n, true)}>旧版第 {n + 4} 手</button>)}
      </div>}
      <div className={styles.opening}>{opening?.name ?? (record.initial_moves.length ? '预置开局' : '空盘开局')}{record.initial_moves.length > 0 && <span>预置 {record.initial_moves.length} 子</span>}</div>
      <ol ref={list} aria-label="逐手棋谱">
        {!onlyKey && <li><button type="button" ref={step === 0 ? active : undefined} aria-current={step === 0 ? 'step' : undefined} onClick={() => jump(0)}>
          <span>00</span><b className={styles.initialLabel}>开局局面</b>
        </button></li>}
        {record.moves.map((row, index) => {
          const n = index + 1, key = actions.has(n);
          if (onlyKey && !key) return null;
          return <li key={n}><button type="button" onClick={() => jump(n)} ref={step === n ? active : undefined}
            aria-current={step === n ? 'step' : undefined} title={row.elapsed_ms === undefined ? undefined : elapsed(row.elapsed_ms)}>
            <span>{String(n).padStart(2, '0')}</span><Stone white={row.color === 2} /><b>{coordinate(row)}</b>
            <small>{row.elapsed_ms === undefined ? '' : elapsed(row.elapsed_ms)}</small>{key && <i aria-label="关键手" />}
          </button></li>;
        })}
      </ol>
      {source}
      {onlyKey && !actions.size && <p className={styles.hint}>该局没有命中关键手条件。</p>}
    </aside>
    <section className={styles.boardPanel} ref={boardPanel} aria-label="棋谱棋盘" tabIndex={0}>
      <div className={styles.versus}>
        <span title={names[0]}><Stone />{player(0)}</span><i>VS</i><span title={names[1]}>{player(1)}<Stone white /></span>
      </div>
      <div className={styles.boardFrame}>
        <CanvasBoard view={position} numbers={numbers} animate={state.player === 'game' || (manualStep === step && !beforeMove)} settle />
        <ReplayOverlay overlay={view.overlay} board={overlayBoard} side={side}
          choose={p => update({ focus: p, preview: [p], player: null })} hover={p => update({ hover: p })} />
      </div>
      <div className={styles.boardMeta}>
        <span>{beforeMove ? `第 ${step} 手前` : move ? `第 ${step} 手 · ${coordinate(move)} 落子后` : '开局局面'}
          {move && record.initial_moves.length > 0 && <small title="原档手数包含预置子">原档 {move.turn ?? step + record.initial_moves.length}</small>}
          {position.result && <b>{outcomes[position.result.outcome]}{reasons[position.result.reason] && ` · ${reasons[position.result.reason]}`}</b>}
          {view.overlay.preview?.length ? <small className={styles.previewTag}>虚线棋子 · 变化预览</small> : null}
        </span>
        <div><button type="button" aria-pressed={numbers} onClick={() => setNumbers(value => !value)}># 手数</button>
          <button type="button" onClick={toggleFullscreen} aria-label={fullscreen ? '退出全屏' : '全屏棋盘'}>{fullscreen ? '退出全屏' : '⛶'}</button></div>
      </div>
      {fullError && <p role="alert" className={styles.hint}>{fullError}</p>}
      <PlaybackControls index={step} limit={total} speed={state.speed} playing={state.player === 'game'} seek={jump} toggle={playGame} setSpeed={speed => update({ speed })} />
    </section>
    <aside className={styles.analysisRail} aria-label="决策与分析">
      <div className={styles.railHead}><h2>决策与分析</h2>{move && <span>{names[move.color - 1]}</span>}</div>
      <AnalysisPane key={step} store={store} view={view} move={move} teaching={teaching.result} error={teaching.error} offline={offline} before={before} step={step} setIndex={frame}
        playback={view.count > 1 && <PlaybackControls decision index={view.index} limit={view.count - 1} speed={state.analysisSpeed} playing={state.player === 'analysis'}
          seek={frame} toggle={playAnalysis} setSpeed={analysisSpeed => update({ analysisSpeed })} />} />
      {verified && study && <p className={styles.hint}>已核对历史棋局 ID、原手数和落子前局面。E7 路线经逐步合法性核验。</p>}
    </aside>
  </div>;
}
