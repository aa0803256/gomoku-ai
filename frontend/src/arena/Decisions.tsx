import { decisionTelemetry } from './arenaTelemetry';
import { coordinate } from './playback';
import type { Move } from './protocol';
import styles from './Arena.module.css';

const amount = new Intl.NumberFormat('zh-CN');
export const number = (value: number) => amount.format(value);
type Telemetry = ReturnType<typeof decisionTelemetry>;

export function Stone({ white = false }: { white?: boolean }) {
  return <i aria-hidden="true" className={styles.stone} data-white={white} />;
}

function Greedy({ rows }: { rows: Telemetry['greedy'] }) {
  if (!rows.length) return null;
  const maximum = Math.max(1, ...rows.filter(row => !row.label).map(row => row.score));
  return <>
    <div className={styles.chartTitle}>候选评分 <span><i />进攻 <i />防守贡献</span></div>
    <ol className={styles.scores} aria-label="Greedy 候选评分">
      {rows.map(row => <li key={row.point} title={row.label ?? ('进攻 ' + number(row.attack) + '，防守贡献 ' + number(row.defense * 2))}>
        <b>{row.point}</b><span>{row.label ?? number(row.score)}</span>
        <i data-special={Boolean(row.label)}>
          {!row.label && <>
            <span style={{ width: Math.max(0, row.attack / maximum * 100) + '%' }} />
            <span style={{ width: Math.max(0, row.defense * 2 / maximum * 100) + '%' }} />
          </>}
        </i>
      </li>)}
    </ol>
  </>;
}

function Mcts({ info, move }: { info: Telemetry; move: Move }) {
  if (!info.branches.length) {
    return info.simulations === 0 && !info.tactic ? <p className={styles.chartNote}>本手未执行模拟</p> : null;
  }
  const maxVisits = Math.max(...info.branches.map(branch => branch.visits));
  return <div className={styles.tree} aria-label="MCTS 根节点访问分布">
    <span>根候选访问</span>
    <svg viewBox="0 0 300 26" preserveAspectRatio="none" aria-hidden="true">
      {info.branches.map((node, index) => {
        const x = (index + .5) * 300 / info.branches.length;
        return <path key={node.point} d={'M150 0 L' + x + ' 22 V26'}
          data-chosen={coordinate(move) === node.point} vectorEffect="non-scaling-stroke" />;
      })}
    </svg>
    <ol>{info.branches.map(node => <li key={node.point} data-chosen={coordinate(move) === node.point}
      title={node.reward === undefined ? undefined : '平均回报 ' + node.reward}>
      <b>{node.point}</b><small>{number(node.visits)} 次</small>
      <i className={styles.visitBar}><span style={{ width: node.visits / maxVisits * 100 + '%' }} /></i>
    </li>)}</ol>
  </div>;
}

function AlphaBeta({ info }: { info: Telemetry }) {
  return <>
    {info.principal.length > 0 && <div className={styles.variation}>
      <span>主变路径</span><ol aria-label="Alpha-Beta 主变路径">{info.principal.map((point, index) => <li key={index}>{point}</li>)}</ol>
    </div>}
    {info.cuts.length > 0 && <p className={styles.cuts}>截断样例 <span>{info.cuts.join('　')}</span></p>}
  </>;
}

function SearchMetrics({ info }: { info: Telemetry }) {
  if (info.depth === undefined && info.nodes === undefined && info.cutoffs === undefined) return null;
  return <dl className={styles.searchMetrics}>
    {info.depth !== undefined && <div><dt>深度</dt><dd>{info.depth} 层</dd></div>}
    {info.nodes !== undefined && <div><dt>节点</dt><dd>{number(info.nodes)}</dd></div>}
    {info.cutoffs !== undefined && <div><dt>剪枝</dt><dd>{number(info.cutoffs)}</dd></div>}
  </dl>;
}

export function DecisionSummary({ algorithm, move }: { algorithm?: string; move: Move }) {
  const info = decisionTelemetry(move);
  if (algorithm === 'greedy') return <Greedy rows={info.greedy} />;
  if (algorithm === 'mcts') return <>
    {info.simulations !== undefined && <p className={styles.chartNote}>模拟次数 {number(info.simulations)}</p>}
    <Mcts info={info} move={move} />
  </>;
  return <SearchMetrics info={info} />;
}

export function Decision({ name, algorithm, move, white, finished, winning }: {
  name: string; algorithm?: string; move?: Move; white?: boolean; finished: boolean; winning?: boolean;
}) {
  const info = decisionTelemetry(move);
  const mcts = algorithm === 'mcts' || info.simulations !== undefined || info.branches.length > 0;
  const greedy = algorithm === 'greedy' || info.greedy.length > 0;
  const chosen = move && info.greedy.find(row => row.point === coordinate(move));
  const tactic = info.tactic ?? (winning || chosen?.label === '成五' ? '直接成五' : chosen?.label === '必防' ? '封堵成五点' : undefined);
  return (
    <section className={styles.decision} aria-label={white ? '白方决策' : '黑方决策'}>
      <h2><Stone white={white} /><strong>{name}</strong><small>{white ? '白方' : '黑方'}</small></h2>
      {move && <div className={styles.decisionContent} key={coordinate(move)}>
        <dl className={styles.facts}>
          <div><dt>{finished ? '最终决策' : '最近决策'}</dt><dd>
            {coordinate(move)}{move.elapsed_ms !== undefined && <span>{move.elapsed_ms < 1 ? '<1 ms' : number(move.elapsed_ms) + ' ms'}</span>}
          </dd></div>
          {info.simulations !== undefined && <div><dt>模拟次数</dt><dd>{number(info.simulations)}</dd></div>}
        </dl>
        {tactic && <p className={styles.tactic}>{tactic}</p>}
        {greedy && <Greedy rows={info.greedy} />}
        {mcts && <Mcts info={info} move={move} />}
        {!greedy && !mcts && <>
          <SearchMetrics info={info} />
          <AlphaBeta info={info} />
        </>}
      </div>}
    </section>
  );
}
