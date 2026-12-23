"""Framing and shape validation for the players' JSON line protocol."""

import asyncio
import json
import re

FRAME_LIMIT = 8192
VERSION = 1
ID_PATTERN = re.compile(r"[a-f0-9]{32}")
METRICS = ("elapsed_ms", "nodes", "depth", "simulations", "tt_hits", "vcf")
TACTICAL_REASONS = {
    "win": {"win", "tactical_fallback"},
    "block": {"block", "tactical_fallback"},
    "lost": {"unavoidable_loss", "tactical_fallback"},
    "clear": {"search", "legal_fallback", "proof", "reply_guard", "vcf"},
    "unknown": {"legal_fallback"},
}
ROLLOUT_METRICS = frozenset(("terminal_win", "terminal_loss", "proven_win", "proven_loss",
                             "draw", "estimated", "unresolved", "timeout"))


class ProtocolError(ValueError):
    pass


class FrameTooLong(ProtocolError):
    pass


def valid_id(value):
    return isinstance(value, str) and ID_PATTERN.fullmatch(value) is not None


def _unique_fields(items):
    result = {}
    for key, value in items:
        if key in result:
            raise ProtocolError("JSON 字段重复")
        result[key] = value
    return result


def _reject_constant(value):
    raise ProtocolError(f"JSON 数值无效：{value}")


async def read_received(reader, *, on_frame=None):
    try:
        raw = await reader.readuntil(b"\n")
    except asyncio.LimitOverrunError as error:
        raise FrameTooLong("报文超过 8 KiB") from error
    received_at = asyncio.get_running_loop().time()
    if on_frame is not None:
        on_frame()
    if len(raw) - 1 > FRAME_LIMIT:
        raise FrameTooLong("报文超过 8 KiB")
    try:
        message = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_fields,
                             parse_constant=_reject_constant)
    except (ValueError, RecursionError) as error:
        raise ProtocolError("无效的 UTF-8 JSON 对象") from error
    if not isinstance(message, dict):
        raise ProtocolError("报文必须为 JSON 对象")
    return message, received_at


async def read_frame(reader):
    message, _ = await read_received(reader)
    return message


def encode_frame(packet):
    raw = json.dumps(packet, ensure_ascii=False, allow_nan=False,
                     separators=(",", ":")).encode("utf-8")
    if len(raw) > FRAME_LIMIT:
        raise FrameTooLong("报文超过 8 KiB")
    return raw + b"\n"


def _metadata(value):
    if type(value) is not str or not value.strip() or len(value) > 128:
        return False
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def valid_analysis(data):
    # Bounded numeric traces. Ignore unknown extensions without rejecting a legal move.
    widths = {"greedy": 4, "mcts": 5, "samples": 4, "replies": 3, "wins": 3, "vcf_path": 2,
              "roots": 5, "cuts": 7, "pv": 2}
    if not isinstance(data, dict) or not data:
        return False
    for key, rows in data.items():
        if key in ("cutoffs", "evaluated", "nodes", "simulations", "depth"):
            if type(rows) is not int or not 0 <= rows <= 2**53 - 1:
                return False
            continue
        if key not in widths or not isinstance(rows, list) or len(rows) > 12:
            return False
        for row in rows:
            if (not isinstance(row, list) or len(row) != widths[key]
                    or any(type(n) is not int or abs(n) >= 2**53 for n in row)):
                return False
            coords = row[1:3] if key == "samples" else row[:4] if key == "cuts" else row[:2]
            if not all(0 <= n < 15 for n in coords):
                return False
    return True


def _move_observations(telemetry, metrics):
    tactical = telemetry.get("tactical")
    if isinstance(tactical, dict):
        state, reason = tactical.get("state"), tactical.get("reason")
        if (isinstance(state, str) and isinstance(reason, str)
                and reason in TACTICAL_REASONS.get(state, ())):
            metrics["tactical"] = {"state": state, "reason": reason}

    stats = telemetry.get("rollout_stats")
    if (isinstance(stats, dict) and ROLLOUT_METRICS == stats.keys()
            and all(type(n) is int and 0 <= n <= 2**53 - 1 for n in stats.values())
            and stats["timeout"] <= 1
            and sum(stats.values()) - stats["timeout"] == metrics.get("simulations")):
        metrics["rollout_stats"] = stats
    candidates = telemetry.get("candidates")
    if _valid_candidates(candidates):
        metrics["candidates"] = candidates
    clock = telemetry.get("search_clock")
    if (type(clock) is dict and clock.keys() == {"engine_deadline_us", "engine_headroom_us"}
            and all(type(v) is int and abs(v) < 2**53 for v in clock.values())
            and clock["engine_headroom_us"] <= clock["engine_deadline_us"]):
        metrics["search_clock"] = clock
    guard = telemetry.get("guard")
    if _valid_guard(guard):
        metrics["guard"] = guard
    probe = telemetry.get("vcf_probe")
    if (type(probe) is dict and probe.keys() == {"status", "elapsed_us"}
            and probe["status"] in ("proven", "unknown", "timeout", "skipped")
            and type(probe["elapsed_us"]) is int and 0 <= probe["elapsed_us"] <= 2**53 - 1
            and (probe["status"] != "proven" or metrics.get("vcf") == 1)):
        metrics["vcf_probe"] = probe
    trace = telemetry.get("mcts_trace")
    if _valid_mcts_trace(trace, metrics.get("simulations")):
        metrics["mcts_trace"] = trace


def _valid_mcts_trace(trace, simulations):
    if type(trace) is not dict or trace.keys() != {"depth", "roots"} or type(simulations) is not int:
        return False
    depth, rows = trace["depth"], trace["roots"]
    if type(depth) is not int or not 0 <= depth <= 225 or type(rows) is not list or len(rows) > 32:
        return False
    for row in rows:
        if type(row) is not list or len(row) != 6 or any(type(n) is not int for n in row):
            return False
        x, y, first, visits, reward, proof = row
        if (not 0 <= x < 15 or not 0 <= y < 15 or not 1 <= first <= simulations + 1
                or not 0 <= visits <= simulations or not -10000 <= reward <= 10000
                or proof and not first <= proof <= simulations):
            return False
    return len({tuple(row[:2]) for row in rows}) == len(rows) and all(
        left[2] < right[2] for left, right in zip(rows, rows[1:]))


def _valid_candidates(data):
    keys = {"nearby", "entered", "protected", "complete", "rows", "targets"}
    if not isinstance(data, dict) or data.keys() != keys or type(data["complete"]) is not bool:
        return False
    counts = [data[key] for key in ("protected", "entered", "nearby")]
    if any(type(n) is not int for n in counts) or not 0 <= counts[0] <= counts[1] <= counts[2] <= 225:
        return False
    rows, targets = data["rows"], data["targets"]
    if not isinstance(rows, list) or not isinstance(targets, list):
        return False
    if len(rows) > min(12, data["entered"]) or len(targets) > 12:
        return False
    row_bounds = ((0, 14), (0, 14), (0, 2_000_000), (-1, 2_000_000), (0, 6_000_000),
                  (-1, 2047), (-1, 2047), (1, 31), (0, 225), (-1, 3))
    for entries, bounds in ((rows, row_bounds), (targets, ((0, 14), (0, 14), (1, 2)))):
        if any(not isinstance(row, list) or len(row) != len(bounds)
               or any(type(n) is not int or not lo <= n <= hi
                      for n, (lo, hi) in zip(row, bounds))
               for row in entries):
            return False
        if len({tuple(row[:2]) for row in entries}) != len(entries):
            return False
    return True


def validate_client(message):
    kind = message.get("type")
    if kind == "REGISTER":
        if type(message.get("protocol_version")) is not int:
            raise ProtocolError("protocol_version 应为整数")
        if not all(_metadata(message.get(key)) for key in ("name", "algo_tag", "version")):
            raise ProtocolError("注册信息无效")
        return message
    if kind == "THINK" and valid_id(message.get("game_id")):
        data = message.get("analysis")
        if type(message.get("turn")) is int and valid_analysis(data):
            return {k: message[k] for k in ("type", "game_id", "turn", "analysis")}
        raise ProtocolError("搜索摘要无效")
    if kind not in ("READY", "MOVE") or not valid_id(message.get("game_id")):
        raise ProtocolError("消息类型或 game_id 无效")
    if kind == "READY":
        return {"type": kind, "game_id": message["game_id"]}
    if not all(type(message.get(key)) is int for key in ("turn", "x", "y")):
        raise ProtocolError("turn、x 和 y 应为整数")
    result = {key: message[key] for key in ("type", "game_id", "turn", "x", "y")}
    telemetry = message.get("telemetry")
    if isinstance(telemetry, dict) and all(
        key not in telemetry or (type(telemetry[key]) is int and 0 <= telemetry[key] <= 2**53 - 1)
        for key in METRICS
    ):
        metrics = {key: telemetry[key] for key in METRICS if key in telemetry}
        if valid_analysis(telemetry.get("analysis")):
            metrics["analysis"] = telemetry["analysis"]
        _move_observations(telemetry, metrics)
        if metrics:
            result["telemetry"] = metrics
    return result

def _valid_guard(value):
    keys = {"risk_us", "total_us", "budget_us", "excluded"}
    if type(value) is not dict or value.keys() != keys | {"rows"}:
        return False
    if any(type(value[k]) is not int or not 0 <= value[k] <= 2**53-1 for k in keys):
        return False
    rows = value["rows"]
    if type(rows) is not list or not value["excluded"] <= len(rows) <= 32:
        return False
    def point(p):
        return type(p) is list and len(p)==2 and all(type(i) is int and 0<=i<15 for i in p)
    return all(type(r) is list and len(r)==6 and point(r[:2])
               and type(r[2]) is int and -2<=r[2]<=3
               and r[3] in ("skip","timeout","proven","limit","unknown")
               and type(r[4]) is int and 0<=r[4]<=2**53-1
               and type(r[5]) is list and len(r[5])<=5 and all(map(point,r[5]))
               and bool(r[5]) == (r[3]=="proven") for r in rows)
