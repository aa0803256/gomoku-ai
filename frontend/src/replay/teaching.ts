export const directions = [[1, 0], [0, 1], [1, 1], [1, -1]];
export const intersect = (x: number, y: number) => x >= 0 && x < 15 && y >= 0 && y < 15 ? x + y * 15 : -1;
export const coordinates = (index: number) => ({ x: index % 15, y: Math.floor(index / 15) });
export const pointName = (index: number) => index < 0 ? '—' : String.fromCharCode(65 + index % 15) + (1 + Math.floor(index / 15));
type Cells = readonly number[];
const weights = [0, 1, 10, 100, 1000];

export function line(board: Cells, p: number, color: number, dx: number, dy: number) {
  const { x, y } = coordinates(p);
  const points = [p];
  let open = 0;
  for (const sign of [-1, 1]) {
    for (let distance = sign; ; distance += sign) {
      const next = intersect(x + dx * distance, y + dy * distance);
      if (board[next] !== color) { if (board[next] === 0) open++; break; }
      if (sign < 0) points.unshift(next); else points.push(next);
    }
  }
  return { points, open };
}

export function five(board: Cells, p: number, color: number) {
  for (const [dx, dy] of directions) {
    const { points } = line(board, p, color, dx, dy);
    if (points.length >= 5) return points;
  }
  return [];
}

export function rank(board: Cells, side: number) {
  const rows = [];
  for (let p = 0; p < 225; p++) {
    if (board[p] !== 0) continue;
    const { x, y } = coordinates(p);
    let nearby = p === 112;
    for (let dy = -2; dy <= 2 && !nearby; dy++) for (let dx = -2; dx <= 2 && !nearby; dx++) nearby = Boolean(board[intersect(x + dx, y + dy)]);
    if (!nearby) continue;
    const rate = (color: number) => {
      const lines = directions.map(([dx, dy]) => line(board, p, color, dx, dy));
      return lines.some(item => item.points.length >= 5) ? 100_000 : lines.reduce((sum, item) => sum + weights[item.points.length] * item.open, 0);
    };
    const attack = rate(side), defense = rate(3 - side);
    rows.push({ p, attack, defense, score: attack + 2 * defense, priority: attack === 100_000 ? 2 : defense === 100_000 ? 1 : 0 });
  }
  return rows.sort((a, b) => b.priority - a.priority || b.score - a.score || a.p - b.p);
}

function evaluate(board: Cells, side: number) {
  let total = 0;
  for (let p = 0; p < 225; p++) if (board[p]) {
    const { x, y } = coordinates(p);
    for (const [dx, dy] of directions) {
      if (board[intersect(x - dx, y - dy)] === board[p]) continue;
      const run = line(board, p, board[p], dx, dy);
      total += (board[p] === side ? 1 : -1) * run.open * (weights[run.points.length] ?? 0);
    }
  }
  return total;
}

type Kind = '访问' | '叶评估' | '回传' | '截断' | '完成';
export type TreeEvent = { kind: Kind; path: number[]; alpha: number; beta: number; visits: number; leaves: number; cuts: number;
  kids?: number[]; skipped?: number[]; value?: number };
export function solve(position: Cells, side: number, prune = true, reverse = false, fixed = false) {
  const board = position.slice();
  let visits = 0, leaves = 0, cuts = 0, skipped = 0;
  const events: TreeEvent[] = [];
  const lesson = [[3, 5, 7], [2, 8, 9], [4, 1, 6]];
  function search(path: number[], alpha: number, beta: number): { value: number; pv: number[] } {
    const depth = path.length, max = depth % 2 === 0, color = max ? side : 3 - side;
    visits++;
    const emit = (kind: Kind, extra: Partial<TreeEvent> = {}) => events.push({ kind, path, alpha, beta, visits, leaves, cuts, ...extra });
    const last = path.at(-1);
    const won = !fixed && last !== undefined && five(board, last, 3 - color).length > 0;
    const terminal = fixed ? depth === 2 : won || depth === 3 || !board.includes(0);
    if (terminal) {
      const value = fixed ? lesson[path[0]][path[1]] : won ? (max ? -1 : 1) * (1_000_000 - depth) : board.includes(0) ? evaluate(board, side) : 0;
      leaves++;
      emit('叶评估', { value });
      return { value, pv: [] };
    }
    const kids = fixed ? [0, 1, 2] : rank(board, color).slice(0, 3).map(row => row.p);
    if (reverse) kids.reverse();
    if (!kids.length) { leaves++; const value = evaluate(board, side); emit('叶评估', { value }); return { value, pv: [] }; }
    emit('访问', { kids });
    let best = max ? -Infinity : Infinity;
    let pv: number[] = [];
    for (const [index, p] of kids.entries()) {
      if (!fixed) board[p] = color;
      const result = search([...path, p], alpha, beta);
      if (!fixed) board[p] = 0;
      if (max ? result.value > best : result.value < best) { best = result.value; pv = [p, ...result.pv]; }
      if (prune) { if (max) alpha = Math.max(alpha, best); else beta = Math.min(beta, best); }
      const remaining = kids.slice(index + 1);
      emit('回传', { value: best });
      if (prune && alpha >= beta && remaining.length) {
        cuts++; skipped += remaining.length;
        emit('截断', { value: best, skipped: remaining });
        break;
      }
    }
    return { value: best, pv };
  }
  const answer = search([], -Infinity, Infinity);
  events.push({ kind: '完成', path: [], alpha: -Infinity, beta: Infinity, visits, leaves, cuts, value: answer.value });
  return { ...answer, events, visits, leaves, cuts, skipped };
}

type SampleNode = { p: number; visits: number; reward: number; children: SampleNode[] };
const node = (p: number): SampleNode => ({ p, visits: 0, reward: 0, children: [] });
export function sample(position: Cells, start: number) {
  let seed = 83;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const root = node(-1);
  const frames = [];
  for (let iteration = 1; iteration <= 64; iteration++) {
    const board = position.slice();
    let side = start, current = root, reward = .5, won = false;
    const path = [root];
    const rollout: number[] = [];
    let expanded: number | undefined;
    for (let depth = 0; depth < 2; depth++) {
      if (!current.children.length) current.children = rank(board, side).slice(0, 5).map(row => node(row.p));
      if (!current.children.length) break;
      const uct = (child: SampleNode) => child.visits ? (side === start ? child.reward / child.visits : 1 - child.reward / child.visits)
        + Math.sqrt(2 * Math.log(current.visits) / child.visits) : Infinity;
      current = current.children.reduce((best, candidate) => uct(candidate) > uct(best) ? candidate : best);
      path.push(current);
      board[current.p] = side;
      if (!current.visits) expanded = current.p;
      if (five(board, current.p, side).length) { won = true; reward = side === start ? 1 : 0; break; }
      side = 3 - side;
      if (expanded !== undefined) break;
    }
    for (let depth = 0; depth < 6 && !won; depth++) {
      const pool = rank(board, side).slice(0, 6);
      if (!pool.length) break;
      const { p } = pool[0].priority ? pool[0] : pool[Math.floor(random() * pool.length)];
      board[p] = side;
      rollout.push(p);
      if (five(board, p, side).length) { won = true; reward = side === start ? 1 : 0; }
      side = 3 - side;
    }
    for (const visited of path) { visited.visits++; visited.reward += reward; }
    frames.push({ iteration, path: path.slice(1).map(x => x.p), expanded, rollout, reward, root: structuredClone(root) });
  }
  return frames;
}

export function tactics(position: Cells, side: number) {
  const examine = (board: Cells) => {
    const rows = rank(board, side);
    return { wins: rows.filter(row => row.attack === 100_000).map(row => row.p), blocks: rows.filter(row => row.defense === 100_000).map(row => row.p) };
  };
  const { wins, blocks } = examine(position);
  const fours = rank(position, side).flatMap(({ p }) => {
    const lines = directions.map(([dx, dy]) => line(position, p, side, dx, dy));
    const kind = lines.some(row => row.points.length === 4 && row.open === 2) ? '活四'
      : lines.some(row => row.points.length === 4 && row.open === 1) ? '冲四' : undefined;
    return kind ? [{ p, kind }] : [];
  });
  const answers = rank(position, side).filter(row => blocks.includes(row.p) || wins.includes(row.p)).filter(row => {
    if (wins.includes(row.p)) return true;
    const next = position.slice(); next[row.p] = side;
    return !examine(next).blocks.length;
  }).map(row => row.p);
  let proof: { moves: number[]; ends: number[] } | undefined;
  if (!wins.length) for (const { p } of rank(position, side).filter(row => row.attack >= 1000)) {
    const board = position.slice(); board[p] = side;
    const next = examine(board);
    if (next.blocks.length || !next.wins.length) continue;
    if (next.wins.length > 1) { proof = { moves: [p], ends: next.wins }; break; }
    const reply = next.wins[0]; board[reply] = 3 - side;
    for (const { p: attack } of rank(board, side).filter(row => row.attack >= 1000)) {
      board[attack] = side;
      const branch = examine(board);
      board[attack] = 0;
      if (branch.wins.length >= 2 && !branch.blocks.length) { proof = { moves: [p, reply, attack], ends: branch.wins }; break; }
    }
    if (proof) break;
  }
  return { wins, blocks, fours, answers, proof };
}

export function teach(board: Cells, side: number) {
  return { greedy: rank(board, side).slice(0, 12), mcts: sample(board, side), tactical: tactics(board, side),
    minimax: solve(board, side, false), forward: solve(board, side), reverse: solve(board, side, true, true),
    fixed: solve(board, side, true, false, true), fixedReverse: solve(board, side, true, true, true), fixedMinimax: solve(board, side, false, false, true) };
}
