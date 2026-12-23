import type { GameRecord } from '../arena/protocol';
import { five, rank } from './teaching';

const immediate = (board: number[], side: number) => rank(board, side).filter(({ p }) => five(board, p, side).length).map(({ p }) => p);

export const studyId = 'f1a4620f44b94a8dba58e42302847a6c';
export const studySteps = [24, 32] as const;
const hashes: Record<number, string> = {
  24: '643815f7642b5e201496cf60ad101f175a64abd53ad0e5f8ce8968f89214c120',
  32: '9d2054f9482ae9c2d7a0f1f22ea37c46fea224112441ed1e7463fd252698bb20',
};

export async function caseStudy(record: GameRecord, before: number[], step: number, side: number) {
  if (record.game_id !== studyId || record.sequence !== 23 || record.initial_moves.length !== 4 || !hashes[step] || side !== 2) return undefined;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(before.join('')));
  if ([...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join('') !== hashes[step]) return undefined;
  const board = [...before], moves = [94, 95, 110, 142, 82], enemy = 3 - side;
  for (let i = 0; i < moves.length; i += 2) {
    const p = moves[i], reply = moves[i + 1];
    if (board[p] !== 0 || immediate(board, side).length) return undefined;
    board[p] = side;
    if (immediate(board, enemy).length) return undefined;
    const wins = immediate(board, side);
    if (reply === undefined) return wins.length >= 2 ? { moves, ends: wins.slice(0, 2) } : undefined;
    if (wins.length !== 1 || wins[0] !== reply || board[reply] !== 0) return undefined;
    board[reply] = enemy;
  }
  return undefined;
}
