import asyncio
import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from aiohttp.test_utils import TestClient, TestServer

from gomoku.board import Board
from gomoku.service import TournamentService
from gomoku.web import create_app


class ScenarioArena:
    """Supply deterministic match results at the TCP boundary."""

    def __init__(self):
        self.roster = [
            {"player_id": player_id, "name": player_id, "algo_tag": "test",
             "version": "1", "online": True}
            for player_id in ("alpha", "bravo", "charlie")
        ]
        self.ready = asyncio.Event()
        self.outcomes = {}

    def players(self):
        return self.roster

    async def play(self, fixture, opening, timeout_ms, on_snapshot):
        game = {
            "game_id": fixture["game_id"], "phase": "WAIT_MOVE",
            "black_id": fixture["black_id"], "white_id": fixture["white_id"],
            "turn": 1, "current_player_id": fixture["black_id"],
            "board_state": [[0] * 15 for _ in range(15)], "last_move": None,
            "result": None,
        }
        on_snapshot(game)
        await self.ready.wait()
        outcome, reason = self.outcomes.get(fixture["sequence"], ("BLACK_WIN", "MOVE_TIMEOUT"))
        winner = {"BLACK_WIN": fixture["black_id"], "WHITE_WIN": fixture["white_id"]}.get(outcome)
        result = {
            "outcome": outcome, "winner": winner, "reason": reason,
            "winning_line": [], "finished_at": "2026-12-09T00:00:00+00:00",
        }
        on_snapshot({**game, "phase": "FINISHED", "turn": None,
                     "current_player_id": None, "result": result})
        return {
            "schema_version": 1, "game_id": fixture["game_id"],
            "tournament_id": fixture["tournament_id"], "sequence": fixture["sequence"],
            "black": fixture["black"], "white": fixture["white"],
            "opening_id": opening["opening_id"], "rule": "freestyle",
            "timeout_ms": timeout_ms, "seeds": fixture["seeds"],
            "initial_moves": opening["initial_moves"], "moves": [], "result": result,
        }


class TournamentEndpoints(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        directory = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1])
        self.addCleanup(directory.cleanup)
        self.data_dir = Path(directory.name)
        self.arena = ScenarioArena()
        self.service = TournamentService(self.arena, self.data_dir)
        self.addAsyncCleanup(self.service.close)
        self.client = TestClient(TestServer(create_app(self.service)))
        self.addAsyncCleanup(self.client.close)
        await self.client.start_server()

    async def create(self, players=("alpha", "bravo", "charlie"), openings=("empty",), **extra):
        return await self.client.post("/api/tournaments", json={
            "player_ids": list(players), "opening_ids": list(openings),
            "timeout_ms": 500, **extra,
        })

    async def tournament(self, tournament_id):
        response = await self.client.get(f"/api/tournaments/{tournament_id}")
        self.assertEqual(response.status, 200)
        return await response.json()

    async def wait_for_status(self, tournament_id, expected):
        async with asyncio.timeout(5):
            while True:
                current = await self.tournament(tournament_id)
                if current["status"] == expected:
                    return current
                await asyncio.sleep(0.005)

    async def test_schedule_swaps_colors_and_retains_opening_seed(self):
        response = await self.create(openings=("empty", "balanced"), base_seed=4294967295)
        self.assertEqual(response.status, 201)
        created = await response.json()
        fixtures = created["fixtures"]
        self.assertEqual([fixture["sequence"] for fixture in fixtures], list(range(1, 13)))
        self.assertEqual([(x["black_id"], x["white_id"]) for x in fixtures[:6]], [
            ("alpha", "bravo"), ("bravo", "alpha"), ("alpha", "charlie"),
            ("charlie", "alpha"), ("bravo", "charlie"), ("charlie", "bravo"),
        ])
        self.assertEqual(fixtures[0]["seeds"], {"alpha": 4294967295, "bravo": 0})
        self.assertEqual(fixtures[1]["seeds"], fixtures[0]["seeds"])
        self.assertEqual(fixtures[6]["seeds"], {"alpha": 2, "bravo": 3})
        self.assertEqual(fixtures[6]["opening_id"], "balanced")
        self.assertEqual((await self.create()).status, 409)

    async def test_invalid_requests_leave_service_available(self):
        for parameters in (
            {"players": ("alpha", "alpha")}, {"players": ("alpha", "no-player")},
            {"openings": ()}, {"openings": ("unknown",)}, {"timeout_ms": True},
            {"base_seed": -1}, {"base_seed": 2**32},
        ):
            with self.subTest(parameters=parameters):
                response = await self.create(**parameters)
                self.assertEqual(response.status, 400)
                self.assertGreaterEqual((await response.json()).keys(), {"code", "message"})
        self.assertEqual((await self.create()).status, 201)

    async def test_preset_openings_cover_eight_valid_openings_in_order(self):
        response = await self.client.get("/api/openings")
        self.assertEqual(response.status, 200)
        openings = await response.json()
        self.assertEqual([item["opening_id"] for item in openings], [
            "empty", "balanced", "diagonal", "orthogonal", "knight", "huayue", "puyue", "shuxing",
        ])
        for item in openings:
            board = Board.from_opening(item["initial_moves"])
            self.assertEqual(item["move_count"], len(item["initial_moves"]))
            self.assertGreater(board.empty_count, 0)

    async def test_published_games_drive_standings_and_history_after_restart(self):
        response = await self.create(openings=("diagonal",))
        self.assertEqual(response.status, 201)
        tournament_id = (await response.json())["tournament_id"]
        self.arena.ready.set()
        completed = await self.wait_for_status(tournament_id, "COMPLETED")
        self.assertTrue(all(item["record_saved"] for item in completed["fixtures"]))
        self.assertEqual([(row["wins"], row["losses"]) for row in completed["standings"]],
                         [(2, 2), (2, 2), (2, 2)])
        first_game = completed["fixtures"][0]["game_id"]
        replay = await self.client.get(f"/api/games/{first_game}")
        self.assertEqual(replay.status, 200)
        record = await replay.json()
        self.assertEqual(record["initial_moves"], [{"x": 7, "y": 7}, {"x": 8, "y": 8}])
        self.assertEqual(record, json.loads(
            (self.data_dir / "games" / f"{first_game}.json").read_text(encoding="utf-8")))

        await self.service.close()
        restarted = TournamentService(ScenarioArena(), self.data_dir)
        self.addAsyncCleanup(restarted.close)
        async with TestClient(TestServer(create_app(restarted))) as client:
            response = await client.get("/api/tournaments")
            history = await response.json()
            self.assertEqual([(row["tournament_id"], row["completed_count"]) for row in history],
                             [(tournament_id, 6)])
            response = await client.get(f"/api/tournaments/{tournament_id}")
            self.assertEqual(await response.json(), completed)
            response = await client.get(f"/api/games/{first_game}")
            self.assertEqual(await response.json(), record)
            self.assertEqual((await client.get("/api/games/unknown")).status, 404)

    async def test_restart_recovers_partial_tournament_as_interrupted(self):
        response = await self.create()
        self.assertEqual(response.status, 201)
        tournament_id = (await response.json())["tournament_id"]
        await self.service.close()
        restarted = TournamentService(ScenarioArena(), self.data_dir)
        self.addAsyncCleanup(restarted.close)
        async with TestClient(TestServer(create_app(restarted))) as client:
            response = await client.get(f"/api/tournaments/{tournament_id}")
            interrupted = await response.json()
            self.assertEqual(interrupted["status"], "INTERRUPTED")
            self.assertTrue(all(not item["record_saved"] for item in interrupted["fixtures"]))

    async def test_close_finishes_the_record_already_being_published(self):
        response = await self.create(players=("alpha", "bravo"))
        self.assertEqual(response.status, 201)
        tournament_id = (await response.json())["tournament_id"]
        publishing = asyncio.Event()
        release = threading.Event()
        loop = asyncio.get_running_loop()
        replace = os.replace

        def hold_replace(source, target):
            loop.call_soon_threadsafe(publishing.set)
            if not release.wait(timeout=5):
                raise OSError("publication did not resume")
            replace(source, target)

        with patch("gomoku.service.os.replace", hold_replace):
            self.arena.ready.set()
            await asyncio.wait_for(publishing.wait(), 2)
            closing = asyncio.create_task(self.service.close())
            try:
                await asyncio.sleep(0)
                self.assertFalse(closing.done())
            finally:
                release.set()
                await closing

        interrupted = await self.tournament(tournament_id)
        self.assertEqual(interrupted["status"], "INTERRUPTED")
        self.assertEqual([item["record_saved"] for item in interrupted["fixtures"]], [True, False])
        self.assertEqual(sum(row["wins"] for row in interrupted["standings"]), 1)

    async def test_draw_and_no_contest_are_scored_separately(self):
        self.arena.outcomes = {1: ("DRAW", "BOARD_FULL"), 2: ("NO_CONTEST", "NO_READY")}
        response = await self.create(players=("alpha", "bravo"))
        self.assertEqual(response.status, 201)
        tournament_id = (await response.json())["tournament_id"]
        self.arena.ready.set()
        completed = await self.wait_for_status(tournament_id, "COMPLETED")
        self.assertEqual(completed["standings"], [
            {"player_id": player_id, "draws": 1, "no_contests": 1, "wins": 0, "losses": 0,
             "by_reason": {"BOARD_FULL": 1, "NO_READY": 1}}
            for player_id in ("alpha", "bravo")
        ])

    async def test_stop_waits_for_current_game_and_survives_save_retry_and_restart(self):
        created = await (await self.create()).json()
        tournament_id = created["tournament_id"]
        game_id = created["fixtures"][0]["game_id"]
        stop_path = f"/api/tournaments/{tournament_id}/stop"
        save = self.service.records.save_game
        with patch.object(self.service.records, "save_game", side_effect=OSError("disk full")):
            self.assertEqual((await self.client.post(stop_path)).status, 200)
            self.arena.ready.set()
            paused = await self.wait_for_status(tournament_id, "PAUSED_IO")
            self.assertTrue(paused["stop_requested"])
        with patch.object(self.service.records, "save_game", wraps=save) as retry:
            response = await self.client.post(f"/api/games/{game_id}/retry-save")
            self.assertEqual(response.status, 200)
            self.assertEqual(retry.call_count, 1)
        stopped = await self.wait_for_status(tournament_id, "STOPPED")
        self.assertTrue(stopped["fixtures"][0]["record_saved"])
        self.assertTrue(all(row["phase"] == "QUEUED" for row in stopped["fixtures"][1:]))
        self.assertEqual((await self.client.get(f"/api/games/{game_id}")).status, 200)
        restarted = TournamentService(ScenarioArena(), self.data_dir)
        self.addAsyncCleanup(restarted.close)
        self.assertEqual(restarted.tournament(tournament_id)["status"], "STOPPED")
        self.assertEqual(restarted.history()[0]["completed_count"], 1)

    async def test_save_failure_hides_replay_and_retry_scores_once(self):
        response = await self.create(players=("alpha", "bravo"))
        self.assertEqual(response.status, 201)
        created = await response.json()
        tournament_id = created["tournament_id"]
        game_id = created["fixtures"][0]["game_id"]
        replace = os.replace
        calls = []

        def fail_once(source, target):
            source, target = Path(source), Path(target)
            if target.parent.name == "games":
                self.assertEqual(source.parent, target.parent)
                self.assertEqual(json.loads(source.read_text(encoding="utf-8"))["game_id"],
                                 target.stem)
                calls.append(target.stem)
                if len(calls) == 1:
                    raise OSError("simulated replacement failure")
            replace(source, target)

        with patch("gomoku.service.os.replace", fail_once):
            with self.assertLogs("gomoku.service", level="ERROR"):
                self.arena.ready.set()
                paused = await self.wait_for_status(tournament_id, "PAUSED_IO")
            self.assertTrue(paused["save_error"])
            self.assertIsNotNone(paused["fixtures"][0]["result"])
            self.assertFalse(paused["fixtures"][0]["record_saved"])
            self.assertEqual(sum(entry["wins"] for entry in paused["standings"]), 0)
            self.assertEqual((await self.client.get(f"/api/games/{game_id}")).status, 404)
            path = f"/api/games/{game_id}/retry-save"
            responses = await asyncio.gather(self.client.post(path), self.client.post(path))
            self.assertEqual(sorted(item.status for item in responses), [200, 409])
            completed = await self.wait_for_status(tournament_id, "COMPLETED")
        self.assertEqual(len(calls), 3)
        self.assertEqual(sum(entry["wins"] for entry in completed["standings"]), 2)
        self.assertEqual(len(list((self.data_dir / "games").iterdir())), 2)

    async def test_live_snapshot_on_connect_and_refresh(self):
        async with await self.client.ws_connect("/ws/live") as socket:
            first = await socket.receive_json(timeout=2)
            self.assertEqual(first["type"], "SNAPSHOT")
            self.assertIsNone(first["tournament"])
            self.assertEqual(len(first["players"]), 3)
            self.arena.roster[2]["online"] = False
            self.arena.on_players_changed()
            changed = await socket.receive_json(timeout=2)
            self.assertGreater(changed["revision"], first["revision"])
            self.assertFalse(changed["players"][2]["online"])
            response = await self.create(players=("alpha", "bravo"))
            self.assertEqual(response.status, 201)
            game_id = (await response.json())["fixtures"][0]["game_id"]
            async with asyncio.timeout(2):
                while not (current := await socket.receive_json())["game"]:
                    pass
            self.assertEqual(current["game"]["game_id"], game_id)
            self.assertEqual(current["game"]["phase"], "WAIT_MOVE")
            async with await self.client.ws_connect("/ws/live") as refreshed:
                self.assertEqual(await refreshed.receive_json(timeout=2), current)
