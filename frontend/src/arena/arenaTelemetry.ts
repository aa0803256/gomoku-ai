import { coordinate } from './playback';
import type { Move } from './protocol';

const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
const count = (value: unknown) => integer(value) && value >= 0 ? value : undefined;
const axis = (value: unknown): value is number => integer(value) && value >= 0 && value < 15;

function rows(value: unknown, values: number) {
  if (!Array.isArray(value)) return [];
  return value.filter((row): row is number[] => Array.isArray(row)
    && axis(row[0]) && axis(row[1]) && row.length >= values && row.slice(2, values).every(integer));
}

export function decisionTelemetry(move?: Move) {
  const telemetry = move?.telemetry;
  const analysis = object(telemetry?.analysis);
  const tactical = object(telemetry?.tactical);
  const tactic = telemetry?.vcf === 1 ? '连续冲四命中'
    : tactical?.state === 'win' && tactical.reason === 'win' ? '直接成五'
      : tactical?.state === 'block' && tactical.reason === 'block' ? '封堵成五点' : undefined;
  return {
    greedy: rows(analysis?.greedy, 4).slice(0, 5).map(([x, y, attack, defense]) => ({
      point: coordinate({ x, y }),
      score: attack + 2 * Math.max(0, defense),
      attack, defense,
      label: defense < 0 ? '成五' : defense === 1000000 ? '必防' : undefined,
    })),
    branches: rows(analysis?.mcts, 3).filter(row => row[2] > 0).slice(0, 3).map(([x, y, visits, reward]) => ({
      point: coordinate({ x, y }), visits, reward: integer(reward) && Math.abs(reward) <= 10000 ? reward / 10000 : undefined,
    })),
    simulations: count(telemetry?.simulations),
    depth: count(telemetry?.depth),
    nodes: count(telemetry?.nodes),
    cutoffs: count(analysis?.cutoffs),
    principal: rows(analysis?.pv, 2).slice(0, 6).map(([x, y]) => coordinate({ x, y })),
    tactic,
    cuts: rows(analysis?.cuts, 7).filter(row => axis(row[2]) && axis(row[3])).slice(0, 2)
      .map(([x, y, a, b]) => `${coordinate({ x, y })} → ${coordinate({ x: a, y: b })}`),
  };
}
