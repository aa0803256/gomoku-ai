"""Fixed-depth Negamax and its iterative, transposition-aware variant."""

import random
import time
from collections import OrderedDict
from dataclasses import dataclass

from ..board import Board
from .common import (LINES, LINES_AT, POINTS, WIN_SCORE, MoveDecision, SearchExpired,
                     check_deadline, evaluate, fallback_move, line_score, ranked_moves,
                     signed_score)
from .vcf import find_vcf


TABLE_CAPACITY = 65_536
INFINITY = WIN_SCORE + 1


def _zobrist_values():
    rng = random.Random(31_572_193)
    pieces = {point: (0, rng.getrandbits(64), rng.getrandbits(64)) for point in POINTS}
    return pieces, (0, rng.getrandbits(64), rng.getrandbits(64))


ZOBRIST_PIECES, ZOBRIST_TURNS = _zobrist_values()


class FullPosition:
    def __init__(self, board):
        self.board = board

    def play(self, x, y, color):
        self.board.play(x, y, color)

    def undo(self, x, y, color):
        self.board.undo()

    def evaluate(self, color):
        return evaluate(self.board, color)


class Position(FullPosition):
    """Update only the four lines and the Zobrist value affected by a move."""

    def __init__(self, board):
        super().__init__(board)
        self.scores = [line_score(board.cells, line) for line in LINES]
        self.black_score = sum(self.scores)
        self.stone_key = 0
        for x, y in POINTS:
            self.stone_key ^= ZOBRIST_PIECES[x, y][board.cells[y][x]]

    def _update(self, x, y, color):
        self.stone_key ^= ZOBRIST_PIECES[x, y][color]
        for index in LINES_AT[x, y]:
            changed = line_score(self.board.cells, LINES[index])
            self.black_score += changed - self.scores[index]
            self.scores[index] = changed

    def play(self, x, y, color):
        self.board.play(x, y, color)
        self._update(x, y, color)

    def undo(self, x, y, color):
        self.board.undo()
        self._update(x, y, color)

    def evaluate(self, color):
        return signed_score(self.black_score, color)

    def key(self, color):
        return self.stone_key ^ ZOBRIST_TURNS[color]


@dataclass(frozen=True, slots=True)
class TableEntry:
    depth: int
    score: int
    bound: str
    move: tuple[int, int]

    def usable(self, depth, alpha, beta):
        return self.depth >= depth and (self.bound == 'exact'
                                        or self.bound == 'upper' and self.score <= alpha
                                        or self.bound == 'lower' and self.score >= beta)


@dataclass(slots=True)
class Search:
    deadline: float
    table: OrderedDict | None
    nodes: int = 0
    hits: int = 0

    def store(self, key, entry):
        previous = self.table.get(key)
        if previous is not None:
            if previous.depth > entry.depth or (
                    previous.depth == entry.depth and previous.bound == 'exact'):
                return
            self.table.move_to_end(key)
        elif len(self.table) >= TABLE_CAPACITY:
            self.table.popitem(last=False)
        self.table[key] = entry


def negamax(position, color, depth, alpha, beta, search, last_move=None, root_moves=None,
            *, jump_ordering=False):
    check_deadline(search.deadline)
    search.nodes += 1
    board = position.board
    if last_move is not None and board.winning_line(*last_move):
        return -WIN_SCORE, None
    if board.empty_count == 0:
        return 0, None
    if depth == 0:
        return position.evaluate(color), None

    entry = None
    if search.table is not None:
        key = position.key(color)
        entry = search.table.get(key)
        if entry is not None and entry.usable(depth, alpha, beta):
            search.hits += 1
            return entry.score, entry.move

    moves = (
        root_moves if root_moves is not None
        else ranked_moves(board, color, search.deadline, jump=jump_ordering)
    )
    if entry is not None and entry.move in moves and entry.move != moves[0]:
        moves = [entry.move, *(move for move in moves if move != entry.move)]
    original_alpha = alpha
    best_score, best_move = -INFINITY, moves[0]
    for move in moves:
        position.play(*move, color)
        try:
            score, _ = negamax(position, 3 - color, depth - 1, -beta, -alpha, search, move,
                               jump_ordering=jump_ordering)
            score = -score
        finally:
            position.undo(*move, color)
        if score > best_score:
            best_score, best_move = score, move
        alpha = max(alpha, score)
        if alpha >= beta:
            break
    check_deadline(search.deadline)
    if search.table is not None:
        bound = 'exact'
        if best_score <= original_alpha:
            bound = 'upper'
        elif best_score >= beta:
            bound = 'lower'
        search.store(key, TableEntry(depth, best_score, bound, best_move))
    return best_score, best_move


class AlphaBeta:
    position_type = FullPosition

    def __init__(self, depth=3, *, jump_ordering=False):
        self.depth = depth
        self.table = None
        self.jump_ordering = jump_ordering

    def start_game(self, seed):
        pass

    def _depths(self):
        return (self.depth,)

    def choose_move(self, board, color, deadline):
        backup = fallback_move(board)
        if backup is None:
            return None
        search = Search(deadline, self.table)
        move, score, completed = backup, None, 0
        try:
            root_moves = ranked_moves(board, color, deadline, jump=self.jump_ordering)
            move = root_moves[0]
            position = self.position_type(Board(board.cells))
            for depth in self._depths():
                score, move = negamax(position, color, depth, -INFINITY, INFINITY,
                                      search, root_moves=root_moves,
                                      jump_ordering=self.jump_ordering)
                completed = depth
                if abs(score) == WIN_SCORE:
                    break
        except SearchExpired:
            pass
        return MoveDecision(*move, nodes=search.nodes, depth=completed, score=score,
                            tt_hits=search.hits if self.table is not None else None)


class EnhancedAlphaBeta(AlphaBeta):
    position_type = Position

    def __init__(self, depth=8, *, vcf=False, jump_ordering=False):
        super().__init__(depth, jump_ordering=jump_ordering)
        self.table = OrderedDict()
        self.vcf = vcf

    def choose_move(self, board, color, deadline):
        if self.vcf:
            now = time.monotonic()
            remaining = deadline - now
            if remaining > 0:
                move = find_vcf(board, color, now + min(0.100, remaining * 0.10))
                if move is not None:
                    return MoveDecision(*move, score=WIN_SCORE, vcf=1)
        return super().choose_move(board, color, deadline)

    def start_game(self, seed):
        self.table.clear()

    def _depths(self):
        return range(1, self.depth + 1)
