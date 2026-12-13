"""Framing and shape validation for the players' JSON line protocol."""

import asyncio
import json
import re

FRAME_LIMIT = 8192
VERSION = 1
ID_PATTERN = re.compile(r"[a-f0-9]{32}")
METRICS = ("elapsed_ms", "nodes", "depth", "simulations", "tt_hits", "vcf")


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


async def read_received(reader):
    try:
        raw = await reader.readuntil(b"\n")
    except asyncio.LimitOverrunError as error:
        raise FrameTooLong("报文超过 8 KiB") from error
    received_at = asyncio.get_running_loop().time()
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


def validate_client(message):
    kind = message.get("type")
    if kind == "REGISTER":
        if type(message.get("protocol_version")) is not int:
            raise ProtocolError("protocol_version 应为整数")
        if not all(_metadata(message.get(key)) for key in ("name", "algo_tag", "version")):
            raise ProtocolError("注册信息无效")
        return message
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
        if metrics:
            result["telemetry"] = metrics
    return result
