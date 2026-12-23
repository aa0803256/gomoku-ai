import type { GameRecord, Move } from '../arena/protocol';
import { coordinates, intersect, line, directions } from './teaching';

export type Algorithm = 'greedy' | 'mcts' | 'alpha';
export type Mode = 'record' | 'offline' | 'teaching' | 'tactics';
export type Candidate = { p: number; rank?: number; attack?: number; defense?: number; score?: number; visits?: number; reward?: number;
  alpha?: number; beta?: number; reason?: number; winRate?: number; expandedAt?: number; firstPositive?: number };
export type Overlay = { candidates?: Candidate[]; preview?: number[]; focus?: number; heat?: boolean };
export const algorithmNames = { greedy: 'Greedy', mcts: 'MCTS', alpha: 'Alpha-Beta' };
const families: Record<string, Algorithm> = { greedy: 'greedy', mcts: 'mcts', alphabeta: 'alpha', enhanced: 'alpha', cpp_enhanced: 'alpha' };
const reasons: Record<string, string> = {
  win: '直接成五', block: '封堵成五点', vcf: '连续冲四', proof: '战术核验命中',
  unavoidable_loss: '引擎判定无法挡住全部胜点', reply_guard: '应手核验', legal_fallback: '合法落点回退',
  tactical_fallback: '战术检查回退', search: '搜索选点',
};
const stringValue = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;
const countValue = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
export const barScale = (value: number, peak: number, logarithmic: boolean) => {
  const scale = logarithmic ? Math.log1p : (n: number) => n;
  return scale(Math.max(0, value)) / scale(Math.max(1, peak));
};
export const numberValue = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const obj = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
const location = (row: unknown[]) => typeof row[0] === 'number' && typeof row[1] === 'number'
  && Number.isInteger(row[0]) && Number.isInteger(row[1]) ? intersect(row[0], row[1]) : -1;
function rows(value: unknown): number[][] {
  return Array.isArray(value) ? value.filter((row): row is number[] => Array.isArray(row) && location(row) >= 0) : [];
}
export const safePath = (raw: unknown) => rows(raw).map(location);

export function legalPath(board: readonly number[], path: number[], start: number) {
  const cells = board.slice();
  const valid = [];
  for (const [i, p] of path.entries()) {
    if (cells[p] !== 0) break;
    cells[p] = i % 2 ? 3 - start : start;
    valid.push(p);
  }
  return valid;
}

export function recordedAnalysis(move: Move | undefined, record: GameRecord, baselineOverride = false) {
  const row = move?.telemetry;
  const raw = obj(row?.analysis);
  const player = move?.color === 1 ? record.black : record.white;
  const config = player.config;
  const candidatePlan = rows(obj(row?.candidates)?.rows).flatMap((value): Candidate[] => {
    if (value.length < 5 || value.slice(2, 5).some(n => numberValue(n) === undefined)) return [];
    return [{ p: location(value), rank: numberValue(value[8]), attack: value[2], defense: value[3], score: value[4], reason: numberValue(value[7]) }];
  });
  const recordedScores = new Map(candidatePlan.map(candidate => [candidate.p, candidate]));
  const baseline = baselineOverride || config?.composite_scoring === false || (config?.composite_scoring === undefined && config?.profile === 'baseline');
  const greedy = rows(raw?.greedy).flatMap((value, i): Candidate[] => {
    const [x, y, attack, defense] = value;
    if (numberValue(attack) === undefined || numberValue(defense) === undefined) return [];
    const p = intersect(x, y);
    // Candidate-plan rows are the actual retained metrics for non-baseline profiles.
    return [{ p, rank: i + 1, attack, defense, score: recordedScores.get(p)?.score ?? (baseline ? attack + 2 * Math.max(0, defense) : undefined) }];
  });
  const roots = rows(raw?.roots).filter(value => Number.isFinite(value[2])).map((value, i) => ({
    p: location(value), rank: i + 1, score: value[2], alpha: numberValue(value[3]), beta: numberValue(value[4]),
  }));
  const cuts = rows(raw?.cuts).flatMap(value => {
    const next = location(value.slice(2));
    return next >= 0 && Number.isFinite(value[4]) && Number.isFinite(value[5]) ? [{ p: location(value), next, alpha: value[4], beta: value[5], depth: numberValue(value[6]) }] : [];
  });
  const trace = obj(row?.mcts_trace);
  const expansion = rows(trace?.roots).filter(value => Number.isSafeInteger(value[2]) && value[2] > 0)
    .map(value => ({ p: location(value), expandedAt: value[2], visits: countValue(value[3]), reward: meanReward(value[4]),
      firstPositive: numberValue(value[5]) && value[5] > 0 ? value[5] : undefined })).sort((a, b) => a.expandedAt - b.expandedAt);
  const wins = new Map(visitRows(raw?.wins).map(candidate => [candidate.p, candidate.visits]));
  const mcts = visitRows(raw?.mcts).map(candidate => {
    const won = wins.get(candidate.p), visits = candidate.visits;
    return { ...candidate, winRate: won !== undefined && visits && won <= visits ? won / visits : undefined };
  });
  const tactical = stringValue(obj(row?.tactical)?.reason);
  return { raw: row, config: baselineOverride ? undefined : config, version: baselineOverride ? undefined : player.version,
    profile: baselineOverride ? 'baseline' : stringValue(config?.profile), elapsedMs: move?.elapsed_ms ?? countValue(row?.elapsed_ms),
    reason: tactical && (Object.hasOwn(reasons, tactical) ? reasons[tactical] : tactical), snapshots: move?.snapshots ?? [], baseline, expansion, greedy: greedy.length ? greedy : candidatePlan, candidatePlan, roots, cuts,
    mcts, replies: visitRows(raw?.replies), pv: safePath(raw?.pv),
    vcf: safePath(raw?.vcf_path), simulations: countValue(row?.simulations),
    nodes: countValue(row?.nodes), depth: countValue(row?.depth), cutoffs: countValue(raw?.cutoffs),
    vcfHit: row?.vcf === 1, rawSamples: raw?.samples };
}
function meanReward(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 10_000 ? value / 10_000 : undefined;
}

export function visitRows(input: unknown): Candidate[] {
  const unique = new Map<number, Candidate>();
  for (const row of rows(input)) {
    const p = location(row), visits = countValue(row[2]);
    if (visits !== undefined && !unique.has(p)) unique.set(p, { p, visits, reward: meanReward(row[3]) });
  }
  return [...unique.values()];
}

export function analyzeTurn(move: Move | undefined, record: GameRecord, step: number, override?: Algorithm) {
  const data = recordedAnalysis(move, record, Boolean(override));
  const tag = move?.color === 1 ? record.black.algo_tag : record.white.algo_tag;
  const algorithm = override ?? (Object.hasOwn(families, tag.toLowerCase()) ? families[tag.toLowerCase()] : undefined)
    ?? (data.mcts.length || data.simulations !== undefined ? 'mcts' : data.roots.length || data.cuts.length ? 'alpha' : data.greedy.length ? 'greedy' : undefined);
  const final = { name: '实际落子', kind: 'final' as const, candidates: [] as Candidate[], preview: [] as number[] };
  const frames: { name: string; kind: 'sample' | 'summary' | 'final'; candidates: Candidate[]; preview: number[]; detail?: string; visits?: number; nodes?: number; depth?: number; cutoffs?: number }[] = [];
  if (!move) return { data, algorithm, frames };
  const snapshots = data.snapshots.filter(frame => frame.turn === (move.turn ?? step + record.initial_moves.length)
    && (move.elapsed_ms === undefined || frame.elapsed_ms <= move.elapsed_ms));
  for (const snapshot of snapshots) {
    const raw = snapshot.analysis;
    const candidates = Array.isArray(raw.mcts) ? visitRows(raw.mcts) : rows(raw.roots).map(row => ({
      p: location(row), score: numberValue(row[2]), alpha: numberValue(row[3]), beta: numberValue(row[4]),
    }));
    frames.push({ ...final, name: '裁判快照', kind: 'sample', candidates,
      detail: `${snapshot.elapsed_ms} ms`, visits: countValue(raw.simulations), nodes: countValue(raw.nodes),
      depth: countValue(raw.depth), cutoffs: countValue(raw.cutoffs) });
  }
  if (algorithm === 'mcts') {
    if (!snapshots.length && Array.isArray(data.rawSamples)) for (const sample of data.rawSamples) {
      if (!Array.isArray(sample)) continue;
      const [n, x, y, visits] = sample;
      const candidates = visitRows([[x, y, visits]]);
      if (candidates.length && Number.isSafeInteger(n) && n >= 0) frames.push({ ...final, name: '引擎领先点采样', kind: 'sample', candidates, visits: n });
    }
    if (data.expansion.length) frames.push({ ...final, name: '根候选扩展记录', kind: 'summary', candidates: data.expansion });
    if (data.mcts.length) frames.push({ ...final, name: '最终根节点统计', kind: 'summary', candidates: data.mcts, visits: data.simulations });
  } else if (algorithm === 'alpha') {
    if (data.roots.length) frames.push({ ...final, name: '根节点返回值', kind: 'summary', candidates: data.roots });
    data.cuts.forEach(({ p, next, alpha, beta }, i) => frames.push({ ...final, name: `截断样例 ${i + 1}`, kind: 'summary',
      candidates: [{ p }, { p: next }], detail: `α ${alpha} · β ${beta}` }));
    if (data.pv.length) frames.push({ ...final, name: '主变化 PV', kind: 'summary', preview: data.pv });
  }
  if (data.vcf.length) frames.push({ ...final, name: '引擎记录的 VCF 路径', kind: 'summary', preview: data.vcf });
  frames.push(override ? { ...final, name: '离线推荐落点', preview: [intersect(move.x, move.y)] } : final);
  return { data, algorithm, frames };
}

export function keySteps(record: GameRecord) {
  const board = Array<number>(225).fill(0);
  for (const [i, point] of record.initial_moves.entries()) board[intersect(point.x, point.y)] = i % 2 + 1;
  return new Set(record.moves.flatMap((move, index) => {
    const p = intersect(move.x, move.y);
    const lines = directions.map(([dx, dy]) => [line(board, p, move.color, dx, dy), line(board, p, 3 - move.color, dx, dy)]);
    board[p] = move.color;
    return move.telemetry?.vcf || lines.some(([own, enemy]) => own.points.length >= 5 || enemy.points.length >= 5 || own.points.length === 4 && own.open) ? [index + 1] : [];
  }));
}

export const gridPoint = (p: number) => { const { x, y } = coordinates(p); return [36 + x * 528 / 14, 36 + y * 528 / 14]; };
