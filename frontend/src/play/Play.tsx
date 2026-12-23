import gsap from 'gsap';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useStore } from 'zustand';
import { ArenaDialog } from '../arena/ArenaDialog';
import { ArenaTopBar } from '../arena/ArenaTopBar';
import { DecisionSummary, Stone } from '../arena/Decisions';
import { decisionTelemetry } from '../arena/arenaTelemetry';
import { coordinate } from '../arena/playback';
import { isBusy, playerLabel } from '../arena/tournamentModel';
import arena from '../arena/Arena.module.css';
import modal from '../arena/ArenaDialog.module.css';
import { canPlace, humanFixture, playerResult } from './humanModel';
import type { ColorMode, Setup } from './humanModel';
import { createHumanStore, startHumanSession } from './humanSession';
import type { HumanSession } from './humanSession';
import { OpponentDialog } from './OpponentDialog';
import { PlayBoard } from './PlayBoard';
import styles from './Play.module.css';

const reasons: Record<string, string> = { FIVE: '成五', BOARD_FULL: '满盘', RESIGN: '认输', MOVE_TIMEOUT: '落子超时',
  ILLEGAL_MOVE: '非法落子', DISCONNECT: '选手断线', NO_READY: '未就绪', START_TIMEOUT: '就绪超时', BOTH_ABSENT: '双方缺席', ABSENT: '选手缺席' };

function useStoneSound(cue: number) {
  const context = useRef<AudioContext | null>(null);
  const last = useRef(cue);
  const [enabled, setEnabled] = useState(false);
  useEffect(() => () => { void context.current?.close(); context.current = null; }, []);
  useEffect(() => {
    if (last.current === cue) return;
    last.current = cue;
    const audio = context.current;
    if (!enabled || audio?.state !== 'running') return;
    const tone = audio.createOscillator(), volume = audio.createGain();
    const now = audio.currentTime;
    tone.type = 'triangle';
    tone.frequency.setValueAtTime(460, now);
    tone.frequency.exponentialRampToValueAtTime(128, now + .07);
    volume.gain.setValueAtTime(.001, now);
    volume.gain.linearRampToValueAtTime(.12, now + .006);
    volume.gain.exponentialRampToValueAtTime(.001, now + .085);
    tone.connect(volume).connect(audio.destination);
    tone.onended = () => { tone.disconnect(); volume.disconnect(); };
    tone.start(now); tone.stop(now + .09);
  }, [cue, enabled]);
  function toggle(value: boolean) {
    if (value) {
      try {
        context.current ??= new AudioContext();
        void context.current.resume().catch(() => setEnabled(false));
      } catch { return; }
    }
    setEnabled(value);
  }
  return { enabled, toggle };
}

export default function Play() {
  const [store] = useState(createHumanStore);
  const state = useStore(store);
  const [session, setSession] = useState<HumanSession>();
  const [setup, setSetup] = useState<Setup>({ opponent: '', mode: 'black' });
  const [configuring, showSetup] = useState(false);
  const [settled, setSettled] = useState(false);
  const [resigning, setResigning] = useState<string>();
  const [inspect, setInspect] = useState(false);
  const autoOpened = useRef(false);
  const setupLaunch = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const resultLabel = useRef<HTMLElement>(null);
  const transitioned = useRef<string>(null);
  const sound = useStoneSound(state.soundCue);
  const { match, connection, snapshot, players, pending, syncing, creating, uncertain } = state;
  const view = match?.view ?? null;
  const event = match?.event, game = match?.game;
  const fixture = humanFixture(event);
  const white = Boolean(fixture && fixture.white_id === fixture.human_id);
  const opponentId = fixture ? white ? fixture.black_id : fixture.white_id : undefined;
  const opponent = event?.players.find(player => player.player_id === opponentId);
  const name = opponentId && event ? playerLabel(opponentId, event.players) : '';
  const result = view?.result;
  const busy = isBusy(snapshot?.tournament);
  const conflicting = busy && snapshot?.tournament?.kind !== 'human';
  const ready = connection === 'online' && !syncing;
  const active = Boolean(game?.phase === 'WAIT_MOVE' && !result);
  const playable = ready && !pending && !creating && !configuring && !result && canPlace(game);
  const aiTurn = ready && active && !pending && !canPlace(game);
  const canResign = ready && active && !pending && !creating;
  const recentAi = view?.decisions[white ? 0 : 1];
  const aiWonByFive = result?.reason === 'FIVE' && result.outcome === (white ? 'BLACK_WIN' : 'WHITE_WIN')
    && recentAi === match?.entry?.moves.at(-1);
  const lastFour = match?.entry?.moves.slice(-4) ?? [];
  const info = decisionTelemetry(recentAi);
  const progress = aiTurn ? game?.progress : undefined;
  const liveMetric = opponent?.algo_tag === 'mcts' && progress?.simulations !== undefined ? `模拟 ${progress.simulations} 次`
    : opponent?.algo_tag === 'alphabeta' && progress?.depth !== undefined ? `深度 ${progress.depth} 层${progress.nodes === undefined ? '' : ` · ${progress.nodes} 个节点`}` : '';
  const historicalMetric = Boolean(recentAi && (opponent?.algo_tag === 'greedy' ? info.greedy.length
    : opponent?.algo_tag === 'mcts' ? info.branches.length || info.simulations !== undefined
      : info.depth !== undefined || info.nodes !== undefined || info.cutoffs !== undefined));
  const saveError = snapshot?.game?.game_id === view?.gameId ? snapshot?.save_error : null;
  const status = result ? playerResult(result, white) : syncing || connection === 'offline' ? '正在同步' : pending ? '确认中'
    : playable ? '轮到你' : aiTurn ? 'AI 思考中' : event && !result ? '准备开局' : conflicting ? '裁判忙碌' : '待开局';
  const summary = result ? `第 ${view.step} 手 · ${result.reason === 'FIVE' && view.lastMove ? coordinate(view.lastMove) + ' ' : ''}${reasons[result.reason] ?? result.reason}`
    : game?.turn ? `第 ${game.turn} 手` : '';

  useLayoutEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }); }, []);
  useEffect(() => {
    const control = startHumanSession(store);
    setSession(control);
    return control.dispose;
  }, [store]);
  useEffect(() => {
    if (!ready || !snapshot || autoOpened.current) return;
    if (match) autoOpened.current = true;
    else if (!busy) { autoOpened.current = true; setupLaunch.current?.focus({ preventScroll: true }); showSetup(true); }
  }, [ready, snapshot, match, busy]);
  useEffect(() => {
    if (configuring && match && !result && !creating && !settled && !uncertain && busy) showSetup(false);
  }, [configuring, match, result, creating, settled, uncertain, busy]);
  useLayoutEffect(() => {
    if (!view?.gameId || configuring || transitioned.current === view.gameId || !frame.current) return;
    transitioned.current = view.gameId;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timeline = gsap.timeline().fromTo(frame.current.querySelector('[data-play-panel]'), { opacity: .64, y: 6 }, { opacity: 1, y: 0, duration: .27, clearProps: 'opacity,transform' });
    return () => { timeline.revert(); };
  }, [view?.gameId, configuring]);
  useLayoutEffect(() => {
    if (!result || !resultLabel.current || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const tween = gsap.fromTo(resultLabel.current, { opacity: .2, y: 6 }, { opacity: 1, y: 0, duration: .36, delay: result.reason === 'FIVE' ? .11 : 0, ease: 'power2.out', clearProps: 'opacity,transform' });
    return () => { tween.revert(); };
  }, [result]);

  const firstOnline = players.find(player => player.online)?.player_id ?? '';
  const chosen = setup.opponent || firstOnline;
  const openingSetup = uncertain?.setup ?? { ...setup, opponent: chosen };
  function reopen() { store.setState({ error: '' }); setSettled(false); showSetup(true); }
  async function start(options: Setup) {
    if (await session?.create(options)) {
      setSetup(options);
      setInspect(false);
      setSettled(true);
    }
  }
  function nextGame() {
    if (!opponentId) return;
    const remembered = sessionStorage.getItem('gomoku-human-setup:' + event?.tournament_id) as ColorMode | null;
    void start({ opponent: opponentId, mode: remembered ?? (white ? 'white' : 'black') });
  }
  const blackLabel = fixture ? white ? name : '你' : '', whiteLabel = fixture ? white ? '你' : name : '';

  return <div className={arena.room} ref={frame}>
    <ArenaTopBar connection={connection} />
    <main className={`${arena.arena} ${styles.play}`}>
      <header className={`${arena.heading} ${styles.heading}`}>
        <h1>人机对战</h1>
        {fixture && <div className={`${arena.versus} ${styles.versus}`} aria-label="黑白对阵">
          <div><Stone /><span title={blackLabel}>{blackLabel}</span></div><em>VS</em><div><span title={whiteLabel}>{whiteLabel}</span><Stone white /></div>
        </div>}
      </header>
      <div className={styles.layout}>
        <aside className={styles.players} aria-label="双方选手">
          {fixture && <>
            <div className={styles.seat} data-active={playable}><Stone white={white} /><strong>你</strong><small>{white ? '执白' : '执黑'}</small></div>
            <div className={styles.seat} data-active={aiTurn} data-ai><Stone white={!white} /><strong title={name}>{name}</strong><small>{white ? '执黑' : '执白'}</small></div>
            {recentAi && <dl className={styles.metrics}><div><dt>最近落子</dt><dd>{coordinate(recentAi)}</dd></div>
              {recentAi.elapsed_ms !== undefined && <div><dt>思考用时</dt><dd>{recentAi.elapsed_ms ? `${recentAi.elapsed_ms} ms` : '<1 ms'}</dd></div>}
              {(aiWonByFive || info.tactic) && <div><dt>决策原因</dt><dd>{aiWonByFive ? '直接成五' : info.tactic}</dd></div>}</dl>}
            {(historicalMetric || liveMetric) && <>
              <button className={styles.inspect} type="button" role="switch" aria-checked={inspect} onClick={() => setInspect(value => !value)}>
                AI 思考透视 <i aria-hidden="true" />
              </button>
              {inspect && <div className={styles.inspectPanel}>
                {liveMetric && <p>本手 · {liveMetric}</p>}
                {historicalMetric && recentAi && <><p>上一手 · {coordinate(recentAi)}</p><DecisionSummary algorithm={opponent?.algo_tag} move={recentAi} /></>}
              </div>}
            </>}
          </>}
        </aside>
        <PlayBoard view={view} white={white} playable={playable} settle={state.animatedStep} hideBoard={!view}
          sound={sound.enabled} setSound={sound.toggle} move={point => { if (view) void session?.action(point, view.gameId); }}
          canResign={canResign} resign={() => setResigning(view?.gameId)} />
        <section className={styles.status} aria-label="当前回合" data-result={result ? status === '你赢了' ? 'win' : status === '你输了' ? 'loss' : 'neutral' : undefined}>
          <strong ref={resultLabel} data-testid="play-status" data-turn={playable ? 'human' : aiTurn ? 'ai' : ''} role="status">{status}</strong>
          {summary && <p>{summary}</p>}
          {conflicting && !result && <a href="/arena">查看当前赛事</a>}
          {!match && !conflicting && <button ref={setupLaunch} className={styles.start} disabled={!ready} onClick={reopen}>选择对手</button>}
          {state.error && !configuring && <p className={styles.error} role="alert">{state.error}</p>}
        </section>
        <aside className={styles.history} aria-label="对局记录">
          {!!lastFour.length && <><h2>最近棋步</h2><ol aria-label="最近四手">{lastFour.map((move, index) =>
            <li key={coordinate(move)}><span>{String(move.turn ?? (view!.step - lastFour.length + index + 1)).padStart(2, '0')}</span>
              <Stone white={move.color === 2} /><b>{coordinate(move)}</b></li>)}</ol></>}
          {result && <div className={styles.finishActions}>
            {saveError && <><p role="alert">{saveError}</p><button disabled={!ready || state.saving} onClick={() => void session?.retrySave(view.gameId)}>
              {state.saving ? '正在保存…' : '重试保存棋谱'}</button></>}
            {fixture?.record_saved && <>
              <button className={styles.start} disabled={!ready || busy || creating || Boolean(uncertain)} onClick={nextGame}>{creating ? '正在开局…' : '再来一局'}</button>
              <Link to={`/replay?game=${encodeURIComponent(view.gameId)}&step=${view.step}`}>复盘本局</Link>
              <button className={styles.reselect} disabled={!ready || creating || busy && !uncertain} onClick={reopen}>{uncertain ? '核对对局' : '再选对手'}</button>
            </>}
          </div>}
        </aside>
      </div>
    </main>
    {configuring && <OpponentDialog players={players} setup={openingSetup} update={next => { setSetup(next); store.setState({ error: '' }); }}
      close={() => { showSetup(false); setSettled(false); }} ready={ready} busy={busy} pending={creating}
      error={state.error} uncertain={Boolean(uncertain)} settled={settled} reload={() => void session?.reloadPlayers()} start={() => void start(openingSetup)} />}
    {resigning && <ArenaDialog title="确认认输" close={() => setResigning(undefined)}>{dismiss => <>
      <p className={modal.message}>认输后将结束本局，并由裁判记录结果。</p>
      <div className={modal.actions}><button onClick={dismiss}>取消</button><button disabled={!canResign || view?.gameId !== resigning}
        onClick={() => { void session?.action(null, resigning); setResigning(undefined); }}>确认认输</button></div>
    </>}</ArenaDialog>}
  </div>;
}
