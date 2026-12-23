import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import type { roundRobin } from './tournamentModel';
import styles from './ArenaDialog.module.css';

type Fixture = ReturnType<typeof roundRobin>[number];
type Row = { key: string; order: number; black: string; white: string; opening?: string; enterDelay?: number; leaving?: boolean };

function MatchCount({ count }: { count: number }) {
  const [roll, setRoll] = useState({ current: count, previous: count });
  if (roll.current !== count) setRoll({ current: count, previous: roll.current });
  return <p className={styles.total}>
    <span className={styles.srOnly} role="status">{count} 场</span>
    <span className={styles.countWindow} aria-hidden="true" key={count} data-roll={roll.previous !== count}
      data-decreasing={count < roll.previous}>
      {roll.previous !== count && <strong className={styles.countPast}>{roll.previous}</strong>}
      <strong className={styles.countNow}>{count}</strong>
    </span> <span aria-hidden="true">场</span>
  </p>;
}

export function TournamentPreview({ schedule, openingIds, openingName, playerName }: {
  schedule: Fixture[]; openingIds: string[]; openingName: (id: string) => string; playerName: (id: string) => string;
}) {
  const rows = schedule.map((pair, index): Row => ({
    key: `${pair.opening}-${pair.black}-${pair.white}`, order: index + 1,
    black: playerName(pair.black), white: playerName(pair.white),
    opening: openingIds.length > 1 ? openingName(pair.opening) : undefined,
  }));
  const signature = rows.map(row => row.key).join('|');
  const [presence, setPresence] = useState({ signature, rows });
  if (presence.signature !== signature) {
    const previousKeys = new Set(presence.rows.filter(row => !row.leaving).map(row => row.key));
    const currentKeys = new Set(rows.map(row => row.key));
    let entries = 0;
    const updated: Row[] = rows.map(row => previousKeys.has(row.key) ? row : { ...row, enterDelay: Math.min(entries++, 5) * 12 });
    presence.rows.forEach((row, index) => {
      if (!currentKeys.has(row.key)) updated.splice(index, 0, { ...row, leaving: true, enterDelay: undefined });
    });
    setPresence({ signature, rows: updated });
  }
  useEffect(() => {
    if (!presence.rows.some(row => row.leaving)) return;
    const delay = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250;
    const timer = setTimeout(() => setPresence(state => ({ ...state, rows: state.rows.filter(row => !row.leaving) })), delay);
    return () => clearTimeout(timer);
  }, [presence]);

  return <>
    <h3>赛程预览</h3>
    <MatchCount count={schedule.length} />
    <p className={styles.previewFormat}>双循环赛{openingIds.length === 1 && ` · ${openingName(openingIds[0])}`}</p>
    <ol aria-label="双循环预览" tabIndex={0}>{presence.rows.map(row => <li key={row.key}
      className={styles.fixturePreview} data-entering={row.enterDelay !== undefined} data-leaving={row.leaving}
      aria-hidden={row.leaving || undefined} style={{ '--row-delay': `${row.enterDelay ?? 0}ms` } as CSSProperties}>
      <div className={styles.fixtureClip}><div className={styles.pair}>
        <small>{String(row.order).padStart(2, '0')}</small><span aria-label="黑方">{row.black}</span>
        <i>/</i><span aria-label="白方">{row.white}</span>
        {row.opening && <small className={styles.pairOpening}>{row.opening}</small>}
      </div></div>
    </li>)}</ol>
  </>;
}
