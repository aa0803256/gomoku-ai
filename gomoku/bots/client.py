"""TCP adapter shared by the standalone AI players."""

import asyncio
import logging
import os
import time
from dataclasses import dataclass

from ..board import SIZE, Board
from ..protocol import FRAME_LIMIT, VERSION, ProtocolError, encode_frame, read_frame, valid_id
from . import create_engine, engine_config
from .common import MoveDecision, fallback_move


LOGGER = logging.getLogger(__name__)
CLIENT_VERSION = '1.2'


@dataclass(frozen=True, slots=True)
class Game:
    id: str
    color: int


def _initialize_game(engine, message):
    game_id, color = message.get('game_id'), message.get('color')
    seed = message.get('seed')
    if (not valid_id(game_id) or type(color) is not int or color not in (1, 2)
            or type(seed) is not int or not 0 <= seed <= 0xFFFFFFFF
            or message.get('board_size') != SIZE or message.get('rule') != 'freestyle'):
        raise ProtocolError("主控发来了不支持的起局参数")
    try:
        Board.from_opening(message.get('initial_moves'))
    except ValueError as error:
        raise ProtocolError("主控发来了无效的预置开局") from error
    engine.start_game(seed)
    return Game(game_id, color)


def _reserve_ms(engine, remain_ms):
    if getattr(engine, "adaptive", False):
        return min(120, 13 + remain_ms * .045)
    return min(200, max(10, remain_ms / 10))


def _choose_move(engine, board, color, received_at, remain_ms):
    backup = fallback_move(board)
    if backup is None:
        raise ProtocolError("满盘后收到落子请求")
    deadline = received_at + (remain_ms - _reserve_ms(engine, remain_ms)) / 1_000
    correctness = getattr(engine, "correctness", False)
    if time.monotonic() < deadline or correctness:
        try:
            if getattr(engine, "_timing", False):
                started = time.perf_counter_ns()
                try:
                    result = engine.choose_move(board, color, deadline)
                finally:
                    engine._duration_us = (time.perf_counter_ns() - started) // 1000
            else:
                result = engine.choose_move(board, color, deadline)
            if result is not None and board.legal(result.x, result.y):
                return result
            LOGGER.warning("引擎返回了无效坐标，使用备用落点")
        except Exception:
            LOGGER.exception("搜索异常，使用备用落点")
    if correctness:
        return MoveDecision(*backup, tactic="unknown", reason="legal_fallback")
    return MoveDecision(*backup)


async def _send(writer, packet):
    writer.write(encode_frame(packet))
    await writer.drain()


async def run_client(host, port, name, algorithm, *, depth=None, simulations=None, vcf=False,
                     ordering=None, rollout='random', pvs=False, telemetry_mode='basic',
                     profile='baseline', **candidate_settings):
    engine = create_engine(algorithm, depth=depth, simulations=simulations, vcf=vcf,
                           ordering=ordering, rollout=rollout, pvs=pvs, profile=profile,
                           **candidate_settings)
    collect_timing = algorithm != "cpp_enhanced" and os.getenv("GOMOKU_TIMING") == "1"
    if algorithm != 'cpp_enhanced':
        engine._timing = collect_timing
        engine.trace = telemetry_mode == 'full'
    reader, writer = await asyncio.open_connection(host, port, limit=FRAME_LIMIT + 1)
    game = None
    try:
        hello = {'type': 'REGISTER', 'protocol_version': VERSION, 'name': name,
                 'algo_tag': algorithm, 'version': CLIENT_VERSION,
                 'config': engine_config(engine, profile, telemetry_mode)}
        if telemetry_mode == "full":
            hello["progress"] = True
        await _send(writer, hello)
        registration = await read_frame(reader)
        if registration.get('type') == 'ERROR':
            raise ProtocolError(registration.get('message', '注册失败'))
        if (registration.get('type') != 'REGISTERED'
                or type(registration.get('protocol_version')) is not int
                or registration.get('protocol_version') != VERSION
                or not valid_id(registration.get('player_id'))):
            raise ProtocolError("主控未返回有效的注册确认")
        LOGGER.info("%s 已注册到 %s:%s，算法 %s", name, host, port, algorithm)

        while True:
            try:
                message = await read_frame(reader)
            except asyncio.IncompleteReadError as error:
                if error.partial:
                    raise ProtocolError("主控在半帧时断开连接") from error
                return
            received_ns = time.perf_counter_ns() if collect_timing else 0
            received_at = time.monotonic()
            kind = message.get('type')
            if kind == 'GAME_START':
                game = _initialize_game(engine, message)
                await _send(writer, {'type': 'READY', 'game_id': game.id})
                LOGGER.info("对局 %s 开始，执%s", game.id, '黑' if game.color == 1 else '白')
            elif kind == 'YOUR_TURN' and game is not None and message.get('game_id') == game.id:
                remain_ms, turn = message.get('remain_ms'), message.get('turn')
                if type(remain_ms) is not int or remain_ms < 0 or type(turn) is not int:
                    raise ProtocolError("主控发来了无效的回合或时间预算")
                cells = message.get('board_state')
                if not isinstance(cells, list) or any(not isinstance(row, list) for row in cells):
                    raise ProtocolError("主控发来了无效的棋盘形状")
                try:
                    board = Board(cells)
                except ValueError as error:
                    raise ProtocolError("主控发来了无效的棋盘快照") from error
                if collect_timing:
                    engine._duration_us = 0
                if (telemetry_mode == "full" and registration.get("progress") is True
                        and algorithm in ("mcts", "alphabeta", "enhanced")):
                    loop = asyncio.get_running_loop()
                    next_update = received_at + 0.25

                    def progress(build):
                        nonlocal next_update
                        now = time.monotonic()
                        if now >= next_update:
                            next_update = now + 0.25
                            frame = encode_frame({"type": "THINK", "game_id": game.id,
                                                  "turn": turn, "analysis": build()})
                            loop.call_soon_threadsafe(writer.write, frame)

                    engine.progress = progress
                    decision = await asyncio.to_thread(_choose_move, engine, board, game.color,
                                                       received_at, remain_ms)
                else:
                    decision = _choose_move(engine, board, game.color, received_at, remain_ms)
                packet = {'type': 'MOVE', 'game_id': game.id, 'turn': turn,
                          'x': decision.x, 'y': decision.y}
                if telemetry_mode != 'off':
                    packet['telemetry'] = decision.telemetry()
                    elapsed = time.monotonic() - received_at
                    packet["telemetry"]["elapsed_ms"] = int(elapsed * 1_000)
                    if decision.guard is not None or getattr(engine, "adaptive", False):
                        engine_deadline_ms = remain_ms - _reserve_ms(engine, remain_ms)
                        packet["telemetry"]["search_clock"] = {
                            "engine_deadline_us": round(engine_deadline_ms * 1000),
                            "engine_headroom_us": round(engine_deadline_ms * 1000 - elapsed * 1e6),
                        }
                if collect_timing:
                    ready = time.perf_counter_ns()
                    wire = encode_frame(packet)
                    encoded = time.perf_counter_ns()
                    writer.write(wire)
                    await writer.drain()
                    sent = time.perf_counter_ns()
                    LOGGER.warning("TIMING %s %d %d %d %d %d %d %d %d", game.id, turn,
                                   (ready - received_ns) // 1000, (encoded - ready) // 1000,
                                   (sent - encoded) // 1000, len(wire), engine._duration_us,
                                   received_ns, encoded)
                else:
                    await _send(writer, packet)
            elif kind == 'GAME_OVER' and game is not None and message.get('game_id') == game.id:
                LOGGER.info("对局 %s 结束，%s", game.id, message.get('reason'))
                game = None
            elif kind == 'ERROR':
                LOGGER.warning("主控拒绝消息：%s %s", message.get('code'), message.get('message'))
    finally:
        close = getattr(engine, 'close', None)
        if close is not None:
            close()
        writer.close()
        await writer.wait_closed()
