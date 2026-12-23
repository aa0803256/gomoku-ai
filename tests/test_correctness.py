import math
from pathlib import Path
import random
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from gomoku.board import BLACK, SIZE, WHITE, Board
from gomoku.bots import create_engine
from gomoku.bots.common import SearchExpired
from gomoku.bots.mcts import Node, RolloutResult
from gomoku.bots.tactics import WIN_LINE_INDICES, immediate_threats
from gomoku.protocol import validate_client
from scripts.match_runner import parse_bot_spec


EDGE = [(0, 0), (14, 14), (1, 0), (14, 12), (2, 0), (12, 14), (3, 0)]
HORIZON = [(7, 8), (9, 5), (6, 3), (4, 5), (2, 4), (10, 5), (6, 9), (3, 8), (7, 4), (8, 8)]
EMPTY_COUNTS = dict(terminal_win=0, terminal_loss=0, proven_win=0, proven_loss=0,
                    draw=0, estimated=0, unresolved=0, timeout=0)
RANDOM_HORIZON = [(5, 13), (11, 10), (3, 9), (7, 10), (8, 2), (12, 5), (9, 10), (4, 10)]


def position(points):
    return Board.from_opening([dict(x=x, y=y) for x, y in points])


def oracle(board):
    wins = (set(), set(), set())
    for y in range(SIZE):
        for x in range(SIZE):
            if board.legal(x, y):
                for color in (BLACK, WHITE):
                    board.play(x, y, color)
                    if board.winning_line(x, y):
                        wins[color].add((x, y))
                    board.undo()
    return wins


class CorrectnessTests(unittest.TestCase):
    def test_unique_defense_survives_candidate_timeout(self):
        board = position(EDGE)
        for algo in ("greedy", "mcts", "alphabeta", "enhanced"):
            engine = create_engine(algo, profile="correctness")
            with (self.subTest(algo=algo),
                  patch(f"gomoku.bots.{type(engine).__module__.split('.')[-1]}.ranked_moves",
                        side_effect=SearchExpired)):
                decision = engine.choose_move(board, board.color, math.inf)
                self.assertEqual((decision.x, decision.y), (4, 0))
                self.assertEqual(decision.telemetry().get("tactical"),
                                 {"state": "block", "reason": "block"})
        self.assertEqual(board.snapshot(), position(EDGE).snapshot())

    def test_heuristic_horizon_is_proven_black_win(self):
        old = create_engine("mcts", rollout="heuristic")
        old.start_game(49)
        old_board = position(HORIZON)
        self.assertAlmostEqual(old._rollout_heuristic(old_board, BLACK, math.inf), 0.976912495)
        self.assertEqual(old_board.turn, 23)
        self.assertEqual(oracle(old_board)[BLACK], {(8, 11)})

        board = position(HORIZON)
        engine = create_engine("mcts", rollout="heuristic", profile="correctness")
        engine.start_game(49)
        result = engine._rollout_heuristic(board, board.color, math.inf)
        self.assertEqual(result, RolloutResult("proven", 1.0))
        self.assertEqual(board.color, WHITE)
        self.assertEqual(board.turn, 22)
        self.assertEqual(oracle(board)[BLACK], {(3, 6), (8, 11)})
        self.assertFalse(oracle(board)[WHITE])

    def test_actual_24_and_12_ply_boundaries_recognize_proofs(self):
        for policy, points, seed, length, winning_points in (
            ("random", RANDOM_HORIZON, 637, 24, {(3, 10), (8, 10)}),
            ("heuristic", HORIZON, 26, 12, {(1, 10), (6, 5)}),
        ):
            with self.subTest(policy=policy):
                board = position(points)
                engine = create_engine("mcts", rollout=policy, profile="correctness")
                engine.start_game(seed)
                rollout = engine._rollout if policy == "random" else engine._rollout_heuristic
                self.assertEqual(rollout(board, board.color, math.inf), RolloutResult("proven", -1.0))
                self.assertEqual(board.turn, 1 + len(points) + length)
                wins = oracle(board)
                self.assertEqual(wins[WHITE], winning_points)
                self.assertFalse(wins[BLACK])

    def test_end_states_draw_estimate_unresolved_and_unique_defense(self):
        for policy, expected in (("random", "unresolved"), ("heuristic", "estimated")):
            engine = create_engine("mcts", rollout=policy, profile="correctness")
            with self.subTest(policy=policy):
                rollout = engine._rollout if policy == "random" else engine._rollout_heuristic
                board = position(HORIZON)
                engine.start_game(1)
                self.assertEqual(rollout(board, board.color, math.inf).kind, expected)

                board = Board([[1 + (x + 2*y) % 4 // 2 for x in range(SIZE)] for y in range(SIZE)])
                self.assertFalse(any(board.winning_line(x, y) for x in range(SIZE) for y in range(SIZE)))
                self.assertEqual(rollout(board, WHITE, math.inf), RolloutResult("draw"))

                board = position(EDGE)
                rollout(board, WHITE, math.inf)
                self.assertEqual((board.move_stack[7]["x"], board.move_stack[7]["y"]), (4, 0))

    def test_four_directions_edges_overline_and_cross_deduplication(self):
        for dx, dy in ((1, 0), (0, 1), (1, 1), (1, -1)):
            ox, oy = (0, 5) if dy < 0 else (0, 0)
            board = Board()
            for offset in (0, 1, 2, 4, 5):
                board.play(ox+dx*offset, oy+dy*offset, BLACK)
            target = ox+3*dx, oy+3*dy
            self.assertEqual(immediate_threats(board, math.inf)[BLACK], {target})
            board.play(*target, BLACK)
            self.assertEqual(len(board.winning_line(*target)), 6)

        board = Board()
        for x, y in ((1, 3), (2, 3), (4, 3), (5, 3), (3, 1), (3, 2), (3, 4), (3, 5)):
            board.play(x, y, BLACK)
        actual = immediate_threats(board, math.inf)
        self.assertEqual(actual[BLACK], {(3, 3)})
        self.assertEqual(actual, oracle(board))

    def test_window_scan_agrees_with_oracle_on_1000_seeded_legal_positions(self):
        points = [(x, y) for y in range(SIZE) for x in range(SIZE)]
        for seed in range(1000):
            rng = random.Random(seed)
            board = Board()
            # Sometimes concentrate play around the middle to generate more threats.
            pool = points if seed % 2 else [(x, y) for x, y in points if 3 <= x <= 11 and 3 <= y <= 11]
            for move in rng.sample(pool, min(len(pool), seed % 97)):
                board.play(*move, board.color)
                if board.winning_line(*move):
                    board.undo()
            state = board.snapshot(), board.move_stack.copy(), board.empty_count
            self.assertEqual(immediate_threats(board, math.inf), oracle(board), msg=f"seed={seed}")
            self.assertEqual((board.snapshot(), board.move_stack, board.empty_count), state)

    def test_tactical_priority_double_threat_and_deadline_status(self):
        engine = create_engine("mcts", profile="correctness", simulations=1)
        competing = position([(3, 4), (3, 9), (4, 4), (4, 9),
                              (5, 4), (5, 9), (6, 4), (6, 9)])
        decision = engine.choose_move(competing, BLACK, math.inf)
        self.assertIn((decision.x, decision.y), {(2, 4), (7, 4)})
        self.assertEqual((decision.tactic, decision.reason, decision.simulations), ("win", "win", 0))
        self.assertIsNone(decision.analysis)

        double = position([(3, 0), (14, 14), (4, 0), (14, 12), (5, 0), (12, 14), (6, 0)])
        decision = engine.choose_move(double, WHITE, math.inf)
        self.assertIn((decision.x, decision.y), {(2, 0), (7, 0)})
        self.assertEqual((decision.tactic, decision.reason, decision.simulations),
                         ("lost", "unavoidable_loss", 0))
        self.assertEqual(decision.rollout_stats, EMPTY_COUNTS)

        edge = position(EDGE)
        for checks in (0, 5):
            with patch("gomoku.bots.tactics.check_deadline", side_effect=[None]*checks + [SearchExpired]):
                decision = engine.choose_move(edge, WHITE, math.inf)
            self.assertTrue(edge.legal(decision.x, decision.y))
            self.assertEqual((decision.tactic, decision.reason), ("unknown", "legal_fallback"))

        checks = [None]*len(WIN_LINE_INDICES) + [SearchExpired]
        with patch("gomoku.bots.tactics.check_deadline", side_effect=checks):
            decision = engine.choose_move(edge, WHITE, math.inf)
        self.assertEqual((decision.x, decision.y), (4, 0))
        self.assertEqual((decision.tactic, decision.reason), ("block", "tactical_fallback"))

    def test_enhanced_vcf_keeps_baseline_flag_and_uses_root_precedence(self):
        from test_vcf import FORK, position as vcf_position

        engine = create_engine("enhanced", profile="correctness", vcf=True)
        decision = engine.choose_move(vcf_position(white=FORK), WHITE, math.inf)
        self.assertEqual((decision.x, decision.y, decision.vcf), (7, 7, 1))
        self.assertEqual((decision.tactic, decision.reason), ("clear", "search"))
        with self.assertRaises(ValueError):
            create_engine("cpp_enhanced", profile="correctness")
        self.assertIn("--profile", parse_bot_spec("e:mcts:profile=correctness")["cli_args"])

    def test_multilevel_real_tree_propagates_every_completed_outcome(self):
        board = position(HORIZON)
        engine = create_engine("mcts", profile="correctness", simulations=192)
        engine.start_game(51)
        engine.trace = True
        paths, results = [], []
        descend, simulate = engine._descend, engine._simulate

        def descend_and_capture(*args):
            path = descend(*args)
            paths.append(path)
            return path

        def simulate_and_capture(*args):
            result = simulate(*args)
            results.append(result)
            return result

        with (patch.object(engine, "_descend", side_effect=descend_and_capture),
              patch.object(engine, "_simulate", side_effect=simulate_and_capture)):
            decision = engine.choose_move(board, BLACK, math.inf)
        self.assertEqual(decision.simulations, 192)
        self.assertTrue(any(len(path) >= 4 for path in paths))
        self.assertIn(1, {r.black_value for r in results})
        self.assertIn(-1, {r.black_value for r in results})
        nodes = {id(node): node for path in paths for node in path}
        for node in nodes.values():
            outcomes = [r for p, r in zip(paths, results, strict=True) if any(n is node for n in p)]
            black_reward = sum(r.black_value for r in outcomes)
            self.assertEqual(node.visits, len(outcomes))
            self.assertAlmostEqual(node.reward, black_reward if node.color == BLACK else -black_reward)
            self.assertAlmostEqual(node.average, node.reward / node.visits)
        self.assertEqual(sum(decision.rollout_stats.values()), 192)
        self.assertEqual(board.snapshot(), position(HORIZON).snapshot())

    def test_played_tree_win_is_a_terminal_result(self):
        board = position(EDGE)
        engine = create_engine("mcts", profile="correctness")
        root = Node(None, WHITE, options=[(4, 0)])
        path = engine._descend(board, root, math.inf)
        self.assertTrue(board.winning_line(4, 0))
        self.assertEqual(engine._simulate(board, path[-1], math.inf), RolloutResult("terminal", 1.0))

    def test_timeout_and_unexpected_interruption_restore_scratch(self):
        board = position(HORIZON)
        for error in (SearchExpired, RuntimeError):
            engine = create_engine("mcts", profile="correctness", simulations=3)
            scratch_boards = []
            simulate = engine._simulate

            def run_or_interrupt(scratch, node, deadline):
                scratch_boards.append(scratch)
                if len(scratch_boards) == 2:
                    raise error
                return simulate(scratch, node, deadline)

            with self.subTest(error=error), patch.object(engine, "_simulate", side_effect=run_or_interrupt):
                if error is SearchExpired:
                    decision = engine.choose_move(board, BLACK, math.inf)
                    self.assertEqual(decision.simulations, 1)
                    self.assertEqual(decision.rollout_stats["timeout"], 1)
                    self.assertEqual(sum(decision.rollout_stats.values()), 2)
                else:
                    with self.assertRaises(RuntimeError):
                        engine.choose_move(board, BLACK, math.inf)
            self.assertEqual(len(scratch_boards), 2)
            self.assertEqual(scratch_boards[0].snapshot(), board.snapshot())
            self.assertEqual(scratch_boards[0].move_stack, [])
            self.assertEqual(scratch_boards[0].empty_count, board.empty_count)

    def test_optional_wire_metadata_does_not_disturb_legacy_analysis(self):
        telemetry = dict(simulations=0, analysis={"mcts": []},
                         tactical={"state": "block", "reason": "block"},
                         rollout_stats=EMPTY_COUNTS)
        packet = dict(type="MOVE", game_id="a" * 32, turn=1, x=4, y=0, telemetry=telemetry)
        self.assertEqual(validate_client(packet), packet)
        archive = Path(__file__).resolve().parents[1] / "docs/baselines/pre-correctness/worktree.zip"
        with ZipFile(archive) as snapshot:
            legacy_protocol = {}
            exec(compile(snapshot.read("worktree/gomoku/protocol.py"), "legacy protocol", "exec"),
                 legacy_protocol)
        self.assertEqual(legacy_protocol["validate_client"](packet)["telemetry"],
                         {"simulations": 0, "analysis": {"mcts": []}})
        legacy = {**packet, "telemetry": {"simulations": 0, "analysis": {"mcts": []}}}
        self.assertEqual(validate_client(legacy), legacy)
        packet["telemetry"] = {**telemetry, "rollout_stats": {**EMPTY_COUNTS, "proven_win": 1}}
        clean = validate_client(packet)["telemetry"]
        self.assertEqual(clean["analysis"], {"mcts": []})
        self.assertNotIn("rollout_stats", clean)

