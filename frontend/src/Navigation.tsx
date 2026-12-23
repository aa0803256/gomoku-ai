import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import s from './Navigation.module.css';

const pages = [
  ['/', '首页'], ['/arena', '竞技场'], ['/play', '人机对战'],
  ['/replay', '复盘实验室'], ['/analysis', '实验分析'], ['/experiments', '实验档案'],
];

export function Navigation({ home = false, children }: { home?: boolean; children?: ReactNode }) {
  return <header className={s.bar} data-home={home}>
    <NavLink to="/" className={s.brand} aria-label="Gomoku Arena 首页">
      <img src="/gomoku.svg" width="30" height="30" alt="" />GOMOKU ARENA
    </NavLink>
    <nav aria-label="主导航">
      {pages.map(([path, label]) => <NavLink end={path === '/'} key={path} to={path}>{label}</NavLink>)}
    </nav>
    {children}
  </header>;
}
