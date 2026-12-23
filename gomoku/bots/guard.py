"""Bounded root verification. Only a forced reply can exclude a move."""
import time

from .common import SearchExpired
from .tactics import reply_risk
from .vcf import find_vcf


def verify(engine, board, color, deadline, moves):
    start = time.monotonic()
    measured_at = time.perf_counter_ns()
    budget = min(.120, max(0, deadline-start)*.30)
    end = start + budget
    risk_end = start + budget * (.6 if engine.opponent_vcf else 1)
    rows = [[x, y, -1, "skip", 0, []] for x, y in moves[:32]]
    lost = set()
    if engine.guard != "off":
        for i, row in enumerate(rows):
            if i >= 4 and (engine.guard == "static" or not lost):
                break
            if time.monotonic() >= risk_end:
                break
            try:
                row[2] = reply_risk(board, moves[i], color, risk_end)
            except SearchExpired:
                row[2] = -2
                break
            if row[2] >= 2:
                lost.add(moves[i])
    split_ns = time.perf_counter_ns()
    if engine.opponent_vcf:
        for i, row in enumerate(rows):
            before = time.monotonic()
            if before >= end:
                break
            if moves[i] in lost:
                continue
            measured_vcf = time.perf_counter_ns()
            status = {"track": True}
            board.play(*moves[i], color)
            try:
                proof = find_vcf(board, 3-color, min(end, before+.006),
                                 max_attacks=3, path=row[5], status=status)
            finally:
                board.undo()
            row[3] = "limit" if status.get("limit") == 3 and not proof and status["status"] != "timeout" else status["status"]
            row[4] = (time.perf_counter_ns() - measured_vcf) // 1000
            if proof:
                lost.add(moves[i])
    remaining = [m for m in moves if m not in lost]
    return remaining or moves, dict(rows=rows, excluded=len(lost) if remaining else 0,
                                    risk_us=(split_ns - measured_at) // 1000, budget_us=int(budget*1e6),
                                    total_us=(time.perf_counter_ns() - measured_at) // 1000)
