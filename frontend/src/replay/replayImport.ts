import { recordSchema } from '../arena/protocol';
import type { GameRecord } from '../arena/protocol';
import { coordinates, five, intersect } from './teaching';
import { validArchiveId } from './replayModel';

function object(value: unknown) { return value && typeof value === 'object' ? value as Record<string, unknown> : undefined; }
const idFor = (value: unknown, fallback: string) => typeof value === 'string' && validArchiveId(value) ? value : fallback;
function point(raw: unknown) {
  if (typeof raw === 'string' && /^[a-o](?:[1-9]|1[0-5])$/i.test(raw)) return { x: raw.toUpperCase().charCodeAt(0) - 65, y: Number(raw.slice(1)) - 1 };
  const value = object(raw);
  return { x: Array.isArray(raw) ? raw[0] : value?.x, y: Array.isArray(raw) ? raw[1] : value?.y };
}

export function validateRecord(record: GameRecord) {
  const board = Array<number>(225).fill(0);
  let win: number[] = [];
  let last = -1;
  const openings = record.initial_moves.map((move, i) => ({ ...move, color: i % 2 + 1, turn: i + 1 }));
  const moves = [...openings, ...record.moves];
  for (const [i, move] of moves.entries()) {
    const p = intersect(move.x, move.y);
    if (p < 0 || board[p] !== 0 || move.color !== i % 2 + 1 || move.turn !== undefined && move.turn !== i + 1) {
      throw new Error(`第 ${i + 1} 枚棋子的坐标、手数、颜色或占位无效。`);
    }
    if (win.length) throw new Error('成五后仍有落子。');
    board[p] = move.color;
    last = p;
    win = five(board, p, move.color);
    if (i < openings.length && (win.length || i === 224)) throw new Error('预置开局已终局。');
  }
  if (record.final_board && record.final_board.flat().some((cell, i) => cell !== board[i])) throw new Error('终盘与逐手棋谱不一致。');
  const result = record.result;
  if (!result) {
    if (win.length) throw new Error('成五局面缺少结果。');
    return record;
  }
  if (result.reason === 'FIVE' || win.length) {
    if (!win.length || result.reason !== 'FIVE' || result.outcome !== (board[last] === 1 ? 'BLACK_WIN' : 'WHITE_WIN')) {
      throw new Error('成五与胜负结果不一致。');
    }
    const line = result.winning_line.map(({ x, y }) => intersect(x, y));
    if (line.length && (line.length !== win.length || line.some(p => !win.includes(p)) || new Set(line).size !== line.length)) {
      throw new Error('胜线与裁判规则不一致。');
    }
    if (!line.length) return { ...record, result: { ...result, winning_line: win.map(coordinates) } };
  } else if (result.winning_line.length || result.reason === 'BOARD_FULL' && (board.includes(0) || result.outcome !== 'DRAW')) {
    throw new Error('终局原因或胜线与棋盘不符。');
  }
  return record;
}

export async function parseImported(value: unknown) {
  const wrapper = object(value);
  const raw = object(wrapper?.record ?? wrapper?.game ?? value);
  if (!raw || !Array.isArray(raw.moves)) throw new Error('需要含 moves 数组的棋谱。');
  const pre = raw.initial_moves === undefined ? [] : raw.initial_moves;
  if (!Array.isArray(pre)) throw new Error('预置开局需为数组。');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(raw)));
  const fallback = Array.from(new Uint8Array(digest).slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
  const readPlayer = (value: unknown, color: string, fallback: string) => {
    const info = object(value);
    return { ...info, name: typeof value === 'string' ? value : info?.name ?? color, algo_tag: info?.algo_tag ?? '',
      player_id: idFor(info?.player_id, fallback) };
  };
  const importedMoves = raw.moves.map((move, i) => {
    const info = object(move), n = i + pre.length;
    const color = typeof info?.color === 'string' ? ({ black: 1, white: 2, b: 1, w: 2, '1': 1, '2': 2 } as Record<string, number>)[info.color.toLowerCase()]
      : info?.color === undefined ? n % 2 + 1 : info.color;
    return { ...info, ...point(move), color };
  });
  pre.forEach((move, i) => {
    const value = object(move)?.color;
    if (value !== undefined && value !== i % 2 + 1) throw new Error(`预置第 ${i + 1} 子颜色无效。`);
  });
  const result = object(raw.result);
  const parsed = recordSchema.safeParse({ ...raw, game_id: idFor(raw.game_id, fallback), tournament_id: idFor(raw.tournament_id, '0'.repeat(32)),
    black: readPlayer(raw.black, '黑方', '1'.repeat(32)), white: readPlayer(raw.white, '白方', '2'.repeat(32)),
    initial_moves: pre.map(point), moves: importedMoves, result: raw.result == null ? null : {
      ...result, winning_line: Array.isArray(result?.winning_line) ? result.winning_line.map(point) : result?.winning_line,
    } });
  if (!parsed.success) throw new Error(`棋谱格式错误（${parsed.error.issues[0]?.path.join('.') || '未知字段'}）。`);
  return { record: validateRecord(parsed.data), raw, fingerprint: fallback };
}
export type ImportedGame = Awaited<ReturnType<typeof parseImported>>;
