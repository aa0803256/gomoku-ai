"""Seeded Monte Carlo tree search with tactical, bounded playouts."""

import math
import random
from dataclasses import dataclass, field

from ..board import Board
from .common import (LINES, WIN_SCORE, MoveDecision, SearchExpired, check_deadline, fallback_move,
                     move_order, nearby_moves, patterns_at, ranked_moves)


PLAYOUT_LIMIT = 24
WIN_LINES = tuple(line for line in LINES if len(line) >= 5)


@dataclass(slots=True)
class Node:
    move: tuple[int, int] | None
    color: int
    visits: int = 0
    reward: int = 0
    winner: int | None = None
    options: list[tuple[int, int]] | None = None
    children: list['Node'] = field(default_factory=list)

    @property
    def average(self):
        return self.reward / self.visits if self.visits else 0


def select_child(node, rng):
    exploration = 2 * math.log(max(1, node.visits))
    weighted = []
    for child in node.children:
        priority = (child.average + math.sqrt(exploration / child.visits)
                    if child.visits else math.inf)
        weighted.append((priority, child))
    best = max(priority for priority, _ in weighted)
    return rng.choice([child for priority, child in weighted if priority == best])


def immediate_threats(board, deadline):
    """Find empty cells in five-cell windows with four stones of either color."""
    cells = board.cells
    threats = (set(), set(), set())
    weights = (0, 1, 8)
    for line in WIN_LINES:
        check_deadline(deadline)
        stones = [weights[cells[y][x]] for x, y in line]
        window_sum = sum(stones[:4])
        for edge in range(4, len(line)):
            start = edge - 4
            window_sum += stones[edge]
            if window_sum == 4 or window_sum == 32:
                gap = stones.index(0, start, edge + 1)
                threats[1 if window_sum == 4 else 2].add(line[gap])
            window_sum -= stones[start]
    return threats


class MCTS:
    def __init__(self, simulations=None, *, jump_ordering=False):
        self.simulations = simulations
        self.jump_ordering = jump_ordering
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

    def choose_move(self, board, color, deadline):
        backup = fallback_move(board)
        if backup is None:
            return None
        try:
            moves = ranked_moves(board, color, deadline, jump=self.jump_ordering)
        except SearchExpired:
            return MoveDecision(*backup, simulations=0)
        if len(moves) == 1 or patterns_at(board.cells, *moves[0], color) == WIN_SCORE:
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
                if winner is None:
                    winner = self._rollout(scratch, 3 - node.color, deadline)
                check_deadline(deadline)
            except SearchExpired:
                break
            finally:
                while scratch.move_stack:
                    scratch.undo()
            for node in path:
                node.visits += 1
                if winner is not None:
                    node.reward += 1 if node.color == winner else -1
            completed += 1
        if not completed:
            return MoveDecision(*backup, simulations=0)
        best = max(root.children, key=lambda child: (child.visits, child.average))
        return MoveDecision(*best.move, simulations=completed)
