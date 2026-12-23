import { useLayoutEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import type { TreeEvent } from './teaching';
import { pointName } from './teaching';
import type { Candidate } from './analysisModel';
import styles from './Analysis.module.css';

type TreeNode = { path: number[]; label: string; detail?: string; state: 'pending' | 'visited' | 'pruned' | 'current' | 'best'; frame?: number };
const key = (path: number[]) => path.join('/');

function Plot({ nodes, onSelect, zoom = 1, stage }: { nodes: TreeNode[]; onSelect: (node: TreeNode) => void; zoom?: number; stage?: string }) {
  const ref = useRef<SVGSVGElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const slots = new Map<string, number[]>();
  const children = new Map<string, TreeNode[]>();
  for (const node of nodes.slice(1)) {
    const parent = key(node.path.slice(0, -1));
    children.set(parent, [...children.get(parent) ?? [], node]);
  }
  let count = 0;
  const locate = (node: TreeNode): number => {
    const path = key(node.path);
    const links = children.get(path)?.map(locate) ?? [];
    const x = links.length ? (links[0] + links[links.length - 1]) / 2 : 44 + count++ * 86;
    slots.set(path, [x, 34 + node.path.length * 70]);
    return x;
  };
  if (nodes[0]) locate(nodes[0]);
  const width = Math.max(95, count * 86 + 5);
  const height = 74 + Math.max(0, ...nodes.map(node => node.path.length)) * 70;
  const active = nodes.find(node => node.state === 'current');
  const activeKey = active ? key(active.path) : undefined;
  useLayoutEffect(() => {
    if (!ref.current || !scroller.current) return;
    const scroll = scroller.current;
    const anchor = ref.current.querySelector('[data-node-state="current"]') ?? ref.current.querySelector('[data-node-state]');
    const target = anchor?.getBoundingClientRect();
    const bounds = scroll.getBoundingClientRect();
    if (target && (target.left < bounds.left + 12 || target.right > bounds.right - 12)) {
      scroll.scrollLeft += (target.left + target.right - bounds.left - bounds.right) / 2;
    }
    if (target && (target.top < bounds.top + 8 || target.bottom > bounds.bottom - 8)) {
      scroll.scrollTop += (target.top + target.bottom - bounds.top - bounds.bottom) / 2;
    }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const current = ref.current.querySelector('[data-node-state="current"] rect');
    const value = ref.current.querySelector('[data-node-state="current"] .'+styles.nodeDetail);
    const incoming = ref.current.querySelector('[data-current-edge="true"]');
    const animation = gsap.timeline();
    if (current) animation.fromTo(current, { opacity: .56 }, { opacity: 1, duration: .22, clearProps: 'opacity' }, 0);
    if (incoming instanceof SVGPathElement) animation.fromTo(incoming, { strokeDasharray: incoming.getTotalLength(), strokeDashoffset: incoming.getTotalLength() },
      { strokeDashoffset: 0, duration: .22, clearProps: 'strokeDasharray,strokeDashoffset' }, 0);
    if (value && stage?.startsWith('回传')) animation.fromTo(value, { y: 6, opacity: .3 }, { y: 0, opacity: 1, duration: .22, clearProps: 'transform,opacity' }, 0);
    return () => { animation.revert(); };
  }, [activeKey, height, width, zoom, stage]);
  return <div ref={scroller} className={styles.treeViewport} tabIndex={0} aria-label="可滚动搜索树">
    <svg ref={ref} viewBox={`0 0 ${width} ${height}`} style={{ width: `${zoom * 100}%`, height: `calc(var(--tree-height) * ${zoom})` }}
      className={styles.tree} aria-label="搜索树">
      {nodes.slice(1).map(node => {
        const k = key(node.path);
        const [x, y] = slots.get(k)!;
        const [px, py] = slots.get(key(node.path.slice(0, -1)))!;
        return <path key={k} d={`M ${px} ${py + 20} C ${px} ${py + 33}, ${x} ${y - 36}, ${x} ${y - 20}`}
          data-edge={node.state} data-current-edge={node.state === 'current'}
          data-active-path={Boolean(activeKey?.startsWith(k + '/'))} />;
      })}
      {nodes.map(node => {
        const k = key(node.path);
        const [x, y] = slots.get(k)!;
        return <g key={k} transform={`translate(${x} ${y})`} role="button" aria-label={`${node.label} ${node.detail ?? ''}`}
          tabIndex={0} data-node-state={node.state} onClick={() => onSelect(node)} onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(node); }
          }}>
          <rect x={-35} y={-19} width={70} height={38} rx={6} />
          <text y={node.detail ? -2 : 4}>{node.label}</text>
          {node.detail && <text y={12} className={styles.nodeDetail}>{node.detail}</text>}
        </g>;
      })}
    </svg>
  </div>;
}

export function CutTree({ events, frame, pv, fixed, onSelect, zoom }: {
  events: TreeEvent[]; frame: number; pv: number[]; fixed: boolean; onSelect: (node: TreeNode) => void; zoom?: number;
}) {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const current = events[frame];
  const map = new Map<string, TreeNode>();
  function add(path: number[]) {
    const k = key(path);
    if (!map.has(k)) map.set(k, { path, label: path.length ? fixed ? `${path.map(p => p + 1).join('.')}` : pointName(path.at(-1)!) : '根节点',
      detail: path.length % 2 ? 'MIN' : 'MAX', state: 'pending' });
    return map.get(k)!;
  }
  for (const [index, event] of events.slice(0, frame + 1).entries()) {
    const node = add(event.path);
    if (node.state === 'pending') { node.state = 'visited'; node.frame = index; }
    if (event.value !== undefined) node.detail = String(event.value);
    for (const child of event.kids ?? []) add([...event.path, child]);
    for (const child of event.skipped ?? []) {
      const cut = add([...event.path, child]); cut.state = 'pruned'; cut.detail = '已剪枝'; cut.frame = index;
    }
  }
  for (const node of map.values()) {
    if (current?.kind === '完成' && node.path.length > 0 && node.path.every((p, index) => p === pv[index])) node.state = 'best';
    else if (current && key(node.path) === key(current.path)) node.state = 'current';
  }
  const nodes = [...map.values()].filter(node => !collapsed.some(branch => key(node.path).startsWith(branch + '/')));
  const expandable = nodes.filter(node => node.path.length && node.path.length < 3 && [...map.values()].some(child => key(child.path.slice(0, -1)) === key(node.path)));
  return <>
    <Plot nodes={nodes} zoom={zoom} stage={current && `${current.kind}:${frame}`} onSelect={onSelect} />
    {!!expandable.length && <details className={styles.nodeOptions}><summary>展开与收起分支</summary>
      <div className={styles.chips}>{expandable.map(node => <button key={key(node.path)} type="button" aria-expanded={!collapsed.includes(key(node.path))}
        onClick={() => setCollapsed(previous => previous.includes(key(node.path)) ? previous.filter(value => value !== key(node.path)) : [...previous, key(node.path)])}>{node.path.map(p => fixed ? p + 1 : pointName(p)).join(' → ')}</button>)}</div>
    </details>}
  </>;
}

export function RecordedAlphaTree({ roots, pv, selected, choose, zoom }: {
  roots: Candidate[]; pv: number[]; selected?: number; choose: (path: number[]) => void; zoom?: number;
}) {
  const [page, setPage] = useState(0);
  const unique = [...new Map(roots.map(row => [row.p, row])).values()];
  const count = Math.max(1, Math.ceil(unique.length / 5));
  const start = Math.min(page, count - 1);
  const displayed = unique.slice(start * 5, start * 5 + 5);
  if (pv.length && !displayed.some(row => row.p === pv[0])) displayed.push({ p: pv[0] });
  const nodes: TreeNode[] = [{ path: [], state: 'visited', label: '搜索根' }];
  for (const row of displayed) nodes.push({ path: [row.p], state: row.p === selected ? 'current' : row.p === pv[0] ? 'best' : 'visited',
    label: pointName(row.p), detail: row.score === undefined ? undefined : String(row.score) });
  for (let i = 1; i < Math.min(5, pv.length); i++) nodes.push({ path: pv.slice(0, i + 1), label: pointName(pv[i]), state: 'best', detail: 'PV' });
  return <>
    <Plot nodes={nodes} zoom={zoom} onSelect={node => choose(node.path)} />
    <p className={styles.note}>保留的根节点与主变化片段</p>
    {count > 1 && <div className={styles.chips}><button disabled={!start} onClick={() => setPage(start - 1)}>上一组根候选</button>
      <span>{start + 1} / {count}</span><button disabled={start >= count - 1} onClick={() => setPage(start + 1)}>下一组根候选</button></div>}
  </>;
}

export function VisitTree({ roots, children, selected, choose, simulations, zoom }: {
  roots: Candidate[]; children: Candidate[]; selected?: number; choose: (node: number[]) => void; simulations?: number; zoom?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const [replyPage, setReplyPage] = useState(0);
  const [page, setPage] = useState(0);
  const count = Math.max(1, Math.ceil(roots.length / 6));
  const start = Math.min(page, count - 1);
  const nodes: TreeNode[] = [{ path: [], state: 'visited', label: '根节点', detail: simulations === undefined ? undefined : `${simulations} 次模拟` }];
  const shown = roots.slice(start * 6, start * 6 + 6);
  const focus = roots.find(row => row.p === selected);
  const showReplies = expanded && focus && shown.includes(focus);
  for (const row of shown) nodes.push({ path: [row.p], label: pointName(row.p), detail: row.visits === undefined ? undefined : `${row.visits} 次`, state: row.p === selected ? 'current' : 'visited' });
  if (showReplies) for (const row of children.slice(replyPage * 5, replyPage * 5 + 5)) nodes.push({ path: [focus.p, row.p], label: pointName(row.p), detail: `${row.visits} 次`, state: 'visited' });
  return <>
    <Plot nodes={nodes} zoom={zoom} onSelect={item => choose(item.path)} />
    <div className={styles.chips}>
      {count > 1 && <><button disabled={start === 0} onClick={() => setPage(start - 1)}>上一组根候选</button><span>{start + 1} / {count}</span><button disabled={start === count - 1} onClick={() => setPage(start + 1)}>下一组根候选</button></>}
      {showReplies && children.length > 5 && <button type="button" onClick={() => setReplyPage(current => (current + 1) % Math.ceil(children.length / 5))}>切换应手组</button>}
      {!!children.length && <button aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? '收起应手' : '展开应手'}</button>}
    </div>
  </>;
}
