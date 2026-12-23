import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { Home } from './home/Home';
import { PagePosition } from './PagePosition';
import './theme.css';

const Arena = lazy(() => import('./arena/Arena'));
const Play = lazy(() => import('./play/Play'));
const Replay = lazy(() => import('./replay/Replay'));
const Research = lazy(() => import('./research/Research'));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <PagePosition />
      <Routes>
        <Route path="/" element={<Home />} />
        {['/analysis/:page?', '/experiments/:id?'].map(path =>
          <Route key={path} path={path} element={<Suspense fallback={<main className="missing" role="status">正在加载实验数据…</main>}><Research /></Suspense>} />)}
        <Route path="/arena" element={<Suspense fallback={<main className="missing" role="status">正在加载竞技场…</main>}><Arena /></Suspense>} />
        <Route path="/play" element={<Suspense fallback={<main className="missing" role="status">正在加载人机对战…</main>}><Play /></Suspense>} />
        <Route path="/replay" element={<Suspense fallback={<main className="missing" role="status">正在加载复盘实验室…</main>}><Replay /></Suspense>} />
        <Route path="*" element={<main className="missing"><h1>页面未找到</h1><Link to="/">返回首页</Link></main>} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
