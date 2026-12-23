import { useEffect } from 'react';
import { NavLink, useLocation, useParams } from 'react-router-dom';
import { ArenaTopBar } from '../arena/ArenaTopBar';
import arena from '../arena/Arena.module.css';
import Archive from './Archive';
import { Comparison, Overview } from './League';
import { Ablation, Tactics } from './Studies';
import { Performance } from './Performance';
import { useResearch } from './model';
import s from './Research.module.css';

const pages = [
  ['', '研究总览'],
  ['compare', '算法对比'],
  ['ablation', '优化消融'],
  ['tactics', '战术评测'],
  ['performance', '性能分析'],
];

export default function Research() {
  const { id, page } = useParams();
  const { pathname } = useLocation();
  const archive = pathname.startsWith('/experiments');
  const { data, error, fetchData } = useResearch();
  useEffect(() => {
    void fetchData();
  }, [fetchData]);
  return (
    <div className={arena.room}>
      <ArenaTopBar />
      <main className={s.lab} data-research>
        <div className={s.row}>
          <h1>{archive ? '实验档案' : '实验分析'}</h1>
        </div>
        {!archive && (
          <nav className={s.nav}>
            {pages.map(([path, title]) => (
              <NavLink end key={path} to={'/analysis' + (path ? '/' + path : '')}>
                {title}
              </NavLink>
            ))}
          </nav>
        )}
        <div key={pathname} className={data ? s.content : undefined}>
          {error ? (
            <p role="alert">
              {error} <button onClick={fetchData}>重新读取</button>
            </p>
          ) : !data ? (
            <p className={s.loading} role="status">正在读取实验数据…</p>
          ) : archive ? (
            <Archive data={data} id={id} />
          ) : page === 'compare' ? (
            <Comparison data={data} />
          ) : page === 'performance' ? (
            <Performance data={data} />
          ) : page === 'ablation' ? (
            <Ablation data={data} />
          ) : page === 'tactics' ? (
            <Tactics data={data} />
          ) : (
            <Overview data={data} />
          )}
        </div>
      </main>
    </div>
  );
}
