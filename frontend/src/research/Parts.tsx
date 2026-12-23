import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import s from './Research.module.css';

export function Metrics({ items }: { items: [ReactNode, string][] }) {
  return (
    <div className={s.metrics}>
      {items.map(([value, label]) => (
        <div key={label}>
          <strong key={typeof value === 'string' || typeof value === 'number' ? value : label}>{value}</strong>
          {label}
        </div>
      ))}
    </div>
  );
}
export function Rows({ items }: { items: [string, ReactNode][] }) {
  return (
    <div>
      {items.map(([label, value]) => (
        <div key={label} className={s.item}>
          <span>{label}</span>
          <b>{value}</b>
        </div>
      ))}
    </div>
  );
}
export function Tabs({ items, index, select }: { items: string[]; index: number; select: (i: number) => void }) {
  return (
    <div className={s.tabs}>
      {items.map((name, i) => (
        <button key={name} aria-pressed={i === index} onClick={() => select(i)}>
          {name}
        </button>
      ))}
    </div>
  );
}
export function Evidence({ id, children = '实验档案' }: { id: string; children?: ReactNode }) {
  return (
    <Link className={s.button} to={'/experiments/' + id}>
      {children} ↗
    </Link>
  );
}
export function Head({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className={s.row}>
      <h2>{title}</h2>
      {children}
    </div>
  );
}
