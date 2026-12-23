import { ArenaDialog } from '../arena/ArenaDialog';
import { Stone } from '../arena/Decisions';
import type { Player } from '../arena/protocol';
import { playerLabel } from '../arena/tournamentModel';
import type { ColorMode, Setup } from './humanModel';
import styles from './Play.module.css';

const colors: { id: ColorMode; name: string }[] = [ { id: 'black', name: '执黑' }, { id: 'white', name: '执白' }, { id: 'random', name: '随机' } ];
function OpponentIcon({ algorithm }: { algorithm: string }) {
  if (algorithm === 'greedy') return <svg viewBox="0 0 54 48" aria-hidden="true">
    <circle cx="24" cy="27" r="17" /><circle cx="24" cy="27" r="10" /><circle cx="24" cy="27" r="3" className={styles.filled} />
    <path d="M24 27 46 5m-7 7 .5-7L46 0l-.2 6 6 .1-6 6.4z" />
  </svg>;
  if (algorithm === 'mcts') return <svg viewBox="0 0 54 48" aria-hidden="true">
    <path d="M14 45c10-3 11-8 15-19 2 10 4 15 13 19M25 44c1-9 7-19 13-24M29 27c-3-8-8-12-15-14m20 10c1-8 0-13-2-18M24 20c-4 0-8 3-12 7" />
    <path d="M5 28c0-4 7-7 12-5 3 1 6 2 7 5-7 3-12 3-19 0ZM9 13c3-4 13-7 19-2-5 3-12 5-19 2ZM23 6c4-6 15-6 21 0-8 3-15 4-21 0ZM32 19c5-5 13-5 18 0-5 5-15 4-18 0Z" />
  </svg>;
  return <>{algorithm === 'alphabeta' ? 'αβ' : '◇'}</>;
}

export function OpponentDialog({ players, setup, update, start, close, reload, ready, busy, pending, uncertain, error, settled }: {
  players: Player[]; setup: Setup; update: (setup: Setup) => void; start: () => void; close: () => void; reload: () => void;
  ready: boolean; busy: boolean; pending: boolean; uncertain: boolean; error: string; settled: boolean;
}) {
  const selected = players.find(player => player.player_id === setup.opponent);
  return <ArenaDialog title="选择对手" variant="play" locked={pending} settled={settled} close={close}>{() =>
    <form className={styles.setup} onSubmit={event => { event.preventDefault(); start(); }}>
      <fieldset disabled={pending || settled || uncertain}>
        <legend className={styles.hidden}>AI 对手</legend>
        <div className={styles.opponents}>{players.map(player => <label key={player.player_id} className={styles.opponent}>
          <input type="radio" name="opponent" checked={player.player_id === setup.opponent} disabled={!player.online}
            onChange={() => update({ ...setup, opponent: player.player_id })} />
          <span aria-hidden="true" className={styles.opponentIcon}><OpponentIcon algorithm={player.algo_tag} /></span>
          <strong data-online={Boolean(player.online)}>{playerLabel(player.player_id, players)}</strong>
          <i aria-hidden="true" className={styles.optionCheck}>✓</i>
          {!player.online && <small>离线</small>}
        </label>)}</div>
        {!players.some(player => player.online) && <p className={styles.setupMessage}>暂无在线 AI <button type="button" onClick={reload}>重新读取</button></p>}
      </fieldset>
      <fieldset disabled={pending || settled || uncertain}>
        <legend className={styles.colorLegend}>执子</legend>
        <div className={styles.colors}>{colors.map(({ id, name }) => <label key={id}>
          <input type="radio" name="color" checked={setup.mode === id} onChange={() => update({ ...setup, mode: id })} />
          {id === 'random' ? <span aria-hidden="true">⤨</span> : <Stone white={id === 'white'} />}{name}
        </label>)}</div>
      </fieldset>
      <p className={styles.rule}>玩家不限时 <span aria-hidden="true">·</span> AI 每步 2 秒</p>
      {error && <p className={styles.setupMessage} role="alert">{error}</p>}
      {busy && !uncertain && <p className={styles.setupMessage} role="status">裁判正忙，请等待当前赛事结束。</p>}
      <button className={styles.start} type="submit" disabled={pending || settled || !ready || !uncertain && (busy || !selected?.online)}>
        {settled ? '对局已开始' : pending ? '正在确认…' : uncertain ? '核对对局' : '开始对战 →'}
      </button>
    </form>}
  </ArenaDialog>;
}
