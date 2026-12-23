"""Read-only, bounded replay analysis in a short-lived worker process."""

import asyncio
import json
import os
import subprocess
import sys
import time
from collections import OrderedDict
from contextlib import suppress

from .board import Board, SIZE
from .service import ServiceError


def position_from_moves(moves):
    if not isinstance(moves, list) or len(moves) >= SIZE * SIZE:
        raise ValueError("需要未终局的合法棋步列表")
    return Board.from_opening(moves)


def analyze(board):
    from .bots import create_engine

    rows = []
    for tag, settings, budget in (("greedy", {}, 150), ("mcts", {"simulations": 128}, 450),
                                  ("alphabeta", {"depth": 3}, 450)):
        engine = create_engine(tag, **settings)
        engine.trace = True
        engine.start_game(83)
        start = time.monotonic()
        decision = engine.choose_move(Board(board.cells), board.color, start + budget / 1_000)
        if decision is None or not board.legal(decision.x, decision.y):
            continue
        rows.append({"algorithm": tag, "x": decision.x, "y": decision.y,
                     "elapsed_ms": int((time.monotonic() - start) * 1000), "budget_ms": budget,
                     "telemetry": decision.telemetry()})
    return rows


class ReplayAnalysis:
    def __init__(self):
        self.cache = OrderedDict()
        self.running = False

    async def run(self, moves):
        try:
            board = position_from_moves(moves)
        except (ValueError, TypeError) as error:
            raise ServiceError(400, "INVALID_REPLAY_POSITION", str(error)) from error
        key = tuple(cell for row in board.cells for cell in row)
        if key in self.cache:
            self.cache.move_to_end(key)
            return self.cache[key]
        if self.running:
            raise ServiceError(429, "REPLAY_ANALYSIS_BUSY", "正在重分析另一局面，请稍后重试。")
        self.running = True
        try:
            options = {"creationflags": subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS} if sys.platform == "win32" else {}
            worker = await asyncio.create_subprocess_exec(
                sys.executable, "-X", "utf8", "-B", "-m", "gomoku.replay_analysis",
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE, **options,
            )
            try:
                output, _ = await asyncio.wait_for(worker.communicate(json.dumps(moves).encode()), 4)
            except TimeoutError as error:
                raise ServiceError(504, "REPLAY_ANALYSIS_TIMEOUT", "离线重分析达到进程时限。") from error
            finally:
                if worker.returncode is None:
                    with suppress(ProcessLookupError):
                        worker.kill()
                    await worker.wait()
            if worker.returncode:
                raise ServiceError(503, "REPLAY_ANALYSIS_FAILED", "离线分析进程执行失败。")
            rows = json.loads(output)
            self.cache[key] = rows
            if len(self.cache) > 24:
                self.cache.popitem(last=False)
            return rows
        finally:
            self.running = False


if __name__ == "__main__":
    if hasattr(os, "nice"):
        with suppress(OSError):
            os.nice(10)
    print(json.dumps(analyze(position_from_moves(json.load(sys.stdin)))))

