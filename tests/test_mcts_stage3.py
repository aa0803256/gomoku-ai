import math
import unittest
from unittest.mock import patch

from gomoku.bots import create_engine, engine_config
from gomoku.bots.candidates import CandidateOptions, build_candidates
from gomoku.bots.common import SearchExpired
from gomoku.bots.mcts import MCTS, MCTSOptions
from gomoku.bots.vcf import find_vcf
from gomoku.protocol import encode_frame, validate_client
from scripts.match_runner import parse_bot_spec
from test_correctness import EDGE, position as legal_position
from test_tactical_candidates import case23, oracle_wins, position


class StageThreeTests(unittest.TestCase):
    def test_vcf_proof_short_circuits_without_fake_simulations(self):
        engine = create_engine("mcts", profile="correctness", vcf=True, simulations=1)
        engine.trace = True
        board = case23(28)
        decision = engine.choose_move(board, board.color, math.inf)
        self.assertEqual((decision.x, decision.y, decision.simulations), (4, 6, 0))
        self.assertEqual(decision.vcf_probe["status"], "proven")
        self.assertEqual(decision.analysis["vcf_path"][0], [4, 6])
        self.assertNotIn("mcts", decision.analysis)
        for turn in (28, 36):
            b = case23(turn)
            attacker = b.color
            original = b.snapshot(), b.empty_count, b.move_stack.copy()
            d = engine.choose_move(b, attacker, math.inf)
            self.assertEqual((b.cells, b.empty_count, b.move_stack), original)
            self.assertEqual((d.x, d.y), (4, 6))
            path = d.analysis["vcf_path"]
            for step, point in enumerate(path):
                color = attacker if step % 2 == 0 else 3 - attacker
                self.assertTrue(b.legal(*point))
                if step % 2:
                    self.assertEqual(oracle_wins(b, attacker), {tuple(point)})
                b.play(*point, color)
                if step % 2 == 0:
                    self.assertFalse(oracle_wins(b, 3-attacker))
            self.assertTrue(b.winning_line(*path[-1]) or len(oracle_wins(b, attacker)) >= 2)

    def test_sorted_expansion_starts_at_actual_first_rank(self):
        engine = create_engine("mcts", profile="correctness", expansion="ranked", simulations=1)
        engine.trace = True
        board = case23(28)
        decision = engine.choose_move(board, board.color, math.inf)
        expanded = decision.mcts_trace["roots"][0]
        self.assertEqual(expanded[:3], [10, 7, 1])
        self.assertEqual(expanded[3], 1)

    def test_root_candidate_scope_preserves_legacy_interior(self):
        for scope in ("root", "tree"):
            engine = create_engine("mcts", profile="correctness", candidate_scope=scope,
                                   candidate_policy="protected", candidate_limit=3, simulations=8)
            board = case23(28)
            with patch("gomoku.bots.mcts.build_candidates", wraps=build_candidates) as build:
                decision = engine.choose_move(board, board.color, math.inf)
            self.assertEqual(decision.simulations, 8)
            if scope == "root":
                self.assertEqual(build.call_count, 1)
            else:
                self.assertGreater(build.call_count, 1)

    def test_tactical_expansion_uses_retention_before_ordinary_and_mixed_is_seeded(self):
        board = case23(28)
        plan = build_candidates(board, board.color, math.inf, CandidateOptions(protected=True))
        tactical = MCTS(search_options=MCTSOptions(expansion="tactical"))
        first = tactical._expansion_moves(plan)
        self.assertTrue(plan.selected[next(i for i,r in enumerate(plan.selected) if r.move==first[0])].reason & 2)
        self.assertEqual(set(first), set(plan.moves))
        mixed = create_engine("mcts", profile="correctness", candidate_policy="protected",
                              expansion="tactical-mixed", simulations=16)
        mixed.trace = True
        results = []
        for _ in range(2):
            mixed.start_game(10)
            results.append(mixed.choose_move(board, board.color, math.inf))
        self.assertEqual(results[0], results[1])
        self.assertGreater(len(results[0].mcts_trace["roots"]), 4)

    def test_vcf_budget_timeout_unknown_and_immediate_precedence(self):
        engine = create_engine("mcts", profile="correctness", simulations=2, vcf=True, vcf_attacks=1)
        board = case23(28)
        snap = board.snapshot(), board.move_stack.copy()
        d = engine.choose_move(board, board.color, math.inf)
        self.assertEqual(d.vcf_probe["status"], "unknown")
        self.assertEqual(d.simulations, 2)
        with patch("gomoku.bots.vcf.check_deadline", side_effect=SearchExpired):
            expired = engine.choose_move(board, board.color, math.inf)
        self.assertEqual(expired.vcf_probe["status"], "timeout")
        self.assertEqual(expired.simulations, 2)
        self.assertEqual((board.snapshot(), board.move_stack), snap)
        edge = legal_position(EDGE)
        with patch("gomoku.bots.mcts.find_vcf", wraps=find_vcf) as solver:
            d = engine.choose_move(edge, edge.color, math.inf)
        self.assertEqual((d.x, d.y, d.reason), (4, 0, "block"))
        solver.assert_not_called()

    def test_root_proof_checks_opponent_counterwin(self):
        engine = create_engine("mcts", profile="correctness", candidate_policy="protected", root_proof=True)
        board = position(black=[(4,7),(5,7),(6,7)])
        d = engine.choose_move(board, 1, math.inf)
        self.assertEqual((d.simulations, d.reason), (0, "proof"))
        for x in range(4):
            board.play(x, 0, 2)
        d = engine.choose_move(board, 1, math.inf)
        self.assertEqual((d.x, d.y, d.reason), (4, 0, "block"))

    def test_effective_cli_config_and_optional_v1_fields(self):
        spec = parse_bot_spec("v:mcts:profile=correctness,expansion=tactical,vcf=1,vcf_ms=60,rollout_plies=8")
        self.assertIn("--vcf-ms", spec["cli_args"])
        engine = create_engine("mcts", profile="correctness", vcf=True, vcf_ms=60, rollout_plies=8)
        self.assertEqual(engine_config(engine, "correctness", "full")["rollout_plies"], 8)
        b = case23(28)
        engine.trace = True
        d = engine.choose_move(b, b.color, math.inf)
        packet = dict(type="MOVE", game_id="a"*32, turn=28, x=d.x, y=d.y, telemetry=d.telemetry())
        self.assertLess(len(encode_frame(packet)), 8192)
        self.assertEqual(validate_client(packet), packet)
        packet["telemetry"]["mcts_trace"] = {"depth": 1, "roots": [[4,6,1,1,1,1]]}
        cleaned = validate_client(packet)["telemetry"]
        self.assertNotIn("mcts_trace", cleaned)
        self.assertEqual(cleaned["vcf_probe"]["status"], "proven")

