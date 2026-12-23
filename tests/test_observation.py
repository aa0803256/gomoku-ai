"""Regression coverage for persisted archives and optional engine observations."""

import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path

from gomoku.arena import Arena
from gomoku.board import Board
from gomoku.bots import create_engine
from gomoku.protocol import encode_frame, validate_client
from gomoku.service import ServiceError, TournamentService

ROOT = Path(__file__).resolve().parents[1]


class ObservationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=ROOT, prefix=".test-data-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.arena = Arena()
        self.service = TournamentService(self.arena, self.root)
        self.addAsyncCleanup(self.arena.close)
        self.addAsyncCleanup(self.service.close)

    def test_fixed_work_decisions_and_wire_format(self):
        board = Board.from_opening([{"x": 7, "y": 7}, {"x": 8, "y": 7}])
        for name, options in [("greedy", {}), ("mcts", {"simulations": 24}),
                              ("alphabeta", {"depth": 3}), ("enhanced", {"depth": 3})]:
            engine = create_engine(name, **options)
            engine.start_game(7)
            a = engine.choose_move(board, 1, float("inf"))
            engine.start_game(7)
            engine.trace = True
            b = engine.choose_move(board, 1, float("inf"))
            self.assertEqual((a.x, a.y, a.score), (b.x, b.y, b.score))
            self.assertIsNone(a.analysis)
            self.assertTrue(b.analysis)
            packet = dict(type="MOVE", game_id="a"*32, turn=3, x=b.x, y=b.y, telemetry=b.telemetry())
            self.assertEqual(validate_client(json.loads(encode_frame(packet))), packet)
            packet["telemetry"]["analysis"] = {"pv": [[-1, 15]]}
            self.assertNotIn("analysis", validate_client(packet).get("telemetry", {}))

    def test_lab_case_matches_archives_and_live_vcf_trace(self):
        case = json.loads((ROOT / "gomoku/static/case23.json").read_text("utf8"))
        root = ROOT / "docs/experiments"
        vcf = json.loads((root / "2026-12-12-vcf-on-off/tactical-replay.json").read_text("utf8"))
        ordering = json.loads((root / "2026-12-13-jump-ordering/game23-replay.json").read_text("utf8"))
        game = json.loads((root / "2026-12-12-vcf-on-off" / vcf["source_game"]).read_text("utf8"))
        self.assertEqual(game["game_id"], case["game"])
        self.assertEqual(case["proof"], vcf["vcf_proof"])
        for original, comparison in zip(vcf["positions"], ordering["positions"], strict=True):
            turn = original["turn"]
            entry = case["positions"][str(turn)]
            self.assertEqual(entry["vcf_on"], original["vcf_on"])
            self.assertEqual(entry["vcf_off"], original["vcf_off"])
            for strategy in ("contiguous", "jump"):
                source = comparison[strategy]
                self.assertEqual(entry[strategy], dict(rank=source["candidate_info"]["rank_1_based"],
                    move=source["move"], ms=source["median_elapsed_ms"]))
            board = Board.from_opening(game["initial_moves"])
            for m in game["moves"]:
                if m["turn"] == turn:
                    break
                board.play(m["x"], m["y"], m["color"])
            engine = create_engine("enhanced", vcf=True)
            engine.trace = True
            move = engine.choose_move(board, board.color, float("inf"))
            line = move.analysis["vcf_path"]
            self.assertEqual(line[0], [move.x, move.y])
            self.assertEqual(line, case["proof"]["sequence_with_unique_replies"])
            for x, y in line:
                board.play(x, y, board.color)
            for x, y in case["proof"]["remaining_wins_after_last_attack"]:
                board.play(x, y, 2)
                self.assertTrue(board.winning_line(x, y))
                board.undo()

    async def test_read_only_experiments_and_reset(self):
        self.service.mount_experiments(ROOT / "docs" / "experiments")
        historical = [gid for gid,store in self.service.archives.items()
                      if not {"stage4", "stage5"}.intersection(store.data_dir.parts)]
        self.assertEqual(len(historical), 120)
        total = len(self.service.archives)
        self.assertEqual(sum(len(self.service.read_game(g)["moves"]) for g in historical), 5080)
        with self.assertRaises(ServiceError):
            await self.service.remove_history(self.service.history()[0]["tournament_id"])
        await self.service.remove_history("all")
        self.assertEqual(sum(t["completed_count"] for t in self.service.history()), total)

    async def test_progress_draft_restart_and_soft_removal(self):
        listener = await self.arena.listen("127.0.0.1", 0)
        self.addCleanup(listener.close)
        bot = await asyncio.create_subprocess_exec(
            sys.executable, "-B", "-m", "gomoku.bots", "--algo", "mcts", "--telemetry", "full",
            "--port", str(listener.sockets[0].getsockname()[1]), cwd=ROOT)
        try:
            async with asyncio.timeout(10):
                while not self.arena.players():
                    await asyncio.sleep(.01)
                pid = self.arena.players()[0]["player_id"]
                tournament = await self.service.create_human_game({"opponent_id":pid, "color":"black"})
                fixture = tournament["fixtures"][0]
                gid = fixture["game_id"]
                while self.service.snapshot()["game"] is None or self.service.snapshot()["game"]["phase"] != "WAIT_MOVE":
                    await asyncio.sleep(.01)
                self.service.human_action(gid, {"x":7,"y":7,"turn":1})
                signal = self.service.subscribe()
                samples = []
                while True:
                    game = (await self.service.next_snapshot(signal))["game"]
                    if game.get("progress"):
                        samples.append(game["progress"]["simulations"])
                    if len(game["moves"]) == 2:
                        break
                self.assertGreaterEqual(len(samples), 2)
                self.assertEqual(samples, sorted(samples))
                self.assertNotIn("snapshots", game["moves"][0])
                frames = game["moves"][1]["snapshots"]
                self.assertEqual([f["analysis"]["simulations"] for f in frames], samples)
                self.assertTrue(all(f["turn"] == 2 and f["elapsed_ms"] <= game["moves"][1]["elapsed_ms"]
                                    for f in frames))
                telemetry = game["moves"][1]["telemetry"]
                wins = telemetry["analysis"]["wins"]
                self.assertTrue(all(w[:2] == row[:2] and 0 <= w[2] <= row[2]
                                    for w, row in zip(wins, telemetry["analysis"]["mcts"], strict=True)))
                self.assertEqual(sum(row[2] for row in telemetry["analysis"]["mcts"]), telemetry["simulations"])
                await self.service.close()
                corrupt = self.root / "tournaments" / ("e"*32 + ".json")
                corrupt.write_text("{", encoding="utf8")
                with self.assertLogs("gomoku.service", level="ERROR"):
                    restored = TournamentService(Arena(), self.root)
                self.assertEqual(restored.snapshot()["tournament"]["status"], "INTERRUPTED")
                self.assertEqual(restored.read_game(gid)["moves"], game["moves"])
                self.assertEqual(restored.history()[0]["completed_count"], 0)
                await restored.remove_history(tournament["tournament_id"])
                self.assertIsNone(restored.read_game(gid))
                self.assertTrue((self.root / "drafts" / (gid+".json")).exists())
                await restored.close()
        finally:
            if bot.returncode is None:
                bot.terminate()
            await bot.wait()
