import { useEffect, useState, useMemo } from 'react';
import { CanvasBoard } from '../arena/CanvasBoard';
import { arenaApi } from '../arena/protocol';
import type { GameRecord } from '../arena/protocol';
import { fromRecord, renderPosition } from '../arena/playback';
import s from './Research.module.css';

export function useRecord(id?: string) {
  const [attempt, retry] = useState(0);
  const [record, setRecord] = useState<GameRecord>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    arenaApi
      .game(id, signal)
      .then((game) => {
        if (signal.aborted) return;
        if (game.game_id !== id) throw new Error('棋局编号不匹配');
        setRecord(game);
      })
      .catch(() => {
        if (!signal.aborted) setError('棋谱读取失败，请检查档案可见性。');
      });
    return () => controller.abort();
  }, [id, attempt]);
  return { game: record?.game_id === id ? record : undefined, error, retry: () => retry(v => v + 1) };
}

export function Position({ game, step, mark }: { game: GameRecord; step: number; mark?: boolean }) {
  const entry = useMemo(() => fromRecord(game), [game]);
  const view = useMemo(() => renderPosition(entry, step), [entry, step]);
  return (
    <div className={s.board}>
      <CanvasBoard view={view} numbers={false} animate={false} settle={false} />
      {mark && <span title="E7 · 离线核验点">✦</span>}
    </div>
  );
}
