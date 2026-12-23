"""Candidate ordering, evaluation and time limits shared by the engines."""

import time
from dataclasses import dataclass

from ..board import DIRECTIONS, SIZE, Board


WIN_SCORE = 1_000_000
CANDIDATE_LIMIT = 12
CENTER = SIZE // 2
PATTERNS = ((0, 0, 0), (0, 0, 0), (0, 10, 40), (0, 100, 1_000), (0, 10_000, 100_000))


def move_order(move):
    x, y = move
    return (x - CENTER) ** 2 + (y - CENTER) ** 2, y, x


POINTS = tuple((x, y) for y in range(SIZE) for x in range(SIZE))
CENTER_FIRST = tuple(sorted(POINTS, key=move_order))
def _neighbors(radius):
    return {
        (x, y): tuple((nx, ny)
                      for ny in range(max(0, y - radius), min(SIZE, y + radius + 1))
                      for nx in range(max(0, x - radius), min(SIZE, x + radius + 1))
                      if (nx, ny) != (x, y))
        for x, y in POINTS
    }


NEIGHBORS_BY_RADIUS = {radius: _neighbors(radius) for radius in (1, 2, 3)}
NEIGHBORS = NEIGHBORS_BY_RADIUS[2]


class SearchExpired(Exception):
    """The internal deadline was reached before a search step could finish."""


@dataclass(frozen=True, slots=True)
class MoveDecision:
    x: int
    y: int
    nodes: int | None = None
    depth: int | None = None
    simulations: int | None = None
    score: int | None = None
    tt_hits: int | None = None
    vcf: int | None = None
    analysis: dict | None = None
    tactic: str | None = None
    reason: str | None = None
    rollout_stats: dict | None = None
    candidates: dict | None = None
    mcts_trace: dict | None = None
    guard: dict | None = None
    vcf_probe: dict | None = None

    def telemetry(self):
        metrics = {
            "nodes": self.nodes,
            "depth": self.depth,
            "simulations": self.simulations,
            "tt_hits": self.tt_hits,
            "vcf": self.vcf,
            "analysis": self.analysis,
            "tactical": {"state": self.tactic, "reason": self.reason} if self.tactic else None,
            "rollout_stats": self.rollout_stats,
            "candidates": self.candidates,
            "mcts_trace": self.mcts_trace,
            "guard": self.guard,
            "vcf_probe": self.vcf_probe,
        }
        return {name: value for name, value in metrics.items() if value is not None}


def check_deadline(deadline):
    if time.monotonic() >= deadline:
        raise SearchExpired


def fallback_move(board):
    cells = board.cells
    return next(((x, y) for x, y in CENTER_FIRST if cells[y][x] == 0), None)


def nearby_moves(board, deadline, *, radius=2):
    if board.empty_count == 0:
        return set()
    if board.empty_count == SIZE * SIZE:
        return {(CENTER, CENTER)}
    cells = board.cells
    neighbors = NEIGHBORS_BY_RADIUS[radius]
    points = set()
    for y, row in enumerate(cells):
        check_deadline(deadline)
        for x, stone in enumerate(row):
            if stone:
                points.update((nx, ny) for nx, ny in neighbors[x, y] if cells[ny][nx] == 0)
    return points


def _jump_extension(cells, x, y, dx, dy, color):
    nx, ny = x + dx, y + dy
    length = 0
    while 0 <= nx < SIZE and 0 <= ny < SIZE and cells[ny][nx] == color:
        length += 1
        nx += dx
        ny += dy
    end_open = 0 <= nx < SIZE and 0 <= ny < SIZE and cells[ny][nx] == 0
    return length, end_open


def patterns_at(cells, x, y, color, *, jump=False):
    score = 0
    for dx, dy in DIRECTIONS:
        neg_len, neg_open = _jump_extension(cells, x, y, -dx, -dy, color)
        pos_len, pos_open = _jump_extension(cells, x, y, dx, dy, color)
        length = 1 + neg_len + pos_len
        ends = int(neg_open) + int(pos_open)
        if length >= 5:
            return WIN_SCORE
        line_best = PATTERNS[length][ends]
        if jump:
            jump_fours = 0
            for direction, side_len, side_open, other_open in (
                (-1, neg_len, neg_open, pos_open),
                (1, pos_len, pos_open, neg_open),
            ):
                if not side_open:
                    continue
                step_x, step_y = dx * direction, dy * direction
                jx = x + step_x * (side_len + 2)
                jy = y + step_y * (side_len + 2)
                if not (0 <= jx < SIZE and 0 <= jy < SIZE and cells[jy][jx] == color):
                    continue
                extra_tail, tail_open = _jump_extension(cells, jx, jy, step_x, step_y, color)
                side_jump = 1 + extra_tail
                total = length + side_jump
                if length < 4 and total >= 4:
                    jump_fours += 1
                elif length < 3 and total == 3:
                    outer = int(other_open) + int(tail_open)
                    if outer == 2:
                        line_best = max(line_best, 800)
                    elif outer == 1:
                        line_best = max(line_best, 80)
                elif length == 1 and side_jump == 1 and other_open and tail_open:
                    line_best = max(line_best, 20)
            if jump_fours >= 2:
                line_best = max(line_best, 100_000)
            elif jump_fours == 1:
                line_best = max(line_best, 10_000)
        score += line_best
    return score


def ranked_moves(board, color, deadline, limit=CANDIDATE_LIMIT, *, jump=False, scores=None, radius=2):
    wins, blocks, ordinary = [], [], []
    opponent = 3 - color
    for x, y in nearby_moves(board, deadline, radius=radius):
        check_deadline(deadline)
        move = x, y
        attack = patterns_at(board.cells, x, y, color, jump=jump)
        if attack == WIN_SCORE:
            if scores is not None:
                scores[move] = (attack, -1)
            wins.append(move)
            continue
        defense = patterns_at(board.cells, x, y, opponent, jump=jump)
        if scores is not None:
            scores[move] = (attack, defense)
        if defense == WIN_SCORE:
            blocks.append(move)
        else:
            ordinary.append((-(attack + 2 * defense), move_order(move), move))
    if wins:
        return sorted(wins, key=move_order)
    if blocks:
        return sorted(blocks, key=move_order)
    ordinary.sort()
    return [move for _, _, move in ordinary[:limit]]


def _board_lines():
    for dx, dy in DIRECTIONS:
        for x, y in POINTS:
            if Board.inside(x - dx, y - dy):
                continue
            line = []
            while Board.inside(x, y):
                line.append((x, y))
                x += dx
                y += dy
            yield tuple(line)


LINES = tuple(_board_lines())
LINES_AT = {
    point: tuple(index for index, line in enumerate(LINES) if point in line)
    for point in POINTS
}


def line_score(cells, line):
    stones = [cells[y][x] for x, y in line]
    score = 0
    start = 0
    while start < len(stones):
        color = stones[start]
        if color == 0:
            start += 1
            continue
        end = start + 1
        while end < len(stones) and stones[end] == color:
            end += 1
        length = end - start
        ends = (start > 0 and stones[start - 1] == 0) + (end < len(stones) and stones[end] == 0)
        weight = WIN_SCORE if length >= 5 else PATTERNS[length][ends]
        score += weight if color == 1 else -weight
        start = end
    return score


def signed_score(black_score, color):
    score = black_score if color == 1 else -black_score
    return max(1 - WIN_SCORE, min(WIN_SCORE - 1, score))


def evaluate(board, color):
    return signed_score(sum(line_score(board.cells, line) for line in LINES), color)
