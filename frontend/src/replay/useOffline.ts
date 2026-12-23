import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import type { GameRecord } from '../arena/protocol';

const resultSchema = z.array(z.object({
  algorithm: z.enum(['greedy', 'mcts', 'alphabeta']),
  x: z.number().int().min(0).max(14), y: z.number().int().min(0).max(14),
  elapsed_ms: z.number().nonnegative(), budget_ms: z.number().positive(),
  telemetry: z.record(z.string(), z.unknown()),
}));
export type Offline = z.infer<typeof resultSchema>;
const cache = new Map<string, Offline>();

export function useOffline(record: GameRecord, step: number, enabled: boolean) {
  const moves = useMemo(() => [...record.initial_moves, ...record.moves.slice(0, Math.max(0, step - 1))].map(({ x, y }) => ({ x, y })), [record, step]);
  const key = moves.map(({ x, y }) => (y * 15 + x).toString(36)).join('.');
  const [result, setResult] = useState<{ key: string; error?: string }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!enabled || !step || cache.has(key)) return;
    const request = new AbortController();
    const time = setTimeout(() => request.abort('timeout'), 6500);
    void (async () => {
      try {
        const response = await fetch('/api/replay-analysis', {
          method: 'POST', signal: request.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ moves }),
        });
        const body: unknown = await response.json();
        if (!response.ok) throw new Error(body && typeof body === 'object' && 'message' in body ? String(body.message) : '离线重分析不可用。');
        const rows = resultSchema.parse(body);
        if (request.signal.aborted) return;
        if (cache.size >= 16) cache.delete(cache.keys().next().value!);
        cache.set(key, rows);
        setResult({ key });
      } catch (error) {
        if (!request.signal.aborted || request.signal.reason === 'timeout') {
          setResult({ key, error: request.signal.reason === 'timeout' ? '等待离线重分析超时。' : error instanceof Error ? error.message : '离线重分析失败。' });
        }
      } finally { clearTimeout(time); }
    })();
    return () => { clearTimeout(time); request.abort(); };
  }, [enabled, key, moves, retry, step]);
  return { rows: enabled ? cache.get(key) : undefined, error: result?.key === key ? result.error : undefined,
    retry: () => { setResult(undefined); setRetry(value => value + 1); } };
}
