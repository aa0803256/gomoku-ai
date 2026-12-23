import { z } from 'zod';
import { create } from 'zustand';

const id = z.string().regex(/^[a-f0-9]{32}$/);
const count = z.number().int().nonnegative();
const game = z.object({
  id,
  tournament: id,
  seq: count,
  black: z.string(),
  white: z.string(),
  blackId: id,
  whiteId: id,
  pair: id.optional(),
  seeds: z.record(z.string(), count).nullable(),
  opening: z.string(),
  moves: count,
  initial: count,
  limit: count,
  reason: z.string(),
  outcome: z.enum(['BLACK_WIN', 'WHITE_WIN', 'DRAW']),
});
const player = z.object({
  algo_tag: z.string().nullable(),
  version: z.string().nullable(),
  config: z.record(z.string(), z.unknown()).nullable(),
});
const score = z.object({
  name: z.string(),
  total: count.positive(),
  correct: count,
  attack: count.optional(),
  defense: count.optional(),
  ms: z.number().nullish(),
  speed: z.number().nullish(),
});
const probe = z.object({
  name: z.string(),
  total: count.positive(),
  timeout: count,
  margin: z.number().nullable(),
});
const benchmark = z.object({
  name: z.string(),
  depth: count,
  before: count,
  after: count,
  off: z.number(),
  on: z.number(),
});
const base = z.object({
  id: z.string(),
  title: z.string(),
  stage: count,
  kind: z.string(),
  source: z.string(),
  budget: z.string(),
  seed: count.nullish(),
  parameters: z.record(z.string(), z.unknown()).optional(),
});
const elo = z.object({
  ratings: z.record(z.string(), z.object({ elo: z.number(), games: count, extremal: z.boolean() })),
  note: z.string(),
});
const match = base.extend({
  kind: z.literal('对战'),
  games: z.array(game).min(1),
  players: z.record(z.string(), player),
  elo: elo.optional(),
});
const test = base.extend({
  kind: z.enum(['消融', '战术']),
  rows: z.array(score).min(1),
  counts: z.array(count).optional(),
  timeouts: z.array(count).optional(),
  observations: count.optional(),
  fingerprint: z.string().optional(),
  fixtures: count.optional(),
});
const tcp = base.extend({ kind: z.literal('性能'), rows: z.array(probe).min(1) });
const pvs = base.extend({ kind: z.literal('消融'), id: z.literal('pvs'), rows: z.array(benchmark).min(1) });
export const catalog = z.object({ runs: z.array(z.union([match, tcp, pvs, test])), available: z.array(id) });
export type Data = z.infer<typeof catalog>;
export type Run = Data['runs'][number];
export type Game = z.infer<typeof game>;
export type Match = z.infer<typeof match>;
export type Test = z.infer<typeof test>;
export type Score = z.infer<typeof score>;
export type Probe = z.infer<typeof tcp>;
export type Benchmark = z.infer<typeof pvs>;
export const isMatch = (r: Run): r is Match => r.kind === '对战';
export const isProbe = (r: Run): r is Probe => r.kind === '性能';
export const isPvs = (r: Run): r is Benchmark => r.id === 'pvs';
export const isTest = (r: Run): r is Test => !isMatch(r) && !isProbe(r) && !isPvs(r);
export const stages = ['前置', '阶段一', '阶段二', '阶段三', '阶段四', '阶段五'];
export const kinds = ['对战', '消融', '战术', '性能'];
export const number = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
export const percent = (v: number, total: number) => (total ? number((v * 100) / total) + '%' : '—');
export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
export const moves = (r: Match) => sum(r.games.map((g) => g.moves));
export const pairs = (games: Game[]) => new Set(games.flatMap((g) => (g.pair ? [g.pair] : []))).size;
export const timeout = (g: Game) => g.reason === 'MOVE_TIMEOUT';
export const family = (tag: string | null) =>
  tag === 'mcts'
    ? 'MCTS'
    : tag === 'greedy'
      ? 'Greedy'
      : tag && /alpha|enhanced/.test(tag)
        ? 'Alpha-Beta'
        : (tag ?? '未记录');
export const link = (id: string, step: number) => '/replay?game=' + id + '&step=' + step;

export function cleanPairs(games: Game[]) {
  const excluded = new Set(games.filter(timeout).map((g) => g.pair));
  return games.filter((g) => g.pair && !excluded.has(g.pair));
}

export function standings(games: Game[]) {
  const names = [...new Set(games.flatMap((g) => [g.black, g.white]))];
  return names
    .map((name) => {
      const played = games.filter((g) => g.black === name || g.white === name);
      const wins = played.filter((g) => g.outcome === (name === g.black ? 'BLACK_WIN' : 'WHITE_WIN')).length;
      const draws = played.filter((g) => g.outcome === 'DRAW').length;
      return {
        name,
        wins,
        draws,
        losses: played.length - wins - draws,
        total: played.length,
        points: wins + draws / 2,
      };
    })
    .sort((a, b) => b.points - a.points || b.wins - a.wins);
}

export function quantile(samples: number[], q: number) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(q * sorted.length) - 1] as number | undefined;
}

export const useResearch = create<{
  data?: Data;
  error?: string;
  loading?: boolean;
  fetchData: () => Promise<void>;
}>((set, get) => ({
  async fetchData() {
    if (get().loading || get().data) return;
    set({ error: undefined, loading: true });
    try {
      const response = await fetch('/api/experiments', { signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error();
      const data = catalog.parse(await response.json());
      if (!data.runs.length) {
        set({ error: '暂无实验档案，请检查实验数据目录。' });
        return;
      }
      set({ data });
    } catch {
      set({ error: '无法读取实验档案，请检查后端服务和数据文件。' });
    } finally {
      set({ loading: false });
    }
  },
}));
