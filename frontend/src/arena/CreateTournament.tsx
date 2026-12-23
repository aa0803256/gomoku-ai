import { useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useStore } from 'zustand';
import { ArenaDialog } from './ArenaDialog';
import type { ArenaControls, ArenaStore } from './arenaStore';
import { arenaApi } from './protocol';
import type { Opening, Player } from './protocol';
import { isBusy, playerLabel, roundRobin } from './tournamentModel';
import { TournamentPreview } from './TournamentPreview';
import styles from './ArenaDialog.module.css';

function MiniBoard({ opening }: { opening: Opening }) {
  const moves = opening.initial_moves;
  return moves ? <span className={styles.miniBoard} aria-hidden="true" data-opening={opening.opening_id}>
    {[[3, 3], [11, 3], [7, 7], [3, 11], [11, 11]].map(([x, y]) =>
      <i className={styles.star} key={x + ',' + y} style={{ left: `${6 + x * 88 / 14}%`, top: `${6 + y * 88 / 14}%` }} />)}
    {moves.map(({ x, y }, i) => <i key={x + ',' + y} className={styles.miniStone}
      data-x={x} data-y={y} data-ply={i + 1} data-white={Boolean(i % 2)}
      style={{ left: `${6 + x * 88 / 14}%`, top: `${6 + y * 88 / 14}%`,
        '--drop-delay': `${i * Math.min(42, 130 / (moves.length - 1))}ms` } as CSSProperties} />)}
  </span> : <span className={styles.openingCount}>{opening.move_count} 手</span>;
}

function NumberField({ label, unit, value, update, min, max, step, defaultValue, required, disabled }: {
  label: string; unit?: string; value: string; update: (value: string) => void; min: number; max: number;
  step: number; defaultValue: number; required?: boolean; disabled: boolean;
}) {
  const id = useId();
  const number = value === '' || !Number.isSafeInteger(Number(value)) ? defaultValue : Number(value);
  const adjust = (delta: number) => update(String(Math.min(max, Math.max(min, number + delta))));
  return <div className={styles.numberField}>
    <label htmlFor={id}>{label}</label>
    <div className={styles.stepper}>
      <input id={id} required={required} type="number" min={min} max={max} step="1" value={value} disabled={disabled}
        onChange={event => update(event.target.value)} />
      <div className={styles.stepButtons}>
        <button type="button" aria-label={`增加${label}`} disabled={disabled || number >= max} onClick={() => adjust(step)}>+</button>
        <button type="button" aria-label={`减少${label}`} disabled={disabled || number <= min} onClick={() => adjust(-step)}>−</button>
      </div>
    </div>
    {unit && <small>{unit}</small>}
  </div>;
}

export function CreateTournament({ store, controls, close }: { store: ArenaStore; controls: ArenaControls; close: () => void }) {
  const connected = useStore(store, state => state.connection === 'online');
  const busy = useStore(store, state => isBusy(state.snapshot?.tournament));
  const online = useStore(store, state => state.snapshot ? state.players : null);
  const unresolved = useStore(store, state => state.pendingCreation);
  const [catalog, setCatalog] = useState<{ players: Player[]; openings: Opening[] }>();
  const [selectedPlayers, setSelectedPlayers] = useState<string[]>(() => unresolved?.options.player_ids ?? []);
  const [selectedOpenings, setSelectedOpenings] = useState<string[]>(() => unresolved?.options.opening_ids ?? ['empty']);
  const [timeout, setTimeoutValue] = useState(() => String(unresolved?.options.timeout_ms ?? 2000));
  const [seed, setSeed] = useState(() => String(unresolved?.options.base_seed ?? 1));
  const [pending, setPending] = useState(false);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState('');
  const [load, setLoad] = useState(0);
  const lock = useRef(false);
  const hasDefaults = useRef(Boolean(unresolved));

  useEffect(() => {
    const lifetime = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(6000)]);
    void Promise.all([arenaApi.players(signal), arenaApi.openings(signal)]).then(([players, openings]) => {
      if (lifetime.signal.aborted) return;
      setCatalog({ players, openings });
      if (!hasDefaults.current) {
        hasDefaults.current = true;
        const current = store.getState();
        setSelectedPlayers((current.snapshot ? current.players : players).filter(player => player.online).map(player => player.player_id));
      }
    }).catch(error => { if (!lifetime.signal.aborted) setError(error instanceof Error ? error.message : '无法读取选手和开局。'); });
    return () => lifetime.abort();
  }, [load, store]);

  const players = online ?? catalog?.players ?? [];
  const openings = catalog?.openings ?? [];
  // Form order determines the server's pairing and seed order, independent of click order.
  const playerIds = players.filter(player => player.online && selectedPlayers.includes(player.player_id)).map(player => player.player_id);
  const openingIds = openings.filter(opening => selectedOpenings.includes(opening.opening_id)).map(opening => opening.opening_id);
  const unavailable = selectedPlayers.filter(id => !playerIds.includes(id));
  const schedule = roundRobin(playerIds, openingIds);
  const openingName = (id: string) => openings.find(opening => opening.opening_id === id)?.name ?? id;
  const valid = Number.isSafeInteger(Number(timeout)) && Number(timeout) > 0 && Number.isInteger(Number(seed))
    && Number(seed) >= 0 && Number(seed) < 2 ** 32;
  const canStart = Boolean(catalog) && connected && !busy && !unavailable.length && schedule.length > 0 && valid;
  const formLocked = pending || started || Boolean(unresolved);
  const toggle = (list: string[], id: string) => list.includes(id) ? list.filter(item => item !== id) : [...list, id];

  async function submit() {
    if (lock.current || started || (!unresolved && !canStart)) return;
    lock.current = true;
    setPending(true);
    setError('');
    try {
      const created = unresolved ? await controls.checkCreation() : await controls.createTournament({
        player_ids: playerIds, opening_ids: openingIds, timeout_ms: Number(timeout), base_seed: seed === '' ? 1 : Number(seed),
      });
      if (created) setStarted(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : '无法开始赛事，请重试。');
    } finally {
      lock.current = false;
      setPending(false);
    }
  }

  return <ArenaDialog title="新建赛事" wide locked={pending} settled={started} close={close}>{() =>
    <form className={styles.form} onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className={styles.formColumns}>
        <div className={styles.settings}>
          <fieldset disabled={!catalog || formLocked}><legend>参赛选手</legend>
            {players.length ? <div className={styles.players}>{players.map(player => {
              const unavailable = !player.online && !selectedPlayers.includes(player.player_id);
              return <label key={player.player_id} data-offline={!player.online}>
                <input type="checkbox" checked={selectedPlayers.includes(player.player_id)} disabled={unavailable}
                  onChange={() => setSelectedPlayers(list => toggle(list, player.player_id))} />
                <i aria-hidden="true">✓</i>{playerLabel(player.player_id, players)}{!player.online && <small>离线</small>}
              </label>;
            })}</div> : <p className={styles.message}>{catalog ? '暂无可用选手' : '正在读取选手…'}</p>}
            {catalog && playerIds.length < 2 && <p className={styles.hint}>请选择至少两名在线选手。</p>}
            {catalog && unavailable.length > 0 && <p className={styles.hint} role="status">
              已有选手离线，请取消其选择或等待重新上线。{' '}
              <button type="button" onClick={() => setSelectedPlayers(list => list.filter(id => !unavailable.includes(id)))}>移除离线选手</button>
            </p>}
          </fieldset>
          <fieldset disabled={!catalog || formLocked}><legend>开局方案</legend>
            {openings.length ? <div className={styles.openings}>{openings.map(opening => <label key={opening.opening_id}>
              <input type="checkbox" checked={selectedOpenings.includes(opening.opening_id)}
                onChange={() => setSelectedOpenings(list => toggle(list, opening.opening_id))} />
              <span className={styles.openingTile}><MiniBoard opening={opening} /><i className={styles.mark} aria-hidden="true">✓</i></span>
              <span>{opening.name}</span>
            </label>)}</div> : <p className={styles.message}>{catalog ? '服务未提供开局方案' : '正在读取开局…'}</p>}
            {catalog && !openingIds.length && <p className={styles.hint}>请选择至少一种开局。</p>}
          </fieldset>
          <div className={styles.inputs}>
            <NumberField label="单步时限" unit="ms" value={timeout} update={setTimeoutValue} min={1} max={Number.MAX_SAFE_INTEGER}
              step={100} defaultValue={2000} required disabled={formLocked} />
            <NumberField label="随机种子" value={seed} update={setSeed} min={0} max={2 ** 32 - 1}
              step={1} defaultValue={1} disabled={formLocked} />
          </div>
          {!valid && <p className={styles.hint}>单步时限需为正整数，随机种子可留空或填写 0 至 4294967295。</p>}
        </div>
        <div className={styles.preview}>
          <TournamentPreview schedule={schedule} openingIds={openingIds} openingName={openingName}
            playerName={id => playerLabel(id, players)} />
          {!connected && <p className={styles.hint} role="status">连接中断，恢复连接后可提交。</p>}
          {connected && busy && !unresolved && <p className={styles.hint} role="status">当前有赛事进行中或等待保存。</p>}
          {unresolved && <p className={styles.hint} role="status">创建响应未确认。可重新核对服务端记录，避免重复创建。</p>}
          {error && <p className={styles.error} role="alert">{error}{!catalog && <button type="button" className={styles.reload}
            onClick={() => { setError(''); setLoad(count => count + 1); }}>重新读取</button>}</p>}
          <button className={styles.start} type="submit" disabled={pending || started || (unresolved ? !connected : !canStart)}>
            {started ? '已创建' : pending ? '正在确认…' : unresolved ? '重新核对' : <>开始赛事 <span aria-hidden="true">→</span></>}
          </button>
        </div>
      </div>
    </form>}
  </ArenaDialog>;
}
