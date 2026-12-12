import asyncio
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from aiohttp.test_utils import TestClient, TestServer

from gomoku.arena import Arena
from gomoku.board import Board
from gomoku.service import TournamentService
from gomoku.web import create_app

ROOT = Path(__file__).resolve().parents[1]


class TournamentIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_three_processes_complete_six_games(self):
        data = tempfile.TemporaryDirectory(prefix=".test-data-", dir=ROOT)
        self.assertEqual(Path(data.name).resolve().parent, ROOT)
        self.addCleanup(data.cleanup)
        arena = Arena()
        listener = await arena.listen("127.0.0.1", 0)
        tcp_port = listener.sockets[0].getsockname()[1]
        service = TournamentService(arena, data.name)
        client = TestClient(TestServer(create_app(service)))
        bots = []
        try:
            await client.start_server()
            async with client.ws_connect("/ws/live") as socket:
                for mode, extra in (("greedy", []), ("mcts", ["--simulations", "8"]),
                                    ("alphabeta", ["--depth", "2"])):
                    bots.append(await asyncio.create_subprocess_exec(
                        sys.executable, "-B", "-m", "gomoku.bots", "--algo", mode,
                        "--port", str(tcp_port), *extra, cwd=ROOT,
                        stdout=subprocess.DEVNULL))
                async with asyncio.timeout(10):
                    while True:
                        snapshot = await socket.receive_json()
                        online = [p["player_id"] for p in snapshot["players"] if p["online"]]
                        if len(online) == 3:
                            break
                async with client.post("/api/tournaments", json={
                    "player_ids": online, "opening_ids": ["balanced"],
                    "timeout_ms": 1000, "base_seed": 41,
                }) as response:
                    self.assertEqual(response.status, 201, await response.text())
                    created = await response.json()
                async with asyncio.timeout(50):
                    while True:
                        snapshot = await socket.receive_json()
                        tournament = snapshot["tournament"]
                        if tournament and tournament["status"] != "RUNNING":
                            break
                self.assertEqual(tournament["status"], "COMPLETED", tournament)
                self.assertEqual(tournament["tournament_id"], created["tournament_id"])
            fixtures = tournament["fixtures"]
            self.assertEqual(len(fixtures), 6)
            pairs = {(item["black_id"], item["white_id"]) for item in fixtures}
            self.assertEqual(pairs, {(a, b) for a in online for b in online if a != b})
            total_moves = 0
            for fixture in fixtures:
                self.assertTrue(fixture["record_saved"])
                self.assertIn(fixture["result"]["reason"], ("FIVE", "BOARD_FULL"), fixture)
                async with client.get("/api/games/" + fixture["game_id"]) as response:
                    self.assertEqual(response.status, 200)
                    record = await response.json()
                self.assertEqual(record["opening_id"], "balanced")
                board = Board.from_opening(record["initial_moves"])
                for move in record["moves"]:
                    self.assertEqual((move["turn"], move["color"]), (board.turn, board.color))
                    board.play(move["x"], move["y"], move["color"])
                last = record["moves"][-1]
                self.assertEqual(board.winning_line(last["x"], last["y"]),
                                 record["result"]["winning_line"])
                total_moves += len(record["moves"])
            self.assertTrue(all(row["wins"] + row["draws"] + row["losses"] == 4
                                for row in tournament["standings"]))
            print(f"\nThree actual bot processes completed six games and {total_moves} moves.")
        finally:
            listener.close()
            await client.close()
            await service.close()
            await arena.close()
            await listener.wait_closed()
            for child in bots:
                if child.returncode is None:
                    child.terminate()
            await asyncio.gather(*(child.wait() for child in bots))
