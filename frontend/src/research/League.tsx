import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Chart, Ring, axis, colors, label } from './Chart';
import { Evidence, Head, Metrics, Rows, Tabs } from './Parts';
import { family, isMatch, isProbe, isTest, moves, number, pairs, percent, standings, sum, timeout } from './model';
import type { Data, Match } from './model';
import { Results } from './Archive';
import s from './Research.module.css';

const families = ['Greedy', 'MCTS', 'Alpha-Beta'];
const palette = [colors[1], colors[0], colors[2]];
const batches = ['screen', 'choose', 'final', 'work'];
const names = ['筛选', '选型', '决赛', '固定工作量'];

function Configuration({ run, name }: { run: Match; name: string }) {
  const info = run.players[name];
  const r = standings(run.games).find((row) => row.name === name)!;
  return (
    <>
      <Head title={family(info.algo_tag) + ' · ' + name}>
        <em>
          {String(info.config?.profile ?? '')}　{info.version}
        </em>
      </Head>
      <Metrics
        items={[
          [r.points.toFixed(1), '积分'],
          [percent(r.points, r.total), '得分率'],
          [percent(r.wins, r.total), '胜率'],
        ]}
      />
      <p>
        {r.wins} 胜 {r.draws} 和 {r.losses} 负。每组对阵只换先一对，结果限于本次开局。
      </p>
    </>
  );
}

function History({ data }: { data: Data }) {
  const tests = data.runs.filter(isTest);
  const sizes = batches.map(id => data.runs.filter(isMatch).find(r=>r.id===id)!.games.length);
  const total = sum(sizes);
  const first = data.runs.filter(isProbe).find((r) => r.id === 'correctness')!;
  const changes = [
    ['greedy', 'baseline', 'retention'],
    ['guard', 'M8', 'D'],
  ].map(([key, a, b]) => {
    const run = tests.find((t) => t.id === key)!;
    return [a, b].map((k) => run.rows.find((r) => r.name === k)!.correct);
  });
  const stages = [
    ['正确性验证', 'correctness', sum(first.rows.map((r) => r.total)) + ' 条 TCP 观测'],
    ['战术候选增强', 'greedy', '困难题命中 ' + changes[0].join(' → ')],
    ['MCTS 搜索优化', 'mcts', sum(tests.find((t) => t.id === 'mcts')!.counts!) + ' 局消融对战'],
    ['防守与稳定性', 'guard', '困难题命中 ' + changes[1].join(' → ')],
    ['配置验收', 'final', total + ' 局 · 四批换先'],
  ];
  return (
    <>
      <Head title="五阶段研究历程">
        <Link to="/experiments">实验档案 ↗</Link>
      </Head>
      <div className={s.steps}>
        {stages.map(([title, id, text], i) => (
          <Link to={'/experiments/' + id} key={id}>
            <em>0{i + 1}</em>
            <h3>{title}</h3>
            <small>{text}</small>
          </Link>
        ))}
      </div>
      <div className={s.duo}>
        <section>
          <Head title={'阶段五 · '+total+' 局分布'}><Link to="/analysis/compare">分批查看 ↗</Link></Head>
          <div className={s.strip}>{sizes.map((n,i)=>
            <Link key={names[i]} style={{flex:n,background:colors[i]}} to={'/analysis/compare?batch='+batches[i]}
              title={names[i]+' · '+n+' 局'}>{n}</Link>)}</div>
          <div className={s.row}>{names.map((name,i)=><small key={name}><i style={{background:colors[i]}}/>
            {name}　{percent(sizes[i],total)}</small>)}</div>
        </section>
        <section>
          <Head title="战术回归"><Link to="/analysis/ablation">查看对照 ↗</Link></Head>
          {changes.map(([before,after],i)=>
            <Link key={i} className={s.slope} to={'/analysis/ablation?tab='+(i?'guard':'greedy')}>
              {i?'阶段四':'阶段二'}
              <span><b style={{left:percent(before-20,12),width:percent(after-before,12)}}><span>{before}</span><span>{after}</span></b></span>
              +{after-before} 题
            </Link>)}
          <small>横轴 20–32 题，各阶段在同一历史困难集上单独对照。</small>
        </section>
      </div>
    </>
  );
}

export function Overview({ data }: { data: Data }) {
  const final = data.runs.filter(isMatch).find((r) => r.id === 'final')!;
  const rows = standings(final.games);
  const [ratio, setRatio] = useState(0);
  const [picked, setPicked] = useState(rows[0].name);
  const reasons = [...new Set(final.games.map((g) => g.reason))];
  return (
    <>
      <div className={s.intro}>
        <Metrics
          items={[
            [rows.length, '决赛配置'],
            [pairs(final.games), '换先配对'],
            [number(moves(final)), '正式手数'],
            [final.games.filter(timeout).length, '裁判超时'],
          ]}
        />
        <small>阶段五 · 决赛　 /　胜 1 分，和 0.5 分，负 0 分</small>
      </div>
      <div className={s.split}>
        <section>
          <Head title="六引擎决赛">
            <Tabs items={['积分', '得分率']} index={ratio} select={setRatio} />
          </Head>
          <p>
            {number(final.games[0].limit)} ms　·　单开局 {final.games[0].opening}　·　每组配置各 {rows[0].total} 局
          </p>
          <div className={s.ranks}>
            {rows.map((r) => {
              const algo = family(final.players[r.name].algo_tag);
              const color = palette[families.indexOf(algo)];
              return (
                <button
                  key={r.name}
                  aria-pressed={r.name === picked}
                  onClick={() => setPicked(r.name)}
                  title={r.name + '　' + r.wins + ' 胜 ' + r.draws + ' 和 ' + r.losses + ' 负'}
                >
                  <span>{String(rows.findIndex((x) => x.points === r.points) + 1).padStart(2, '0')}</span>
                  <b style={{ color }}>{r.name}</b>
                  <span>{algo}</span>
                  <div>
                    <div
                      style={{
                        width: percent(r.points, r.total),
                        background: 'linear-gradient(90deg,' + color + '99,' + color + ')',
                      }}
                    />
                  </div>
                  <b>{ratio ? percent(r.points, r.total) : r.points.toFixed(1)}</b>
                </button>
              );
            })}
          </div>
          <div className={s.scale}>
            {Array.from({ length: 6 }, (_, i) => (
              <span key={i}>{ratio ? i * 20 + '%' : (i * rows[0].total) / 5}</span>
            ))}
          </div>
          <div className={s.row}>
            <div className={s.tools}>
              {families.map((f, i) => (
                <small key={f}>
                  <i style={{ background: palette[i] }} />
                  {f}
                </small>
              ))}
            </div>
            <Link to={'/analysis/compare?player=' + picked}>配置对比 →</Link>
          </div>
        </section>
        <section>
          <Head title="终局构成">
            <Evidence id="final">决赛档案</Evidence>
          </Head>
          <Ring
            items={reasons.map((reason) => [
              reason === 'FIVE' ? '五连' : reason === 'BOARD_FULL' ? '满盘和棋' : reason,
              final.games.filter((g) => g.reason === reason).length,
            ])}
            title="决赛局数"
            unit="局"
          />
          <hr />
          <Configuration run={final} name={picked} />
        </section>
      </div>
      <History data={data} />
    </>
  );
}

function Difference({ run, selected, pick }: { run: Match; selected: string; pick: (key: string) => void }) {
  const rows = standings(run.games);
  const groups = [
    ['G0', 'GP'],
    ['M1', 'M8'],
    ['A', 'E'],
  ];
  return (
    <div className={s.duo}>
      <section>
        <Head title="同算法配置 · 决赛积分差">
          <em>满分 {rows[0].total} 分</em>
        </Head>
        {groups.map((keys, i) => {
          const [a, b] = keys.map((key) => rows.find((r) => r.name === key)!);
          return (
            <div className={s.delta} key={a.name} style={{ color: palette[i] }}>
              <span>{families[i]}</span>
              <div>
                <div
                  style={{
                    left: percent(Math.min(a.points, b.points), a.total),
                    width: percent(Math.abs(b.points - a.points), a.total),
                  }}
                />
                {[a, b].map((r) => (
                  <button
                    key={r.name}
                    aria-pressed={selected === r.name}
                    style={{ left: percent(r.points, r.total) }}
                    onClick={() => pick(r.name)}
                  >
                    {r.name} · {r.points}
                  </button>
                ))}
              </div>
              <b>
                {b.points > a.points ? '+' : ''}
                {(b.points - a.points).toFixed(1)}
              </b>
            </div>
          );
        })}
        <small>同一联赛内的整套配置差值，多个开关共同变化。</small>
      </section>
      <section>
        <Head title="配置详情">
          <em>点击左图圆点切换</em>
        </Head>
        <Configuration run={run} name={selected} />
      </section>
    </div>
  );
}

export function Comparison({ data }: { data: Data }) {
  const [params, set] = useSearchParams();
  const [metric, choose] = useState(0);
  const runs = batches.map((key) => data.runs.filter(isMatch).find((r) => r.id === key)!);
  const run = runs.find((r) => r.id === params.get('batch')) ?? runs[2];
  const selected = params.get('player') ?? 'M8';
  const stats = standings(run.games);
  const board = stats.map((row) => row.name);
  const player = board.includes(selected) ? selected : stats[0].name;
  const switchBatch = (i: number) => set({ batch: runs[i].id }, { replace: true });
  const select = (name: string) => set({ batch: run.id, player: name }, { replace: true });
  const games = run.games;
  return (
    <>
      <div className={s.split}>
        <section>
          <Head title="阶段五 · 四批实验规模">
            <Tabs items={['局数', '总手数', '每局手数']} index={metric} select={choose} />
          </Head>
          <Chart
            title="阶段五四批实验规模"
            height="clamp(250px,39vh,390px)"
            onPick={switchBatch}
            option={{
              grid: { left: 54, right: 18, top: 40, bottom: 42 },
              xAxis: {
                type: 'category',
                data: names,
                ...axis,
                splitLine: { show: false },
                axisLabel: { interval: 0, color: '#e6e5d8', fontSize: 14 },
              },
              yAxis: { type: 'value', ...axis },
              series: [
                {
                  type: 'bar',
                  barMaxWidth: 85,
                  label,
                  showBackground: true,
                  backgroundStyle: { color: 'transparent' },
                  data: runs.map((r, i) => ({
                    value: [r.games.length, moves(r), Number((moves(r) / r.games.length).toFixed(1))][metric],
                    itemStyle: { color: colors[i], borderRadius: [5, 5, 0, 0], opacity: r === run ? 1 : 0.75 },
                  })),
                },
              ],
            }}
          />
          <div className={s.tools}>
            {names.map((n, i) => (
              <button key={n} aria-pressed={run === runs[i]} onClick={() => switchBatch(i)}>
                <i style={{ background: colors[i] }} />
                {n}
              </button>
            ))}
          </div>
        </section>
        <section>
          <Head title={run.title}>
            <Evidence id={run.id} />
          </Head>
          <Metrics
            items={[
              [games.length, '局数'],
              [pairs(games), '换先配对'],
              [number(moves(run)), '正式手数'],
            ]}
          />
          <Rows
            items={[
              ['预算', run.budget],
              ['开局 / 基种子', games[0].opening + ' / ' + run.seed],
              ['每局均手', number(moves(run) / games.length)],
              ['裁判超时', games.filter(timeout).length + ' 局'],
            ]}
          />
          <p>
            {games.filter((g) => g.reason === 'FIVE').length} 局五连，
            {games.filter((g) => g.reason === 'BOARD_FULL').length} 局满盘和棋。
            {run.id !== 'final' ? '对手与参赛局数各异，请按对阵查看。' : '每个对阵一对换先。'}
          </p>
        </section>
      </div>
      {run.id === 'final' && <Difference run={run} selected={player} pick={select} />}
      <div className={s.duo}>
        <section>
          <Head title="胜和负分布" />
          <Chart
            title="胜和负堆叠图"
            height={Math.max(260, board.length * 34 + 50)}
            onPick={(i) => select(board[i])}
            option={{
              legend: { top: 0, textStyle: { color: '#ccded4' } },
              grid: { left: 40, right: 15, top: 40, bottom: 35 },
              yAxis: { ...axis, type: 'category', inverse: true, data: board, splitLine: { show: false } },
              xAxis: { ...axis, type: 'value', minInterval: 1 },
              color: [colors[0], colors[1], colors[3]],
              series: (['wins', 'draws', 'losses'] as const).map((k, i) => ({
                name: ['胜', '和', '负'][i],
                type: 'bar',
                stack: '局数',
                data: stats.map((r) => r[k]),
              })),
            }}
          />
        </section>
        <section>
          <Head title="本批实战成绩" />
          <Results run={run} />
        </section>
      </div>
      <div className={s.split}>
        <section>
          <Head title="对阵胜率">
            <em>行对列 · 空格表示未交手</em>
          </Head>
          <div className={s.table}>
            <table className={s.heat}>
              <thead>
                <tr>
                  <th>胜率</th>
                  {board.map((n) => (
                    <th key={n}>{n}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {board.map((name) => (
                  <tr key={name}>
                    <th>{name}</th>
                    {board.map((other) => {
                      const duel = games.filter(
                        (g) => (g.black === name && g.white === other) || (g.white === name && g.black === other),
                      );
                      const result = standings(duel).find((r) => r.name === name);
                      return (
                        <td key={other}>
                          {result && (
                            <button
                              onClick={() => select(name)}
                              title={name + ' 对 ' + other + ' · ' + result.wins + ' 胜 / ' + result.total + ' 局'}
                              style={{
                                background:
                                  'rgb(138 217 187 / ' + (0.1 + (0.65 * result.wins) / result.total) + ')',
                                color: result.wins * 2 >= result.total ? '#07140e' : '#f0eee2',
                              }}
                            >
                              {percent(result.wins, result.total)}
                            </button>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section>
          <Head title="逐对换先">
            <select aria-label="对阵配置" value={player} onChange={(e) => select(e.target.value)}>
              {board.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </Head>
          <Rows
            items={board
              .filter((n) => n !== player)
              .flatMap((n) => {
                const duel = games.filter(
                  (g) => [g.black, g.white].includes(player) && [g.black, g.white].includes(n),
                );
                const score = standings(duel).find((r) => r.name === player);
                return score
                  ? [
                      [
                        player + ' 对 ' + n,
                        score.wins +
                          ' 胜 ' +
                          score.draws +
                          ' 和 ' +
                          score.losses +
                          ' 负　·　' +
                          score.points +
                          ' / ' +
                          score.total +
                          ' 分',
                      ] as [string, string],
                    ]
                  : [];
              })}
          />
        </section>
      </div>
    </>
  );
}
