import gsap from 'gsap';
import { useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import styles from './Algorithms.module.css';

const algorithms = [
  {
    id: 'greedy', name: 'Greedy', label: '贪心',
    description: '比较各落点的攻防得分，选择得分最高的一手。',
    example: '示意候选评分',
  },
  {
    id: 'mcts', name: 'MCTS', label: '蒙特卡洛树搜索',
    description: '反复模拟对局，把更多搜索机会留给有潜力的落点。',
    example: '决策流程示意', steps: ['选择', '扩展', '模拟', '回传'],
  },
  {
    id: 'ab', name: 'Alpha-Beta', label: '剪枝搜索',
    description: '推演双方的最佳应对，跳过不会改变决策的分支。',
    example: '搜索过程示意', steps: ['评估局面', '更新边界', '剪枝'],
  },
] as const;

function Tree({ prune }: { prune: boolean }) {
  return (
    <svg className={`${styles.motif} ${styles.tree}`} viewBox="0 0 250 100" aria-hidden="true">
      <path d="M125 15 L55 55 M125 15 L125 55 M55 55 L25 90 M55 55 L80 90 M125 55 L110 90 M125 55 L140 90" />
      <path className={prune ? styles.pruned : undefined} d="M125 15 L195 55 M195 55 L170 90 M195 55 L225 90" />
      <circle data-motion cx="125" cy="15" r="9" />
      <circle data-motion cx="55" cy="55" r={prune ? 7 : 6} />
      <circle data-motion cx="125" cy="55" r={prune ? 6 : 7} />
      <circle data-motion className={prune ? styles.prunedNode : undefined} cx="195" cy="55" r="6" />
      {[25, 80, 110, 140].map(x => <circle data-motion key={x} cx={x} cy="90" r="4" />)}
      {prune
        ? <path className={styles.pruned} d="M165 85 l10 10 m0 -10 l-10 10 M220 85 l10 10 m0 -10 l-10 10" />
        : [170, 225].map(x => <circle data-motion key={x} cx={x} cy="90" r="4" />)}
    </svg>
  );
}

export function Algorithms() {
  const [selected, setSelected] = useState(0);
  const section = useRef<HTMLElement>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  useLayoutEffect(() => {
    const motion = gsap.matchMedia(section.current!);
    motion.add('(prefers-reduced-motion: no-preference)', () => {
      const tab = tabs.current[selected]!;
      const panel = section.current!.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!;
      const timeline = gsap.timeline({ defaults: { clearProps: 'opacity,transform' } })
        .from(panel, { y: 4, opacity: .55, duration: .22, ease: 'power2.out' })
        .from(tab.querySelectorAll('[data-motion]'), {
          scale: selected === 0 ? 1 : .25, scaleX: selected === 0 ? .04 : .25,
          opacity: .2, duration: .48, stagger: .04, ease: 'power2.out',
        }, 0);
      const bars = panel.querySelectorAll('[data-motion]');
      if (bars.length) timeline.from(bars, { scaleX: .04, opacity: .2, duration: .44, stagger: .07 }, .08);
    });
    return () => motion.revert();
  }, [selected]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const length = algorithms.length;
    const next = ({
      ArrowLeft: (index + length - 1) % length, ArrowRight: (index + 1) % length,
      Home: 0, End: length - 1,
    } as Record<string, number>)[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setSelected(next);
    tabs.current[next]?.focus();
  }

  return (
    <section ref={section} className={styles.algorithms} id="algorithms" aria-label="算法探索">
      <div className={styles.grid} role="tablist" aria-label="算法选择">
        {algorithms.map(({ id, name, label }, index) => (
          <button key={id} type="button" ref={element => { tabs.current[index] = element; }}
            className={styles.tab} id={`tab-${id}`} role="tab" aria-controls={`panel-${id}`}
            aria-selected={index === selected} tabIndex={index === selected ? 0 : -1}
            onClick={() => setSelected(index)} onKeyDown={event => navigate(event, index)}>
            <span className={styles.tabLabel}><strong>{name}</strong><span>{label}</span></span>
            {id === 'greedy'
              ? <span className={`${styles.motif} ${styles.bars}`} aria-hidden="true"><i data-motion /><i data-motion /><i data-motion /><i data-motion /></span>
              : <Tree prune={id === 'ab'} />}
          </button>
        ))}
      </div>
      {algorithms.map((item, index) => (
        <div key={item.id} className={styles.panel} id={`panel-${item.id}`} role="tabpanel"
          aria-labelledby={`tab-${item.id}`} hidden={selected !== index} tabIndex={0}>
          <p>{item.description}</p>
          <div className={styles.example}>
            <div className={styles.exampleLabel}>{item.example}</div>
            {'steps' in item
              ? <div className={styles.flow}>{item.steps.map(step => <span key={step}>{step}</span>)}</div>
              : [['H8', 96], ['G9', 68], ['I8', 42]].map(([position, width], i) => (
                <div className={styles.sample} key={position}>
                  <span>{position}</span><i data-motion style={{ width: `${width}%` }} aria-hidden="true" />
                  {i === 0 && <b>优先</b>}
                </div>
              ))}
          </div>
        </div>
      ))}
    </section>
  );
}
