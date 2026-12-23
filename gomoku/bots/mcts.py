"""Seeded Monte Carlo tree search with tactical, bounded playouts."""

from collections import Counter
import math
import random
import time
from dataclasses import dataclass, field, replace

from ..board import Board
from .candidates import BLOCK, IMMEDIATE, PROVEN, RESERVED, CandidateOptions, build_candidates
from .common import (LINES, LINES_AT, NEIGHBORS, POINTS, WIN_SCORE, MoveDecision,
                     SearchExpired, check_deadline, evaluate, fallback_move,
                     move_order, nearby_moves, patterns_at, ranked_moves)
from .tactics import (WIN_LINE_INDICES, _line_threats, immediate_threats,
                      proven_winner, root_tactics)
from .vcf import find_vcf


ORDER = {p:i for i,p in enumerate(sorted(POINTS,key=move_order))}
PLAYOUT_LIMIT = 24
HEURISTIC_PLAYOUT_LIMIT = 12
HEURISTIC_SAMPLE_SIZE = 6
EXPANSION_POLICIES = ("random", "ranked", "tactical", "tactical-mixed")
EXPANSION_EXPLORATION = 0.25
ROOT_TRACE_LIMIT = 32
WIN_LINES_AT = {
    point: tuple(index for index in LINES_AT[point] if len(LINES[index]) >= 5)
    for point in POINTS
}
ROLLOUT_COUNTS = ("terminal_win", "terminal_loss", "proven_win", "proven_loss",
                  "draw", "estimated", "unresolved", "timeout")


@dataclass(frozen=True, slots=True)
class MCTSOptions:
    candidate_scope: str = "tree"
    expansion: str = "random"
    rollout_plies: int | None = None
    rollout_sample: int = HEURISTIC_SAMPLE_SIZE
    rollout_cutoff: str = "auto"
    vcf: bool = False
    vcf_attacks: int = 5
    vcf_ms: int = 100
    root_proof: bool = False


@dataclass(frozen=True, slots=True)
class RolloutResult:
    kind: str
    black_value: float = 0.0

    @classmethod
    def for_winner(cls, kind, winner):
        return cls(kind, 1.0 if winner == 1 else -1.0)

    def count_key(self, root_color):
        if self.kind in ("terminal", "proven"):
            won = self.black_value == (1.0 if root_color == 1 else -1.0)
            return self.kind + ("_win" if won else "_loss")
        return self.kind


@dataclass(slots=True)
class Node:
    move: tuple[int, int] | None
    color: int
    visits: int = 0
    reward: float = 0.0
    winner: int | None = None
    options: list[tuple[int, int]] | None = None
    children: list['Node'] = field(default_factory=list)
    expanded_at: int = 0
    first_positive: int = 0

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
    def __init__(self, simulations=None, *, jump_ordering=False, rollout='random', correctness=False,
                 candidate_options=None, search_options=None, guard="off", opponent_vcf=False,
                 fast_order=False, adaptive=False):
        self.guard, self.opponent_vcf = guard, opponent_vcf
        self.fast_order, self.adaptive = fast_order, adaptive
        if rollout not in ('random', 'heuristic'):
            raise ValueError(f"未知模拟策略：{rollout}")
        self.simulations = simulations
        self.jump_ordering = jump_ordering
        self.rollout = rollout
        self.correctness = correctness
        self.candidate_options = candidate_options
        self.search_options = search_options or MCTSOptions()
        self.vcf = self.search_options.vcf
        self.random = random.Random(0)

    def start_game(self, seed):
        self.random.seed(seed)

    def _expansion_moves(self, plan):
        if self.search_options.expansion in ("tactical", "tactical-mixed"):
            ordered = sorted(plan.selected, key=lambda row: (
                0 if row.reason & (IMMEDIATE | BLOCK | PROVEN) else
                1 if row.reason & RESERVED else 2,
                row.rank,
            ))
            return [row.move for row in ordered]
        return plan.moves

    def _expand(self, options):
        policy = self.search_options.expansion
        if policy == "random" or policy == "tactical-mixed" and self.random.random() < EXPANSION_EXPLORATION:
            return options.pop(self.random.randrange(len(options)))
        return options.pop(0)

    def _descend(self, board, root, deadline):
        node = root
        path = [node]
        while node.winner is None and board.empty_count:
            check_deadline(deadline)
            color = 3 - node.color
            if node.options is None:
                if self.search_options.candidate_scope == "root":
                    node.options = ranked_moves(board, color, deadline)
                elif self.candidate_options is None:
                    node.options = ranked_moves(board, color, deadline, jump=self.jump_ordering)
                else:
                    plan = build_candidates(board, color, deadline, self.candidate_options,
                                            jump=self.jump_ordering)
                    node.options = self._expansion_moves(plan)
            if node.options:
                move = self._expand(node.options)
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
        for _ in range(self.search_options.rollout_plies or PLAYOUT_LIMIT):
            check_deadline(deadline)
            if not board.empty_count:
                return RolloutResult("draw") if self.correctness else None
            threats = immediate_threats(board, deadline)
            if self.correctness:
                winner = proven_winner(threats, color)
                if winner is not None:
                    return RolloutResult.for_winner("proven", winner)
            elif threats[color]:
                return color
            moves = threats[3 - color] or nearby_moves(board, deadline)
            move = self.random.choice(sorted(moves, key=move_order))
            board.play(*move, color)
            color = 3 - color
        return self._rollout_cutoff(board, color, deadline) if self.correctness else None

    def _rollout_heuristic(self, board, color, deadline):
        """Play up to HEURISTIC_PLAYOUT_LIMIT plies using the incremental threat tracker."""
        frontier = nearby_moves(board, deadline)
        tracker = _ThreatTracker(board, deadline)
        cells = board.cells
        sample_size = self.search_options.rollout_sample
        for _ in range(self.search_options.rollout_plies or HEURISTIC_PLAYOUT_LIMIT):
            check_deadline(deadline)
            if not board.empty_count:
                return RolloutResult("draw") if self.correctness else 0.0
            if not frontier:
                return RolloutResult("unresolved") if self.correctness else 0.0
            if self.correctness:
                winner = proven_winner(tracker.counts, color)
                if winner is not None:
                    return RolloutResult.for_winner("proven", winner)
            elif tracker.counts[color]:
                return 1.0 if color == 1 else -1.0
            opp_threats = tracker.counts[3 - color]
            if opp_threats:
                move = self.random.choice(sorted(opp_threats, key=move_order))
            else:
                ordered = sorted(frontier, key=ORDER.__getitem__ if self.fast_order else move_order)
                if len(ordered) > sample_size:
                    sample = self.random.sample(ordered, sample_size)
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
        if self.correctness:
            return self._rollout_cutoff(board, color, deadline, tracker)
        return math.tanh(evaluate(board, 1) / 4000.0)

    def _rollout_cutoff(self, board, color, deadline, tracker=None):
        check_deadline(deadline)
        if not board.empty_count:
            return RolloutResult("draw")
        threats = tracker.counts if tracker is not None else immediate_threats(board, deadline)
        winner = proven_winner(threats, color)
        if winner is not None:
            return RolloutResult.for_winner("proven", winner)
        cutoff = self.search_options.rollout_cutoff
        if cutoff == "neutral" or cutoff == "auto" and tracker is None:
            return RolloutResult("unresolved")
        return RolloutResult("estimated", math.tanh(evaluate(board, 1) / 4000.0))

    def _simulate(self, board, node, deadline):
        if node.winner is not None:
            return RolloutResult.for_winner("terminal", node.winner)
        if self.correctness and not board.empty_count:
            return RolloutResult("draw")
        if self.rollout == "heuristic":
            result = self._rollout_heuristic(board, 3 - node.color, deadline)
            return result if self.correctness else RolloutResult("estimated", result)
        result = self._rollout(board, 3 - node.color, deadline)
        if self.correctness:
            return result
        return RolloutResult.for_winner("proven", result) if result else RolloutResult("unresolved")

    def _probe_vcf(self, board, color, deadline):
        measurement = time.perf_counter_ns()
        started = time.monotonic()
        # Keep the remaining time for MCTS and its final reply. Infinite offline
        # deadlines still use the configured millisecond ceiling.
        budget = min(self.search_options.vcf_ms / 1000, max(0, deadline - started) * 0.10)
        details = {"status": "skipped"}
        path = []
        move = None
        if budget > 0:
            move = find_vcf(board, color, min(deadline, started + budget),
                            max_attacks=self.search_options.vcf_attacks, path=path, status=details)
        details["elapsed_us"] = (time.perf_counter_ns() - measurement) // 1000
        return move, path, details

    def choose_move(self, board, color, deadline):
        backup = fallback_move(board)
        if backup is None:
            return None
        stats = dict.fromkeys(ROLLOUT_COUNTS, 0) if self.correctness else None
        tactic = "clear" if self.correctness else None
        fallback_reason = "legal_fallback" if self.correctness else None
        search_reason = "search" if self.correctness else None
        if self.correctness:
            tactical = root_tactics(board, color, deadline, backup)
            if tactical is not None:
                return replace(tactical, simulations=0, rollout_stats=stats)
        plan = None
        traced = getattr(self, "trace", False)
        self.diagnostic_rollouts = dict.fromkeys(ROLLOUT_COUNTS, 0) if traced and stats is None else None
        counters = stats if stats is not None else self.diagnostic_rollouts
        probe = None
        if self.vcf:
            proven, line, probe = self._probe_vcf(board, color, deadline)
            if proven is not None:
                return MoveDecision(*proven, simulations=0, vcf=1, tactic=tactic, reason="vcf",
                                    rollout_stats=stats, vcf_probe=probe,
                                    analysis={"vcf_path": line})
        try:
            if self.candidate_options is None and not traced:
                moves = ranked_moves(board, color, deadline, jump=self.jump_ordering)
            else:
                plan = build_candidates(board, color, deadline, self.candidate_options or CandidateOptions(),
                                        jump=self.jump_ordering)
                moves = self._expansion_moves(plan)
        except SearchExpired:
            return MoveDecision(*backup, simulations=0, tactic=tactic, reason=fallback_reason,
                                rollout_stats=stats, vcf_probe=probe)
        if self.search_options.root_proof and plan is not None and plan.selected[0].reason & PROVEN:
            move = plan.selected[0].move
            return MoveDecision(*move, simulations=0, tactic=tactic, reason="proof",
                                rollout_stats=stats, vcf_probe=probe,
                                candidates=plan.telemetry(move) if traced else None)
        info = None
        if self.guard != "off" or self.opponent_vcf:
            from .guard import verify
            moves, info = verify(self, board, color, deadline, moves)
        if len(moves) == 1 or patterns_at(board.cells, *moves[0], color, jump=self.jump_ordering) == WIN_SCORE:
            return MoveDecision(*moves[0], guard=info, simulations=0, tactic=tactic,
                                reason=fallback_reason if plan is not None and not plan.complete else search_reason,
                                rollout_stats=stats, vcf_probe=probe,
                                candidates=plan.telemetry(moves[0]) if traced and plan is not None else None)
        backup = moves[0]
        scratch = Board(board.cells)
        root = Node(None, 3 - color, options=moves)
        samples = [] if traced else None
        wins = Counter() if samples is not None and (self.correctness or self.rollout == "random") else None
        completed = 0
        max_depth = 0
        progress = getattr(self, "progress", None)

        def snapshot():
            return {"simulations": completed, "mcts": [
                [*c.move, c.visits, round(c.average * 10000),
                 round((c.average + math.sqrt(2 * math.log(root.visits) / c.visits)) * 10000)]
                for c in sorted(root.children, key=lambda c: (-c.visits, -c.average))[:12] if c.visits
            ]}

        def trace():
            return {"depth": max_depth, "roots": [
                [*child.move, child.expanded_at, child.visits,
                 round(child.average * 10000), child.first_positive]
                for child in root.children[:ROOT_TRACE_LIMIT]
            ]} if traced else None

        cost = .002
        while self.simulations is None or completed < self.simulations:
            try:
                if self.adaptive:
                    started = time.monotonic()
                    if started + cost + .001 >= deadline:
                        break
                path = self._descend(scratch, root, deadline)
                if traced and not path[1].expanded_at:
                    path[1].expanded_at = completed + 1
                outcome = self._simulate(scratch, path[-1], deadline)
                check_deadline(deadline)
            except SearchExpired:
                if counters is not None:
                    counters["timeout"] += 1
                break
            finally:
                while scratch.move_stack:
                    scratch.undo()
            if self.adaptive:
                cost = .75 * cost + .25 * (time.monotonic() - started)
            for node in path:
                node.visits += 1
                if outcome.black_value != 0.0:
                    node.reward += outcome.black_value if node.color == 1 else -outcome.black_value
            key = outcome.count_key(color)
            if counters is not None:
                counters[key] += 1
            if wins is not None and (key == "terminal_win" or not self.correctness and key == "proven_win"):
                wins[path[1].move] += 1
            completed += 1
            if traced:
                max_depth = max(max_depth, len(path) - 1)
                if key in ("terminal_win", "proven_win") and not path[1].first_positive:
                    path[1].first_positive = completed
            if progress:
                progress(snapshot)
            if samples is not None and completed & (completed - 1) == 0:
                leader = max(root.children, key=lambda c: (c.visits, c.average))
                samples.append([completed, *leader.move, leader.visits])
        if not completed:
            return MoveDecision(*backup, simulations=0, tactic=tactic, reason=fallback_reason,
                                rollout_stats=stats, mcts_trace=trace(), guard=info, vcf_probe=probe,
                                candidates=plan.telemetry(backup) if traced and plan is not None else None)
        best = max(root.children, key=lambda child: (child.visits, child.average))
        analysis = None
        if samples is not None:
            rows = snapshot()["mcts"]
            replies = [[*c.move, c.visits] for c in best.children if c.visits][:12]
            analysis = {"mcts": rows, "samples": samples[-12:], "replies": replies}
            if wins is not None:
                analysis["wins"] = [[x, y, wins[x, y]] for x, y, *_ in rows]
        return MoveDecision(*best.move, simulations=completed, analysis=analysis,
                            tactic=tactic, reason=search_reason, rollout_stats=stats,
                            mcts_trace=trace(), guard=info, vcf_probe=probe,
                            candidates=plan.telemetry(best.move) if traced and plan is not None else None)
