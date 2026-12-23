import { z } from 'zod';

const id = z.string().regex(/^[a-f0-9]{32}$/);
const count = z.number().int().nonnegative();
const axis = count.max(14);
const color = z.union([z.literal(1), z.literal(2)]);
const point = z.object({ x: axis, y: axis });
const board = z.array(z.array(z.union([z.literal(0), color])).length(15)).length(15);
const searchSnapshot = z.object({ turn: count.positive(), elapsed_ms: count, analysis: z.record(z.string(), z.unknown()) });
const move = point.extend({
  color,
  turn: count.positive().optional(),
  elapsed_ms: count.optional().catch(undefined),
  telemetry: z.record(z.string(), z.unknown()).optional().catch(undefined),
  snapshots: z.array(z.unknown()).transform(items => items.flatMap(item => {
    const parsed = searchSnapshot.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  })).optional().catch(undefined),
});
const phase = z.enum(['QUEUED', 'WAIT_READY', 'WAIT_MOVE', 'FINISHED', 'INTERRUPTED']);
const result = z.object({
  outcome: z.enum(['BLACK_WIN', 'WHITE_WIN', 'DRAW', 'NO_CONTEST']),
  reason: z.string(),
  winning_line: z.array(point).default([]),
});
const player = z.object({
  player_id: id, name: z.string(), algo_tag: z.string(), online: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional().catch(undefined),
  version: z.string().optional().catch(undefined),
});
const status = z.enum(['RUNNING', 'PAUSED_IO', 'COMPLETED', 'INTERRUPTED', 'STOPPED']);
const tournamentBase = z.object({
  tournament_id: id, created_at: z.string(), status, players: z.array(player),
  timeout_ms: count, source: z.string().nullish(), kind: z.string().optional(),
});
const opening = z.object({
  opening_id: z.string(), name: z.string(), move_count: count, initial_moves: z.array(point).optional().catch(undefined),
});
const fixture = z.object({
  game_id: id, sequence: count, black_id: id, white_id: id, opening_id: z.string(),
  phase, result: result.nullable(), record_saved: z.boolean(), draft: z.boolean().optional(), human_id: id.optional(),
});
export const tournamentSchema = tournamentBase.extend({
  fixtures: z.array(fixture), openings: z.array(opening),
  standings: z.array(z.object({ player_id: id, wins: count, draws: count, losses: count,
    win_rate: z.number().min(0).max(1).optional() })).optional(),
  stop_requested: z.boolean().default(false), base_seed: count.optional(),
});
const summary = tournamentBase.extend({ fixture_count: count, completed_count: count });
const progress = z.object({
  simulations: count.optional().catch(undefined),
  depth: count.optional().catch(undefined),
  nodes: count.optional().catch(undefined),
});
const recordBase = z.object({
  game_id: id, initial_moves: z.array(point), moves: z.array(move), result: result.nullable(),
});
const liveGame = recordBase.extend({
  black_id: id, white_id: id, phase, turn: count.nullable(), current_player_id: id.nullable(),
  board_state: board, offset: count.default(0), remaining_ms: count.nullable(),
  progress: progress.optional().catch(undefined),
  human_id: id.nullish(),
});
export const recordSchema = recordBase.extend({
  tournament_id: id, black: player, white: player,
  final_board: board.optional(),
  sequence: count.optional(), opening_id: z.string().optional(),
});
export const snapshotSchema = z.object({
  type: z.literal('SNAPSHOT'), revision: count, players: z.array(player),
  tournament: tournamentSchema.nullable(), game: liveGame.nullable(), save_error: z.string().nullable(),
});

export type Point = z.infer<typeof point>;
export type Move = z.infer<typeof move>;
export type Result = z.infer<typeof result>;
export type Grid = z.infer<typeof board>;
export type Player = z.infer<typeof player>;
export type Tournament = z.infer<typeof tournamentSchema>;
export type Fixture = z.infer<typeof fixture>;
export type Opening = z.infer<typeof opening>;
export type Summary = z.infer<typeof summary>;
export type GameRecord = z.infer<typeof recordSchema>;
export type LiveGame = z.infer<typeof liveGame>;
export type Snapshot = z.infer<typeof snapshotSchema>;
export type TournamentOptions = { player_ids: string[]; opening_ids: string[]; timeout_ms: number; base_seed: number };
export type HumanOptions = { opponent_id: string; color: 'black' | 'white' };
export type HumanAction = (Point & { turn: number }) | { resign: true };

export class ArenaHttpError extends Error {
  constructor(readonly status: number, readonly code?: string, message?: string) {
    super(message ?? `请求失败（HTTP ${status}）`);
  }
}

async function request<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/${path}`, { ...init, signal });
  if (!response.ok) {
    const error = z.object({ code: z.string(), message: z.string() }).safeParse(await response.json().catch(() => null));
    throw new ArenaHttpError(response.status, error.data?.code, error.data?.message);
  }
  const data = schema.safeParse(await response.json());
  if (!data.success) throw new Error('服务器返回的数据格式无效');
  return data.data;
}

export const arenaApi = {
  players: (signal: AbortSignal) => request('players', z.array(player), signal),
  openings: (signal: AbortSignal) => request('openings', z.array(opening), signal),
  history: (signal: AbortSignal) => request('tournaments', z.array(summary), signal),
  tournament: (key: string, signal: AbortSignal) => request(`tournaments/${encodeURIComponent(key)}`, tournamentSchema, signal),
  game: (key: string, signal: AbortSignal) => request(`games/${encodeURIComponent(key)}`, recordSchema, signal),
  create: (options: TournamentOptions, signal: AbortSignal) => request('tournaments', tournamentSchema, signal, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options),
  }),
  hideHistory: (key: string, signal: AbortSignal) => request(`tournaments/${encodeURIComponent(key)}`, z.array(summary), signal, { method: 'DELETE' }),
  stop: (key: string, signal: AbortSignal) => request(`tournaments/${encodeURIComponent(key)}/stop`, tournamentSchema, signal, { method: 'POST' }),
  retrySave: (key: string, signal: AbortSignal) => request(`games/${encodeURIComponent(key)}/retry-save`, tournamentSchema, signal, { method: 'POST' }),
  createHuman: (options: HumanOptions, signal: AbortSignal) => request('human-games', tournamentSchema, signal, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options),
  }),
  humanAction: (key: string, action: HumanAction, signal: AbortSignal) => request(`human-games/${encodeURIComponent(key)}/move`,
    z.object({ accepted: z.literal(true) }), signal, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action),
    }),
};
