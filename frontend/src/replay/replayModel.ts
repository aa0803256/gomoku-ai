import type { Player, Tournament } from '../arena/protocol';
import { playerLabel } from '../arena/tournamentModel';

export function replayPlayerLabel(id: string, players: Player[]) {
  const name = playerLabel(id, players);
  if (name === 'enhanced') return 'Alpha-Beta 增强版';
  if (name === 'cpp_enhanced') return 'Alpha-Beta C++';
  return name;
}

export const validArchiveId = (value: string | null): value is string => Boolean(value && /^[a-f0-9]{32}$/.test(value));
export const replayable = (event: Tournament) => event.fixtures.filter(fixture => fixture.record_saved || fixture.draft);

export function replayStep(raw: string | null, limit: number) {
  if (raw === null) return limit;
  const number = Number(raw);
  return Number.isFinite(number) ? Math.min(limit, Math.max(0, Math.trunc(number))) : 0;
}

export const elapsed = (ms: number) => ms === 0 ? '<1 ms' : `${ms} ms`;
