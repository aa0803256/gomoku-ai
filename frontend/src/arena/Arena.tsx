import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArenaTopBar } from './ArenaTopBar';
import { useStore } from 'zustand';
import { createArenaStore, startArena } from './arenaStore';
import type { ArenaControls, ArenaStore } from './arenaStore';
import { CanvasBoard } from './CanvasBoard';
import { Decision, Stone } from './Decisions';
import { advance, coordinate, speeds } from './playback';
import type { Speed, View } from './playback';
import type { Fixture } from './protocol';
import { Fold, Schedule, outcomes } from './Schedule';
import type { ScheduleHandle } from './Schedule';
import { isBusy, playerLabel as label } from './tournamentModel';
import { CreateTournament } from './CreateTournament';
import { LiveOperations } from './LiveOperations';
import styles from './Arena.module.css';

const reasons: Partial<Record<string, string>> = {
  BOARD_FULL: '满盘', MOVE_TIMEOUT: '落子超时', ILLEGAL_MOVE: '非法落子',
  DISCONNECT: '选手断线', START_TIMEOUT: '就绪超时', ABSENT: '选手缺席',
  BOTH_ABSENT: '双方缺席', NO_READY: '双方未就绪', RESIGN: '认输',
};
function Clock({ remaining, turn }: { remaining: number; turn: number | null }) {
  const [display, setDisplay] = useState(remaining);
  useEffect(() => {
    const end = performance.now() + remaining;
    const update = () => {
      const milliseconds = Math.max(0, end - performance.now());
      setDisplay(milliseconds);
      if (!milliseconds) clearInterval(timer);
    };
    const timer = setInterval(update, 100);
    update();
    return () => clearInterval(timer);
  }, [remaining, turn]);
  return <span className={styles.clock}>裁判剩余 {(display / 1000).toFixed(1)} s</span>;
}

function ArenaHeading({ black, white, fixture, total, status, tone, thinking, upcoming, create }: {
  black: string; white: string; fixture?: Fixture; total?: number; status: string; tone: string;
  thinking?: 'black' | 'white'; upcoming: boolean; create?: React.ReactNode;
}) {
  const versus = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = versus.current;
    if (!row) return;
    const fit = () => {
      row.style.removeProperty('--fitted-name');
      let scale = 1;
      for (const seat of row.querySelectorAll<HTMLElement>('[data-seat]')) {
        const name = seat.querySelector('span')!;
        const stone = seat.querySelector('i')!;
        const free = seat.clientWidth - stone.offsetWidth - parseFloat(getComputedStyle(seat).columnGap);
        scale = Math.min(scale, Math.max(1, free) / Math.max(1, name.getBoundingClientRect().width));
      }
      row.style.setProperty('--fitted-name', (Math.floor(scale * parseFloat(getComputedStyle(row).fontSize) * 10) / 10) + 'px');
    };
    const resize = new ResizeObserver(fit);
    resize.observe(row);
    document.fonts.addEventListener('loadingdone', fit);
    fit();
    return () => { resize.disconnect(); document.fonts.removeEventListener('loadingdone', fit); };
  }, [black, white]);
  return (
    <div className={styles.heading}>
      <h1><span className={styles.srOnly}>实时</span>竞技场</h1>
      {fixture ? <div ref={versus} className={styles.versus} data-testid="arena-versus">
        <div data-seat="black" data-thinking={thinking === 'black'}><Stone /><span>{black}</span></div>
        <em>VS</em>
        <div data-seat="white" data-thinking={thinking === 'white'}><span>{white}</span><Stone white /></div>
      </div> : <p className={styles.waitingTitle}>等待棋手入局</p>}
      <div className={styles.matchMeta} data-tone={tone}>
        <div className={styles.matchMetaTop}><strong data-testid="arena-match-status">{status}</strong>{create}</div>
        {fixture && <span data-testid="arena-live-fixture">{upcoming ? '下一场 · ' : ''}第 {fixture.sequence} 场 / 共 {total} 场</span>}
      </div>
    </div>
  );
}

function MatchSummary({ store, controls, view, black, white }: {
  store: ArenaStore; controls?: ArenaControls; view: View | null; black: string; white: string;
}) {
  const paused = useStore(store, state => !state.archive && state.paused);
  const waiting = useStore(store, state => state.waiting);
  const archive = useStore(store, state => state.archive);
  const connected = useStore(store, state => state.connection === 'online');
  const game = useStore(store, state => state.archive ? null : state.snapshot?.game);
  const last = view?.lastMove;
  const result = view?.result;
  const inView = connected && !paused && view && game?.game_id === view.gameId && game.phase !== 'FINISHED';
  const winner = result?.outcome === 'BLACK_WIN' ? black : result?.outcome === 'WHITE_WIN' ? white : undefined;
  const progress = inView ? game.progress : undefined;
  return (
    <section className={styles.matchSummary} aria-label="本局状态">
      {result ? <div key={view.gameId} className={styles.result}>
        <strong data-testid="arena-result">{outcomes[result.outcome]}</strong>
        <p>{winner && <>{winner} · </>}第 <b>{view.totalPlaced}</b> 手</p>
        <small>{result.reason === 'FIVE' && last ? coordinate(last) + ' 成五' : reasons[result.reason] ?? result.reason}</small>
      </div> : view ? <>
        <h2 className={styles.ruleHeading}>本局</h2>
        <div className={styles.turnCount}>第 <strong>{view?.totalPlaced ?? '—'}</strong> 手</div>
        <p className={styles.latest} data-testid="arena-last">最新 {last ? (last.color === 1 ? '黑 ' : '白 ') + coordinate(last) : '—'}</p>
        {inView && game.current_player_id && <p className={styles.details}>
          {game.current_player_id === view.blackId ? black : white} 执子
          {game.turn !== null && ' · 裁判第 ' + game.turn + ' 手'}
          {progress?.simulations !== undefined ? ' · 模拟 ' + progress.simulations + ' 次'
            : progress?.depth !== undefined ? ' · 搜索 ' + progress.depth + ' 层' : ''}
        </p>}
      </> : <h2 className={styles.ruleHeading}>{archive ? '棋谱' : '本局尚未开赛'}</h2>}
      <div className={styles.cursor} data-testid="arena-cursor" data-paused={paused}>
        {archive ? archive.error ?? (archive.pending ? '正在读取棋谱…'
          : view ? (result ? '存档终盘' : '中断棋局 · 已保存局面') : '暂无已保存棋谱')
          : paused || waiting ? <><span>待播 <b>{waiting}</b> 手</span>
            <button onClick={controls?.chase}>追上实况</button></>
          : inView && game.remaining_ms !== null ? <Clock remaining={game.remaining_ms} turn={game.turn} />
          : null}
      </div>
    </section>
  );
}

function BoardPanel({ store, controls, view, replayable, revealSchedule }: {
  store: ArenaStore; controls?: ArenaControls; view: View | null; replayable: boolean; revealSchedule: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const archive = useStore(store, state => Boolean(state.archive));
  const paused = useStore(store, state => state.paused);
  const speed = useStore(store, state => state.speed);
  const realtime = useStore(store, state => state.realtime);
  const numbers = useStore(store, state => state.showNumbers);
  const animate = !archive;
  const settle = useStore(store, state => !state.realtime && !state.paused && state.waiting <= 1);
  const canStep = useStore(store, state => Boolean(advance(state.ledger, state.visible)));
  useEffect(() => {
    const update = () => setExpanded(document.fullscreenElement === panel.current);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await panel.current?.requestFullscreen();
      setFullscreenError(false);
    } catch { setFullscreenError(true); }
  }
  const review = view?.result && replayable;
  return (
    <section ref={panel} className={styles.boardPanel} aria-label="对局棋盘" data-arena-entry="board">
      <CanvasBoard view={view} numbers={numbers} animate={animate} settle={settle} />
      <div className={styles.controls} aria-label="观战控制">
        {!archive && <>
          <button disabled={!view} onClick={controls?.togglePause}><i aria-hidden="true" data-icon={paused ? 'play' : 'pause'} />{paused ? '继续' : '暂停'}</button>
          <button disabled={!canStep} onClick={controls?.step}><i aria-hidden="true" data-icon="play" />单步</button>
          <div className={styles.speedControl}><select aria-label="播放倍速" value={speed} disabled={realtime}
            onChange={event => controls?.setSpeed(Number(event.target.value) as Speed)}>
            {speeds.map(value => <option key={value} value={value}>{value}×</option>)}
          </select></div>
          <label><input type="checkbox" checked={realtime} onChange={event => controls?.setRealtime(event.target.checked)} /><i aria-hidden="true">◉</i>实时</label>
        </>}
        <label><input type="checkbox" checked={numbers} onChange={event => controls?.showNumbers(event.target.checked)} /><i aria-hidden="true">#</i>显示手数</label>
        {document.fullscreenEnabled && <button className={styles.fullscreen} onClick={() => void fullscreen()}
          title={expanded ? '退出全屏' : '全屏观战'} aria-label={expanded ? '退出全屏' : '全屏观战'}>⛶</button>}
      </div>
      {review && <div className={styles.resultActions}>
        <Link to={'/replay?game=' + encodeURIComponent(view.gameId) + '&step=' + view.step}>复盘本局</Link>
        <button type="button" onClick={revealSchedule}>查看赛程</button>
      </div>}
      {fullscreenError && <p className={styles.notice} role="status">当前浏览器无法进入全屏</p>}
    </section>
  );
}

export default function Arena() {
  const [store] = useState(createArenaStore);
  const room = useRef<HTMLDivElement>(null);
  const arrived = useRef<string>(null);
  const schedule = useRef<ScheduleHandle>(null);
  const [controls, setControls] = useState<ArenaControls>();
  const [createOpen, setCreateOpen] = useState(false);
  const liveBusy = useStore(store, state => isBusy(state.snapshot?.tournament));
  const created = useStore(store, state => state.createdId);
  const unresolved = useStore(store, state => Boolean(state.pendingCreation));
  const archive = useStore(store, state => state.archive);
  const view = useStore(store, state => state.archive ? state.archive.game ?? null : state.visible);
  const tournament = useStore(store, state => state.archive ? state.archive.tournament : state.snapshot?.tournament);
  const online = useStore(store, state => state.players);
  const liveGame = useStore(store, state => state.snapshot?.game);
  const connection = useStore(store, state => state.connection);
  const connected = connection === 'online';
  const paused = useStore(store, state => !state.archive && state.paused);
  const message = useStore(store, state => state.connectionMessage ?? state.snapshot?.save_error);
  const fixture = tournament?.fixtures.find(item => item.game_id === view?.gameId);
  const next = !view && !archive && tournament?.status === 'RUNNING'
    ? tournament.fixtures.find(item => item.phase === 'QUEUED' || item.phase === 'WAIT_READY') : undefined;
  const roster = tournament?.players ?? online;
  const black = label(view?.blackId, roster), white = label(view?.whiteId, roster);
  const thinking = connected && !paused && !archive && !view?.result && liveGame?.phase === 'WAIT_MOVE' && view && liveGame.game_id === view.gameId
    ? liveGame.current_player_id === view.blackId ? 'black' : liveGame.current_player_id === view.whiteId ? 'white' : undefined : undefined;
  const status = archive ? '赛事存档' : view?.result ? '本局结束' : paused ? '观战已暂停' : view ? '进行中' : '等待比赛';
  const tone = view?.result ? 'finished' : paused ? 'paused' : view ? 'live' : 'idle';
  const entrance = created && !createOpen && !archive && view && tournament?.tournament_id === created ? created : null;
  useLayoutEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }); }, []);
  useLayoutEffect(() => {
    if (!entrance || arrived.current === entrance || !room.current) return;
    arrived.current = entrance;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    if (motion.matches) return;
    const board = room.current.querySelector('[data-arena-entry="board"]');
    const seats = room.current.querySelectorAll('[data-seat]');
    const animations = [...seats].map((seat, index) => {
      const movement = index === 0 ? -8 : 8;
      const animation = seat.animate([{ opacity: .35, transform: `translateX(${movement}px)` }, { opacity: 1, transform: 'none' }],
        { duration: 350, delay: 44 + 34 * index, fill: 'backwards', easing: 'ease-out' });
      animation.id = 'arena-created-seat';
      return animation;
    });
    if (board) {
      const animation = board.animate([{ opacity: .76, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
        { duration: 440, easing: 'cubic-bezier(.2,.75,.25,1)' });
      animation.id = 'arena-created-board';
      animations.push(animation);
    }
    const cancel = () => animations.forEach(animation => animation.cancel());
    motion.addEventListener('change', cancel);
    return () => { motion.removeEventListener('change', cancel); cancel(); };
  }, [entrance]);
  useEffect(() => {
    const session = startArena(store);
    setControls(session);
    return session.dispose;
  }, [store]);
  return (
    <div ref={room} className={styles.room} data-state={tone}>
      <ArenaTopBar connection={connection} />
      <main className={styles.arena}>
        <ArenaHeading black={next ? label(next.black_id, roster) : black} white={next ? label(next.white_id, roster) : white} fixture={fixture ?? next}
          total={tournament?.fixtures.length} status={status} tone={tone} thinking={thinking} upcoming={Boolean(next)}
          create={(!liveBusy || unresolved) && <button type="button" className={styles.create} disabled={!connected || !controls}
            onClick={() => setCreateOpen(true)}><i aria-hidden="true">＋</i> {unresolved ? '核对创建' : '新建赛事'}</button>} />
        {message && <p className={styles.notice} role="status">{message}</p>}
        <div className={styles.layout}>
          {view ? <Fold title="双方决策" className={styles.telemetry}>
            <Decision name={black} algorithm={roster.find(player => player.player_id === view.blackId)?.algo_tag} move={view.decisions[0]} finished={Boolean(view.result)}
              winning={view.result?.reason === 'FIVE' && view.result.outcome === 'BLACK_WIN'} />
            <Decision name={white} algorithm={roster.find(player => player.player_id === view.whiteId)?.algo_tag} move={view.decisions[1]} finished={Boolean(view.result)}
              winning={view.result?.reason === 'FIVE' && view.result.outcome === 'WHITE_WIN'} white />
          </Fold> : <aside className={styles.telemetry}>
            <section className={styles.roster} aria-label="在线选手">
              <h2 className={styles.ruleHeading}>在线选手</h2>
              {connected && online.some(player => player.online)
                ? <ul>{online.filter(player => player.online).map(player => <li key={player.player_id}>{label(player.player_id, online)}</li>)}</ul>
                : <p className={styles.details}>{connected ? '暂无在线选手' : '等待实况连接'}</p>}
            </section>
          </aside>}
          <BoardPanel store={store} controls={controls} view={view} replayable={Boolean(fixture?.record_saved)} revealSchedule={() => schedule.current?.reveal()} />
          <aside className={styles.right} aria-label="赛事信息">
            <MatchSummary store={store} controls={controls} view={view} black={black} white={white} />
            <Schedule handle={schedule} store={store} controls={controls} view={view} tournament={tournament} sequence={fixture?.sequence}
              actions={<LiveOperations store={store} controls={controls} />} />
          </aside>
        </div>
      </main>
      {createOpen && controls && <CreateTournament store={store} controls={controls} close={() => setCreateOpen(false)} />}
    </div>
  );
}
