import { boardInset, boardStep } from '../../../gomoku/static/board.mjs';
import type { Grid, HumanOptions, LiveGame, Point, Result, Tournament } from '../arena/protocol';

export type ColorMode = HumanOptions['color'] | 'random';
export type Setup = { opponent: string; mode: ColorMode };

export function humanOptions(setup: Setup, random = Math.random): HumanOptions {
  return { opponent_id: setup.opponent, color: setup.mode === 'random' ? random() < .5 ? 'black' : 'white' : setup.mode };
}

export function humanFixture(event: Tournament | null | undefined) {
  const fixture = event?.kind === 'human' ? event.fixtures[0] : undefined;
  return fixture?.human_id ? fixture : undefined;
}

export function matchesSetup(event: Tournament, options: HumanOptions) {
  const fixture = humanFixture(event);
  return Boolean(fixture && (options.color === 'black'
    ? fixture.black_id === fixture.human_id && fixture.white_id === options.opponent_id
    : fixture.white_id === fixture.human_id && fixture.black_id === options.opponent_id));
}

export function intersection(clientX: number, clientY: number, rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>): Point | null {
  if (!rect.width || !rect.height) return null;
  const col = ((clientX - rect.left) * 600 / rect.width - boardInset) / boardStep;
  const row = ((clientY - rect.top) * 600 / rect.height - boardInset) / boardStep;
  const x = Math.round(col), y = Math.round(row);
  return x >= 0 && x < 15 && y >= 0 && y < 15 && Math.abs(x - col) <= .45 && Math.abs(y - row) <= .45 ? { x, y } : null;
}

export const isEmpty = (board: Grid | undefined, point: Point) => board?.[point.y]?.[point.x] === 0;

export function canPlace(game: LiveGame | null | undefined) {
  return Boolean(game?.human_id && game.phase === 'WAIT_MOVE' && game.turn !== null && game.current_player_id === game.human_id);
}

export function playerResult(result: Result, white: boolean) {
  if (result.outcome === 'DRAW') return '和棋';
  if (result.outcome === 'NO_CONTEST') return '未开赛';
  return (white ? result.outcome === 'WHITE_WIN' : result.outcome === 'BLACK_WIN') ? '你赢了' : '你输了';
}
