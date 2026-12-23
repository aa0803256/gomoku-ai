"""Round-robin scheduling and durable tournament history."""

import asyncio
import json
import logging
import os
import re
import tempfile
import uuid
from contextlib import suppress
from datetime import UTC, datetime
from itertools import combinations
from pathlib import Path

from .board import Board


LOG = logging.getLogger(__name__)
SCHEMA_VERSION = 1
PLAYER_FIELDS = ("player_id", "name", "algo_tag", "version", "config")
RECORD_ID = re.compile(r"[0-9a-f]{32}")
OPENINGS = (
    ("empty", "空盘", ()),
    ("balanced", "中心对峙", ((7, 7), (8, 7), (8, 8), (6, 6))),
    ("diagonal", "对角开局", ((7, 7), (8, 8))),
    ("orthogonal", "直指开局", ((7, 7), (8, 7))),
    ("knight", "跳马开局", ((7, 7), (9, 8))),
    ("huayue", "花月型", ((7, 7), (8, 8), (8, 7), (6, 8))),
    ("puyue", "蒲月型", ((7, 7), (8, 8), (9, 7), (6, 7))),
    ("shuxing", "疏星型", ((7, 7), (9, 7), (8, 8), (7, 9))),
)


class ServiceError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code


class RecordStore:
    def __init__(self, data_dir):
        self.data_dir = Path(data_dir).resolve()

    def _write(self, folder, record_id, record):
        directory = self.data_dir / folder
        directory.mkdir(parents=True, exist_ok=True)
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", suffix=".tmp", dir=directory, delete=False,
            ) as stream:
                temporary = Path(stream.name)
                json.dump(record, stream, ensure_ascii=False, indent=2, allow_nan=False)
                stream.write("\n")
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, directory / f"{record_id}.json")
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)

    def _read(self, folder, record_id):
        if not RECORD_ID.fullmatch(record_id):
            return None
        path = self.data_dir / folder / f"{record_id}.json"
        try:
            with path.open(encoding="utf-8") as stream:
                item = json.load(stream)
                if not isinstance(item, dict) or item.get("schema_version", 1) != SCHEMA_VERSION:
                    raise ValueError("不支持的记录版本")
                return item
        except FileNotFoundError:
            return None
        except (OSError, ValueError):
            LOG.exception("无法读取记录 %s，保留原文件", path)
            return None

    def save_tournament(self, config):
        self._write("tournaments", config["tournament_id"], config)

    def load_tournaments(self):
        for path in (self.data_dir / "tournaments").glob("*.json"):
            config = self._read("tournaments", path.stem)
            if config and config.get("tournament_id") == path.stem:
                yield config

    def save_game(self, record):
        self._write("games", record["game_id"], record)

    def load_game(self, game_id):
        return self._read("games", game_id)

    def save_stop(self, tournament_id, sequence):
        self._write("stops", tournament_id, {"sequence": sequence})

    def load_stop(self, tournament_id):
        return self._read("stops", tournament_id)


def _tournament_view(config, status):
    return {
        **config,
        "fixtures": [
            {**fixture, "phase": "QUEUED", "result": None, "record_saved": False}
            for fixture in config["fixtures"]
        ],
        "standings": [
            {"player_id": player["player_id"], "wins": 0, "draws": 0,
             "losses": 0, "no_contests": 0, "by_reason": {}}
            for player in config["players"]
        ],
        "status": status,
        "save_error": None,
        "stop_requested": False,
    }


def _score_saved_game(tournament, fixture, result):
    if fixture["record_saved"]:
        return
    fixture.update(phase="FINISHED", result=result, record_saved=True)
    outcomes = {
        "BLACK_WIN": ("wins", "losses"),
        "WHITE_WIN": ("losses", "wins"),
        "DRAW": ("draws", "draws"),
        "NO_CONTEST": ("no_contests", "no_contests"),
    }
    stats = {row["player_id"]: row for row in tournament["standings"]}
    reason = result["reason"]
    for player_id, column in zip(
        (fixture["black_id"], fixture["white_id"]), outcomes[result["outcome"]],
    ):
        row = stats[player_id]
        row[column] += 1
        counts = row["by_reason"]
        counts[reason] = counts.get(reason, 0) + 1


def _selected_ids(value, minimum):
    return (
        isinstance(value, list) and len(value) >= minimum
        and all(isinstance(item, str) for item in value)
        and len(set(value)) == len(value)
    )


class TournamentService:
    def __init__(self, arena, data_dir):
        self.arena = arena
        self.records = RecordStore(data_dir)
        self._openings = {}
        for opening_id, name, coordinates in OPENINGS:
            initial_moves = [{"x": x, "y": y} for x, y in coordinates]
            Board.from_opening(initial_moves)
            self._openings[opening_id] = {
                "opening_id": opening_id, "name": name, "move_count": len(initial_moves),
                "initial_moves": initial_moves,
            }
        self._tournaments = self._restore_history()
        self.archives = {}
        self._current = self._latest()
        self._checkpoint = None
        self._draft = None
        self._game = None
        self._pending = None
        self._task = None
        self._writing = None
        self._creating = False
        self._retrying = False
        self._closed = False
        self._revision = 1
        self._listeners = {}
        arena.on_players_changed = self._publish

    def _latest(self):
        return max((t for t in self._tournaments.values() if not t.get("source")), key=lambda t: t["created_at"], default=None)

    async def remove_history(self, key):
        self._ensure_idle()
        ids = [i for i, t in self._tournaments.items() if not t.get("source")] if key == "all" else [key]
        if any(i not in self._tournaments or self._tournaments[i].get("source") for i in ids):
            raise ServiceError(409, "READ_ONLY", "仅可移除本地赛事。")
        self._creating = True
        try:
            hidden = self.hidden.union(ids)
            await self._write_record(self.records._write, "preferences", "0" * 32,
                                     {"schema_version": 1, "hidden": sorted(hidden)})
            self.hidden = hidden
            for i in ids:
                del self._tournaments[i]
            if self._current and self._current["tournament_id"] in ids:
                self._current, self._game = self._latest(), None
            self._publish()
        finally:
            self._creating = False

    def _restore_history(self):
        history = {}
        prefs = self.records._read("preferences", "0" * 32) or {}
        hidden = prefs.get("hidden")
        self.hidden = {i for i in hidden if isinstance(i, str)} if isinstance(hidden, list) else set()
        for config in self.records.load_tournaments():
            if config["tournament_id"] in self.hidden:
                continue
            try:
                history[config["tournament_id"]] = self._restore_one(config, self.records)
            except (KeyError, TypeError, ValueError, IndexError, AttributeError):
                LOG.exception("跳过异常赛事 %s", config["tournament_id"])
        return history

    def _restore_one(self, config, store):
        if not isinstance(config["created_at"], str) or type(config["timeout_ms"]) is not int:
            raise ValueError("无效赛事元数据")
        tournament = _tournament_view(config, "INTERRUPTED")
        for fixture in tournament["fixtures"]:
            gid = fixture["game_id"]
            record = store.load_game(gid)
            if record and record.get("game_id") == gid and record.get("tournament_id") == config["tournament_id"]:
                try:
                    board = Board.from_opening(record["initial_moves"])
                    for move in record["moves"]:
                        if move["color"] != board.color or move.get("turn", board.turn) != board.turn:
                            raise ValueError("棋步次序错误")
                        board.play(move["x"], move["y"], move["color"])
                    if "final_board" in record and record["final_board"] != board.cells:
                        raise ValueError("棋谱与终盘不一致")
                    result = record["result"]
                    if not isinstance(result["reason"], str) or result["outcome"] not in (
                        "BLACK_WIN", "WHITE_WIN", "DRAW", "NO_CONTEST"
                    ):
                        raise ValueError("无效赛果")
                    _score_saved_game(tournament, fixture, result)
                    continue
                except (KeyError, TypeError, ValueError, IndexError, AttributeError):
                    LOG.exception("跳过异常棋谱 %s", gid)
            draft = store._read("drafts", gid)
            if draft and draft.get("game_id") == gid and draft.get("tournament_id") == config["tournament_id"]:
                fixture.update(phase="INTERRUPTED", draft=True)
        if all(fixture["record_saved"] for fixture in tournament["fixtures"]):
            tournament["status"] = "COMPLETED"
        else:
            stop = store.load_stop(config["tournament_id"])
            if (stop and type(stop.get("sequence")) is int
                    and 0 < stop["sequence"] <= len(tournament["fixtures"])
                    and tournament["fixtures"][stop["sequence"] - 1]["record_saved"]):
                tournament.update(status="STOPPED", stop_requested=True)
        return tournament

    def mount_experiments(self, root):
        """Index official match runs in place. Never write to their stores."""
        for path in sorted(root.rglob("tournaments")):
            if not (path.parent / "summary.json").is_file():
                continue
            store = RecordStore(path.parent)
            for config in store.load_tournaments():
                key = config["tournament_id"]
                if key in self._tournaments or key in self.hidden:
                    continue
                try:
                    tournament = self._restore_one(config, store)
                except (KeyError, TypeError, ValueError, IndexError, AttributeError):
                    LOG.exception("实验赛事异常 %s", key)
                    continue
                folder = path.relative_to(root).parts[0]
                tournament["source"] = (folder + " / " + path.parent.name if folder in ("stage4", "stage5")
                                        else folder[11:])
                self._tournaments[key] = tournament
                for fixture in tournament["fixtures"]:
                    if fixture["record_saved"]:
                        self.archives[fixture["game_id"]] = store

    def read_game(self, gid):
        store = self.archives.get(gid, self.records)
        item = store.load_game(gid) or store._read("drafts", gid)
        if not item or item.get("tournament_id") in self.hidden:
            return None
        tournament = self.tournament(item.get("tournament_id"))
        fixture = next((f for f in tournament["fixtures"] if f["game_id"] == gid), None) if tournament else None
        if fixture and fixture.get("draft"):
            return store._read("drafts", gid)
        return item if fixture and fixture["record_saved"] else None

    def openings(self):
        return list(self._openings.values())

    def tournament(self, tournament_id):
        return self._tournaments.get(tournament_id)

    def history(self):
        ordered = sorted(
            self._tournaments.values(), key=lambda item: item["created_at"], reverse=True,
        )
        return [
            {
                "tournament_id": item["tournament_id"], "created_at": item["created_at"],
                "status": item["status"], "players": item["players"],
                "source": item.get("source"),
                "kind": item.get("kind", "round_robin"),
                "timeout_ms": item["timeout_ms"], "fixture_count": len(item["fixtures"]),
                "completed_count": sum(fixture["record_saved"] for fixture in item["fixtures"]),
            }
            for item in ordered
        ]

    def snapshot(self):
        game = self._game
        if game is not None:
            game = dict(game)
            deadline = game.pop("deadline", None)
            game["remaining_ms"] = (
                None if deadline is None
                else max(0, round((deadline - asyncio.get_running_loop().time()) * 1000))
            )
        return {
            "type": "SNAPSHOT", "revision": self._revision,
            "tournament": self._current, "game": game, "players": self.arena.players(),
            "save_error": self._current["save_error"] if self._current is not None else None,
        }

    def subscribe(self):
        signal = asyncio.Event()
        signal.set()
        self._listeners[signal] = {}
        return signal

    def unsubscribe(self, signal):
        self._listeners.pop(signal, None)

    async def next_snapshot(self, signal):
        await signal.wait()
        pending = self._listeners[signal]
        if not pending:
            signal.clear()
            return self.snapshot()
        key = next(iter(pending))
        item = pending.pop(key)
        if not pending:
            signal.clear()
        return item

    def _publish(self):
        self._revision += 1
        # Coalesce only within a game. Preserve the last frame across fixture changes.
        for signal, pending in self._listeners.items():
            key = self._game["game_id"] if self._game else None
            pending[key] = self.snapshot()
            signal.set()

    def _build_config(self, options):
        if not isinstance(options, dict):
            raise ServiceError(400, "INVALID_CONFIG", "赛事配置应为 JSON 对象。")
        player_ids = options.get("player_ids")
        opening_ids = options.get("opening_ids")
        timeout_ms = options.get("timeout_ms")
        base_seed = options.get("base_seed", 1)
        online = {
            player["player_id"]: player for player in self.arena.players() if player["online"]
        }
        if not _selected_ids(player_ids, 2) or any(item not in online for item in player_ids):
            raise ServiceError(400, "INVALID_PLAYERS", "请选择至少两位不同的在线选手。")
        if not _selected_ids(opening_ids, 1) or any(
            item not in self._openings for item in opening_ids
        ):
            raise ServiceError(400, "INVALID_OPENINGS", "请选择至少一种有效且互不重复的开局。")
        if type(timeout_ms) is not int or timeout_ms <= 0:
            raise ServiceError(400, "INVALID_TIMEOUT", "单步时限应为正整数。")
        try:
            timeout_ms / 1000
        except OverflowError as exc:
            raise ServiceError(400, "INVALID_TIMEOUT", "单步时限超出可表示范围。") from exc
        if type(base_seed) is not int or not 0 <= base_seed < 2**32:
            raise ServiceError(400, "INVALID_SEED", "基础种子应为 0 到 4294967295 之间的整数。")

        tournament_id = uuid.uuid4().hex
        player_indexes = {player_id: i for i, player_id in enumerate(player_ids)}
        fixtures = []
        for opening_index, opening_id in enumerate(opening_ids):
            seed_offset = base_seed + opening_index * len(player_ids)
            for first, second in combinations(player_ids, 2):
                seeds = {
                    player_id: (seed_offset + player_indexes[player_id]) % 2**32
                    for player_id in (first, second)
                }
                for black, white in ((first, second), (second, first)):
                    fixtures.append({
                        "game_id": uuid.uuid4().hex, "tournament_id": tournament_id,
                        "sequence": len(fixtures) + 1, "opening_id": opening_id,
                        "black_id": black, "white_id": white, "seeds": seeds,
                    })
        return {
            "schema_version": SCHEMA_VERSION, "tournament_id": tournament_id,
            "created_at": datetime.now(UTC).isoformat(), "rule": "freestyle",
            "timeout_ms": timeout_ms, "base_seed": base_seed,
            "players": [{key: online[player_id][key] for key in PLAYER_FIELDS if key in online[player_id]}
                        for player_id in player_ids],
            "openings": [self._openings[opening_id] for opening_id in opening_ids],
            "fixtures": fixtures,
        }

    def _ensure_idle(self):
        if self._closed or self._creating or (
            self._current is not None and self._current["status"] in {"RUNNING", "PAUSED_IO"}
        ):
            raise ServiceError(409, "TOURNAMENT_BUSY", "当前已有活动对局或待保存棋谱。")

    async def create_tournament(self, options):
        self._ensure_idle()
        return await self._start(self._build_config(options))

    async def create_human_game(self, options):
        self._ensure_idle()
        if not isinstance(options, dict):
            raise ServiceError(400, "INVALID_CONFIG", "对局配置应为 JSON 对象。")
        opponent = next((player for player in self.arena.players()
                         if player["online"] and player["player_id"] == options.get("opponent_id")), None)
        color = options.get("color")
        if opponent is None or color not in ("black", "white"):
            raise ServiceError(400, "INVALID_OPPONENT", "请选择在线算法对手和执子颜色。")
        human = {"player_id": uuid.uuid4().hex, "name": "本地玩家",
                 "algo_tag": "human", "version": "1"}
        human_id, opponent_id = human["player_id"], opponent["player_id"]
        black, white = (human_id, opponent_id) if color == "black" else (opponent_id, human_id)
        tournament_id = uuid.uuid4().hex
        return await self._start({
            "schema_version": SCHEMA_VERSION, "kind": "human",
            "tournament_id": tournament_id, "created_at": datetime.now(UTC).isoformat(),
            "rule": "freestyle", "timeout_ms": 2000, "base_seed": 1,
            "players": [human, {key: opponent[key] for key in PLAYER_FIELDS if key in opponent}],
            "openings": [self._openings["empty"]],
            "fixtures": [{
                "game_id": uuid.uuid4().hex, "tournament_id": tournament_id,
                "sequence": 1, "opening_id": "empty", "black_id": black, "white_id": white,
                "human_id": human_id, "seeds": {opponent_id: 1},
            }],
        })

    def human_action(self, game_id, payload):
        if not isinstance(payload, dict):
            raise ServiceError(400, "INVALID_MOVE", "落子应为 JSON 对象。")
        if not self.arena.submit_human(game_id, payload.get("turn"), payload.get("x"),
                                       payload.get("y"), resign=payload.get("resign") is True):
            raise ServiceError(409, "INVALID_MOVE", "请确认当前轮到你，并选择空白交点。")

    def stop_tournament(self, tournament_id):
        tournament = self._current
        if (tournament is None or tournament["tournament_id"] != tournament_id
                or tournament.get("kind") == "human"
                or tournament["status"] not in {"RUNNING", "PAUSED_IO"}):
            raise ServiceError(409, "STOP_UNAVAILABLE", "当前赛事无法申请停止。")
        tournament["stop_requested"] = True
        self._publish()
        return tournament

    async def _start(self, config):
        config.setdefault("name", ("人机对战" if config.get("kind") == "human" else "双循环赛")
                          + " · " + config["tournament_id"][-6:])
        self._creating = True
        try:
            await self._write_record(self.records.save_tournament, config)
        except OSError as exc:
            LOG.exception("Could not write tournament %s", config["tournament_id"])
            raise ServiceError(500, "SAVE_FAILED", "赛事配置保存失败。") from exc
        finally:
            self._creating = False

        tournament = _tournament_view(config, "INTERRUPTED" if self._closed else "RUNNING")
        self._current = tournament
        self._tournaments[config["tournament_id"]] = tournament
        self._game = None
        self._publish()
        if not self._closed:
            self._task = asyncio.create_task(self._run(tournament, 0))
        return tournament

    async def _write_record(self, write, *args):
        finished = self._writing = asyncio.Event()
        try:
            await asyncio.to_thread(write, *args)
        finally:
            self._writing = None
            finished.set()

    async def _run(self, tournament, start):
        players = {player["player_id"]: player for player in tournament["players"]}
        openings = {opening["opening_id"]: opening for opening in tournament["openings"]}
        try:
            for fixture in tournament["fixtures"][start:]:
                if self._closed:
                    return
                match = {
                    **fixture, "black": players[fixture["black_id"]],
                    "white": players[fixture["white_id"]],
                }
                record = await self.arena.play(
                    match, openings[fixture["opening_id"]], tournament["timeout_ms"],
                    lambda game: self._update_game(fixture, game),
                )
                if fixture["phase"] != "FINISHED":
                    fixture.update(phase="FINISHED", result=record["result"])
                    self._publish()
                if (not await self._save(tournament, fixture, record)
                        or tournament["status"] == "STOPPED"):
                    return
        except asyncio.CancelledError:
            raise
        except Exception:
            LOG.exception("Tournament %s interrupted", tournament["tournament_id"])
            tournament["status"] = "INTERRUPTED"
            self._publish()

    def _update_game(self, fixture, game):
        self._game = game
        if game.get("moves") and not game["result"] and not game.get("progress"):
            self._draft = {
                "schema_version": 1, "game_id": game["game_id"], "sequence": fixture["sequence"],
                "tournament_id": fixture["tournament_id"], "opening_id": fixture["opening_id"],
                "initial_moves": game["initial_moves"], "moves": game["moves"], "result": None,
                **{side: next(p for p in self._current["players"]
                              if p["player_id"] == fixture[side + "_id"]) for side in ("black", "white")},
            }
            if not self._checkpoint or self._checkpoint.done():
                self._checkpoint = asyncio.create_task(self._flush_drafts())
        fixture.update(phase=game["phase"], result=game["result"])
        self._publish()

    async def _flush_drafts(self):
        while self._draft:
            draft, self._draft = self._draft, None
            try:
                await asyncio.to_thread(self.records._write, "drafts", draft["game_id"], draft)
            except OSError:
                LOG.exception("中途棋谱保存失败")

    async def _save(self, tournament, fixture, record):
        completed = fixture["sequence"] == len(tournament["fixtures"])
        try:
            await self._write_record(self.records.save_game, record)
            if self._checkpoint:
                await self._checkpoint
                with suppress(OSError):
                    await asyncio.to_thread((self.records.data_dir / "drafts" /
                                             (fixture["game_id"] + ".json")).unlink, missing_ok=True)
            if tournament["stop_requested"] and not completed:
                await self._write_record(self.records.save_stop, tournament["tournament_id"],
                                         fixture["sequence"])
        except OSError:
            LOG.exception("Could not write game %s", fixture["game_id"])
            self._pending = (fixture, record)
            tournament.update(status="PAUSED_IO", save_error="棋谱保存失败，请重试。")
            self._publish()
            return False
        _score_saved_game(tournament, fixture, record["result"])
        status = "COMPLETED" if completed else "RUNNING"
        if not completed and tournament["stop_requested"]:
            status = "STOPPED"
        tournament.update(status=status, save_error=None)
        self._pending = None
        self._publish()
        return True

    async def retry_save(self, game_id):
        tournament = self._current
        if (
            self._closed or self._retrying or self._pending is None
            or self._pending[0]["game_id"] != game_id
        ):
            raise ServiceError(409, "RETRY_UNAVAILABLE", "该对局目前没有可重试的待保存棋谱。")
        fixture, record = self._pending
        self._retrying = True
        try:
            if not await self._save(tournament, fixture, record):
                raise ServiceError(500, "SAVE_FAILED", tournament["save_error"])
        finally:
            self._retrying = False
        if not self._closed and tournament["status"] == "RUNNING":
            self._task = asyncio.create_task(self._run(tournament, fixture["sequence"]))
        return tournament

    async def close(self):
        self._closed = True
        while self._writing is not None:
            await self._writing.wait()
        if self._task is not None:
            self._task.cancel()
            with suppress(asyncio.CancelledError):
                await self._task
        if self._checkpoint:
            await self._checkpoint
        if self._current is not None and self._current["status"] in {"RUNNING", "PAUSED_IO"}:
            self._current.update(status="INTERRUPTED", save_error=None)
            self._pending = None
            self._publish()
