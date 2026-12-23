"""One-ply attack and defense heuristic."""

from .candidates import build_candidates, greedy_choice
from .common import MoveDecision, SearchExpired, fallback_move, ranked_moves
from .tactics import root_tactics


class Greedy:
    def __init__(self, *, jump_ordering=False, correctness=False, candidate_options=None,
                 guard="off", opponent_vcf=False):
        self.guard = guard
        self.opponent_vcf = opponent_vcf
        self.jump_ordering = jump_ordering
        self.correctness = correctness
        self.candidate_options = candidate_options

    def start_game(self, seed):
        pass

    def choose_move(self, board, color, deadline):
        backup = fallback_move(board)
        if backup is None:
            return None
        tactic = "clear" if self.correctness else None
        if self.correctness:
            tactical = root_tactics(board, color, deadline, backup)
            if tactical is not None:
                return tactical
        scores = {} if getattr(self, "trace", False) else None
        try:
            if self.guard != "off" or self.opponent_vcf:
                from .guard import verify
                from .candidates import CandidateOptions
                plan = build_candidates(board, color, deadline, self.candidate_options or CandidateOptions(),
                                        jump=self.jump_ordering)
                moves, info = verify(self, board, color, deadline, plan.moves)
                return MoveDecision(*moves[0], tactic=tactic, guard=info,
                                    reason="reply_guard" if info["excluded"] else "search",
                                    candidates=plan.telemetry(moves[0]) if scores is not None else None)
            if self.candidate_options is not None:
                plan = build_candidates(board, color, deadline, self.candidate_options,
                                        jump=self.jump_ordering)
                selected, reason = greedy_choice(board, color, deadline, plan, self.candidate_options)
                return MoveDecision(*selected.move, tactic=tactic, reason=reason,
                                    candidates=plan.telemetry(selected.move) if scores is not None else None)
            moves = ranked_moves(board, color, deadline, limit=12 if scores is not None else 1,
                                 jump=self.jump_ordering, scores=scores)
        except SearchExpired:
            return MoveDecision(*backup, tactic=tactic,
                                reason="legal_fallback" if self.correctness else None)
        analysis = None
        if scores is not None:
            analysis = {"greedy": [[*m, *scores[m]] for m in moves[:12]], "evaluated": len(scores)}
        return MoveDecision(*moves[0], analysis=analysis, tactic=tactic,
                            reason="search" if self.correctness else None)
