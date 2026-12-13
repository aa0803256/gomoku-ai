"""TCP adapter shared by the standalone AI players."""

import asyncio
import logging
import time
from dataclasses import dataclass

from ..board import SIZE, Board
from ..protocol import FRAME_LIMIT, VERSION, ProtocolError, encode_frame, read_frame, valid_id
from . import create_engine
from .common import MoveDecision, fallback_move


LOGGER = logging.getLogger(__name__)
CLIENT_VERSION = '1.0'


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


def _choose_move(engine, board, color, received_at, remain_ms):
    backup = fallback_move(board)
    if backup is None:
        raise ProtocolError("满盘后收到落子请求")
    reserve_ms = min(200, max(10, remain_ms / 10))
    deadline = received_at + (remain_ms - reserve_ms) / 1_000
    if time.monotonic() < deadline:
        try:
            result = engine.choose_move(board, color, deadline)
            if result is not None and board.legal(result.x, result.y):
                return result
            LOGGER.warning("引擎返回了无效坐标，使用备用落点")
        except Exception:
            LOGGER.exception("搜索异常，使用备用落点")
    return MoveDecision(*backup)


async def _send(writer, packet):
    writer.write(encode_frame(packet))
    await writer.drain()


async def run_client(host, port, name, algorithm, *, depth=None, simulations=None, vcf=False,
                     ordering='contiguous', rollout='random', pvs=False):
    engine = create_engine(algorithm, depth=depth, simulations=simulations, vcf=vcf,
                           ordering=ordering, rollout=rollout, pvs=pvs)
    reader, writer = await asyncio.open_connection(host, port, limit=FRAME_LIMIT + 1)
    game = None
    try:
        await _send(writer, {'type': 'REGISTER', 'protocol_version': VERSION, 'name': name,
                             'algo_tag': algorithm, 'version': CLIENT_VERSION})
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
                decision = _choose_move(engine, board, game.color, received_at, remain_ms)
                telemetry = decision.telemetry()
                telemetry['elapsed_ms'] = int((time.monotonic() - received_at) * 1_000)
                await _send(writer, {'type': 'MOVE', 'game_id': game.id, 'turn': turn,
                                     'x': decision.x, 'y': decision.y, 'telemetry': telemetry})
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
