import json
import math
from pathlib import Path
import random
import unittest
from unittest.mock import patch

from gomoku.board import BLACK, DIRECTIONS, SIZE, WHITE, Board
from gomoku.bots import create_engine
from gomoku.bots.candidates import CandidateOptions, PROVEN, RESERVED, build_candidates
from gomoku.bots.common import SearchExpired, ranked_moves
from gomoku.bots.tactics import Shape, classify_move, reply_risk
from gomoku.bots.vcf import find_vcf
from gomoku.protocol import FRAME_LIMIT, encode_frame, validate_client

ROOT = Path(__file__).resolve().parents[1]
CASE23 = ROOT / "docs/experiments/2026-12-12-200645-four-engine-round-robin/games/f1a4620f44b94a8dba58e42302847a6c.json"


def position(black=(), white=()):
    board = Board()
    for color, points in ((BLACK, black), (WHITE, white)):
        for p in points:
            board.play(*p, color)
    return board


def case23(turn):
    record = json.loads(CASE23.read_text(encoding="utf-8"))
    board = Board.from_opening(record["initial_moves"])
    for move in record["moves"]:
        if move["turn"] == turn:
            break
        board.play(move["x"], move["y"], move["color"])
    return board


def oracle_wins(board, color):
    wins = set()
    for y in range(SIZE):
        for x in range(SIZE):
            if board.legal(x, y):
                board.play(x, y, color)
                if board.winning_line(x, y):
                    wins.add((x, y))
                board.undo()
    return wins


def transform(point, turns, mirror):
    x, y = point
    if mirror:
        x = SIZE - 1 - x
    for _ in range(turns):
        x, y = SIZE - 1 - y, x
    return x, y


class TacticalCandidateTests(unittest.TestCase):
    def test_jump_three_has_an_actual_open_four_extension(self):
        board = position(black=[(4, 7), (7, 7)])
        actual = classify_move(board, (5, 7), BLACK, math.inf)
        self.assertEqual(actual.open_extensions, {(6, 7)})
        self.assertFalse(actual.wins)
        self.assertTrue(actual.flags & Shape.JUMP_THREE)
        self.assertTrue(actual.flags & Shape.OPEN_THREE)

    def test_greedy_tactical_profile_keeps_an_explainable_plan(self):
        board = position(black=[(5, 7), (6, 7)], white=[(2, 2), (3, 3)])
        e = create_engine("greedy", profile="tactical")
        e.trace = True
        d = e.choose_move(board, BLACK, math.inf)
        self.assertTrue(board.legal(d.x, d.y))
        self.assertTrue(d.telemetry().get("candidates"))

    def test_shape_axes_edge_and_jump_four(self):
        for dx, dy in DIRECTIONS:
            target = (7, 7)
            line = [(7+t*dx, 7+t*dy) for t in (-2, -1, 1)]
            open_four = classify_move(position(black=line), target, BLACK, math.inf)
            self.assertEqual(open_four.wins, {(7-3*dx, 7-3*dy), (7+2*dx, 7+2*dy)})
            self.assertTrue(open_four.flags & Shape.OPEN_FOUR)
            jump_four = classify_move(position(black=[(7+t*dx, 7+t*dy) for t in (-2,-1,2)]),
                                       target, BLACK, math.inf)
            self.assertEqual(jump_four.wins, {(7+dx, 7+dy)})
            self.assertEqual(jump_four.flags & (Shape.JUMP_FOUR | Shape.RUSH_FOUR),
                             Shape.JUMP_FOUR | Shape.RUSH_FOUR)
        edge = classify_move(position(black=[(0, 0), (1, 0)]), (2, 0), BLACK, math.inf)
        self.assertFalse(edge.open_extensions)
        self.assertTrue(edge.flags & Shape.SLEEP_THREE)
        overline = classify_move(position(black=[(x, 0) for x in (0,1,2,4,5)]),
                                  (3, 0), BLACK, math.inf)
        self.assertEqual(overline.flags, Shape.FIVE)

    def test_compound_shapes_rotation_and_mirror(self):
        center = (7, 7)
        for count, axes, flags in (
            (2, (2, 2), Shape.DOUBLE_THREE | Shape.MULTI),
            (3, (3, 3), Shape.DOUBLE_FOUR | Shape.MULTI),
            (3, (3, 2), Shape.FOUR_THREE | Shape.MULTI),
        ):
            points = [(7-i, 7) for i in range(1, axes[0]+1)] + [(7, 7-i) for i in range(1, axes[1]+1)]
            expected = classify_move(position(black=points), center, BLACK, math.inf)
            self.assertEqual(expected.flags & flags, flags, msg=f"shape {count}/{axes}")
            for turns in range(4):
                for mirror in (False, True):
                    trans = lambda p: transform(p, turns, mirror)
                    actual = classify_move(position(black=map(trans, points)), trans(center), BLACK, math.inf)
                    self.assertEqual(actual.flags, expected.flags)
                    self.assertEqual(actual.wins, set(map(trans, expected.wins)))
                    self.assertEqual(actual.open_extensions, set(map(trans, expected.open_extensions)))

    def test_duplicate_windows_do_not_manufacture_a_double_four(self):
        board = position(black=[(x, 7) for x in (3,4,5,9)], white=[(2, 7)])
        shape = classify_move(board, (6, 7), BLACK, math.inf)
        self.assertEqual(shape.wins, {(7, 7)})
        self.assertFalse(shape.flags & Shape.DOUBLE_FOUR)
        self.assertFalse(shape.forced_win)

    def test_counterwin_refutes_a_local_fork_but_not_a_direct_win(self):
        board = position(black=[(4, 7), (5, 7), (6, 7)],
                         white=[(x, 0) for x in range(4)])
        shape = classify_move(board, (7, 7), BLACK, math.inf)
        self.assertTrue(shape.flags & Shape.OPEN_FOUR)
        self.assertEqual(shape.counterwins, {(4, 0)})
        self.assertFalse(shape.forced_win)
        self.assertEqual(reply_risk(board, (7, 7), BLACK, math.inf), 3)
        board.play(3, 7, BLACK)
        self.assertTrue(classify_move(board, (7, 7), BLACK, math.inf).forced_win)

    def test_oracle_on_sparse_seeded_positions_with_no_preexisting_five_point(self):
        points = [(x, y) for y in range(3, 12) for x in range(3, 12)]
        sample = random.Random(981)
        measured = 0
        for _ in range(100):
            shuffled = sample.sample(points, 19)
            board = position(shuffled[:9], shuffled[9:18])
            if oracle_wins(board, BLACK) or any(board.winning_line(*p) for p in shuffled[:18]):
                continue
            move = shuffled[-1]
            result = classify_move(board, move, BLACK, math.inf)
            board.play(*move, BLACK)
            self.assertEqual(bool(result.flags & Shape.FIVE), bool(board.winning_line(*move)))
            if not result.flags & Shape.FIVE:
                self.assertEqual(result.wins, oracle_wins(board, BLACK))
            for extension in result.open_extensions:
                board.play(*extension, BLACK)
                self.assertGreaterEqual(len(oracle_wins(board, BLACK)), 2)
                board.undo()
            board.undo()
            measured += 1
        self.assertGreaterEqual(measured, 80)

    def test_case23_independent_jump_and_retention(self):
        for turn, expected in ((28,(47,9)), (36,(52,12))):
            board = case23(turn)
            target = find_vcf(board, board.color, math.inf)
            self.assertEqual(target, (4,6))
            self.assertEqual(tuple(ranked_moves(board, board.color, math.inf, 225, jump=j).index(target)+1
                                   for j in (False,True)), expected)
            plan = build_candidates(board, board.color, math.inf, CandidateOptions(protected=True))
            self.assertIn(target, plan.physical)
            self.assertNotIn(target, [row.move for row in plan.ranked[:12]])
            candidate = next(c for c in plan.selected if c.move == target)
            self.assertTrue(candidate.reason & RESERVED)
            self.assertTrue(candidate.own.flags & Shape.JUMP_FOUR)
            self.assertNotEqual(candidate.reason, PROVEN)

    def test_caps_do_not_truncate_rule_or_proven_moves(self):
        board = position(black=[(4,7),(5,7),(6,7)])
        plan = build_candidates(board, BLACK, math.inf, CandidateOptions(limit=1, protected=True))
        self.assertEqual(set(plan.moves), {(3,7),(7,7)})
        self.assertTrue(all(c.reason == PROVEN for c in plan.selected))
        board.play(3, 7, BLACK)
        plan = build_candidates(board, BLACK, math.inf, CandidateOptions(limit=1))
        self.assertEqual(set(plan.moves), {(2,7),(7,7)})
        board = case23(28)
        plan = build_candidates(board, board.color, math.inf, CandidateOptions(limit=3, reserve=1, protected=True))
        self.assertEqual(len(set(plan.moves)), 3)
        self.assertEqual(sum(bool(c.reason & RESERVED) for c in plan.selected), 1)
        self.assertTrue(all(board.legal(*p) for p in plan.moves))

    def test_headroom_fallback_keeps_a_completed_cheap_ranking(self):
        board = case23(28)
        snap = board.snapshot(), board.move_stack.copy()
        best = ranked_moves(board, board.color, math.inf)[0]
        engine = create_engine("greedy", profile="correctness", candidate_policy="protected")
        engine.trace = True
        with patch("gomoku.bots.candidates.classify_move", side_effect=SearchExpired):
            result = engine.choose_move(board, board.color, math.inf)
        self.assertEqual((result.x, result.y), best)
        self.assertEqual(result.reason, "legal_fallback")
        self.assertFalse(result.candidates["complete"])
        self.assertEqual((board.snapshot(), board.move_stack), snap)

    def test_response_check_only_overrides_a_known_forcing_reply(self):
        board = position(black=[(4, 6), (5, 6)],
                         white=[(5, 7), (6, 7), (7, 7)])
        self.assertEqual(reply_risk(board, (8, 6), BLACK, math.inf), 2)
        self.assertLess(reply_risk(board, (4, 7), BLACK, math.inf), 2)

    def test_greedy_reply_guard_changes_a_real_unsafe_move(self):
        path = (ROOT / "docs/experiments/2026-12-13-mcts-heuristic-gauntlet/games"
                / "28397413a32f47299a83012d68eb6be6.json")
        record = json.loads(path.read_text(encoding="utf-8"))
        board = Board.from_opening(record["initial_moves"])
        for move in record["moves"]:
            if move["turn"] == 32:
                break
            board.play(move["x"], move["y"], move["color"])
        before = create_engine("greedy", profile="correctness").choose_move(board, WHITE, math.inf)
        guarded = create_engine("greedy", profile="correctness", reply_check=True)
        guarded.trace = True
        after = guarded.choose_move(board, WHITE, math.inf)
        self.assertEqual((before.x, before.y), (11, 6))
        self.assertEqual((after.x, after.y, after.reason), (7, 10, "reply_guard"))
        self.assertEqual([row[9] for row in after.candidates["rows"][:2]], [2, 1])

    def test_mcts_and_alpha_beta_use_the_same_root_set(self):
        board = case23(28)
        for algo, kwargs in (("mcts", {"simulations": 2}), ("alphabeta", {"depth":2}),
                             ("enhanced", {"depth":2})):
            with self.subTest(algo=algo):
                engine = create_engine(algo, profile="correctness", candidate_policy="protected", **kwargs)
                engine.trace = True
                result = engine.choose_move(board, board.color, math.inf)
                self.assertTrue(board.legal(result.x, result.y))
                wire = dict(type="MOVE", game_id="a"*32, turn=28, x=result.x, y=result.y,
                            telemetry=result.telemetry())
                self.assertLess(len(encode_frame(wire)), FRAME_LIMIT)
                saved = validate_client(wire)
                self.assertEqual(saved, wire)
                self.assertEqual(result.candidates["entered"], 12)
                self.assertTrue(any(row[:2] == [4,6] and row[7] & RESERVED
                                    for row in result.candidates["rows"]))
                wire["telemetry"] = {**wire["telemetry"], "candidates": {"rows": [[4,6]]}}
                cleaned = validate_client(wire)["telemetry"]
                self.assertNotIn("candidates", cleaned)
                self.assertEqual(cleaned["analysis"], saved["telemetry"]["analysis"])

