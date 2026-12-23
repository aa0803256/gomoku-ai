"""Separate root/selection terminal visits from actual playout invocations."""
from collections import Counter
import json
import time

from mcts_ablation import CONFIGS, fixtures, save
from stage4 import out
from gomoku.board import Board
from gomoku.bots import create_engine
from gomoku.bots.common import SearchExpired
from gomoku.bots.mcts import MCTS


class InstrumentedMCTS(MCTS):
    def _simulate(self, board, node, deadline):
        start_depth = len(board.move_stack)
        if node.winner:
            source = "terminal_win_or_loss"
        elif not board.empty_count and self.correctness:
            source = "terminal_draw"
        else:
            source = "playout"
        try:
            result = super()._simulate(board, node, deadline)
        except SearchExpired:
            self.categories["playout_interrupted" if source == "playout" else "terminal_interrupted"] += 1
            raise
        if source == "playout":
            played = len(board.move_stack) - start_depth
            self.plies[played] += 1
            if result.kind == "proven":
                self.categories["playout_tactical"] += 1
            else:
                self.categories[f"playout_{result.kind}"] += 1
        else:
            self.categories[source] += 1
            self.terminals[id(node)] += 1
        return result


def sample(label, board, group, seed):
    engine = create_engine("mcts", **CONFIGS[group])
    engine.__class__ = InstrumentedMCTS
    engine.trace = True
    engine.categories = Counter()
    engine.terminals = Counter()
    engine.plies = Counter()
    engine.start_game(seed)
    result = engine.choose_move(board, board.color, time.monotonic() + .250)
    return dict(position=label, group=group, completed=result.simulations,
                categories=engine.categories, distinct_terminal_nodes=len(engine.terminals),
                repeated_terminal_visits=sum(engine.terminals.values()) - len(engine.terminals),
                max_node_hits=max(engine.terminals.values(), default=0),
                rollout_plies=engine.plies, committed=result.rollout_stats)


def main():
    result = [sample(f["id"], Board.from_opening(f["opening"]), group, 6653)
              for f in fixtures() for group in ("M4", "M8", "C")]
    folder = out / "verified/final-G/games"
    game = next(g for path in folder.glob("*.json")
                if (g := json.loads(path.read_text("utf8")))["result"]["reason"] == "BOARD_FULL")
    opening = game["initial_moves"] + [{k: m[k] for k in ("x", "y")} for m in game["moves"][:-3]]
    result.append(sample(game["game_id"] + " before-last-3", Board.from_opening(opening), "C", 8271))
    save(out / "rollout-paths.json", result)


if __name__ == "__main__":
    main()
