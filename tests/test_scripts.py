"""Unit tests for scripts.elo, scripts.ablation, and scripts.match_runner."""

import unittest

from scripts.ablation import load_baseline_cases, run_ablation_suite
from scripts.elo import compute_elo, summarize_games
from scripts.match_runner import build_pairings, parse_bot_spec


class EloTests(unittest.TestCase):
    def test_symmetric_draws_stay_at_base(self):
        res = compute_elo(
            ["a", "b", "c"],
            [("a", "b", "DRAW"), ("b", "c", "DRAW"), ("c", "a", "DRAW")],
        )
        for name in ("a", "b", "c"):
            self.assertEqual(res["ratings"][name]["elo"], 1500.0)
            self.assertFalse(res["ratings"][name]["extremal"])
        self.assertEqual(res["extremal"], [])

    def test_monotonic_ranking_and_extremal_regularization(self):
        matches = [
            ("strong", "mid", "BLACK_WIN"),
            ("mid", "strong", "WHITE_WIN"),
            ("strong", "weak", "BLACK_WIN"),
            ("weak", "strong", "WHITE_WIN"),
            ("mid", "weak", "BLACK_WIN"),
            ("weak", "mid", "WHITE_WIN"),
        ]
        res = compute_elo(["strong", "mid", "weak"], matches)
        ratings = res["ratings"]
        self.assertGreater(ratings["strong"]["elo"], ratings["mid"]["elo"])
        self.assertGreater(ratings["mid"]["elo"], ratings["weak"]["elo"])
        self.assertEqual(set(res["extremal"]), {"strong", "weak"})
        self.assertTrue(ratings["strong"]["extremal"])
        self.assertTrue(ratings["weak"]["extremal"])
        self.assertFalse(ratings["mid"]["extremal"])
        self.assertLess(ratings["strong"]["elo"], 2200.0)
        self.assertGreater(ratings["weak"]["elo"], 800.0)

    def test_summarize_games_splits_colors_and_telemetry(self):
        games = [
            {
                "black": "a", "white": "b", "outcome": "BLACK_WIN", "reason": "FIVE",
                "move_details": [
                    {"color": 1, "elapsed_ms": 10, "telemetry": {"depth": 4}},
                    {"color": 2, "elapsed_ms": 20, "telemetry": {"simulations": 30}},
                ],
            },
            {
                "black": "b", "white": "a", "outcome": "DRAW", "reason": "BOARD_FULL",
                "move_details": [
                    {"color": 1, "elapsed_ms": 40, "telemetry": {"simulations": 50}},
                    {"color": 2, "elapsed_ms": 30, "telemetry": {"depth": 6}},
                ],
            },
        ]
        summary = summarize_games(["a", "b"], games)
        self.assertEqual(summary["standings"]["a"], {"wins": 1, "draws": 1, "losses": 0, "no_contests": 0})
        self.assertEqual(summary["by_color"]["a"]["black"]["wins"], 1)
        self.assertEqual(summary["by_color"]["a"]["white"]["draws"], 1)
        self.assertEqual(summary["head_to_head"]["a"]["b"]["wins"], 1)
        self.assertEqual(summary["telemetry"]["a"]["depth_distribution"], {"4": 1, "6": 1})
        self.assertEqual(summary["telemetry"]["b"]["simulations"], {"count": 2, "min": 30, "median": 40.0, "max": 50})


class AblationTests(unittest.TestCase):
    def test_incremental_matches_full_and_tt_preserves_score(self):
        cases = load_baseline_cases()
        subset = {k: cases[k] for k in ("win_now", "must_block")}
        results = run_ablation_suite(subset, repetitions=1, budget_ms=200,
                                     fixed_depths=(2,), id_max_depth=3)
        for case_name in ("win_now", "must_block"):
            self.assertTrue(results["incremental_vs_full"]["depth_2"][case_name]["exact_match"])
            self.assertTrue(results["tt_fixed_depth"][case_name]["score_match"])


class MatchRunnerSpecTests(unittest.TestCase):
    def test_parse_bot_spec_and_pairings(self):
        spec = parse_bot_spec("e_vcf:enhanced:depth=8,vcf=1,ordering=jump")
        self.assertEqual(spec["name"], "e_vcf")
        self.assertEqual(spec["cli_args"], [
            "-B", "-m", "gomoku.bots", "--algo", "enhanced", "--name", "e_vcf",
            "--depth", "8", "--vcf", "--ordering", "jump",
        ])
        mcts_spec = parse_bot_spec("m64:mcts:simulations=64,rollout=heuristic")
        self.assertIn("--simulations", mcts_spec["cli_args"])
        self.assertIn("--rollout", mcts_spec["cli_args"])
        cpp_spec = parse_bot_spec("cpp:cpp_enhanced:depth=12,pvs=1,vcf=1,ordering=jump")
        self.assertEqual(cpp_spec["cli_args"], [
            "-B", "-m", "gomoku.bots", "--algo", "cpp_enhanced", "--name", "cpp",
            "--depth", "12", "--vcf", "--ordering", "jump", "--pvs",
        ])
        with self.assertRaises(ValueError):
            parse_bot_spec("bad:unknown_algo")
        with self.assertRaises(ValueError):
            parse_bot_spec("bad:mcts:bogus=1")

        self.assertEqual(
            build_pairings(["m2s", "g", "ab"], "gauntlet", "m2s"),
            [["m2s", "g"], ["m2s", "ab"]],
        )
        self.assertEqual(
            build_pairings(["a", "b", "c"], "round-robin"),
            [["a", "b", "c"]],
        )


if __name__ == "__main__":
    unittest.main()
