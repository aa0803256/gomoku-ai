import { arenaApi, ArenaHttpError } from './protocol';
import type { TournamentOptions } from './protocol';

export type CreateAttempt = { before: ReadonlySet<string>; options: TournamentOptions };
export type CreateOutcome = { id: string } | { unresolved: CreateAttempt };

const timed = (signal: AbortSignal, ms: number) => AbortSignal.any([signal, AbortSignal.timeout(ms)]);
const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((id, index) => id === b[index]);

export async function checkCreation(attempt: CreateAttempt, signal: AbortSignal): Promise<CreateOutcome> {
  const { before, options } = attempt;
  const query = timed(signal, 4000);
  try {
    const history = await arenaApi.history(query);
    const possible = history.filter(item => !before.has(item.tournament_id) && !item.source && item.kind !== 'human'
      && item.timeout_ms === options.timeout_ms && sameOrder(item.players.map(player => player.player_id), options.player_ids));
    const details = await Promise.all(possible.map(item => arenaApi.tournament(item.tournament_id, query)));
    const matches = details.filter(item => item.base_seed === options.base_seed
      && sameOrder(item.openings.map(opening => opening.opening_id), options.opening_ids));
    if (matches.length === 1) return { id: matches[0].tournament_id };
  } catch (error) {
    if (signal.aborted) throw error;
  }
  return { unresolved: attempt };
}

export async function submitCreation(options: TournamentOptions, signal: AbortSignal, verify: () => void): Promise<CreateOutcome> {
  const preflight = timed(signal, 6000);
  const [history, players] = await Promise.all([arenaApi.history(preflight), arenaApi.players(preflight)]);
  if (options.player_ids.some(id => !players.some(player => player.player_id === id && player.online))) {
    throw new Error('有参赛选手已离线，请重新确认选手。');
  }
  verify();
  try {
    const event = await arenaApi.create(options, timed(signal, 10_000));
    return { id: event.tournament_id };
  } catch (error) {
    if (signal.aborted || (error instanceof ArenaHttpError && error.code && (error.status < 500 || error.code === 'SAVE_FAILED'))) throw error;
    // The server may have committed the tournament before the response was lost.
    return checkCreation({ before: new Set(history.map(item => item.tournament_id)), options }, signal);
  }
}
