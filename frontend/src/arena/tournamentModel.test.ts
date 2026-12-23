import { describe, expect, it } from 'vitest';
import type { Fixture, Tournament } from './protocol';
import { roundRobin, standings } from './tournamentModel';

const players = ['greedy', 'mcts', 'alphabeta'].map(name => ({ player_id: name, name, algo_tag: name }));
const tournament = { players, fixtures: [], status: 'RUNNING', tournament_id: 't', created_at: '', timeout_ms: 450,
  stop_requested: false, openings: [] } satisfies Tournament;

function fixture(game_id: string, outcome: NonNullable<Fixture['result']>['outcome'], record_saved = true): Fixture {
  return { game_id, sequence: 1, black_id: 'greedy', white_id: 'mcts', opening_id: 'empty', phase: 'FINISHED',
    record_saved, result: { outcome, reason: 'TEST', winning_line: [] } };
}

describe('arena tournament presentation', () => {
  it('previews two colors for each pair in catalog order per opening', () => {
    expect(roundRobin(['a', 'b'], ['empty'])).toHaveLength(2);
    expect(roundRobin(['a', 'b', 'c'], ['empty'])).toHaveLength(6);
    const schedule = roundRobin(['a', 'b', 'c'], ['empty', 'balanced']);
    expect(schedule).toHaveLength(12);
    expect(schedule.slice(5, 8)).toEqual([
      { black: 'c', white: 'b', opening: 'empty' }, { black: 'a', white: 'b', opening: 'balanced' },
      { black: 'b', white: 'a', opening: 'balanced' },
    ]);
  });

  it('counts saved wins and draws once, excludes unplayed games and retains stable ties', () => {
    const unsaved = fixture('win', 'BLACK_WIN', false);
    const draw = fixture('draw', 'DRAW');
    const fixtures = [draw, draw, unsaved, fixture('absent', 'NO_CONTEST'),
      { ...fixture('queued', 'WHITE_WIN'), phase: 'QUEUED' as const }];
    expect(standings({ ...tournament, fixtures }).map(row => [row.id, row.draws, row.rate])).toEqual([
      ['greedy', 1, 0], ['mcts', 1, 0], ['alphabeta', 0, null],
    ]);
    const saved = { ...unsaved, record_saved: true };
    expect(standings({ ...tournament, fixtures: [...fixtures, saved, saved] })[0]).toMatchObject({ id: 'greedy', wins: 1, draws: 1, rate: .5 });
  });
});
