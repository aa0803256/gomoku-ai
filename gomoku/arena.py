"""TCP player connections and the single-writer referee for one active game."""

import asyncio
from time import perf_counter_ns
from dataclasses import dataclass
from datetime import datetime, timezone
from uuid import uuid4

from .board import SIZE, Board
from .protocol import (FRAME_LIMIT, VERSION, FrameTooLong, ProtocolError,
                       encode_frame, read_received, valid_id, validate_client)

@dataclass
class Peer:
    metadata: dict
    writer: asyncio.StreamWriter
    online: bool = True
    drain_task: asyncio.Task | None = None
    progress: bool = False

    @property
    def id(self):
        return self.metadata["player_id"]


@dataclass(frozen=True)
class Event:
    kind: str
    at: float
    peer_id: str | None = None
    packet: dict | None = None


class Arena:
    def __init__(self, ready_timeout=5.0, registration_timeout=5.0, *, timing=None):
        self._timing = timing
        self.ready_timeout = ready_timeout
        self.registration_timeout = registration_timeout
        self._peers = {}
        self._connections = set()
        self._drainers = set()
        self.active = None
        self.on_players_changed = lambda: None

    def players(self):
        return [dict(peer.metadata, online=peer.online) for peer in self._peers.values()]

    async def listen(self, host, port):
        return await asyncio.start_server(self.handle_client, host, port, limit=FRAME_LIMIT)

    async def handle_client(self, reader, writer):
        self._connections.add(writer)
        peer = None
        try:
            async with asyncio.timeout(self.registration_timeout):
                peer = await self._register(reader, writer)
            if peer is None:
                return
            while peer.online:
                try:
                    frame_ns = None

                    def stamp():
                        nonlocal frame_ns
                        frame_ns = perf_counter_ns()

                    packet, at = await read_received(reader, on_frame=stamp if self._timing is not None else None)
                    if frame_ns is not None and packet.get("type") == "MOVE":
                        game_id, turn = packet.get("game_id"), packet.get("turn")
                        if valid_id(game_id) and type(turn) is int and (game_id, turn) in self._timing:
                            self._timing[game_id, turn].setdefault("frame_ns", frame_ns)
                    packet = validate_client(packet)
                except FrameTooLong:
                    break
                except ProtocolError as error:
                    self._error(peer, "BAD_MESSAGE", str(error))
                    continue
                self._dispatch(peer, packet, at)
        except (asyncio.IncompleteReadError, ConnectionError, OSError, TimeoutError):
            pass
        finally:
            self._connections.discard(writer)
            if peer is not None:
                self._disconnect(peer)
            writer.close()
            try:
                await asyncio.wait_for(writer.wait_closed(), 1)
            except (OSError, TimeoutError):
                pass

    async def _register(self, reader, writer):
        while True:
            try:
                packet, _ = await read_received(reader)
                if packet.get("type") != "REGISTER":
                    writer.write(encode_frame({"type": "ERROR", "code": "NOT_REGISTERED",
                                               "message": "请先注册选手"}))
                    try:
                        await writer.drain()
                    except (OSError, ConnectionError):
                        pass
                    return None
                packet = validate_client(packet)
            except FrameTooLong:
                return None
            except ProtocolError as error:
                writer.write(encode_frame({"type": "ERROR", "code": "BAD_MESSAGE",
                                           "message": str(error)}))
                await writer.drain()
                continue
            break
        if packet["protocol_version"] != VERSION:
            writer.write(encode_frame({"type": "ERROR", "code": "UNSUPPORTED_VERSION",
                                       "message": "支持的协议版本为 1"}))
            try:
                await writer.drain()
            except (OSError, ConnectionError):
                pass
            return None
        metadata = {key: packet[key].strip() for key in ("name", "algo_tag", "version")}
        metadata["player_id"] = uuid4().hex
        if isinstance(packet.get("config"), dict):
            metadata["config"] = {
                k: v for k, v in packet["config"].items()
                if k in ("depth", "simulations", "ordering", "rollout", "vcf", "pvs", "profile",
                         "candidate_policy", "candidate_radius", "candidate_limit", "reserve_limit",
                         "composite_scoring", "reply_check", "telemetry", "candidate_scope",
                         "expansion", "rollout_plies", "rollout_sample", "rollout_cutoff",
                         "vcf_attacks", "vcf_ms", "root_proof", "guard", "opponent_vcf", "adaptive", "fast_order")
                and (v is None or type(v) in (int, bool, str) and len(str(v)) <= 32)
            }
        peer = Peer(metadata, writer, progress=packet.get("progress") is True and "config" in metadata)
        self._peers[peer.id] = peer
        self.send(peer, {"type": "REGISTERED", "protocol_version": VERSION,
                         "player_id": peer.id, **({"progress": True} if peer.progress else {})})
        self.on_players_changed()
        return peer

    def _dispatch(self, peer, packet, at):
        if packet["type"] == "REGISTER":
            self._error(peer, "ALREADY_REGISTERED", "当前连接已经注册")
        elif (self.active is None or peer.id not in self.active.sides
              or packet["game_id"] != self.active.id
              or self.active.result is not None):
            self._error(peer, "OUT_OF_STATE", "消息与当前棋局不匹配", packet)
        elif packet["type"] == "THINK":
            game = self.active
            if (peer.progress and game.phase == "WAIT_MOVE" and peer.id == game.current
                    and game.deadline is not None and packet["turn"] == game.board.turn
                    and game.next_progress <= at < game.deadline):
                game.next_progress = at + 0.20
                if len(game.frames) < 32:
                    game.frames.append({"turn": packet["turn"],
                                        "elapsed_ms": int((at - game.turn_start) * 1000),
                                        "analysis": packet["analysis"]})
                game.publish(packet["analysis"])
        else:
            self.active.events.put_nowait(Event(packet["type"], at, peer.id, packet))

    def _error(self, peer, code, message, packet=None):
        if not peer.online:
            return
        error = {"type": "ERROR", "code": code, "message": message}
        if packet:
            if valid_id(packet.get("game_id")):
                error["game_id"] = packet["game_id"]
            turn = packet.get("turn")
            if type(turn) is int and 1 <= turn <= SIZE * SIZE:
                error["turn"] = turn
        self.send(peer, error)

    def send(self, peer, packet):
        if not peer.online:
            return False
        try:
            peer.writer.write(encode_frame(packet))
        except (OSError, RuntimeError):
            self._disconnect(peer)
            return False
        if peer.drain_task is None or peer.drain_task.done():
            peer.drain_task = asyncio.create_task(self._drain(peer))
            self._drainers.add(peer.drain_task)
            peer.drain_task.add_done_callback(self._drainers.discard)
        return True

    async def _drain(self, peer):
        try:
            await asyncio.wait_for(peer.writer.drain(), 1)
        except (OSError, TimeoutError, RuntimeError):
            self._disconnect(peer)

    def _disconnect(self, peer):
        if not peer.online:
            return
        peer.online = False
        peer.writer.close()
        if self.active is not None and peer.id in self.active.sides:
            at = asyncio.get_running_loop().time()
            self.active.events.put_nowait(Event("disconnect", at, peer.id))
        self.on_players_changed()

    async def play(self, fixture, opening, timeout_ms, on_snapshot):
        if self.active is not None:
            raise RuntimeError("主控已有活动对局")
        match = _Match(self, fixture, opening, timeout_ms, on_snapshot)
        self.active = match
        try:
            return await match.run()
        finally:
            self.active = None

    def submit_human(self, game_id, turn, x, y, *, resign=False):
        match = self.active
        if match is None or match.id != game_id or match.human_id is None:
            return False
        return match.submit_human(turn, x, y, resign)

    async def close(self):
        writers = list(self._connections)
        for peer in self._peers.values():
            self._disconnect(peer)
        for writer in writers:
            writer.close()
        if writers:
            await asyncio.gather(*(self._wait_closed(writer) for writer in writers))
        if self._drainers:
            await asyncio.gather(*list(self._drainers), return_exceptions=True)

    @staticmethod
    async def _wait_closed(writer):
        try:
            await asyncio.wait_for(writer.wait_closed(), 1)
        except (OSError, TimeoutError):
            pass


class _Match:
    def __init__(self, arena, fixture, opening, timeout_ms, on_snapshot):
        self.arena = arena
        self.fixture = fixture
        self.next_progress = 0
        self.started_at = datetime.now(timezone.utc).isoformat()
        self.id = fixture["game_id"]
        self.opening = opening
        self.board = Board.from_opening(opening["initial_moves"])
        self.timeout_ms = timeout_ms
        self.on_snapshot = on_snapshot
        self.loop = asyncio.get_running_loop()
        self.sides = (fixture["black_id"], fixture["white_id"])
        self.peers = {player_id: arena._peers.get(player_id) for player_id in self.sides}
        self.events = asyncio.Queue()
        self.started = set()
        self.moves = []
        self.phase = "WAIT_READY"
        self.result = None
        self.human_id = fixture.get("human_id")
        self.turn_pending = False
        self.deadline = None
        self.resignation_pending = False

    def submit_human(self, turn, x, y, resign):
        if self.phase != "WAIT_MOVE" or self.resignation_pending:
            return False
        now = self.loop.time()
        if resign:
            self.resignation_pending = True
            self.events.put_nowait(Event("resign", now, self.human_id))
            return True
        if (self.current != self.human_id or self.turn_pending or type(turn) is not int
                or turn != self.board.turn or not self.board.legal(x, y)):
            return False
        self.turn_pending = True
        self.events.put_nowait(Event("MOVE", now, self.human_id, {"turn": turn, "x": x, "y": y}))
        return True

    @property
    def current(self):
        return self.sides[self.board.color - 1]

    async def run(self):
        online = {player_id for player_id, peer in self.peers.items() if peer and peer.online}
        if self.human_id is not None:
            online.add(self.human_id)
        if len(online) == 1:
            self.finish(next(iter(online)), "ABSENT")
        elif not online:
            self.finish(None, "BOTH_ABSENT")
        else:
            await self._ready()
            if self.result is None:
                self.phase = "WAIT_MOVE"
            while self.result is None:
                await self._turn()
        return self.record()

    def _send(self, player_id, kind, **fields):
        peer = self.peers[player_id]
        return peer is not None and self.arena.send(
            peer, {"type": kind, "game_id": self.id, **fields})

    def _reject(self, event):
        peer = self.peers.get(event.peer_id)
        if peer is not None:
            self.arena._error(peer, "OUT_OF_STATE", "消息与当前回合不匹配", event.packet)

    async def _next_event(self, deadline):
        ticket = object()
        packet = {"ticket": ticket}
        current_time = self.loop.time()
        if deadline is None:
            timer = None
        elif current_time >= deadline:
            self.events.put_nowait(Event("clock", current_time, packet=packet))
            timer = None
        else:
            timer = self.loop.call_at(deadline, self._tick, packet)
        try:
            while True:
                event = await self.events.get()
                if event.kind != "clock":
                    return event
                if event.packet["ticket"] is ticket:
                    if event.at >= deadline:
                        return event
                    timer = self.loop.call_at(deadline, self._tick, packet)
        finally:
            if timer is not None:
                timer.cancel()

    def _tick(self, packet):
        self.events.put_nowait(Event("clock", self.loop.time(), packet=packet))

    async def _ready(self):
        available = set()
        for color, player_id in enumerate(self.sides, start=1):
            if player_id == self.human_id:
                continue
            if self._send(player_id, "GAME_START", color=color, board_size=SIZE,
                          rule="freestyle", timeout_ms=self.timeout_ms,
                          opening_id=self.opening["opening_id"],
                          initial_moves=self.opening["initial_moves"],
                          seed=self.fixture["seeds"][player_id]):
                self.started.add(player_id)
                available.add(player_id)
        deadline = self.loop.time() + self.arena.ready_timeout
        self.publish()
        ready = {self.human_id} if self.human_id else set()
        if self.human_id:
            available.add(self.human_id)
        while available:
            event = await self._next_event(deadline)
            if event.kind == "clock" or event.at >= deadline:
                break
            if event.kind == "disconnect":
                available.discard(event.peer_id)
                ready.discard(event.peer_id)
            elif event.kind == "READY" and event.peer_id in available:
                ready.add(event.peer_id)
                if len(ready) == 2:
                    return
            else:
                self._reject(event)
        if len(ready) == 1:
            self.finish(next(iter(ready)), "START_TIMEOUT" if len(available) == 2 else "DISCONNECT")
        else:
            self.finish(None, "NO_READY")

    async def _turn(self):
        turn = self.board.turn
        current = self.current
        other = self.sides[2 - self.board.color]
        started_at = self.loop.time()
        self.turn_start = self.next_progress = started_at
        self.frames = []
        self.turn_pending = False
        human_turn = current == self.human_id
        self.deadline = None if human_turn else started_at + self.timeout_ms / 1000
        if not human_turn and self.arena._timing is not None:
            self.arena._timing[self.id, turn] = {"request_ns": perf_counter_ns()}
        if human_turn or self._send(current, "YOUR_TURN", turn=turn,
                                    board_state=self.board.snapshot(), remain_ms=self.timeout_ms):
            self.publish()
        # A failed write or a peer already offline has a disconnect in the FIFO.
        # An earlier queued disconnect can belong to the other player.
        while True:
            event = await self._next_event(self.deadline)
            if event.kind == "clock" or (self.deadline is not None and event.at >= self.deadline):
                self.finish(other, "MOVE_TIMEOUT")
                return
            if event.kind == "disconnect":
                self.finish(next(player for player in self.sides if player != event.peer_id),
                            "DISCONNECT")
                return
            if event.kind == "resign":
                self.finish(next(player for player in self.sides if player != self.human_id),
                            "RESIGN")
                return
            if (event.kind != "MOVE" or event.peer_id != current or event.at < started_at
                    or event.packet["turn"] != turn):
                self._reject(event)
                continue
            x, y = event.packet["x"], event.packet["y"]
            if not self.board.legal(x, y):
                self.finish(other, "ILLEGAL_MOVE")
                return
            self.board.play(x, y, self.board.color)
            move = dict(self.board.move_stack[-1],
                        elapsed_ms=max(0, int((event.at - started_at) * 1000)))
            if "telemetry" in event.packet:
                move["telemetry"] = event.packet["telemetry"]
            if self.frames:
                move["snapshots"] = self.frames
            self.moves.append(move)
            line = self.board.winning_line(x, y)
            if line:
                self.finish(current, "FIVE", line)
            elif self.board.empty_count == 0:
                self.finish(None, "BOARD_FULL")
            return

    def finish(self, winner, reason, line=None):
        outcome = {"BOARD_FULL": "DRAW"}.get(reason, "NO_CONTEST")
        if winner is not None:
            outcome = "BLACK_WIN" if winner == self.sides[0] else "WHITE_WIN"
        self.result = {"outcome": outcome, "winner": winner, "reason": reason,
                       "winning_line": line or [], "finished_at": datetime.now(timezone.utc).isoformat()}
        self.phase = "FINISHED"
        for player_id in self.started:
            self._send(player_id, "GAME_OVER", final_board=self.board.snapshot(), **self.result)
        self.publish()

    def publish(self, progress=None):
        self.on_snapshot({
            **({"progress": progress} if progress else {}),
            "game_id": self.id, "phase": self.phase, "black_id": self.sides[0],
            "white_id": self.sides[1], "turn": None if self.result else self.board.turn,
            "current_player_id": None if self.result else self.current,
            "board_state": self.board.snapshot(),
            "initial_moves": self.opening["initial_moves"], "moves": self.moves.copy(),
            "move_history": [dict(move) for move in self.board.move_stack],
            "last_move": ((self.moves or self.board.move_stack)[-1]
                          if self.board.move_stack else None),
            "result": self.result,
            "human_id": self.human_id,
            "deadline": self.deadline if self.phase == "WAIT_MOVE" else None,
        })

    def record(self):
        black, white = self.sides
        return {
            "schema_version": 1, "game_id": self.id, "started_at": self.started_at,
            "final_board": self.board.snapshot(),
            "elapsed_by_color_ms": {
                side: sum(m["elapsed_ms"] for m in self.moves if m["color"] == color)
                for color, side in enumerate(("black", "white"), 1)
            },
            "tournament_id": self.fixture["tournament_id"], "sequence": self.fixture["sequence"],
            "black": self._metadata("black", black), "white": self._metadata("white", white),
            "opening_id": self.opening["opening_id"], "rule": "freestyle",
            "timeout_ms": self.timeout_ms, "initial_moves": self.opening["initial_moves"],
            "seeds": self.fixture["seeds"], "moves": self.moves, "result": self.result,
        }

    def _metadata(self, role, player_id):
        if role in self.fixture:
            return self.fixture[role]
        return self.peers[player_id].metadata
