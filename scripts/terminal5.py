"""Offline proof experiment for the last four legal cells.

This module has no registration or production CLI. Deterministic game-theoretic
proofs are written separately from MCTS visits and estimated returns.
"""
from dataclasses import dataclass
import math
import time

from stage5 import DATA, dump
from mcts_ablation import fixtures, CONFIGS as MCTS_CONFIGS
from gomoku.board import Board, SIZE
from gomoku.bots import create_engine
from gomoku.bots.common import SearchExpired, move_order
from rollout4 import InstrumentedMCTS


@dataclass(frozen=True)
class Proof:
    move: tuple
    outcome: int
    legal_results: tuple
    unique_states: int


def prove_last_cells(board, color, deadline):
    if not 1 <= board.empty_count <= 4:
        return None
    stop_ns = time.perf_counter_ns() + int(min(.012, max(0, deadline-time.monotonic()))*1e9)
    cells = [(x, y) for y in range(SIZE) for x in range(SIZE) if board.legal(x, y)]
    memo = {}

    def after(move, remaining, player):
        if time.perf_counter_ns() >= stop_ns:
            raise SearchExpired()
        board.play(*move, player)
        try:
            if board.winning_line(*move):
                return 1
            if not remaining:
                return 0
            return -value(remaining, 3-player)
        finally:
            board.undo()

    def value(remaining, player):
        key = bytes(board.cells[y][x] for x,y in cells), player
        if key not in memo:
            best = -1
            for move in remaining:
                outcome = after(move, tuple(p for p in remaining if p != move), player)
                best = max(best,outcome)
                if best == 1:
                    break
            memo[key] = best
        return memo[key]

    try:
        results = tuple((move, after(move, tuple(p for p in cells if p!=move), color))
                        for move in sorted(cells, key=move_order))
        if time.perf_counter_ns() >= stop_ns:
            return None
    except SearchExpired:
        return None
    best = max(results, key=lambda item: item[1])
    return Proof(*best, results, len(memo))


class MeasuredMCTS(InstrumentedMCTS):
    def _descend(self, board, root, deadline):
        self.expanded_roots.add(id(root))
        path = super()._descend(board, root, deadline)
        self.visits += len(path)
        self.nodes.update(map(id,path[1:]))
        return path


def compare(board, label, cap, budget, experimental, group="M8"):
    from collections import Counter
    engine = create_engine("mcts", simulations=cap, **MCTS_CONFIGS[group])
    engine.__class__ = MeasuredMCTS
    engine.categories, engine.terminals, engine.plies = Counter(), Counter(), Counter()
    engine.nodes, engine.expanded_roots, engine.visits = set(), set(), 0
    engine.start_game(85101)
    engine.trace=True
    before = board.snapshot(), board.move_stack.copy(), board.empty_count
    start = time.perf_counter_ns()
    deadline = time.monotonic()+budget/1000
    proof = prove_last_cells(board, board.color, deadline) if experimental else None
    result = engine.choose_move(board, board.color, deadline) if proof is None else None
    elapsed = (time.perf_counter_ns()-start)/1e6
    assert before == (board.cells, board.move_stack, board.empty_count)
    return {
        "case":label, "group":group, "cap":cap, "budget_ms":budget, "experimental":experimental,
        "ms":elapsed, "proof":vars(proof) if proof else None,
        "move":proof.move if proof else (result.x,result.y), "completed":result.simulations if result else 0,
        "tree_nodes_in_returned_paths":engine.visits, "distinct_expanded_nodes":len(engine.nodes),
        "distinct_terminal_nodes":len(engine.terminals),
        "repeated_terminal_visits":sum(engine.terminals.values())-len(engine.terminals),
        "rollout_calls":sum(v for key,v in engine.categories.items() if key.startswith("playout_")),
        "finished_rollout_plies":sum(key*v for key,v in engine.plies.items()),
        "outcomes":engine.categories, "committed":result.rollout_stats if result else None,
    }


def main():
    import json
    folder=DATA.parent/"stage4/verified/final-G/games"
    game=next(g for f in folder.glob("*.json")
              if (g:=json.loads(f.read_text("utf8")))["result"]["reason"]=="BOARD_FULL")
    cases = [(f["id"], f["opening"]) for f in fixtures() if f["kind"]=="fork"]
    cases.extend((f"late-{remaining}", game["initial_moves"]+[
        dict(x=m["x"],y=m["y"]) for m in game["moves"][:-remaining]]) for remaining in (5,4,3,2))
    rows=[compare(Board.from_opening(opening), label, cap, budget, flag)
          for label,opening in cases for cap,budget in ((96,1500),(None,250))
          for flag in (False,True)]
    dump(DATA/"terminal-probe.json",{"source_game":game["game_id"],"cases":cases,"rows":rows})


if __name__=="__main__":
    import sys
    if "--stress" in sys.argv:
        selected = [f for f in fixtures() if f["id"].startswith(("archive-e9c7e53d","archive-a86074f5"))]
        dump(DATA/"terminal-stress.json", [compare(Board.from_opening(f["opening"]), f["id"],
                 None, 250, flag, group="M4") for f in selected for flag in (False, True)])
    else:
        main()
