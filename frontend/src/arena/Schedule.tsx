import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import { useStore } from 'zustand';
import { ArenaDialog } from './ArenaDialog';
import type { ArenaControls, ArenaStore } from './arenaStore';
import { Stone } from './Decisions';
import type { View } from './playback';
import type { Tournament } from './protocol';
import { isBusy, playerLabel, standings } from './tournamentModel';
import styles from './Arena.module.css';
import modal from './ArenaDialog.module.css';

export const outcomes = { BLACK_WIN: '黑方胜', WHITE_WIN: '白方胜', DRAW: '和棋', NO_CONTEST: '未开赛' };
const phaseText = { QUEUED: '待开始', WAIT_READY: '就绪中', WAIT_MOVE: '进行中', FINISHED: '已结束', INTERRUPTED: '中断' };

export function Fold({ title, className, children, detailsRef }: {
  title: string; className: string; children: ReactNode; detailsRef?: Ref<HTMLDetailsElement>;
}) {
  const query = '(min-width: 801px)';
  const [open, setOpen] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setOpen(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return <details ref={detailsRef} className={className} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{title}</summary>{children}
  </details>;
}

const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
function Results({ tournament }: { tournament?: Tournament | null }) {
  return tournament ? <ul className={styles.standings} aria-label="赛事成绩">{standings(tournament).map(row =>
    <li key={row.id} data-player={row.id}>
      <div><strong>{row.name}</strong><b aria-label="胜率">{row.rate === null ? '—' : percent.format(row.rate)}</b></div>
      <small>{row.wins} 胜　{row.draws} 和　{row.losses} 负</small>
      <span className={styles.rate} aria-hidden="true"><i style={{ width: (row.rate ?? 0) * 100 + '%' }} /></span>
    </li>)}</ul> : <p className={styles.details}>暂无赛事成绩</p>;
}

type Tab = 'fixtures' | 'standings';
export type ScheduleHandle = { reveal: () => void };
export function Schedule({ store, controls, tournament, view, sequence, handle, actions }: {
  store: ArenaStore; controls?: ArenaControls; tournament?: Tournament | null; view: View | null; sequence?: number;
  handle: Ref<ScheduleHandle>; actions?: ReactNode;
}) {
  const archive = useStore(store, state => state.archive);
  const history = useStore(store, state => state.history);
  const error = useStore(store, state => state.historyError);
  const connected = useStore(store, state => state.connection === 'online');
  const busy = useStore(store, state => isBusy(state.snapshot?.tournament));
  const [tab, setTab] = useState<Tab>('fixtures');
  const [navigation, setNavigation] = useState(0);
  const [hide, setHide] = useState<string>();
  const [hiding, setHiding] = useState(false);
  const [hideError, setHideError] = useState('');
  const details = useRef<HTMLDetailsElement>(null);
  const currentRow = useRef<HTMLLIElement>(null);
  const scheduleTab = useRef<HTMLButtonElement>(null);
  const standingsTab = useRef<HTMLButtonElement>(null);
  useImperativeHandle(handle, () => ({ reveal() {
    if (details.current) details.current.open = true;
    setTab('fixtures');
    setNavigation(value => value + 1);
  } }), []);
  useLayoutEffect(() => {
    if (!navigation) return;
    const focus = currentRow.current ?? scheduleTab.current;
    focus?.focus({ preventScroll: true });
    focus?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }, [navigation]);

  async function hideSelected() {
    if (!hide || hiding || !controls) return;
    setHiding(true);
    try { await controls.hideHistory(hide); setHide(undefined); }
    catch (error) { setHideError(error instanceof Error ? error.message : '无法隐藏赛事'); }
    finally { setHiding(false); }
  }
  const canHide = connected && !busy && Boolean(archive?.tournament && !archive.tournament.source);
  return <div id="arena-schedule">
    <Fold title="赛程与成绩" className={styles.schedule} detailsRef={details}>
      <div className={styles.tabs} role="tablist" aria-label="赛事视图" data-tab={tab}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Home' ? 'fixtures' : event.key === 'End' ? 'standings' : tab === 'fixtures' ? 'standings' : 'fixtures';
          setTab(next);
          (next === 'fixtures' ? scheduleTab : standingsTab).current?.focus({ preventScroll: true });
        }}>
        <button ref={scheduleTab} id="tab-fixtures" type="button" role="tab" aria-selected={tab === 'fixtures'}
          aria-controls="panel-fixtures" tabIndex={tab === 'fixtures' ? 0 : -1} onClick={() => setTab('fixtures')}>赛程</button>
        <button ref={standingsTab} id="tab-standings" type="button" role="tab" aria-selected={tab === 'standings'}
          aria-controls="panel-standings" tabIndex={tab === 'standings' ? 0 : -1} onClick={() => setTab('standings')}>成绩</button>
      </div>
      <div id="panel-fixtures" role="tabpanel" aria-labelledby="tab-fixtures" hidden={tab !== 'fixtures'}>
        {tournament ? <ol className={styles.fixtures}>
          {tournament.fixtures.map(fixture => {
            const current = fixture.game_id === view?.gameId;
            const passed = archive || (sequence !== undefined && fixture.sequence < sequence);
            const known = current ? view?.result : passed ? fixture.result : null;
            const phase = known ? outcomes[known.outcome] : passed || fixture.phase !== 'FINISHED' ? phaseText[fixture.phase] : current ? '观战中' : '待观看';
            const black = playerLabel(fixture.black_id, tournament.players);
            const white = playerLabel(fixture.white_id, tournament.players);
            const content = <>
              <span className={styles.fixtureNumber}>{String(fixture.sequence).padStart(2, '0')}</span>
              <span className={styles.fixturePlayers}><span><Stone />{black}</span><i>/</i><span><Stone white />{white}</span></span>
              <small className={styles.fixtureOutcome} data-known={Boolean(known)}>{phase}</small>
            </>;
            return <li key={fixture.game_id} ref={current ? currentRow : undefined} tabIndex={current ? -1 : undefined}
              data-current={current} data-finished={current && Boolean(view?.result)} aria-current={current ? 'step' : undefined} title={phase}>
              {archive && (fixture.record_saved || fixture.draft)
                ? <button onClick={() => controls?.changeArchive(tournament.tournament_id, fixture.game_id)}
                  aria-label={'查看第 ' + fixture.sequence + ' 场终盘，' + black + ' 对 ' + white}>{content}</button>
                : <div>{content}</div>}
            </li>;
          })}
        </ol> : <p className={styles.details}>暂无赛事</p>}
      </div>
      <div id="panel-standings" role="tabpanel" aria-labelledby="tab-standings" hidden={tab !== 'standings'}>
        <Results tournament={tournament} />
      </div>
      {actions}
      <div className={styles.historyRow}>
        <label className={styles.history}>查看赛事
          <select value={archive?.key ?? ''} onChange={event => controls?.changeArchive(event.target.value)}>
            <option value="">当前赛事 · 实况</option>
            {history.map(item => <option key={item.tournament_id} value={item.tournament_id}>
              {item.source ?? item.created_at.slice(0, 16).replace('T', ' ')} · {item.completed_count}/{item.fixture_count} 场
            </option>)}
          </select>
        </label>
        {canHide && <details className={styles.historyMenu}>
          <summary aria-label="存档操作">···</summary>
          <button type="button" onClick={() => { setHideError(''); setHide(archive!.key); }}>隐藏此赛事</button>
        </details>}
      </div>
      {error && <p className={styles.details}>{error}</p>}
      {hide && <ArenaDialog title="隐藏此赛事" locked={hiding} close={() => setHide(undefined)}>{dismiss => <>
        <p className={modal.message}>此赛事将从本机历史列表隐藏，原始棋谱仍保存在磁盘。隐藏后，现有复盘链接将无法读取该赛事棋谱。</p>
        {hideError && <p className={modal.error} role="alert">{hideError}</p>}
        <div className={modal.actions}><button onClick={dismiss} disabled={hiding}>取消</button>
          <button onClick={() => void hideSelected()} disabled={hiding}>{hiding ? '正在隐藏…' : '确认隐藏'}</button></div>
      </>}</ArenaDialog>}
    </Fold>
  </div>;
}
