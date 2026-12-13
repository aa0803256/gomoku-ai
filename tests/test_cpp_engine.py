"""Tests for CppEnhancedAlphaBeta: semantic equivalence, VCF, lifecycle, and TCP."""

import asyncio
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest

from gomoku.board import BLACK, WHITE, Board
from gomoku.bots import create_engine
from gomoku.bots.client import run_client
from gomoku.bots.common import WIN_SCORE
from gomoku.bots.cpp_engine import CppEnhancedAlphaBeta


PROJECT_ROOT = Path(__file__).resolve().parent.parent
BASELINE_JSON = PROJECT_ROOT / "docs" / "experiments" / "2026-12-12-search-baseline.json"
GAME23_JSON = (
    PROJECT_ROOT / "docs" / "experiments" / "2026-12-12-200645-four-engine-round-robin"
    / "games" / "f1a4620f44b94a8dba58e42302847a6c.json"
)


def make_board(moves=()):
    board = Board()
    for x, y, color in moves:
        board.play(x, y, color)
    return board


class CppEngineEquivalenceTests(unittest.TestCase):
    def test_matches_python_enhanced_scores_across_baseline_cases(self):
        cases = json.loads(BASELINE_JSON.read_text(encoding="utf-8"))["cases"]
        for ordering in ("contiguous", "jump"):
            for pvs in (False, True):
                py_engine = create_engine("enhanced", depth=3, vcf=False, ordering=ordering)
                cpp_engine = create_engine("cpp_enhanced", depth=3, vcf=False,
                                           ordering=ordering, pvs=pvs)
                try:
                    for name, item in cases.items():
                        board = Board.from_opening([{"x": x, "y": y} for x, y in item["opening"]])
                        color = board.color
                        py_engine.start_game(41)
                        cpp_engine.start_game(41)
                        deadline = time.monotonic() + 10
                        py_dec = py_engine.choose_move(board, color, deadline)
                        cpp_dec = cpp_engine.choose_move(board, color, deadline)
                        with self.subTest(case=name, ordering=ordering, pvs=pvs):
                            self.assertEqual(cpp_dec.depth, py_dec.depth)
                            self.assertEqual(cpp_dec.score, py_dec.score)
                            self.assertTrue(board.legal(cpp_dec.x, cpp_dec.y))
                finally:
                    cpp_engine.close()

    def test_cpp_vcf_matches_expected_tactical_cases(self):
        fork = ((5, 7), (6, 7), (8, 7))
        counter = ((0, 0), (1, 0), (2, 0), (3, 0))
        chain = (*fork, (7, 6), (7, 9))
        engine = create_engine("cpp_enhanced", depth=1, vcf=True)
        try:
            # 1. Immediate five even when defender can win
            b1 = make_board([(x, 8, WHITE) for x in range(4)] + [(x, y, BLACK) for x, y in counter])
            d1 = engine.choose_move(b1, WHITE, time.monotonic() + 2)
            self.assertEqual((d1.x, d1.y, d1.score, d1.depth), (4, 8, WIN_SCORE, None))

            # 2. Overline five window
            b2 = make_board([(x, 8, WHITE) for x in (0, 1, 2, 4, 5)])
            d2 = engine.choose_move(b2, WHITE, time.monotonic() + 2)
            self.assertEqual((d2.x, d2.y, d2.score, d2.depth), (3, 8, WIN_SCORE, None))

            # 3. Open four proves two distinct wins
            b3 = make_board([(x, y, WHITE) for x, y in fork])
            d3 = engine.choose_move(b3, WHITE, time.monotonic() + 2)
            self.assertEqual((d3.x, d3.y, d3.score, d3.depth), (7, 7, WIN_SCORE, None))

            # 4. Same winning point in two windows is not a double threat
            b4 = make_board([(x, 7, WHITE) for x in (5, 6, 9, 10)])
            d4 = engine.choose_move(b4, WHITE, time.monotonic() + 2)
            self.assertIsNotNone(d4.depth)

            # 5. Tracks forced defense then proves follow-up
            b5 = make_board([(x, y, WHITE) for x, y in chain] + [(4, 7, BLACK)])
            d5 = engine.choose_move(b5, WHITE, time.monotonic() + 2)
            self.assertEqual((d5.x, d5.y, d5.score, d5.depth), (7, 7, WIN_SCORE, None))

            # 6. Rejects open four when defender has counter-five
            b6 = make_board([(x, y, WHITE) for x, y in fork] + [(x, y, BLACK) for x, y in counter])
            d6 = engine.choose_move(b6, WHITE, time.monotonic() + 2)
            self.assertEqual((d6.x, d6.y), (4, 0))
            self.assertIsNotNone(d6.depth)

            # 7. Game 23 turns 28 and 36 find (4, 6)
            record = json.loads(GAME23_JSON.read_text(encoding="utf-8"))
            for turn in (28, 36):
                board = Board.from_opening(record["initial_moves"])
                for mv in record["moves"]:
                    if mv["turn"] == turn:
                        break
                    board.play(mv["x"], mv["y"], mv["color"])
                dec = engine.choose_move(board, WHITE, time.monotonic() + 2)
                self.assertEqual((dec.x, dec.y, dec.score, dec.depth), (4, 6, WIN_SCORE, None))
        finally:
            engine.close()


class CppEngineLifecycleTests(unittest.TestCase):
    def test_reuses_persistent_process_and_clears_tt_between_games(self):
        board = make_board([(7, 7, BLACK), (8, 7, WHITE), (8, 8, BLACK), (6, 6, WHITE)])
        engine = create_engine("cpp_enhanced", depth=2)
        try:
            engine.start_game(1)
            first = engine.choose_move(board, BLACK, time.monotonic() + 5)
            pid1 = engine.pid()
            self.assertIsNotNone(pid1)
            second = engine.choose_move(board, BLACK, time.monotonic() + 5)
            self.assertEqual(engine.pid(), pid1)
            self.assertGreater(second.tt_hits, 0)
            self.assertEqual(second.score, first.score)

            engine.start_game(2)
            self.assertEqual(engine.pid(), pid1)
            third = engine.choose_move(board, BLACK, time.monotonic() + 5)
            self.assertEqual(third, first)
        finally:
            engine.close()
        self.assertIsNone(engine.pid())

    def test_recovers_with_legal_fallback_on_hung_or_crashed_subprocess(self):
        board = make_board([(7, 7, BLACK)])
        with tempfile.TemporaryDirectory() as tmpdir:
            script = Path(tmpdir) / "bad_engine.py"
            # Wrap a python script as an executable via a .cmd on Windows
            script.write_text(
                "import sys, time\n"
                "for line in sys.stdin:\n"
                "    cmd = line.strip().split()[0]\n"
                "    if cmd == 'NEWGAME':\n"
                "        print('OK', flush=True)\n"
                "    elif cmd == 'SEARCH':\n"
                "        time.sleep(0.5)\n"
                "    elif cmd == 'QUIT':\n"
                "        break\n",
                encoding="utf-8",
            )
            launcher = Path(tmpdir) / "bad_engine.cmd"
            launcher.write_text(f'@echo off\n"{sys.executable}" "{script}"\n', encoding="utf-8")

            engine = CppEnhancedAlphaBeta(depth=4, executable=launcher)
            try:
                engine.start_game(1)
                start = time.monotonic()
                dec = engine.choose_move(board, WHITE, start + 0.08)
                elapsed = time.monotonic() - start
                self.assertTrue(board.legal(dec.x, dec.y))
                self.assertLess(elapsed, 1.0)
                self.assertIsNone(engine.pid())
            finally:
                engine.close()

    def test_rejects_pvs_on_other_algorithms(self):
        for algo in ("greedy", "mcts", "alphabeta", "enhanced"):
            with self.subTest(algo=algo), self.assertRaises(ValueError):
                create_engine(algo, pvs=True)


class CppClientIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_run_client_with_cpp_enhanced_over_tcp(self):
        observed = asyncio.get_running_loop().create_future()

        async def referee(reader, writer):
            async def receive():
                return json.loads(await asyncio.wait_for(reader.readline(), 3))

            async def send(packet):
                writer.write((json.dumps(packet) + "\n").encode("utf-8"))
                await writer.drain()

            try:
                reg = await receive()
                await send({"type": "REGISTERED", "protocol_version": 1, "player_id": "d" * 32})
                board = Board()
                await send({
                    "type": "GAME_START", "game_id": "e" * 32, "color": 1,
                    "board_size": 15, "rule": "freestyle", "timeout_ms": 2000,
                    "opening_id": "empty", "initial_moves": [], "seed": 41,
                })
                ready = await receive()
                await send({
                    "type": "YOUR_TURN", "game_id": "e" * 32, "turn": 1,
                    "board_state": board.snapshot(), "remain_ms": 1500,
                })
                move = await receive()
                await send({
                    "type": "GAME_OVER", "game_id": "e" * 32, "outcome": "ABORTED",
                    "winner": None, "reason": "TEST", "final_board": board.snapshot(),
                    "winning_line": [],
                })
                observed.set_result((reg, ready, move))
            except Exception as exc:
                observed.set_exception(exc)
            finally:
                writer.close()
                await writer.wait_closed()

        server = await asyncio.start_server(referee, "127.0.0.1", 0)
        async with server:
            port = server.sockets[0].getsockname()[1]
            await asyncio.wait_for(
                run_client("127.0.0.1", port, "cpp-test", "cpp_enhanced", depth=4, pvs=True),
                5,
            )
        reg, ready, move = observed.result()
        self.assertEqual(reg["algo_tag"], "cpp_enhanced")
        self.assertEqual(ready["type"], "READY")
        self.assertEqual((move["x"], move["y"]), (7, 7))


if __name__ == "__main__":
    unittest.main()
