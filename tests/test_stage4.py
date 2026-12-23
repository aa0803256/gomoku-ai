import math
import unittest
from pathlib import Path
import json
from gomoku.board import Board
from gomoku.bots import create_engine
from gomoku.bots.tactics import immediate_threats
from gomoku.protocol import _valid_guard, encode_frame

ROOT = Path(__file__).resolve().parents[1]
CASES = [
    ("2a501d1732cf4ea886d45b962b845ad4", 15, (9,6), {(10,5),(5,10)}, {(7,4),(7,3)}),
    ("fb15320a83804a49993993cde43f9739", 18, (2,6), {(1,5),(6,10)}, {(7,3),(8,2)}),
]


def positions():
    for game, turn, reply, wins, targets in CASES:
        path = ROOT / "docs/experiments/2026-12-13-mcts-heuristic-gauntlet/games" / (game+".json")
        data = json.loads(path.read_text("utf8"))
        yield Board.from_opening(data["initial_moves"] + [dict(x=m["x"],y=m["y"])
              for m in data["moves"] if m["turn"] < turn]), reply, wins, targets


class GuardTests(unittest.TestCase):
    def test_counter(self):
        for board, reply, wins, _ in positions():
            old = create_engine("greedy", profile="tactical").choose_move(board,board.color,math.inf)
            self.assertEqual((old.x,old.y),(8,6))
            board.play(8,6,board.color)
            board.play(*reply,board.color)
            threats = immediate_threats(board,math.inf)
            self.assertFalse(threats[board.color])
            self.assertTrue(wins <= threats[3-board.color])

    def test_defense(self):
        for board, _, _, targets in positions():
            before = board.snapshot()
            for algo in ("greedy","mcts"):
                for guard, vcf in (("dynamic",False),("off",True),("dynamic",True)):
                    engine = create_engine(algo,profile="tactical",guard=guard,opponent_vcf=vcf,
                                           **({"simulations":12} if algo=="mcts" else {}))
                    engine.trace=True
                    result=engine.choose_move(board,board.color,math.inf)
                    self.assertIn((result.x,result.y),targets)
                    self.assertEqual(before,board.cells)
                    self.assertTrue(_valid_guard(result.guard))
                    self.assertLess(len(encode_frame(result.telemetry())),8000)
                    self.assertGreater(result.guard["excluded"],0)

    def test_invalid(self):
        self.assertFalse(_valid_guard({"rows":[]}))
        with self.assertRaises(ValueError):
            create_engine("mcts",guard="dynamic")
