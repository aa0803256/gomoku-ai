"""Measure single decisions through real TCP players and the production referee."""

import argparse
import asyncio
from datetime import datetime, timezone
import json
from pathlib import Path
import platform
import sys
from uuid import uuid4

PROJECT = Path(__file__).resolve().parents[1]
if str(PROJECT) not in sys.path:
    sys.path.insert(0, str(PROJECT))

from gomoku.arena import Arena
from gomoku.board import Board
from gomoku.protocol import encode_frame
from gomoku.service import RecordStore


BUDGETS = (50, 200, 2000)
MODES = ("off", "basic", "full")
ENGINES = (("greedy", ()), ("alphabeta", ()), ("enhanced", ()),
           ("mcts", ("--rollout", "random")), ("mcts", ("--rollout", "heuristic")))
POSITIONS = {
    "unique_block": [(0, 0), (14, 14), (1, 0), (14, 12), (2, 0), (12, 14), (3, 0)],
    "midgame": [(7, 8), (9, 5), (6, 3), (4, 5), (2, 4), (10, 5), (6, 9), (3, 8), (7, 4), (8, 8)],
}


async def online_player(arena, proc, name):
    async with asyncio.timeout(8):
        while True:
            player = next((p for p in arena.players() if p["name"] == name and p["online"]), None)
            if player:
                return player
            if proc.returncode is not None:
                raise RuntimeError(f"{name} exited with {proc.returncode}")
            await asyncio.sleep(.01)


async def play_one(arena, player, label, budget, seed):
    opening = {"opening_id": label, "name": label,
               "initial_moves": [dict(x=x, y=y) for x, y in POSITIONS[label]]}
    board = Board.from_opening(opening["initial_moves"])
    bot, human = player["player_id"], uuid4().hex
    black, white = (bot, human) if board.color == 1 else (human, bot)
    game_id = uuid4().hex
    fixture = {
        "tournament_id": uuid4().hex, "game_id": game_id, "sequence": 1,
        "opening_id": label, "human_id": human, "black_id": black, "white_id": white,
        "seeds": {bot: seed},
    }
    human_meta = {"player_id": human, "name": "验证方（收到一手后认输）", "algo_tag": "human", "version": "1"}
    bot_meta = {k: v for k, v in player.items() if k != "online"}
    fixture["black"], fixture["white"] = (bot_meta, human_meta) if board.color == 1 else (human_meta, bot_meta)

    def after_snapshot(snapshot):
        if snapshot["phase"] == "WAIT_MOVE" and snapshot["current_player_id"] == human:
            arena.submit_human(game_id, snapshot["turn"], None, None, resign=True)

    record = await arena.play(fixture, opening, budget, after_snapshot)
    config = {
        "schema_version": 1, "tournament_id": fixture["tournament_id"],
        "kind": "human", "name": "正确性时限验证", "created_at": record["started_at"],
        "rule": "freestyle", "timeout_ms": budget, "base_seed": seed,
        "players": [bot_meta, human_meta], "openings": [opening], "fixtures": [fixture],
    }
    return config, record


def observe(record, label, mode):
    move = record["moves"][0] if record["moves"] else {}
    telemetry = move.get("telemetry")
    elapsed = move.get("elapsed_ms")
    coord = [move["x"], move["y"]] if move else None
    reason = record["result"]["reason"]
    bot = next(record[side] for side in ("black", "white") if record[side]["algo_tag"] != "human")
    profile = bot.get("config", {}).get("profile")
    valid = bool(move) and reason == "RESIGN" and profile == "correctness"
    if label == "unique_block":
        valid &= coord == [4, 0]
        if mode != "off":
            valid &= (telemetry or {}).get("tactical") == {"state": "block", "reason": "block"}
    if move:
        valid &= bool(telemetry) == (mode != "off")
    packet = {"type": "MOVE", "game_id": record["game_id"]}
    if move:
        packet.update({k: move[k] for k in ("turn", "x", "y")})
        if telemetry:
            packet["telemetry"] = telemetry
    return {
        "game_id": record["game_id"], "opening": label, "budget_ms": record["timeout_ms"],
        "reason": reason, "valid": valid, "profile": profile, "move": coord, "referee_ms": elapsed,
        "margin_ms": record["timeout_ms"] - elapsed if elapsed is not None else None,
        "reserve_ms": min(200, max(10, record["timeout_ms"]/10)),
        "telemetry": telemetry, "think_frames": len(move.get("snapshots", [])),
        "move_frame_bytes": len(encode_frame(packet)) if move else None,
    }


async def measure(repetitions, replay_store):
    arena = Arena()
    listener = await arena.listen("127.0.0.1", 0)
    port = listener.sockets[0].getsockname()[1]
    rows = []
    try:
        plans = [(algo, options, mode, False) for algo, options in ENGINES for mode in MODES]
        plans += [("mcts", ("--rollout", "random", "--simulations", "192"), mode, True)
                  for mode in MODES]
        for algo, options, mode, fixed in plans:
            name = f"{algo}-{mode}-{uuid4().hex[:6]}"
            proc = await asyncio.create_subprocess_exec(
                sys.executable, "-B", "-m", "gomoku.bots", "--algo", algo,
                "--profile", "correctness", "--port", str(port), "--name", name,
                "--telemetry", mode, *options, cwd=PROJECT, stderr=asyncio.subprocess.PIPE,
            )
            try:
                player = await online_player(arena, proc, name)
                cases = [(2000, "midgame")] if fixed else [
                    (budget, label) for budget in BUDGETS for label in POSITIONS
                ]
                for rep in range(repetitions):
                    for budget, label in cases:
                        config, game = await play_one(arena, player, label, budget, 49 + rep)
                        row = dict(algorithm=algo, arguments=list(options), mode=mode, fixed_work=fixed,
                                   seed=49 + rep, **observe(game, label, mode))
                        rows.append(row)
                        if (replay_store is not None and algo == "mcts" and mode == "full"
                                and budget == 2000 and rep == 0 and options == ENGINES[3][1]):
                            replay_store.save_tournament(config)
                            replay_store.save_game(game)
            finally:
                if proc.returncode is None:
                    proc.terminate()
                await proc.communicate()
    finally:
        listener.close()
        await arena.close()
        await listener.wait_closed()
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--replay-data", type=Path)
    parser.add_argument("--repetitions", type=int, default=1)
    args = parser.parse_args()
    if args.repetitions < 1 or args.output.exists():
        parser.error("use a positive repetition count and a new output path")
    store = RecordStore(args.replay_data) if args.replay_data else None
    started = datetime.now(timezone.utc)
    rows = asyncio.run(measure(args.repetitions, store))
    evidence = {"started_at": started.isoformat(), "finished_at": datetime.now(timezone.utc).isoformat(),
                "platform": platform.platform(), "python": platform.python_version(),
                "processor": platform.processor(), "repetitions": args.repetitions, "samples": rows}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as file:
        json.dump(evidence, file, ensure_ascii=False, indent=2)
        file.write("\n")
    failed = [row for row in rows if not row["valid"]]
    print(f"{len(rows)} TCP decisions, {len(failed)} failed observations: {args.output}")
    return bool(failed)


if __name__ == "__main__":
    raise SystemExit(main())

