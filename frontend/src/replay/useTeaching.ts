import { useEffect, useState } from 'react';
import type { teach } from './teaching';

export type Teaching = ReturnType<typeof teach>;
const cache = new Map<string, Teaching>();

export function useTeaching(board: number[], side: number, enabled: boolean) {
  const key = `${side}:${board.join('')}`;
  const [state, setState] = useState<{ key: string; result?: Teaching; error?: string }>();
  useEffect(() => {
    if (!enabled || cache.has(key)) return;
    const worker = new Worker(new URL('./teaching.worker.ts', import.meta.url), { type: 'module' });
    const stop = () => worker.terminate();
    const deadline = setTimeout(() => { stop(); setState({ key, error: '教学计算超时，请重新选择分析模式。' }); }, 12_000);
    const finish = () => { clearTimeout(deadline); stop(); };
    worker.onmessage = (event: MessageEvent<Teaching>) => {
      if (cache.size >= 8) cache.delete(cache.keys().next().value!);
      cache.set(key, event.data);
      setState({ key, result: event.data });
      finish();
    };
    worker.onerror = () => { setState({ key, error: '教学计算失败。' }); finish(); };
    worker.postMessage({ side, board: Array.from(key.split(':')[1], Number) });
    return finish;
  }, [enabled, key, side]);
  return { result: enabled ? cache.get(key) ?? (state?.key === key ? state.result : undefined) : undefined,
    error: enabled && state?.key === key ? state.error : undefined };
}
