import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { caseStudy, studyId, studySteps } from '../replay/caseStudy';
import { coordinate, fromRecord, renderPosition } from '../arena/playback';
import { Chart, Ring, axis, colors } from './Chart';
import { Evidence, Head, Metrics, Rows, Tabs } from './Parts';
import { Results, Scores } from './Archive';
import { isMatch, isPvs, isTest, link, number, percent } from './model';
import type { Benchmark, Data, Score, Test } from './model';
import { Position, useRecord } from './Position';
import s from './Research.module.css';

function Segments({ name, row, color }: { name: string; row: Score; color: string }) {
  return (
    <div className={s.segments}>
      <div className={s.row}>
        <h2>{name}</h2>
        <strong style={{ color }}>
          {row.correct} / {row.total}　{percent(row.correct, row.total)}
        </strong>
      </div>
      <div style={{ gridTemplateColumns: 'repeat(' + row.total + ',1fr)' }} aria-hidden>
        {Array.from({ length: row.total }, (_, i) => (
          <span
            key={i}
            style={{ background: i < row.correct ? color : '#30473d', animationDelay: i * 8 + 'ms' }}
          />
        ))}
      </div>
    </div>
  );
}

function Pvs({ run }: { run: Benchmark }) {
  const [metric, setMetric] = useState(0);
  const [index, setIndex] = useState(2);
  const r = run.rows[index];
  return (
    <>
      <div className={s.split}>
        <section>
          <Head title="C++ · 主变搜索对照">
            <Tabs items={['节点数', '中位耗时']} index={metric} select={setMetric} />
          </Head>
          <Chart
            title="PVS 开关对照"
            onPick={setIndex}
            option={{
              legend: { top: 0, textStyle: { color: '#cad9cf' } },
              grid: { top: 50, bottom: 42, left: 52, right: 14 },
              xAxis: { ...axis, type: 'category', data: run.rows.map((v) => v.name), splitLine: { show: false } },
              yAxis: { ...axis, type: 'value', name: metric ? 'ms' : '节点' },
              series: ['关闭 PVS', '开启 PVS'].map((name, i) => ({
                name,
                type: 'bar',
                barMaxWidth: 48,
                data: run.rows.map((v) => (metric ? (i ? v.on : v.off) : i ? v.after : v.before)),
              })),
            }}
          />
        </section>
        <section>
          <Head title={r.name}>
            <Evidence id={run.id} />
          </Head>
          <Rows
            items={[
              ['搜索深度', r.depth],
              ['节点中位数', r.before + ' → ' + r.after],
              ['中位耗时', r.off + ' → ' + r.on + ' ms'],
              ['节点变化', percent(r.after - r.before, r.before)],
            ]}
          />
          <p>相同局面、相同深度，每配置重复三次。历史实战还改变了实现和深度，单独列入对战档案。</p>
        </section>
      </div>
      <Results run={run} />
    </>
  );
}

const contrasts = [
  {
    id: 'greedy',
    title: 'Greedy · 候选增强',
    before: 'baseline',
    after: 'retention',
    note: '候选保护保留了更多战术点。耗时取同一组离线观测的中位数。',
  },
  {
    id: 'mcts',
    title: 'MCTS · 战术消融',
    before: 'M1',
    after: 'M8',
    note: '同一组局面、种子 113、上限 256 次模拟。M8 同时启用根候选增强、启发式模拟与根 VCF。',
  },
  {
    id: 'guard',
    title: 'MCTS · 防守核验',
    before: 'M8',
    after: 'D',
    note: 'D 在 M8 上加入动态根核验。历史题用于开发回归，实战时限表现另计。',
  },
  { id: 'pvs', title: 'Alpha-Beta · PVS' },
];

export function Ablation({ data }: { data: Data }) {
  const [params, set] = useSearchParams();
  const index = Math.max(
    0,
    contrasts.findIndex((c) => c.id === params.get('tab')),
  );
  const choice = contrasts[index];
  const run = data.runs.find((r) => r.id === choice.id)!;
  return (
    <>
      <Tabs
        items={contrasts.map((c) => c.title)}
        index={index}
        select={(i) => set({ tab: contrasts[i].id }, { replace: true })}
      />
      {isPvs(run) ? <Pvs run={run} /> : isTest(run) && <Contrast key={run.id} run={run} choice={choice} />}
    </>
  );
}

function Contrast({ run, choice }: { run: Test; choice: (typeof contrasts)[number] }) {
  const before = run.rows.find((r) => r.name === choice.before)!;
  const [name, select] = useState(choice.after);
  const after = run.rows.find((r) => r.name === name)!;
  const change = after.correct - before.correct;
  const options = run.rows.filter((r) => r !== before);
  return (
    <>
      <div className={s.split}>
        <section>
          <Head title={run.id === 'mcts' ? '固定模拟量 · 正确题数' : '历史困难集 · 正确题数'}>
            <select aria-label="对照配置" value={after.name} onChange={(e) => select(e.target.value)}>
              {options.map((r) => (
                <option key={r.name} value={r.name}>
                  {before.name} → {r.name}
                </option>
              ))}
            </select>
          </Head>
          <Segments name={'对照 · ' + before.name} row={before} color={colors[1]} />
          <Segments key={after.name} name={'实验 · ' + after.name} row={after} color={colors[0]} />
          <small>每格一题，按答对数量排列。</small>
          <div className={s.fact}>
            {after.name === choice.after ? choice.note : '当前对照采用同一批局面，配置代号以原始实验表为准。'}
          </div>
        </section>
        <section>
          <Head title="对照条件">
            <Evidence id={run.id}>查看证据</Evidence>
          </Head>
          <Rows
            items={[
              ['实验条件', run.budget],
              ['答对变化', (change > 0 ? '+' : '') + change + ' 题'],
              ['正确率变化', number((100 * change) / before.total) + ' 个百分点'],
            ]}
          />
          {before.attack != null && (
            <Rows
              items={[
                ['漏杀', before.attack + ' → ' + after.attack],
                ['漏防', before.defense + ' → ' + after.defense],
              ]}
            />
          )}
          {before.ms != null && after.ms != null && (
            <Rows items={[['中位耗时', number(before.ms) + ' → ' + number(after.ms) + ' ms']]} />
          )}
          {run.counts && (
            <p>
              实战筛选 {run.counts[0]} 局，确认 {run.counts[1]} 局。
              {run.timeouts && '两批裁判超时分别为 ' + run.timeouts.join('、') + ' 局。'}
            </p>
          )}
          {run.id === 'guard' && <Link to="/analysis/performance?tab=timeout">查看 250 ms 实战超时 →</Link>}
        </section>
      </div>
      <Head title="各配置结果" />
      <Scores run={run} />
    </>
  );
}

function HistoricalCase({ data }: { data: Data }) {
  const [params, change] = useSearchParams();
  const index = Math.max(0, studySteps.findIndex(n => String(n) === params.get('step')));
  const step = studySteps[index];
  const set = (i: number) => change({ tab: 'case', step: String(studySteps[i]) }, { replace: true });
  const { game, error, retry } = useRecord(studyId);
  const [verified, verify] = useState<number>();
  useEffect(() => {
    if (!game?.moves[step - 1]) return;
    let current = true;
    const before = renderPosition(fromRecord(game), step - 1);
    caseStudy(game, before.board.flat(), step, game.moves[step - 1].color).then((result) => {
      if (current) verify(result ? step : undefined);
    });
    return () => {
      current = false;
    };
  }, [game, step]);
  const run = data.runs.filter(isMatch).find((r) => r.games.some((g) => g.id === studyId));
  if (!run || (game && !game.moves[step - 1])) return <p role="alert">档案中没有对应的历史棋步。</p>;
  if (error) return <p role="alert">{error} <button onClick={retry}>重试</button></p>;
  if (!game) return <p role="status">正在读取历史对局…</p>;
  const move = game.moves[step - 1];
  return (
    <div className={s.split}>
      <section>
        <Head title="第 23 局 · 落子前局面">
          <Tabs items={studySteps.map((k) => '正式 ' + k + ' 手')} index={index} select={set} />
        </Head>
        <Position game={game} step={step - 1} mark={verified === step} />
        <p>
          预置 {game.initial_moves.length} 子，已完成 {step - 1} 手。
          {verified === step && '玉青星标为 E7 核验点。'}
        </p>
      </section>
      <section>
        <Head title={run.title}>
          <Evidence id={run.id} />
        </Head>
        <Metrics
          items={[
            [step, '正式手数'],
            [move.turn, '原档编号'],
            [coordinate(move), '实际落点'],
          ]}
        />
        {verified === step && (
          <div className={s.fact}>局面核验 · 白方可从 E7 连续冲四，沿 E7 → F7 → F8 → H10 → H6 形成双胜点。</div>
        )}
        <Link className={s.button} to={link(game.game_id, step)}>
          复盘本手 ↗
        </Link>
      </section>
    </div>
  );
}

export function Tactics({ data }: { data: Data }) {
  const [params, set] = useSearchParams();
  const tab = params.get('tab');
  const index = tab === 'history' ? 1 : tab === 'case' ? 2 : 0;
  const tests = data.runs.filter(isTest);
  const history = tests.find((r) => r.id === 'history')!;
  const first = tests.find((r) => r.id === 'new')!;
  const second = tests.find((r) => r.id === 'compiled')!;
  const run = index === 1 ? history : tab === 'compiled' ? second : first;
  const [picked, pick] = useState('M1');
  const current = run.rows.find((r) => r.name === picked) ?? run.rows[0];
  const comparison =
    index === 1
      ? [history.rows.find((r) => r.name === 'G0')!, current]
      : [first, second].map((t) => t.rows.find((r) => r.name === current.name)!);
  return (
    <>
      <Tabs
        items={['独立新题', '历史回归', '第 23 局']}
        index={index}
        select={(i) => set({ tab: ['new', 'history', 'case'][i] }, { replace: true })}
      />
      {index === 2 ? (
        <HistoricalCase data={data} />
      ) : (
        <>
          <div className={s.split}>
            <section>
              <Head title={index ? '历史困难集 · 逐配置对照' : '同一题集 · 两次运行'}>
                <select aria-label="评测配置" value={current.name} onChange={(e) => pick(e.target.value)}>
                  {run.rows.map((r) => (
                    <option key={r.name}>{r.name}</option>
                  ))}
                </select>
              </Head>
              <Metrics
                items={[
                  [run.rows.length, '配置组'],
                  [run.observations, '本批观测'],
                  [current.total, '每组计分题'],
                ]}
              />
              {comparison.map((r, i) => (
                <Segments
                  key={i + '-' + r.name}
                  name={index ? r.name : (i ? '重编译 · ' : '首轮 · ') + r.name}
                  row={r}
                  color={colors[i]}
                />
              ))}
              <small>
                每格一题，按答对数量排列。{index ? '本组为开发历史回归。' : '两批共享冻结题集，重复答题单独计分。'}
              </small>
            </section>
            <section>
              <Head title={index ? '本组核验' : '独立题目构成'} />
              {index ? (
                <Ring
                  title="历史题"
                  unit="题"
                  items={[
                    ['答对', current.correct],
                    ['漏杀', current.attack!],
                    ['漏防', current.defense!],
                  ]}
                />
              ) : (
                <Ring
                  title="独立题"
                  unit="题"
                  items={[
                    ['计分', current.total],
                    ['仅验合法性', run.fixtures! - current.total],
                  ]}
                />
              )}
              <Rows
                items={[
                  ['当前批次', run.title],
                  ['漏杀 / 漏防', current.attack + ' / ' + current.defense],
                ]}
              />
              <p>
                {index
                  ? '历史困难集包含双胜点进攻和防守各 16 题。'
                  : '进攻项含成五、双胜点与连续冲四，防守项含必防和双胜点防守。'}
              </p>
              <div className={s.tools}>
                <Evidence id={run.id} />
                <button onClick={() => set({ tab: 'case' })}>查看第 23 局 →</button>
              </div>
            </section>
          </div>
          <Head title="各配置正确率">
            {!index && (
              <Tabs
                items={['首轮', '重编译']}
                index={run === second ? 1 : 0}
                select={(i) => set({ tab: i ? 'compiled' : 'new' }, { replace: true })}
              />
            )}
          </Head>
          <Scores run={run} />
        </>
      )}
    </>
  );
}
