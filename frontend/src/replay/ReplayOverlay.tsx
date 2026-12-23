import type { CSSProperties } from 'react';
import type { Overlay } from './analysisModel';
import { barScale, gridPoint, legalPath } from './analysisModel';
import styles from './Analysis.module.css';

export function ReplayOverlay({ overlay, board, side, choose, hover }: { overlay: Overlay; board: number[]; side: number;
  choose: (p: number) => void; hover: (p?: number) => void }) {
  const path = legalPath(board, overlay.preview ?? [], side);
  const visible = (overlay.candidates ?? []).filter(row => board[row.p] === 0 && !path.includes(row.p)).slice(0, 24);
  if (!path.length && !visible.length) return null;
  const peak = Math.max(1, ...visible.map(row => Math.max(0, row.score ?? row.visits ?? 0)));
  return <svg className={styles.overlay} viewBox="0 0 600 600" aria-label="候选与推演覆盖层">
    <defs><radialGradient id="replay-heat"><stop stopColor="#216348" /><stop offset="1" stopColor="#397455" stopOpacity="0" /></radialGradient></defs>
    {visible.map((row, index) => {
      const [x, y] = gridPoint(row.p);
      return <g key={row.p} transform={`translate(${x} ${y})`} data-focused={overlay.focus === row.p} data-secondary={index >= 5}
        onPointerEnter={() => hover(row.p)} onPointerLeave={() => hover()} onClick={() => choose(row.p)}>
        {overlay.heat && <circle r="17.5" className={styles.heat} style={{ '--strength': barScale(row.score ?? row.visits ?? 0, peak, row.visits === undefined) } as CSSProperties} />}
        <circle r={index < 5 ? 9 : 5.5} className={styles.target} />{(index < 5 || overlay.focus === row.p) && <text y="3.5">{row.rank || index + 1}</text>}
      </g>;
    })}
    {path.map((p, i) => {
      const [x, y] = gridPoint(p);
      const white = (i % 2 ? 3 - side : side) === 2;
      return <g key={p} transform={`translate(${x} ${y})`} className={styles.hypothesis} data-white={white}>
        <circle r="14" /><text y="4">{i + 1}</text>
      </g>;
    })}
  </svg>;
}
