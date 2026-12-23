import { memo, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { coordinate } from '../arena/playback';
import type { GameRecord, Move } from '../arena/protocol';
import { Chart, colors, axis, label } from './Chart';
import { Evidence, Head, Metrics, Rows, Tabs } from './Parts';
import { Results, Table } from './Archive';
import { cleanPairs, isMatch, isProbe, link, number, pairs, percent, quantile, sum, timeout } from './model';
import type { Data, Game, Match } from './model';
import { Position, useRecord } from './Position';
import s from './Research.module.css';

const sides = ['黑', '白'];
const times = (moves: Move[]) => moves.flatMap((m) => (m.elapsed_ms == null ? [] : [m.elapsed_ms]));

function Efficiency({ moves }: { moves: Move[] }) {
  const rows = sides.flatMap((side, index) =>
    ['nodes', 'simulations'].flatMap((field) => {
      const samples = moves.flatMap((move) => {
        const count = move.telemetry?.[field],
          ms = move.telemetry?.elapsed_ms;
        return move.color === index + 1 &&
          typeof count === 'number' &&
          count >= 0 &&
          typeof ms === 'number' &&
          ms > 0
          ? [{ count, ms }]
          : [];
      });
      if (!samples.length) return [];
      const work = sum(samples.map((r) => r.count)),
        duration = sum(samples.map((r) => r.ms));
      return [
        [
          side + ' · ' + (field === 'nodes' ? '节点' : '模拟'),
          samples.length,
          number(work),
          number(duration),
          number((work * 1000) / duration),
        ],
      ];
    }),
  );
  return (
    <section>
      <Head title="本局搜索效率" />
      {rows.length ? (
        <>
          <Table headers={['执色 · 单位', '样本手', '总量', '耗时 ms', '每秒']} rows={rows} />
          <p>累计工作量除以引擎自报总耗时，仅计工作量有记录且耗时大于零的手。节点与模拟分别统计。</p>
        </>
      ) : (
        <p>本局缺少可配对的引擎耗时和搜索计数。</p>
      )}
    </section>
  );
}

const Distribution = memo(function Distribution({ game }: { game: GameRecord }) {
  const limits = [1, 10, 50, 250, 1000, Infinity];
  return (
    <div className={s.duo}>
      <section>
        <Head title="裁判耗时分布">
          <em>单位 · 手</em>
        </Head>
        <Chart
          title="黑白方单手耗时分布"
          height={235}
          option={{
            grid: { top: 42, left: 36, bottom: 44, right: 12 },
            legend: { top: 0, textStyle: { color: '#dbe8de' } },
            xAxis: {
              ...axis,
              type: 'category',
              data: ['0', '1–9', '10–49', '50–249', '250–999', '≥1000'],
              splitLine: { show: false },
            },
            yAxis: { ...axis, type: 'value', minInterval: 1 },
            series: sides.map((name, i) => {
              const ms = times(game.moves.filter((m) => m.color === i + 1));
              return {
                type: 'bar',
                name,
                barMaxWidth: 34,
                data: limits.map((n, k) => ms.filter((t) => t >= (limits[k - 1] ?? 0) && t < n).length),
              };
            }),
          }}
        />
        <small>横轴单位为 ms，0 表示裁判记录不足 1 ms。</small>
      </section>
      <Efficiency moves={game.moves} />
    </div>
  );
});

function Curve({
  run,
  meta,
  record,
  choose,
}: {
  run: Match;
  meta: Game;
  record: GameRecord;
  choose: (id: string) => void;
}) {
  const [params, set] = useSearchParams();
  const { moves } = record;
  const n = Number(params.get('step'));
  const step = Number.isInteger(n) && n > 0 && n <= moves.length ? n : Math.ceil(moves.length * 0.72);
  const move = moves[step - 1];
  const update = (value: number) =>
    set({ game: meta.id, step: String(Math.min(moves.length, Math.max(1, value))) }, { replace: true });
  const distributions = useMemo(
    () =>
      sides.map((side, i) => {
        const samples = times(moves.filter((m) => m.color === i + 1));
        return [
          side + ' · ' + samples.length + ' 手',
          ...[0.5, 0.95, 0.99].map((q) => {
            const v = quantile(samples, q);
            return v == null ? '未记录' : number(v);
          }),
        ];
      }),
    [moves],
  );
  return (
    <>
      <div className={s.split}>
        <section>
          <Head title="逐手决策耗时">
            <select aria-label="选择棋局" value={meta.id} onChange={(e) => choose(e.target.value)}>
              {run.games.map((g) => (
                <option key={g.id} value={g.id} disabled={!g.moves}>
                  {g.id.slice(0, 6)}　{g.black} / {g.white}　{g.moves} 手
                </option>
              ))}
            </select>
          </Head>
          <div className={s.row}>
            <div className={s.tools}>
              {[meta.black, meta.white].map((name, i) => (
                <small key={i}>
                  <i style={{ background: colors[i] }} />
                  {sides[i]} · {name}
                </small>
              ))}
            </div>
            <em>时限 {number(meta.limit)} ms</em>
          </div>
          <Chart
            key={record.game_id}
            title="逐手裁判耗时，点击选择棋步"
            height="clamp(220px,32vh,380px)"
            scrub
            onPick={(i) => update(i + 1)}
            option={{
              grid: { top: 23, right: 25, bottom: 32, left: 55 },
              xAxis: {
                ...axis,
                type: 'category',
                boundaryGap: false,
                data: moves.map((_, i) => String(i + 1)),
                splitLine: { show: false },
                axisLabel: {
                  ...axis.axisLabel,
                  interval: Math.max(0, Math.ceil(moves.length / 10) - 1),
                  showMaxLabel: true,
                  hideOverlap: true,
                },
              },
              yAxis: { ...axis, type: 'value', max: Math.max(meta.limit, ...times(moves)) },
              series: sides.map((name, i) => ({
                name: name + ' · ms',
                type: 'line',
                connectNulls: true,
                showAllSymbol: true,
                symbol: 'circle',
                lineStyle: { width: 2 },
                areaStyle: { opacity: 0.065 },
                markLine: i
                  ? undefined
                  : {
                      symbol: 'none',
                      silent: true,
                      label: { show: false },
                      lineStyle: { color: '#eacf95' },
                      data: [{ xAxis: step - 1 }],
                    },
                data: moves.map((m, j) =>
                  m.color !== i + 1 || m.elapsed_ms == null
                    ? null
                    : {
                        value: m.elapsed_ms,
                        symbolSize: j === step - 1 ? 12 : 5,
                        itemStyle: { borderWidth: j === step - 1 ? 3 : 0, borderColor: '#fff3d8' },
                      },
                ),
              })),
            }}
          />
          <label className={s.slider}>
            <input
              type="range"
              aria-label="选取正式手数"
              min="1"
              max={moves.length}
              value={step}
              onChange={(e) => update(e.target.valueAsNumber)}
            />
            {step} / {moves.length} 手
          </label>
          <Table headers={['裁判耗时 · ms', 'P50', 'P95', 'P99']} rows={distributions} />
          <small>按执色统计有效样本，分位数取最近秩。拖动滑块或点选曲线查看落子。</small>
        </section>
        <section>
          <Head title={'第 ' + step + ' 手 · ' + sides[move.color - 1] + ' ' + coordinate(move)}>
            <em>
              {move.elapsed_ms == null
                ? '未记录'
                : move.elapsed_ms === 0
                  ? '<1 ms'
                  : number(move.elapsed_ms) + ' ms'}
            </em>
          </Head>
          <Position game={record} step={step} />
          <p>
            {meta.opening} · 预置 {meta.initial} 子 · {meta.id.slice(0, 8)}
          </p>
          <div className={s.tools}>
            <Link className={s.button} to={link(record.game_id, step)}>
              复盘本手 ↗
            </Link>
            <Evidence id={run.id}>样本来源</Evidence>
          </div>
        </section>
      </div>
      <Distribution game={record} />
    </>
  );
}

function Timings({ data }: { data: Data }) {
  const [params, set] = useSearchParams();
  const batches = data.runs.filter(isMatch);
  const id = params.get('game');
  const run = batches.find((r) => r.games.some((g) => g.id === id)) ?? batches[0];
  const meta =
    run.games.find((g) => g.id === id) ??
    run.games.find((g) => g.black === 'M8' && g.white === 'E') ??
    run.games[0];
  const available = data.available.includes(meta.id);
  const { game, error, retry } = useRecord(available ? meta.id : undefined);
  const choose = (key: string) => set({ game: key }, { replace: true });
  if (id && id !== meta.id) return <p role="alert">未找到此实验棋局。 <button onClick={() => choose(meta.id)}>查看默认棋局</button></p>;
  return (
    <>
      <select
        className={s.batch}
        aria-label="选择实战批次"
        value={run.id}
        onChange={(e) => {
          const batch = batches.find(b => b.id === e.target.value)!;
          const game = batch.games.find(g => g.moves > 0 && data.available.includes(g.id)) ?? batch.games[0];
          choose(game.id);
        }}
      >
        {batches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.title}
          </option>
        ))}
      </select>
      {!available || !meta.moves || error ? (
        <p role="alert">
          {error || '本局没有可读取的正式落子。'}{' '}
          {error && <button onClick={retry}>重试</button>}
          <button
            onClick={() => choose(run.games.find((g) => g.moves && data.available.includes(g.id))?.id ?? '')}
          >
            选择可用棋局
          </button>
        </p>
      ) : game ? (
        <Curve run={run} meta={meta} record={game} choose={choose} />
      ) : (
        <p role="status">读取棋谱中…</p>
      )}
    </>
  );
}

function Timeouts({ data }: { data: Data }) {
  const [exclude, pick] = useState(0);
  const run = data.runs.filter(isMatch).find((r) => r.id === 's4-screen')!;
  const kept = cleanPairs(run.games);
  const games = exclude ? kept : run.games;
  const ids = [...new Set(run.games.map((g) => g.pair))];
  return (
    <>
      <div className={s.split}>
        <section>
          <Head title="阶段四 · 250 ms 筛选">
            <Tabs items={['保留全部', '排除受影响整对']} index={exclude} select={pick} />
          </Head>
          <Metrics
            items={[
              [games.length, '保留局数'],
              [pairs(games), '换先配对'],
              [games.filter(timeout).length, '超时局数'],
              [percent(games.filter(timeout).length, games.length), '超时率'],
            ]}
          />
          <div className={s.pairs}>
            {ids.map((id) => {
              const pair = run.games.filter((g) => g.pair === id);
              return (
                <div key={id} style={{ opacity: exclude && pair.some(timeout) ? 0.18 : 1 }}>
                  {pair.map((g) => (
                    <Link
                      to={g.moves ? '/analysis/performance?game=' + g.id : link(g.id, 0)}
                      key={g.id}
                      style={{ background: timeout(g) ? colors[3] : pair.some(timeout) ? colors[1] : colors[0] }}
                      title={g.black + ' / ' + g.white + ' · ' + g.reason}
                      aria-label={g.id + ' ' + g.reason}
                    />
                  ))}
                </div>
              );
            })}
          </div>
          <p>每列为一组换先。朱红为裁判超时，金色为同对另一局。选中格子查看棋谱。</p>
        </section>
        <section>
          <Head title="统计口径">
            <Evidence id={run.id} />
          </Head>
          <Rows
            items={[
              ['原始局数', run.games.length],
              ['完整准时配对', pairs(kept)],
              ['受影响配对', pairs(run.games) - pairs(kept)],
              ['已剔除', run.games.length - games.length + ' 局'],
            ]}
          />
          <p>排除时同时移除另一执色的比赛，剩余样本只描述准时完成的配对。</p>
        </section>
      </div>
      <Head title="该口径下的对战结果" />
      <Results run={{ ...run, games }} />
    </>
  );
}

function Probes({ data }: { data: Data }) {
  const probes = data.runs.filter(isProbe);
  const [params, set] = useSearchParams();
  const [unit, choose] = useState(0);
  const run = probes.find((r) => r.id === params.get('run')) ?? probes[0];
  return (
    <div className={s.split}>
      <section>
        <Head title="TCP 单手探针">
          <Tabs items={['请求量', '超时率']} index={unit} select={choose} />
        </Head>
        <Chart
          title="各独立探针批次"
          onPick={(i) => set({ tab: 'tcp', run: probes[i].id }, { replace: true })}
          option={{
            grid: { left: 135, right: 72, top: 15, bottom: 32 },
            yAxis: {
              ...axis,
              type: 'category',
              inverse: true,
              splitLine: { show: false },
              data: probes.map((r) => r.title.replace('TCP ', '')),
            },
            xAxis: {
              ...axis,
              type: 'value',
              axisLabel: { color: '#acc1b5', formatter: unit ? '{value}%' : '{value}' },
            },
            series: [
              {
                type: 'bar',
                barMaxWidth: 26,
                data: probes.map((r) => {
                  const total = sum(r.rows.map((row) => row.total)),
                    missed = sum(r.rows.map((row) => row.timeout));
                  return {
                    value: unit ? Number(((100 * missed) / total).toFixed(2)) : total,
                    itemStyle: { color: missed ? colors[3] : colors[0] },
                    label: {
                      ...label,
                      position: 'right',
                      formatter: unit ? percent(missed, total) : missed + ' / ' + total,
                      fontSize: 14,
                    },
                  };
                }),
              },
            ],
          }}
        />
        <p>条末标注超时数 / 请求量或超时率。探针由验证方结束，单独统计。</p>
      </section>
      <section>
        <Head title="逐时限结果">
          <Evidence id={run.id} />
        </Head>
        <select
          value={run.id}
          aria-label="探针批次"
          onChange={(e) => set({ tab: 'tcp', run: e.target.value }, { replace: true })}
        >
          {probes.map((r) => (
            <option key={r.id} value={r.id}>
              {r.title}
            </option>
          ))}
        </select>
        <Results run={run} />
        <p>余量取该时限内最小的裁判时间余量。</p>
      </section>
    </div>
  );
}

export function Performance({ data }: { data: Data }) {
  const [params, set] = useSearchParams();
  const tabs = ['moves', 'timeout', 'tcp'];
  const index = Math.max(0, tabs.indexOf(params.get('tab') ?? 'moves'));
  return (
    <>
      <Tabs
        items={['逐手耗时', '实战超时', 'TCP 稳定性']}
        index={index}
        select={(i) => set({ tab: tabs[i] }, { replace: true })}
      />
      {index === 0 ? <Timings data={data} /> : index === 1 ? <Timeouts data={data} /> : <Probes data={data} />}
    </>
  );
}
