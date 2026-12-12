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
NEIGHBORS = {
    (x, y): tuple((nx, ny)
                  for ny in range(max(0, y - 2), min(SIZE, y + 3))
                  for nx in range(max(0, x - 2), min(SIZE, x + 3))
                  if (nx, ny) != (x, y))
    for x, y in POINTS
}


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

    def telemetry(self):
        metrics = {
            "nodes": self.nodes,
            "depth": self.depth,
            "simulations": self.simulations,
            "tt_hits": self.tt_hits,
        }
        return {name: value for name, value in metrics.items() if value is not None}


def check_deadline(deadline):
    if time.monotonic() >= deadline:
        raise SearchExpired


def fallback_move(board):
    cells = board.cells
    return next(((x, y) for x, y in CENTER_FIRST if cells[y][x] == 0), None)


def nearby_moves(board, deadline):
    if board.empty_count == 0:
        return set()
    if board.empty_count == SIZE * SIZE:
        return {(CENTER, CENTER)}
    cells = board.cells
    points = set()
    for y, row in enumerate(cells):
        check_deadline(deadline)
        for x, stone in enumerate(row):
            if stone:
                points.update((nx, ny) for nx, ny in NEIGHBORS[x, y] if cells[ny][nx] == 0)
    return points


def patterns_at(cells, x, y, color):
    score = 0
    for dx, dy in DIRECTIONS:
        length = 1
        ends = 0
        for direction in (-1, 1):
            step_x, step_y = dx * direction, dy * direction
            nx, ny = x + step_x, y + step_y
            while 0 <= nx < SIZE and 0 <= ny < SIZE and cells[ny][nx] == color:
                length += 1
                nx += step_x
                ny += step_y
            if 0 <= nx < SIZE and 0 <= ny < SIZE and cells[ny][nx] == 0:
                ends += 1
        if length >= 5:
            return WIN_SCORE
        score += PATTERNS[length][ends]
    return score


def ranked_moves(board, color, deadline, limit=CANDIDATE_LIMIT):
    wins, blocks, ordinary = [], [], []
    opponent = 3 - color
    for x, y in nearby_moves(board, deadline):
        check_deadline(deadline)
        move = x, y
        attack = patterns_at(board.cells, x, y, color)
        if attack == WIN_SCORE:
            wins.append(move)
            continue
        defense = patterns_at(board.cells, x, y, opponent)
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
