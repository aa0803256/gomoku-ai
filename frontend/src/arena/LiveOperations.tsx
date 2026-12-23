import { useRef, useState } from 'react';
import { useStore } from 'zustand';
import { ArenaDialog } from './ArenaDialog';
import type { ArenaControls, ArenaStore } from './arenaStore';
import styles from './Arena.module.css';
import modal from './ArenaDialog.module.css';

export function LiveOperations({ store, controls }: { store: ArenaStore; controls?: ArenaControls }) {
  const archive = useStore(store, state => Boolean(state.archive));
  const tournament = useStore(store, state => state.snapshot?.tournament);
  const gameId = useStore(store, state => state.snapshot?.game?.game_id);
  const phase = useStore(store, state => state.snapshot?.game?.phase);
  const saveError = useStore(store, state => state.snapshot?.save_error);
  const connected = useStore(store, state => state.connection === 'online');
  const acknowledged = useStore(store, state => state.stoppingId === state.snapshot?.tournament?.tournament_id);
  const [target, setTarget] = useState<{ tournamentId: string; gameId: string; sequence: number }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);

  async function act(action: () => Promise<void>, onSuccess?: () => void) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError('');
    try { await action(); onSuccess?.(); }
    catch (error) { setError(error instanceof Error ? error.message : '请求失败，请核对赛事状态。'); }
    finally { lock.current = false; setPending(false); }
  }

  if (archive || !tournament) return null;
  const fixture = tournament.fixtures.find(item => item.game_id === gameId);
  const stopping = tournament.stop_requested || acknowledged;
  const canStop = tournament.status === 'RUNNING' && !tournament.source && tournament.kind !== 'human'
    && fixture && (phase === 'WAIT_READY' || phase === 'WAIT_MOVE');
  const canSave = Boolean(saveError && gameId && tournament.status === 'PAUSED_IO');
  const targetChanged = target && (!canStop || !connected || target.tournamentId !== tournament.tournament_id
    || target.gameId !== gameId || stopping);
  if (!canStop && !canSave && !target && tournament.status !== 'STOPPED' && !stopping) return null;

  return <div className={styles.liveActions}>
    {tournament.status === 'STOPPED' ? <p role="status">赛事已停止 · 当前局已保存</p>
      : stopping && tournament.status !== 'COMPLETED' ? <p role="status">本局后停止</p>
        : canStop && !stopping && <button type="button" disabled={!connected || !controls || pending} onClick={() => {
          setError(''); setTarget({ tournamentId: tournament.tournament_id, gameId: fixture.game_id, sequence: fixture.sequence });
        }}>本局结束后停止</button>}
    {canSave && <button type="button" disabled={!connected || !controls || pending}
      onClick={() => void act(() => controls!.retrySave(gameId!))}>{pending ? '正在保存…' : '重试保存棋谱'}</button>}
    {!target && error && <p className={modal.error} role="alert">{error}</p>}
    {target && <ArenaDialog title="本局结束后停止" locked={pending} close={() => { setTarget(undefined); setError(''); }}>{dismiss => <>
      <p className={modal.message}>裁判将继续进行第 {target.sequence} 场，并在保存本局棋谱后停止赛事。</p>
      {targetChanged && !pending && !error && <p className={modal.error} role="status">实况已变更，请核对后重新操作。</p>}
      {error && <p className={modal.error} role="alert">{error}</p>}
      <div className={modal.actions}><button onClick={dismiss} disabled={pending}>取消</button>
        <button disabled={pending || Boolean(targetChanged)} onClick={() => void act(() => controls!.stopAfterGame(target.tournamentId, target.gameId),
          () => setTarget(undefined))}>{pending ? '正在请求…' : '确认停止'}</button></div>
    </>}</ArenaDialog>}
  </div>;
}
