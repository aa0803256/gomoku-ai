import asyncio
import json
import unittest

from gomoku.board import Board
from gomoku.protocol import FrameTooLong, ProtocolError, read_frame, validate_client


class BoardTests(unittest.TestCase):
    def test_four_directions_and_undo(self):
        for dx, dy in ((1, 0), (0, 1), (1, 1), (1, -1)):
            with self.subTest(direction=(dx, dy)):
                board = Board()
                for index in range(6):
                    board.play(4 + dx * index, 8 + dy * index, 1)
                self.assertEqual(len(board.winning_line(4 + 4 * dx, 8 + 4 * dy)), 6)
                board.undo()
                self.assertEqual(board.empty_count, 220)
                self.assertEqual(len(board.winning_line(4 + 4 * dx, 8 + 4 * dy)), 5)

    def test_opening_and_input_bounds(self):
        board = Board.from_opening([{"x": 7, "y": 7}])
        self.assertEqual((board.turn, board.color), (2, 2))
        for opening in ([{"x": 7, "y": 7}] * 2, [{"x": -1, "y": 7}]):
            with self.assertRaises(ValueError):
                Board.from_opening(opening)
        with self.assertRaises(ValueError):
            board.play(True, 2, 2)

    def test_snapshot_is_detached(self):
        board = Board()
        snapshot = board.snapshot()
        board.play(7, 7, 1)
        self.assertEqual(snapshot[7][7], 0)


class ProtocolTests(unittest.IsolatedAsyncioTestCase):
    async def test_split_and_coalesced_frames(self):
        reader = asyncio.StreamReader(limit=8192)
        reader.feed_data(b'{"type":')
        task = asyncio.create_task(read_frame(reader))
        await asyncio.sleep(0)
        self.assertFalse(task.done())
        reader.feed_data(b'"READY"}\r\n{"type":"MOVE"}\n')
        self.assertEqual((await task)["type"], "READY")
        self.assertEqual((await read_frame(reader))["type"], "MOVE")

    async def test_invalid_and_oversize_frames(self):
        reader = asyncio.StreamReader(limit=8192)
        reader.feed_data(b'{"type":"READY","type":"MOVE"}\n' + b"x" * 8193)
        with self.assertRaises(ProtocolError):
            await read_frame(reader)
        with self.assertRaises(FrameTooLong):
            await read_frame(reader)

    def test_bool_coordinate_and_optional_telemetry(self):
        packet = json.loads('{"type":"MOVE","game_id":"' + "a" * 32
                            + '","turn":1,"x":true,"y":7}')
        with self.assertRaises(ProtocolError):
            validate_client(packet)
        packet.update(x=7, telemetry={"elapsed_ms": False})
        self.assertNotIn("telemetry", validate_client(packet))
        packet.update(telemetry={"vcf": 1})
        self.assertEqual(validate_client(packet)["telemetry"], {"vcf": 1})
        packet.update(telemetry={"vcf": True})
        self.assertNotIn("telemetry", validate_client(packet))

    def test_ready_keeps_only_fields_that_can_be_sent_back(self):
        game_id = "a" * 32
        incoming = {"type": "READY", "game_id": game_id, "turn": float("inf")}
        self.assertEqual(validate_client(incoming), {"type": "READY", "game_id": game_id})
