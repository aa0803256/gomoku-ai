import type { Player, Tournament } from './protocol';

const displayNames: Record<string, string> = { greedy: 'Greedy', mcts: 'MCTS', alphabeta: 'Alpha-Beta' };

export function playerLabel(id: string | undefined, roster: Player[]) {
  const name = roster.find(player => player.player_id === id)?.name;
  return name ? displayNames[name] ?? name : '—';
}

export function standings(tournament: Tournament) {
  const scores = new Map(tournament.players.map(player => [player.player_id, { wins: 0, draws: 0, losses: 0 }]));
  const seen = new Set<string>();
  for (const fixture of tournament.fixtures) {
    const outcome = fixture.result?.outcome;
    if (fixture.phase !== 'FINISHED' || !fixture.record_saved || !outcome || outcome === 'NO_CONTEST' || seen.has(fixture.game_id)) continue;
    seen.add(fixture.game_id);
    const black = scores.get(fixture.black_id), white = scores.get(fixture.white_id);
    if (black) black[outcome === 'DRAW' ? 'draws' : outcome === 'BLACK_WIN' ? 'wins' : 'losses']++;
    if (white) white[outcome === 'DRAW' ? 'draws' : outcome === 'WHITE_WIN' ? 'wins' : 'losses']++;
  }
  return tournament.players.map(player => {
    const id = player.player_id;
    const official = tournament.standings?.find(row => row.player_id === id);
    const { wins, draws, losses } = official ?? scores.get(id)!;
    const played = wins + draws + losses;
    return { id, name: playerLabel(id, tournament.players), wins, draws, losses,
      rate: played ? official?.win_rate ?? wins / played : null };
  }).sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
}

export function roundRobin(players: string[], openings: string[]) {
  return openings.flatMap(opening => players.flatMap((black, i) => players.slice(i + 1).flatMap(white => [
    { opening, black, white }, { opening, black: white, white: black },
  ])));
}

export const isBusy = (tournament?: Tournament | null) => tournament?.status === 'RUNNING' || tournament?.status === 'PAUSED_IO';
