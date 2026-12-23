import { Link, useSearchParams, useLocation } from 'react-router-dom';
import { colors, Ring } from './Chart';
import {
  family,
  isMatch,
  isProbe,
  isPvs,
  kinds,
  link,
  moves,
  number,
  pairs,
  percent,
  stages,
  standings,
  sum,
} from './model';
import type { Data, Run, Test, Match } from './model';
import { Head, Rows } from './Parts';
import s from './Research.module.css';

function scale(run: Run) {
  if (isMatch(run)) return run.games.length + ' 局 · ' + pairs(run.games) + ' 对';
  if (isProbe(run)) return sum(run.rows.map((r) => r.total)) + ' 次请求';
  if (isPvs(run)) return run.rows.length + ' 个局面';
  return run.rows.length + ' 组 · 每组 ' + run.rows[0].total + ' 题';
}

export function Table({ headers, rows }: { headers: string[]; rows: (string | number)[][] }) {
  return (
    <div className={s.table}>
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row[0]}>
              {row.map((cell, i) => (
                <td key={i}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Results({ run }: { run: Run }) {
  if (isMatch(run))
    return (
      <Table
        headers={['配置', '胜', '和', '负', '积分', '胜率', '得分率']}
        rows={standings(run.games).map((r) => [
          r.name,
          r.wins,
          r.draws,
          r.losses,
          r.points,
          percent(r.wins, r.total),
          percent(r.points, r.total),
        ])}
      />
    );
  if (isProbe(run))
    return (
      <Table
        headers={['时限', '请求', '超时', '超时率', '最小余量']}
        rows={run.rows.map((r) => [
          r.name,
          r.total,
          r.timeout,
          percent(r.timeout, r.total),
          r.margin == null ? '未记录' : r.margin + ' ms',
        ])}
      />
    );
  if (isPvs(run))
    return (
      <Table
        headers={['局面', '深度', '关闭节点', '开启节点', '关闭 ms', '开启 ms']}
        rows={run.rows.map((r) => [r.name, r.depth, r.before, r.after, r.off, r.on])}
      />
    );
  return <Scores run={run} />;
}

export function Scores({ run }: { run: Test }) {
  const columns = [
    ['attack', '漏杀'],
    ['defense', '漏防'],
    ['ms', '中位 ms'],
    ['speed', '模拟 / 秒'],
  ] as const;
  const details = columns.filter(([k]) => run.rows.some((r) => r[k] != null));
  return (
    <Table
      headers={['配置', '答对', '正确率', ...details.map((d) => d[1])]}
      rows={run.rows.map((r) => [
        r.name,
        r.correct + '/' + r.total,
        percent(r.correct, r.total),
        ...details.map(([k]) => (r[k] == null ? '未记录' : number(r[k]))),
      ])}
    />
  );
}

function Games({ run, available }: { run: Match; available: string[] }) {
  const [params, set] = useSearchParams();
  const openings = [...new Set(run.games.map((g) => g.opening))];
  const value = params.get('opening') ?? '';
  const opening = openings.includes(value) ? value : '';
  const choose = (name: string) => {
    const next = new URLSearchParams(params);
    if (name) next.set('opening', name);
    else next.delete('opening');
    set(next, { replace: true });
  };
  const games = run.games.filter((g) => !opening || g.opening === opening);
  return (
    <>
      {run.elo && (
        <details>
          <summary>本批历史 Elo 估计</summary>
          <Table
            headers={['配置', '原档 Elo', '局数', '极端结果']}
            rows={Object.entries(run.elo.ratings).map(([name, r]) => [
              name,
              r.elo,
              r.games,
              r.extremal ? '是' : '否',
            ])}
          />
          <p>来源为本批 summary.json。{run.elo.note}</p>
        </details>
      )}
      <details>
        <summary>配置参数与引擎版本</summary>
        {Object.entries(run.players).map(([name, p]) => (
          <div key={name}>
            <h3>
              {name} · {family(p.algo_tag)}　{p.version}
            </h3>
            <pre>{p.config ? JSON.stringify(p.config, null, 2) : '未记录配置'}</pre>
          </div>
        ))}
      </details>
      <Head title="逐局记录">
        {openings.length > 1 && (
          <select aria-label="按开局筛选" value={opening} onChange={(e) => choose(e.target.value)}>
            <option value="">全部开局</option>
            {openings.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        )}
      </Head>
      {opening && <Results run={{ ...run, games }} />}
      {games.map((g) => (
        <div key={g.id} className={s.record}>
          <div>
            <b>
              黑 {g.black}　对　白 {g.white}
            </b>
            <small>
              {g.opening} · 预置 {g.initial} 子 · {g.moves} 手 · {g.reason}
            </small>
          </div>
          <div>
            {g.outcome === 'DRAW' ? '和棋' : g.outcome === 'BLACK_WIN' ? '黑胜' : '白胜'}
            <small>
              黑白种子　{g.seeds?.[g.blackId] ?? '未知'} / {g.seeds?.[g.whiteId] ?? '未知'}
            </small>
          </div>
          <details>
            <summary>编号与配对</summary>
            <small>
              赛事 {g.tournament} · 第 {g.seq} 局<br />
              棋局 {g.id}
              <br />
              配对 {g.pair ?? '未核实'}
            </small>
          </details>
          {available.includes(g.id) ? <div className={s.tools}>
            {g.moves > 0 && <Link to={'/analysis/performance?game='+g.id}>耗时</Link>}
            <Link to={link(g.id, g.moves)}>复盘 ↗</Link>
          </div> : <small>暂不可读</small>}
        </div>
      ))}
    </>
  );
}

function Detail({ run, data }: { run: Run; data: Data }) {
  const { search } = useLocation();
  const filters = new URLSearchParams(search);
  filters.delete('opening');
  const target = isMatch(run)
    ? run.stage===5 ? '/analysis/compare?batch='+run.id : '/analysis/performance?game=' + run.games[0].id
    : isProbe(run)
      ? '/analysis/performance?tab=tcp&run=' + run.id
      : run.kind === '战术'
        ? '/analysis/tactics?tab=' + run.id
        : '/analysis/ablation?tab=' + run.id;
  return (
    <>
      <Link to={{ pathname: '/experiments', search: filters.toString() }}>← 全部档案</Link>
      <div className={s.split}>
        <section>
          <Head title={run.title}>
            <Link to={target}>查看分析 ↗</Link>
          </Head>
          <Rows
            items={[
              ['研究阶段', stages[run.stage]],
              ['类型', run.kind],
              ['规模', scale(run)],
              ['实验条件', run.budget],
              ['数据来源', 'docs/experiments/' + run.source],
            ]}
          />
          {run.seed != null && (
            <p>
              {isMatch(run) ? '基种子' : '引擎种子'} {run.seed}
            </p>
          )}
          {run.parameters && (
            <details>
              <summary>实验配置参数</summary>
              <pre>{JSON.stringify(run.parameters, null, 2)}</pre>
            </details>
          )}
          {isMatch(run) && (
            <p>
              {number(moves(run))} 手 · 开局 {[...new Set(run.games.map((g) => g.opening))].join(' / ')}
            </p>
          )}
          {'fingerprint' in run && run.fingerprint && <small>题集 SHA-256　{run.fingerprint}</small>}
        </section>
        <section>
          <Head title="实验结果" />
          <Results run={run} />
        </section>
      </div>
      {isMatch(run) && <Games key={run.id} run={run} available={data.available} />}
    </>
  );
}

export default function Archive({ data, id }: { data: Data; id?: string }) {
  const [params, set] = useSearchParams();
  const stage = params.get('stage') ?? '',
    kind = params.get('kind') ?? '',
    query = params.get('q') ?? '';
  const update = (values: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(values)) v ? next.set(k, v) : next.delete(k);
    set(next, { replace: true });
  };
  if (id) {
    const run = data.runs.find((r) => r.id === id);
    return run ? <Detail run={run} data={data} /> : <Link to="/experiments">找不到此批次，返回实验档案</Link>;
  }
  const list = data.runs.filter(
    (r) =>
      (!stage || stages[r.stage] === stage) &&
      (!kind || r.kind === kind) &&
      JSON.stringify(r).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className={s.split}>
        <section>
          <Head title="实验分布">
            <em>按档案条目计</em>
          </Head>
          <div className={s.matrix}>
            <span />
            {stages.map((name) => (
              <span key={name}>{name}</span>
            ))}
            {kinds.map((type, i) => (
              <div key={type}>
                <b>{type}</b>
                {stages.map((name, j) => {
                  const n = data.runs.filter((r) => r.stage === j && r.kind === type).length;
                  const active = (!stage || stage === name) && (!kind || kind === type);
                  return (
                    <button
                      key={name}
                      disabled={!n}
                      aria-label={name + type + ' ' + n}
                      aria-pressed={stage === name && kind === type}
                      style={active && n ? { background: colors[i], color: '#10241b' } : {}}
                      onClick={() =>
                        update(
                          stage === name && kind === type
                            ? { stage: '', kind: '' }
                            : { stage: name, kind: type, q: '' },
                        )
                      }
                    >
                      {n || '·'}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <p>点选数字按阶段和类型筛选实验记录。</p>
        </section>
        <section>
          <Head title="研究类型" />
          <Ring
            items={kinds.map((k) => [k, data.runs.filter((r) => r.kind === k).length])}
            title="实验档案"
            unit="条"
            onPick={(i) => update({ kind: kinds[i], stage: '', q: '' })}
          />
        </section>
      </div>
      <Head title="实验记录">
        <div className={s.tools}>
          <select aria-label="研究阶段" value={stage} onChange={(e) => update({ stage: e.target.value })}>
            <option value="">全部阶段</option>
            {stages.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          <select aria-label="研究类型" value={kind} onChange={(e) => update({ kind: e.target.value })}>
            <option value="">全部类型</option>
            {kinds.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          <input
            type="search"
            aria-label="搜索实验"
            placeholder="搜索实验、文件或配置"
            value={query}
            onChange={(e) => update({ q: e.target.value })}
          />
          <button disabled={!stage && !kind && !query} onClick={() => set({}, { replace: true })}>清空筛选</button>
        </div>
      </Head>
      <p aria-live="polite">匹配 {list.length} 条实验档案</p>
      {!list.length && <p className={s.empty}>没有符合条件的实验。请更换关键词或清空筛选。</p>}
      <div className={s.entries} key={stage + ':' + kind}>
      {list.map((r) => (
        <Link key={r.id} className={s.entry} to={{ pathname: '/experiments/' + r.id, search: params.toString() }}>
          <em style={{ color: colors[kinds.indexOf(r.kind)] }}>{r.kind}</em>
          <div>
            <b>{r.title}</b>
            <small>{stages[r.stage]}</small>
          </div>
          <span>{scale(r)}</span>
          <span>{r.budget}</span>
          <span>{isMatch(r) ? number(moves(r)) + ' 手' : ''}</span>↗
        </Link>
      ))}
      </div>
    </>
  );
}
