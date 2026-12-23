import { useState } from 'react';
import type { ReactNode } from 'react';
import { useStore } from 'zustand';
import { ArenaDialog } from '../arena/ArenaDialog';
import type { GameRecord, Move } from '../arena/protocol';
import { algorithmNames, analyzeTurn, barScale, numberValue } from './analysisModel';
import type { Algorithm, Candidate, Overlay } from './analysisModel';
import type { ReplaySession } from './replaySession';
import { CutTree, RecordedAlphaTree, VisitTree } from './SearchTree';
import { five, pointName } from './teaching';
import type { Offline, useOffline } from './useOffline';
import type { Teaching } from './useTeaching';
import styles from './Analysis.module.css';

const modeNames = { record: '实战记录', tactics: '战术分析' } as const;
const offlineIds = { greedy: 'greedy', mcts: 'mcts', alpha: 'alphabeta' } as const;
type State = ReturnType<ReplaySession['getState']>;

export function analysisView(state: State, record: GameRecord, move: Move | undefined, step: number, teaching?: Teaching, verified?: { moves: number[]; ends: number[] }, offline?: Offline) {
  const row = state.mode === 'offline' ? offline?.find(item => item.algorithm === offlineIds[state.algorithm]) : undefined;
  const decision = row && move ? { ...row, color: move.color } : move;
  const source = analyzeTurn(decision, record, step, row ? state.algorithm : undefined);
  const recorded = state.mode === 'record' || state.mode === 'offline';
  const roots: Candidate[] = source.algorithm === 'mcts' ? source.data.mcts : source.algorithm === 'greedy' ? source.data.greedy : source.data.roots;
  const cut = teaching && (state.teachingExample ? state.minimax ? teaching.fixedMinimax : state.reverse ? teaching.fixedReverse : teaching.fixed
    : state.minimax ? teaching.minimax : state.reverse ? teaching.reverse : teaching.forward);
  const tactic = teaching?.tactical;
  const proof = verified ?? tactic?.proof;
  const proofPath = proof ? [...proof.moves, ...proof.ends.slice(0, 2)] : [];
  const key = `${step}:${state.mode}:${state.mode === 'offline' ? state.algorithm : state.mode === 'teaching' ? `${state.algorithm}:${state.minimax}:${state.reverse}:${state.teachingExample}` : ''}`;
  const count = !move || state.mode === 'offline' && !row ? 0 : recorded ? source.frames.length : state.mode === 'tactics' ? proofPath.length + 1
    : !teaching ? 0 : state.algorithm === 'greedy' ? 4 : state.algorithm === 'mcts' ? teaching.mcts.length : cut?.events.length ?? 0;
  const index = Math.max(0, Math.min(count - 1, state.frames[key] ?? (recorded ? count - 1 : 0)));
  const actual = count && recorded ? source.frames[index] : undefined;
  const candidates = actual?.kind === 'final' ? roots : actual?.candidates;
  const sampled = teaching?.mcts[index];
  const event = cut?.events[index];
  const showingActual = state.mode === 'offline' && !row || state.mode === 'record' && actual?.kind === 'final' && !state.preview?.length && !(state.heat && !!candidates?.length);
  const overlay: Overlay = { focus: state.hover ?? state.focus, heat: state.heat };
  if (recorded) {
    overlay.candidates = candidates;
    overlay.preview = state.preview ?? actual?.preview;
  } else if (state.mode === 'tactics') {
    overlay.candidates = tactic ? [...new Set([...tactic.wins, ...tactic.blocks, ...tactic.fours.map(row => row.p)])].map(p => ({ p })) : [];
    overlay.preview = state.preview ?? proofPath.slice(0, index);
  } else if (state.algorithm === 'greedy') {
    overlay.candidates = teaching?.greedy;
    overlay.preview = state.preview ?? (index === 3 && teaching?.greedy.length ? [teaching.greedy[0].p] : undefined);
  } else if (state.algorithm === 'mcts') {
    overlay.candidates = sampled?.root.children.map(row => ({ p: row.p, visits: row.visits }));
    overlay.preview = state.preview;
  } else if (!state.teachingExample) overlay.preview = state.preview ?? (event?.kind === '完成' ? cut?.pv : event?.path);
  return { source, actual, cut, sampled, event, tactic, proof, proofPath, key, count, index, overlay, showingActual, row, roots, candidates, recorded };
}
export type AnalysisView = ReturnType<typeof analysisView>;

function Facts({ metrics }: { metrics: [string, number | string | undefined][] }) {
  const values = metrics.filter(([, value]) => value !== undefined);
  return values.length > 0 && <dl className={styles.stats}>{values.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;
}
const pathText = (path: number[]) => path.map(pointName).join(' → ');
const samples = (value: number | undefined) => value === undefined ? undefined : value.toLocaleString('zh-CN');

function Candidates({ rows, kind, pick, hover, focus, actual }: { rows: Candidate[]; kind: Algorithm;
  pick: (p: number) => void; hover: (p?: number) => void; focus?: number; actual: number }) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? rows : rows.slice(0, 5);
  const showWinRate = rows.some(row => row.winRate !== undefined);
  const showExpansion = rows.some(row => row.expandedAt !== undefined);
  if (!rows.length) return null;
  const peak = Math.max(1, ...rows.map(row => Math.max(0, row.score ?? row.visits ?? 0)));
  const ratio = (row: Candidate) => 100 * barScale(row.score ?? row.visits ?? 0, peak, kind === 'greedy');
  return <><div className={styles.candidateTable} role="group" aria-label="候选落点">
    <div className={styles.candidateHead}>
      <span>落点</span><span>{kind === 'mcts' ? '访问次数' : kind === 'alpha' ? '返回值' : '综合分'}</span>
      <span>{kind === 'mcts' ? '平均回报' : kind === 'alpha' ? 'α' : '进攻'}</span>
      <span>{kind === 'mcts' ? showExpansion ? '扩展轮次' : showWinRate ? '胜局占比' : '' : kind === 'alpha' ? 'β' : '防守'}</span>
    </div>
    {visible.map((row, i) => <button type="button" key={`${row.p}/${i}`} className={styles.candidateRow} aria-pressed={row.p === focus}
      onClick={() => pick(row.p)} onMouseEnter={() => hover(row.p)} onMouseLeave={() => hover()}
      onFocus={() => hover(row.p)} onBlur={() => hover()}>
      <span>{row.rank ? `${row.rank}. ` : ''}{pointName(row.p)}{row.p === actual && <small> 实选</small>}</span>
      <span>{samples(row.score ?? row.visits) ?? '—'}{kind !== 'alpha' && (row.score !== undefined || row.visits !== undefined) && <i style={{ width: `${ratio(row)}%` }} />}</span>
      <span>{kind === 'mcts' ? row.reward?.toFixed(3) ?? '—' : samples(kind === 'alpha' ? row.alpha : row.attack) ?? '—'}</span>
      <span>{kind === 'mcts' ? row.expandedAt ?? (row.winRate !== undefined ? `${(row.winRate * 100).toFixed(1)}%` : showWinRate ? '—' : '') : samples(kind === 'alpha' ? row.beta : row.defense) ?? '—'}</span>
    </button>)}
  </div>{rows.length > 5 && <button className={styles.disclosure} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起其他候选' : `展开其余 ${rows.length - 5} 项`}</button>}</>;
}

export function AnalysisPane({ store, view, move, teaching, error, offline, before, step, setIndex, playback }:  {
  store: ReplaySession; view: AnalysisView; move?: Move; teaching?: Teaching; error?: string; offline: ReturnType<typeof useOffline>; before: number[]; step: number; setIndex: (index: number) => void; playback: ReactNode;
}) {
  const state = useStore(store);
  const [large, setLarge] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [more, setMore] = useState(false);
  const [processOpen, setProcessOpen] = useState(false);
  const update = store.setState;
  const choose = (path: number[]) => update({ focus: path[0], preview: path, hover: undefined, player: null });
  const hover = (p?: number) => update({ hover: p });
  const actual = move ? move.y * 15 + move.x : -1;
  const summaries = view.source.frames.flatMap((item, i) => item.kind === 'sample' ? [] : [{ item, index: i }]);
  const firstSample = view.source.frames.findIndex(item => item.kind === 'sample');
  const { data, algorithm } = view.source;
  const sample = view.actual?.kind === 'sample';
  const cutSample = view.actual?.name.startsWith('截断样例');
  const recordedReason = data.vcfHit ? '连续冲四命中' : data.reason === '搜索选点' ? undefined : data.reason;
  const chooseMode = (mode: State['mode']) => {
    setMore(false);
    setProcessOpen(false);
    update({ mode, algorithm: state.mode === 'record' && (mode === 'teaching' || mode === 'offline') ? algorithm ?? state.algorithm : state.algorithm,
      player: null, focus: undefined, hover: undefined, preview: undefined, heat: false });
  };
  const isRecorded = state.mode === 'record' || Boolean(view.row);
  const chosen = view.row ? view.row.y * 15 + view.row.x : actual;
  const showAlpha = isRecorded && algorithm === 'alpha' && (data.roots.length > 0 || data.pv.length > 0);
  const directWin = move && chosen >= 0 && before[chosen] === 0 && five(before, chosen, move.color).length > 0;
  const selected = state.focus;
  const focus = state.hover ?? selected;
  const rows: Candidate[] = isRecorded ? view.candidates ?? [] : state.mode === 'teaching' && state.algorithm === 'greedy' ? teaching?.greedy ?? []
    : state.mode === 'teaching' ? view.sampled?.root.children.map(node => ({ p: node.p, visits: node.visits, reward: node.visits > 0 ? node.reward / node.visits : undefined })) ?? [] : [];
  const treeMode = isRecorded ? (showAlpha && !sample) || algorithm === 'mcts' && rows.length > 0
    : state.mode === 'teaching' && Boolean(state.algorithm === 'mcts' && view.sampled || state.algorithm === 'alpha' && view.cut);
  const treeRoots = rows;
  const comparison = state.mode === 'offline' ? offline.rows : undefined;
  const defaultFocus = selected ?? treeRoots.find(row => row.p === chosen)?.p ?? treeRoots[0]?.p;
  const replies = isRecorded ? (view.actual?.kind === 'final' || view.actual?.name === '最终根节点统计') && defaultFocus === chosen ? data.replies : []
    : view.sampled?.root.children.find(node => node.p === defaultFocus)?.children.map(node => ({ p: node.p, visits: node.visits })) ?? [];
  const attacks = view.tactic?.fours ?? [];
  const checks = view.tactic ? [
    ['己方成五点', view.tactic.wins], ['对方成五点', view.tactic.blocks], ['可用封堵', view.tactic.answers],
    ['活四', attacks.filter(row => row.kind === '活四').map(row => row.p)], ['冲四', attacks.filter(row => row.kind === '冲四').map(row => row.p)],
  ] as const : [];
  const controls = <div className={styles.chips}>
    {state.mode === 'teaching' && state.algorithm === 'alpha' && <>
      <button aria-pressed={state.reverse} onClick={() => update({ reverse: !state.reverse, player: null, preview: undefined })}>{state.reverse ? '逆序' : '优先顺序'}</button>
      <button aria-pressed={state.minimax} onClick={() => update({ minimax: !state.minimax, player: null, preview: undefined })}>{state.minimax ? '查看剪枝' : '查看 Minimax'}</button>
      <button aria-pressed={state.teachingExample} onClick={() => update({ teachingExample: !state.teachingExample, player: null, preview: undefined })}>{state.teachingExample ? '使用当前棋局' : '固定评分例题'}</button>
      <button disabled={!view.cut?.cuts} onClick={() => {
        const cut = view.cut?.events.findIndex((item, index) => index > view.index && item.kind === '截断') ?? -1;
        if (cut >= 0) setIndex(cut);
        else { const first = view.cut?.events.findIndex(item => item.kind === '截断') ?? -1; if (first >= 0) setIndex(first); }
      }}>下一次剪枝</button>
    </>}
  </div>;
  const renderTree = (scale?: number) => treeMode && (showAlpha
    ? <RecordedAlphaTree roots={data.roots} pv={data.pv} selected={selected} choose={choose} zoom={scale} />
    : state.mode === 'teaching' && state.algorithm === 'alpha' && view.cut
    ? <CutTree key={view.key} events={view.cut.events} frame={view.index} pv={view.cut.pv} fixed={state.teachingExample} zoom={scale}
      onSelect={node => { if (node.frame !== undefined) setIndex(node.frame); if (!state.teachingExample) choose(node.path); }} />
    : <VisitTree key={`${step}-${state.mode}`} roots={treeRoots} children={replies} selected={defaultFocus} choose={choose}
      simulations={isRecorded ? view.actual?.visits ?? (view.actual?.kind === 'sample' ? undefined : data.simulations) : view.sampled?.iteration} zoom={scale} />);
  const comparisonPanel = comparison && <section className={styles.comparison} aria-label="三算法同局面对比"><h3>同一落子前局面</h3>
    
    <div className={styles.compareGrid}>{comparison.map(row => {
      const id = row.algorithm === 'alphabeta' ? 'alpha' : row.algorithm;
      const p = row.y * 15 + row.x;
      const metric = numberValue(id === 'mcts' ? row.telemetry.simulations : id === 'alpha' ? row.telemetry.nodes : undefined);
      return <button key={id} aria-pressed={state.algorithm === id} onClick={() => update({ algorithm: id, focus: p, preview: [p], player: null, heat: false, hover: undefined })}>
        <span>{algorithmNames[id]}</span><b>{pointName(p)}</b><small>{row.elapsed_ms || '<1'} ms{metric === undefined ? '' : ` · ${metric} ${id === 'mcts' ? '模拟' : '节点'}`}</small>
      </button>;
    })}</div>
  </section>;
  const minimax = teaching && (state.teachingExample ? teaching.fixedMinimax : teaching.minimax);
  const pruned = teaching && (state.teachingExample ? state.reverse ? teaching.fixedReverse : teaching.fixed : state.reverse ? teaching.reverse : teaching.forward);

  return <section className={styles.analysis} aria-label="算法分析">
    <div className={styles.tabs} role="group" aria-label="分析来源">
      {(Object.keys(modeNames) as (keyof typeof modeNames)[]).map(mode =>
        <button type="button" key={mode} disabled={!move && mode !== 'record'} aria-pressed={mode === state.mode} onClick={() => chooseMode(mode)}>{modeNames[mode]}</button>)}
      {move && <button type="button" aria-expanded={more} onClick={() => setMore(!more)}>更多分析</button>}
    </div>
    {more && <div className={styles.chips}>
      {state.mode !== 'offline' && <button onClick={() => chooseMode('offline')}>同局面三算法对比</button>}
      {state.mode !== 'teaching' && <button onClick={() => chooseMode('teaching')}>教学推演</button>}
    </div>}
    {!move ? <p className={styles.note}>选择一手查看该步决策。</p> : <>
      <div className={styles.analysisHead}>
        <strong data-testid="decision-source">{state.mode === 'record' ? view.actual?.name : state.mode === 'offline' ? '离线重分析' : state.mode === 'teaching' ? '教学推演' : '局面核验'}</strong>
        <span>第 {step} 手 · 实选 {pointName(actual)}</span>
      </div>
      {comparisonPanel}
      {state.mode === 'offline' && <>
        {!offline.rows && <p className={styles.note} role={offline.error ? 'alert' : 'status'}>{offline.error ?? '正在运行三个正式引擎…'}</p>}
        {offline.error && <button onClick={offline.retry}>重试离线重分析</button>}
        {offline.rows && !view.row && <p className={styles.note}>该引擎未返回合法推荐。</p>}
      </>}
      {isRecorded && <>
        <Facts metrics={[["用时", sample ? undefined : data.elapsedMs === undefined ? undefined : data.elapsedMs === 0 ? '<1 ms' : `${data.elapsedMs} ms`],
          ['推荐落点', view.row ? pointName(chosen) : undefined],
          [cutSample ? '截断边界' : '采样时刻', view.actual?.detail], ['模拟次数', samples(view.actual?.visits ?? (sample ? undefined : data.simulations))],
          ['深度', sample ? view.actual?.depth : data.depth], ['节点', samples(sample ? view.actual?.nodes : data.nodes)], ['截断', sample ? view.actual?.cutoffs : data.cutoffs]]} />
        {!sample && (directWin || recordedReason) && <p className={styles.finding}>{directWin ? '直接成五' : recordedReason}</p>}
        {algorithm === 'mcts' && view.actual?.name === '根候选扩展记录' && <p className={styles.note}>只有已记录的首次扩展轮次。访问次数和回报为搜索结束时的累计值。</p>}
        {!sample && data.pv.length > 0 && <p className={styles.note}>主变化 · {pathText(data.pv)}</p>}
        {!data.raw && state.mode === 'record' && <p className={styles.note}>本手未记录搜索遥测。</p>}
        {view.count > 1 && <details className={styles.nodeOptions} open={processOpen} onToggle={event => setProcessOpen(event.currentTarget.open)}><summary>决策过程</summary><div className={styles.chips} role="group" aria-label="决策阶段">
          {firstSample >= 0 && <button aria-pressed={view.actual?.kind === 'sample'} onClick={() => setIndex(firstSample)}>搜索采样</button>}
          {summaries.filter(({ item, index }) => !item.name.startsWith('截断样例') || index === view.source.frames.findIndex(frame => frame.name.startsWith('截断样例'))).map(({ item, index }) =>
            <button key={index} aria-pressed={item.name.startsWith('截断样例') ? view.actual?.name.startsWith('截断样例') : view.index === index}
              onClick={() => setIndex(index)}>{item.name.startsWith('截断样例') ? '截断样例' : item.name}</button>)}
        </div>{playback}</details>}
      </>}
      {state.mode === 'teaching' && <>
        <div className={styles.chips}>{Object.entries(algorithmNames).map(([id, name]) => <button key={id} aria-pressed={id === state.algorithm}
          onClick={() => update({ algorithm: id as Algorithm, player: null, preview: undefined, focus: undefined })}>{name}</button>)}</div>
        <p className={styles.note}>{state.algorithm === 'alpha' && state.teachingExample ? '固定数值例题 · 两层 · 每层 3 项' : '当前手之前的真实局面 · 参考包简化模型'}</p>
        {state.algorithm === 'alpha' && controls}
        {state.algorithm === 'alpha' && view.event && <>
          <Facts metrics={[
            ['事件', view.event.kind], ['层级', view.event.path.length % 2 ? 'MIN' : 'MAX'], ['α', Number.isFinite(view.event.alpha) ? view.event.alpha : '−∞'],
            ['β', Number.isFinite(view.event.beta) ? view.event.beta : '+∞'], ['已访问', view.event.visits], ['已评估叶', view.event.leaves], ['回传值', view.event.value],
          ]} />
          {view.event.skipped && <p className={styles.note}>剪枝 · {state.teachingExample ? view.event.skipped.map(p => p + 1).join('、') : pathText(view.event.skipped)}</p>}
          {!state.teachingExample && <p className={styles.note}>深度 3 · 每层最多 3 点 · 最终路径 {pathText(view.cut?.pv ?? [])}</p>}
          {minimax && pruned && <section className={styles.comparison} aria-label="Minimax 对照">
            <h3>同树 Minimax 对照</h3><Facts metrics={[
              ['Minimax 节点 / 叶', `${minimax.visits} / ${minimax.leaves}`], ['α–β 节点 / 叶', `${pruned.visits} / ${pruned.leaves}`],
              ['少访节点', minimax.visits - pruned.visits], ['减少比例', `${((minimax.visits - pruned.visits) * 100 / minimax.visits).toFixed(1)}%`],
              ['两者根值', minimax.value === pruned.value ? pruned.value : '不一致'],
            ]} /></section>}
        </>}
        {state.algorithm === 'mcts' && view.sampled && <>
          <Facts metrics={[
            ['选择', pathText(view.sampled.path)], ['扩展', view.sampled.expanded === undefined ? '—' : pointName(view.sampled.expanded)],
            ['模拟', pathText(view.sampled.rollout) || '—'], ['回传收益', view.sampled.reward],
          ]} />
          <div className={styles.chips}><button onClick={() => choose([...view.sampled!.path, ...view.sampled!.rollout])}>预览此轮模拟</button></div>
          <p className={styles.note}>固定种子 83 · 64 次模拟 · 两层树 · 最多额外模拟六手。</p>
        </>}
        {state.algorithm === 'greedy' && <p className={styles.note}>{['候选生成', '攻防评估', '综合排序', '最终推荐'][view.index]} · 半径 2 的简化评估</p>}
      </>}
      {state.mode === 'tactics' && view.tactic && <>
        <p className={styles.finding}>{view.tactic.wins.length ? `发现 ${view.tactic.wins.length} 个直接成五点`
          : view.tactic.blocks.length ? view.tactic.answers.length ? '对方下一手可成五' : '一手无法封住对方全部成五点'
          : attacks.length ? `发现 ${attacks.length} 个四形机会` : '未发现直接成五或四形机会'}</p>
        <div className={styles.tactics}>{checks.filter(([, points]) => points.length > 0).map(([label, points]) =>
          <div key={label}><span>{label}</span><div className={styles.chips}>{points.slice(0, 12).map(p =>
            <button key={p} aria-pressed={selected === p} onClick={() => choose([p])} onMouseEnter={() => hover(p)} onMouseLeave={() => hover()}>{pointName(p)}</button>)}</div></div>)}</div>
        {checks.some(([, points]) => points.length === 0) && <details className={styles.nodeOptions}><summary>完整战术检查</summary>
          <Facts metrics={checks.map(([label, points]) => [label, points.length ? pathText(points) : '未发现'])} />
        </details>}
        {view.proof ? <p className={styles.note}>已核验的强制路线 {pathText(view.proof.moves)}。双胜点 {pathText(view.proof.ends)}，后两帧演示一种封堵与应对。</p>
          : <p className={styles.note}>在最多两次连续冲四的范围内未找到双胜点路线。</p>}
        {view.tactic.wins.includes(actual) && <p className={styles.note}>实际落子直接成五。</p>}
      </>}
      {!isRecorded && playback}
      {(state.mode === 'teaching' || state.mode === 'tactics') && !teaching && <p className={styles.note} role={error ? 'alert' : 'status'}>{error ?? '正在分析当前局面…'}</p>}
      {treeMode && <>
        {!large && renderTree()}
        <div className={styles.chips}><button onClick={() => { setZoom(1); setLarge(true); }}>展开搜索树</button></div>
      </>}
      {!cutSample && rows.length > 0 && (isRecorded ? algorithm : state.algorithm) && !(state.mode === 'teaching' && state.algorithm === 'alpha') && <>
        <div className={styles.chips}>{rows.some(row => row.score !== undefined || row.visits !== undefined) && <button aria-pressed={state.heat} onClick={() => update({ heat: !state.heat })}>热力图</button>}</div>
        <Candidates rows={rows} kind={isRecorded ? algorithm ?? state.algorithm : state.algorithm} actual={actual} focus={focus} hover={hover}
          pick={p => choose([p])} />
      </>}
      <div className={styles.chips}>
        {(state.preview?.length || state.focus !== undefined) && <button onClick={() => update({ preview: undefined, focus: undefined, hover: undefined })}>退出预览</button>}
      </div>
      {isRecorded && (data.raw || data.config || view.row) && <details className={styles.nodeOptions}><summary>分析参数</summary>
        {view.row && <p className={styles.note}>正式引擎基线 · 种子 83 · 预算 {view.row.budget_ms} ms。MCTS 最多 128 次，Alpha-Beta 深度最多 3。</p>}
        {(data.version || data.profile) && <p className={styles.note}>{[data.version && `版本 ${data.version}`, data.profile && `配置 ${data.profile}`].filter(Boolean).join(' · ')}</p>}
        {algorithm === 'greedy' && <p className={styles.note}>评分条采用对数映射。{data.baseline ? '有记录的常规基线分按进攻 + 2 × 非负防守计算。' : '综合分使用档案中的候选分。'}</p>}
        {algorithm === 'mcts' && view.roots.some(row => row.winRate !== undefined) && <p className={styles.note}>胜局占比为分支记录胜局数除以访问次数，平均回报按引擎原值换算。</p>}
        {data.config && <details><summary>引擎配置</summary><pre>{JSON.stringify(data.config, null, 2)}</pre></details>}
        {data.raw && <details><summary>原始遥测</summary><pre>{JSON.stringify(data.raw, null, 2)}</pre></details>}
      </details>}
    </>}
    {large && <ArenaDialog title="搜索树" wide close={() => setLarge(false)}>{() => <div className={styles.large}>
      <div className={styles.chips}><button disabled={zoom <= 1} onClick={() => setZoom(value => Math.max(1, value - .25))}>缩小</button><button disabled={zoom >= 2.5} onClick={() => setZoom(value => Math.min(2.5, value + .25))}>放大</button><button onClick={() => setZoom(1)}>适配全树</button>
        {view.count > 1 && <><button disabled={view.index <= 0} onClick={() => setIndex(view.index - 1)}>上一帧</button><button disabled={view.index >= view.count - 1} onClick={() => setIndex(view.index + 1)}>下一帧</button></>}</div>
      {renderTree(zoom)}
    </div>}</ArenaDialog>}
  </section>;
}
