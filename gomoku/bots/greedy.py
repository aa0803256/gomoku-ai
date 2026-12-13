"""One-ply attack and defense heuristic."""

from .common import MoveDecision, SearchExpired, fallback_move, ranked_moves


class Greedy:
    def __init__(self, *, jump_ordering=False):
        self.jump_ordering = jump_ordering

    def start_game(self, seed):
        pass

    def choose_move(self, board, color, deadline):
        backup = fallback_move(board)
        if backup is None:
            return None
        try:
            moves = ranked_moves(board, color, deadline, limit=1, jump=self.jump_ordering)
        except SearchExpired:
            return MoveDecision(*backup)
        return MoveDecision(*moves[0])
