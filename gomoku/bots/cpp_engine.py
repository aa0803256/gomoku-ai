"""Persistent C++17 search subprocess wrapper for EnhancedAlphaBeta."""

import atexit
import logging
from pathlib import Path
import queue
import subprocess
import sys
import threading
import time

from .common import MoveDecision, fallback_move


LOGGER = logging.getLogger(__name__)
PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_EXECUTABLE = (
    PROJECT_ROOT / "cpp" / ("gomoku_engine.exe" if sys.platform == "win32" else "gomoku_engine")
)


class CppEnhancedAlphaBeta:
    """Manage one persistent C++17 search subprocess over line-buffered stdin/stdout."""

    def __init__(self, depth=12, *, vcf=False, jump_ordering=False, pvs=False,
                 executable=None):
        self.depth = depth
        self.vcf = vcf
        self.jump_ordering = jump_ordering
        self.pvs = pvs
        self.executable = Path(executable) if executable is not None else DEFAULT_EXECUTABLE
        self._proc = None
        self._queue = None
        self._reader = None
        self._atexit_registered = False

    def _ensure_started(self):
        if self._proc is not None and self._proc.poll() is None:
            return
        self.close()
        if not self.executable.is_file():
            raise FileNotFoundError(
                f"未找到 C++17 引擎可执行文件：{self.executable}。"
                "请先运行 `python scripts/build_cpp.py` 编译。"
            )
        self._proc = subprocess.Popen(
            [str(self.executable)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        q = queue.Queue()
        self._queue = q
        stdout = self._proc.stdout

        def _pump():
            try:
                for line in stdout:
                    q.put(line.rstrip("\r\n"))
            except (OSError, ValueError):
                pass
            finally:
                q.put(None)

        self._reader = threading.Thread(target=_pump, daemon=True)
        self._reader.start()
        if not self._atexit_registered:
            atexit.register(self.close)
            self._atexit_registered = True

    def _kill_proc(self):
        proc = self._proc
        self._proc = None
        self._queue = None
        self._reader = None
        if proc is None:
            return
        try:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired):
            pass
        for stream in (proc.stdin, proc.stdout, proc.stderr):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass

    def close(self):
        proc = self._proc
        if proc is None:
            return
        if proc.poll() is None and proc.stdin is not None:
            try:
                proc.stdin.write("QUIT\n")
                proc.stdin.flush()
                proc.wait(timeout=1.5)
            except (OSError, ValueError, subprocess.TimeoutExpired):
                pass
        self._kill_proc()

    def _request(self, command, timeout_s):
        self._ensure_started()
        assert self._proc is not None and self._proc.stdin is not None
        self._proc.stdin.write(command + "\n")
        self._proc.stdin.flush()
        try:
            response = self._queue.get(timeout=timeout_s)
        except queue.Empty as exc:
            raise TimeoutError(f"C++ 引擎响应超时（>{timeout_s:.3f}s）") from exc
        if response is None:
            raise EOFError("C++ 引擎意外退出")
        return response

    def start_game(self, seed):
        try:
            reply = self._request(f"NEWGAME {int(seed)}", timeout_s=2.0)
            if reply != "OK":
                raise RuntimeError(f"NEWGAME 响应异常：{reply!r}")
        except Exception:
            LOGGER.exception("重置 C++ 引擎失败，准备重启子进程")
            self._kill_proc()

    def pid(self):
        return self._proc.pid if self._proc is not None and self._proc.poll() is None else None

    def choose_move(self, board, color, deadline):
        backup = fallback_move(board)
        if backup is None:
            return None
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return MoveDecision(*backup, nodes=0, depth=0, tt_hits=0)

        budget_ms = max(1, int(remaining * 1000))
        wait_timeout = remaining + min(0.12, max(0.05, remaining * 0.1))
        board_str = "".join(str(cell) for row in board.cells for cell in row)
        command = (
            f"SEARCH {int(color)} {int(self.depth)} {budget_ms} "
            f"{int(bool(self.jump_ordering))} {int(bool(self.vcf))} "
            f"{int(bool(self.pvs))} {board_str}"
        )
        try:
            reply = self._request(command, timeout_s=wait_timeout)
            parts = reply.split()
            if len(parts) != 8 or parts[0] != "MOVE":
                raise ValueError(f"非法引擎输出：{reply!r}")
            x = int(parts[1])
            y = int(parts[2])
            score = int(parts[3])
            depth = int(parts[4])
            nodes = int(parts[5])
            tt_hits = int(parts[6])
            vcf_hit = int(parts[7])
            if not board.legal(x, y):
                raise ValueError(f"C++ 引擎返回非法坐标：({x}, {y})")
            if vcf_hit:
                return MoveDecision(x, y, nodes=nodes, depth=None, score=score,
                                    tt_hits=None, vcf=1)
            return MoveDecision(x, y, nodes=nodes, depth=depth, score=score, tt_hits=tt_hits)
        except Exception:
            LOGGER.exception("C++ 引擎搜索失败或超时，已回收子进程并回退备用落点")
            self._kill_proc()
            return MoveDecision(*backup)
