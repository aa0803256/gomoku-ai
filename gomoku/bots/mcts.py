"""Seeded Monte Carlo tree search with tactical, bounded playouts."""

from collections import Counter
import math
import random
from dataclasses import dataclass, field

from ..board import Board
from .common import (LINES, LINES_AT, NEIGHBORS, POINTS, WIN_SCORE, MoveDecision,
                     SearchExpired, check_deadline, evaluate, fallback_move,
                     move_order, nearby_moves, patterns_at, ranked_moves)


PLAYOUT_LIMIT = 24
HEURISTIC_PLAYOUT_LIMIT = 12
HEURISTIC_SAMPLE_SIZE = 6
WIN_LINES = tuple(line for line in LINES if len(line) >= 5)
WIN_LINE_INDICES = tuple(index for index, line in enumerate(LINES) if len(line) >= 5)
WIN_LINES_AT = {
    point: tuple(index for index in LINES_AT[point] if len(LINES[index]) >= 5)
    for point in POINTS
}


@dataclass(slots=True)
class Node:
    move: tuple[int, int] | None
    color: int
    visits: int = 0
    reward: float = 0.0
    winner: int | None = None
    options: list[tuple[int, int]] | None = None
    children: list['Node'] = field(default_factory=list)

    @property
    def average(self):
        return self.reward / self.visits if self.visits else 0.0


def select_child(node, rng):
    exploration = 2 * math.log(max(1, node.visits))
    weighted = []
    for child in node.children:
        priority = (child.average + math.sqrt(exploration / child.visits)
                    if child.visits else math.inf)
        weighted.append((priority, child))
    best = max(priority for priority, _ in weighted)
    return rng.choice([child for priority, child in weighted if priority == best])


def _line_threats(cells, line):
    """Return `(black_points, white_points)` of immediate-five cells along one line."""
    weights = (0, 1, 8)
    stones = [weights[cells[y][x]] for x, y in line]
    window_sum = sum(stones[:4])
    black, white = set(), set()
    for edge in range(4, len(line)):
        start = edge - 4
        window_sum += stones[edge]
        if window_sum == 4:
            black.add(line[stones.index(0, start, edge + 1)])
        elif window_sum == 32:
            white.add(line[stones.index(0, start, edge + 1)])
        window_sum -= stones[start]
    return black, white


def immediate_threats(board, deadline):
    """Find empty cells in five-cell windows with four stones of either color."""
    cells = board.cells
    threats = (set(), set(), set())
    for line in WIN_LINES:
        check_deadline(deadline)
        black, white = _line_threats(cells, line)
        threats[1].update(black)
        threats[2].update(white)
    return threats


class _ThreatTracker:
    """Incrementally maintain immediate-five threat cells across rollouts."""

    def __init__(self, board, deadline):
        self.board = board
        self.line_sets = {}
        self.counts = (None, Counter(), Counter())
        cells = board.cells
        for index in WIN_LINE_INDICES:
            check_deadline(deadline)
            b_pts, w_pts = _line_threats(cells, LINES[index])
            self.line_sets[index] = (b_pts, w_pts)
            for pt in b_pts:
                self.counts[1][pt] += 1
            for pt in w_pts:
                self.counts[2][pt] += 1

    def update(self, x, y):
        cells = self.board.cells
        for index in WIN_LINES_AT[x, y]:
            old_b, old_w = self.line_sets[index]
            for pt in old_b:
                if self.counts[1][pt] <= 1:
                    del self.counts[1][pt]
                else:
                    self.counts[1][pt] -= 1
            for pt in old_w:
                if self.counts[2][pt] <= 1:
                    del self.counts[2][pt]
                else:
                    self.counts[2][pt] -= 1
            new_b, new_w = _line_threats(cells, LINES[index])
            self.line_sets[index] = (new_b, new_w)
            for pt in new_b:
                self.counts[1][pt] += 1
            for pt in new_w:
                self.counts[2][pt] += 1


class MCTS:
    def __init__(self, simulations=None, *, jump_ordering=False, rollout='random'):
        if rollout not in ('random', 'heuristic'):
            raise ValueError(f"未知模拟策略：{rollout}")
        self.simulations = simulations
        self.jump_ordering = jump_ordering
        self.rollout = rollout
        self.random = random.Random(0)

    def start_game(self, seed):
        self.random.seed(seed)

    def _descend(self, board, root, deadline):
        node = root
        path = [node]
        while node.winner is None and board.empty_count:
            check_deadline(deadline)
            color = 3 - node.color
            if node.options is None:
                node.options = ranked_moves(board, color, deadline, jump=self.jump_ordering)
            if node.options:
                move = node.options.pop(self.random.randrange(len(node.options)))
                board.play(*move, color)
                winner = color if board.winning_line(*move) else None
                child = Node(move, color, winner=winner)
                node.children.append(child)
                return [*path, child]
            node = select_child(node, self.random)
            board.play(*node.move, node.color)
            path.append(node)
        return path

    def _rollout(self, board, color, deadline):
        for _ in range(PLAYOUT_LIMIT):
            check_deadline(deadline)
            if not board.empty_count:
                return None
            threats = immediate_threats(board, deadline)
            if threats[color]:
                return color
            moves = threats[3 - color] or nearby_moves(board, deadline)
            move = self.random.choice(sorted(moves, key=move_order))
            board.play(*move, color)
            color = 3 - color
        return None

    def _rollout_heuristic(self, board, color, deadline):
        """Play out up to HEURISTIC_PLAYOUT_LIMIT plies and return black-perspective value in [-1, 1]."""
        frontier = nearby_moves(board, deadline)
        tracker = _ThreatTracker(board, deadline)
        cells = board.cells
        for _ in range(HEURISTIC_PLAYOUT_LIMIT):
            check_deadline(deadline)
            if not board.empty_count or not frontier:
                return 0.0
            if tracker.counts[color]:
                return 1.0 if color == 1 else -1.0
            opp_threats = tracker.counts[3 - color]
            if opp_threats:
                move = self.random.choice(sorted(opp_threats, key=move_order))
            else:
                ordered = sorted(frontier, key=move_order)
                if len(ordered) > HEURISTIC_SAMPLE_SIZE:
                    sample = self.random.sample(ordered, HEURISTIC_SAMPLE_SIZE)
                else:
                    sample = ordered
                opponent = 3 - color
                best_key = None
                move = sample[0]
                for mx, my in sample:
                    score = (patterns_at(cells, mx, my, color, jump=self.jump_ordering)
                             + patterns_at(cells, mx, my, opponent, jump=self.jump_ordering))
                    key = (-score, move_order((mx, my)))
                    if best_key is None or key < best_key:
                        best_key = key
                        move = (mx, my)
            board.play(*move, color)
            frontier.discard(move)
            for nx, ny in NEIGHBORS[move]:
                if cells[ny][nx] == 0:
                    frontier.add((nx, ny))
            tracker.update(*move)
            color = 3 - color
        return math.tanh(evaluate(board, 1) / 4000.0)

    def choose_move(self, board, color, deadline):
        backup = fallback_move(board)
        if backup is None:
            return None
        try:
            moves = ranked_moves(board, color, deadline, jump=self.jump_ordering)
        except SearchExpired:
            return MoveDecision(*backup, simulations=0)
        if len(moves) == 1 or patterns_at(board.cells, *moves[0], color, jump=self.jump_ordering) == WIN_SCORE:
            return MoveDecision(*moves[0], simulations=0)
        backup = moves[0]
        scratch = Board(board.cells)
        root = Node(None, 3 - color, options=moves)
        completed = 0
        while self.simulations is None or completed < self.simulations:
            try:
                path = self._descend(scratch, root, deadline)
                node = path[-1]
                winner = node.winner
                if winner is not None:
                    black_value = 1.0 if winner == 1 else -1.0
                elif self.rollout == 'heuristic':
                    black_value = self._rollout_heuristic(scratch, 3 - node.color, deadline)
                else:
                    winner = self._rollout(scratch, 3 - node.color, deadline)
                    black_value = 0.0 if winner is None else (1.0 if winner == 1 else -1.0)
                check_deadline(deadline)
            except SearchExpired:
                break
            finally:
                while scratch.move_stack:
                    scratch.undo()
            for node in path:
                node.visits += 1
                if black_value != 0.0:
                    node.reward += black_value if node.color == 1 else -black_value
            completed += 1
        if not completed:
            return MoveDecision(*backup, simulations=0)
        best = max(root.children, key=lambda child: (child.visits, child.average))
        return MoveDecision(*best.move, simulations=completed)
