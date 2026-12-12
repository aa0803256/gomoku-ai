import asyncio
import unittest
from uuid import uuid4

from gomoku.arena import Arena
from gomoku.protocol import encode_frame, read_frame


class ArenaTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.arena = Arena(ready_timeout=0.3)
        self.listener = await asyncio.start_server(self.arena.handle_client, "127.0.0.1", 0)
        self.port = self.listener.sockets[0].getsockname()[1]
        self.writers = []

    async def asyncTearDown(self):
        self.listener.close()
        await self.arena.close()
        await asyncio.wait_for(self.listener.wait_closed(), 2)
        for writer in self.writers:
            writer.close()
            await asyncio.wait_for(writer.wait_closed(), 2)

    async def register(self, name):
        reader, writer = await asyncio.open_connection("127.0.0.1", self.port)
        self.writers.append(writer)
        self.send(writer, type="REGISTER", protocol_version=1, name=name,
                  algo_tag="test", version="1")
        packet = await self.receive(reader, "REGISTERED")
        return reader, writer, packet["player_id"]

    @staticmethod
    def send(writer, **packet):
        writer.write(encode_frame(packet))

    async def receive(self, reader, expected):
        packet = await asyncio.wait_for(read_frame(reader), 2)
        self.assertEqual(packet["type"], expected, packet)
        return packet

    async def start_game(self, opening, timeout_ms=500):
        black, white = await self.register("黑"), await self.register("白")
        fixture = {"game_id": uuid4().hex, "tournament_id": uuid4().hex,
                   "sequence": 1, "black_id": black[2], "white_id": white[2],
                   "opening_id": "test", "seeds": {black[2]: 1, white[2]: 2}}
        snapshots = []
        task = asyncio.create_task(self.arena.play(
            fixture, {"opening_id": "test", "initial_moves": opening},
            timeout_ms, snapshots.append))
        for reader, writer, _ in (black, white):
            await self.receive(reader, "GAME_START")
            self.send(writer, type="READY", game_id=fixture["game_id"])
        return black, white, fixture["game_id"], task, snapshots

    async def test_seeded_opening_and_five(self):
        opening = [{"x": x, "y": y} for x in range(4) for y in (0, 2)]
        black, white, game_id, task, snapshots = await self.start_game(opening)
        turn = await self.receive(black[0], "YOUR_TURN")
        self.assertEqual(turn["turn"], 9)
        self.send(white[1], type="MOVE", game_id=game_id, turn=9, x=4, y=0)
        await self.receive(white[0], "ERROR")
        self.send(black[1], type="MOVE", game_id=game_id, turn=9, x=4, y=0)
        terminal = await self.receive(black[0], "GAME_OVER")
        self.assertEqual(terminal["winner"], black[2])
        self.assertEqual(terminal["reason"], "FIVE")
        record = await asyncio.wait_for(task, 2)
        self.assertEqual(len(record["moves"]), 1)
        self.assertEqual(sum(s["phase"] == "FINISHED" for s in snapshots), 1)

    async def test_wrong_turn_does_not_reset_timeout(self):
        black, white, game_id, task, _ = await self.start_game([], timeout_ms=80)
        await self.receive(black[0], "YOUR_TURN")
        self.send(black[1], type="MOVE", game_id=game_id, turn=2, x=7, y=7)
        await self.receive(black[0], "ERROR")
        record = await asyncio.wait_for(task, 2)
        self.assertEqual(record["result"]["reason"], "MOVE_TIMEOUT")
        self.assertEqual(record["result"]["winner"], white[2])
        self.assertEqual(record["moves"], [])

    async def test_human_white_uses_referee_without_inheriting_ai_clock(self):
        reader, writer, bot_id = await self.register("测试 AI")
        human = {"player_id": uuid4().hex, "name": "本地玩家",
                 "algo_tag": "human", "version": "1"}
        human_id = human["player_id"]
        game_id = uuid4().hex
        fixture = {
            "game_id": game_id, "tournament_id": uuid4().hex, "sequence": 1,
            "black_id": bot_id, "white_id": human_id, "white": human,
            "human_id": human_id, "seeds": {bot_id: 1},
        }
        snapshots = []
        task = asyncio.create_task(self.arena.play(
            fixture, {"opening_id": "empty", "initial_moves": []}, 150, snapshots.append))
        self.addCleanup(task.cancel)
        await self.receive(reader, "GAME_START")
        self.send(writer, type="READY", game_id=game_id)
        await self.receive(reader, "YOUR_TURN")
        self.assertIsNotNone(snapshots[-1]["deadline"])
        self.assertFalse(self.arena.submit_human(game_id, 1, 7, 7))
        self.send(writer, type="MOVE", game_id=game_id, turn=1, x=7, y=7)
        async with asyncio.timeout(2):
            while snapshots[-1]["current_player_id"] != human_id:
                await asyncio.sleep(0.005)
        self.assertIsNone(snapshots[-1]["deadline"])
        await asyncio.sleep(0.17)
        self.assertFalse(task.done())
        self.assertFalse(self.arena.submit_human(game_id, 1, 8, 7))
        self.assertFalse(self.arena.submit_human(game_id, 2, 7, 7))
        self.assertTrue(self.arena.submit_human(game_id, 2, 8, 7))
        self.assertFalse(self.arena.submit_human(game_id, 2, 9, 7))
        await self.receive(reader, "YOUR_TURN")
        self.assertTrue(self.arena.submit_human(game_id, None, None, None, resign=True))
        result = await self.receive(reader, "GAME_OVER")
        self.assertEqual(result["reason"], "RESIGN")
        record = await asyncio.wait_for(task, 2)
        self.assertEqual(record["white"], human)
        self.assertEqual([move["color"] for move in record["moves"]], [1, 2])

    async def test_disconnect_before_deadline(self):
        black, white, _, task, _ = await self.start_game([])
        await self.receive(black[0], "YOUR_TURN")
        white[1].close()
        await white[1].wait_closed()
        record = await asyncio.wait_for(task, 2)
        self.assertEqual(record["result"]["reason"], "DISCONNECT")
        self.assertEqual(record["result"]["winner"], black[2])

    async def test_turn_handoff_preserves_disconnect_order(self):
        black, white, game_id, task, _ = await self.start_game([])
        await self.receive(black[0], "YOUR_TURN")
        black_peer = self.arena._peers[black[2]]
        white_peer = self.arena._peers[white[2]]
        packet = {"type": "MOVE", "game_id": game_id, "turn": 1, "x": 7, "y": 7}
        self.arena._dispatch(black_peer, packet, asyncio.get_running_loop().time())
        self.arena._disconnect(black_peer)
        self.arena._disconnect(white_peer)
        record = await asyncio.wait_for(task, 2)
        self.assertEqual(len(record["moves"]), 1)
        self.assertEqual(record["result"]["reason"], "DISCONNECT")
        self.assertEqual(record["result"]["winner"], white[2])
