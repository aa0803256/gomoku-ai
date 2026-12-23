"""Fixed-depth Negamax and its iterative, transposition-aware variant."""

import random
import time
from collections import OrderedDict
from dataclasses import dataclass, replace

from ..board import Board
from .candidates import CandidateOptions, build_candidates
from .common import (LINES, LINES_AT, POINTS, WIN_SCORE, MoveDecision, SearchExpired,
                     check_deadline, evaluate, fallback_move, line_score, ranked_moves,
                     signed_score)
from .vcf import find_vcf
from .tactics import root_tactics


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
    trace: dict | None = None
    paths: dict | None = None
    progress: object = None
    iteration: int = 0
    candidate_options: CandidateOptions | None = None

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
    if search.paths is not None:
        search.paths[depth] = []
        if search.progress and search.nodes % 64 == 0:
            search.progress(lambda: {"nodes": search.nodes, "depth": search.iteration,
                                     "cutoffs": search.trace["cutoffs"], "roots": search.trace["roots"]})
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
            if search.paths is not None:
                search.paths[depth] = [entry.move]
            return entry.score, entry.move

    if root_moves is not None:
        moves = root_moves
    elif search.candidate_options is None:
        moves = ranked_moves(board, color, search.deadline, jump=jump_ordering)
    else:
        moves = build_candidates(board, color, search.deadline, search.candidate_options,
                                 jump=jump_ordering).moves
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
        if search.trace is not None and root_moves is not None and len(search.trace["roots"]) < 12:
            search.trace["roots"].append([*move, score, alpha, beta])
        if score > best_score:
            if search.paths is not None:
                search.paths[depth] = [move, *search.paths[depth - 1]]
            best_score, best_move = score, move
        alpha = max(alpha, score)
        if alpha >= beta:
            if search.trace is not None:
                search.trace["cutoffs"] += 1
                if len(search.trace["cuts"]) < 8 and last_move:
                    search.trace["cuts"].append([*last_move, *move, alpha, beta, depth])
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

    def __init__(self, depth=3, *, jump_ordering=False, correctness=False, candidate_options=None):
        self.depth = depth
        self.table = None
        self.jump_ordering = jump_ordering
        self.correctness = correctness
        self.candidate_options = candidate_options

    def start_game(self, seed):
        pass

    def _depths(self):
        return (self.depth,)

    def _vcf_move(self, board, color, deadline):
        return None

    def choose_move(self, board, color, deadline):
        backup = fallback_move(board)
        if backup is None:
            return None
        if self.correctness:
            tactical = root_tactics(board, color, deadline, backup)
            if tactical is not None:
                return tactical
            proven = self._vcf_move(board, color, deadline)
            if proven is not None:
                return replace(proven, tactic="clear", reason="search")
        search = Search(deadline, self.table, candidate_options=self.candidate_options)
        analysis = None
        if getattr(self, "trace", False):
            search.trace = {"roots": [], "cuts": [], "cutoffs": 0, "pv": []}
            search.paths = {}
            search.progress = getattr(self, "progress", None)
            analysis = search.trace
        move, score, completed = backup, None, 0
        plan = None
        try:
            if self.candidate_options is None:
                root_moves = ranked_moves(board, color, deadline, jump=self.jump_ordering)
            else:
                plan = build_candidates(board, color, deadline, self.candidate_options,
                                        jump=self.jump_ordering)
                root_moves = plan.moves
            move = root_moves[0]
            position = self.position_type(Board(board.cells))
            for depth in self._depths():
                if search.trace is not None:
                    search.iteration = depth
                    search.trace["roots"] = []
                score, move = negamax(position, color, depth, -INFINITY, INFINITY,
                                      search, root_moves=root_moves,
                                      jump_ordering=self.jump_ordering)
                completed = depth
                if search.trace is not None:
                    search.trace["pv"] = [list(m) for m in search.paths[depth][:12]]
                    analysis = {**search.trace, "cuts": search.trace["cuts"].copy()}
                if abs(score) == WIN_SCORE:
                    break
        except SearchExpired:
            pass
        return MoveDecision(*move, nodes=search.nodes, depth=completed, score=score,
                            analysis=analysis, tt_hits=search.hits if self.table is not None else None,
                            tactic="clear" if self.correctness else None,
                            reason=("search" if completed else "legal_fallback") if self.correctness else None,
                            candidates=plan.telemetry(move) if search.trace is not None and plan is not None else None)


class EnhancedAlphaBeta(AlphaBeta):
    position_type = Position

    def __init__(self, depth=8, *, vcf=False, jump_ordering=False, correctness=False,
                 candidate_options=None):
        super().__init__(depth, jump_ordering=jump_ordering, correctness=correctness,
                         candidate_options=candidate_options)
        self.table = OrderedDict()
        self.vcf = vcf

    def _vcf_move(self, board, color, deadline):
        if self.vcf:
            now = time.monotonic()
            remaining = deadline - now
            if remaining > 0:
                options = {"path": []} if getattr(self, "trace", False) else {}
                move = find_vcf(board, color, now + min(0.100, remaining * 0.10), **options)
                if move is not None:
                    return MoveDecision(*move, score=WIN_SCORE, vcf=1,
                                        analysis={"vcf_path": options["path"]} if options else None)
        return None

    def choose_move(self, board, color, deadline):
        if not self.correctness:
            proven = self._vcf_move(board, color, deadline)
            if proven is not None:
                return proven
        return super().choose_move(board, color, deadline)

    def start_game(self, seed):
        self.table.clear()

    def _depths(self):
        return range(1, self.depth + 1)
