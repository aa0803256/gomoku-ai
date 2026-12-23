"""Record MCTS decisions through the production subprocess, TCP referee and replay store."""

import argparse
import os
import asyncio
import json
import platform
import time
from pathlib import Path
import sys

from check_correctness_tcp import POSITIONS, observe, online_player, play_one
from mcts_ablation import ROOT, archival_cases, save
from gomoku.arena import Arena
from gomoku.service import RecordStore


async def validate(output):
    for case in archival_cases():
        if case["id"] == "game23-28":
            POSITIONS[case["id"]] = [(m["x"], m["y"]) for m in case["opening"]]
    timings = {}
    arena = Arena(timing=timings)
    listener = await arena.listen("127.0.0.1", 0)
    port = listener.sockets[0].getsockname()[1]
    store = RecordStore(output / "replays")
    rows = []
    try:
        for profile in ("M8", "C"):
            args = ("--ordering", "jump", "--candidate-policy", "protected", "--candidate-scope", "root",
                    "--rollout", "heuristic", "--vcf") + (("--guard","dynamic","--adaptive","--fast-order") if profile=="C" else ())
            for mode in ("basic", "full"):
                name = f"{profile}-{mode}"
                with (output / f"{name}.log").open("wb") as log:
                    proc = await asyncio.create_subprocess_exec(
                        sys.executable, "-B", "-m", "gomoku.bots", "--algo", "mcts",
                        "--profile", "correctness", "--port", str(port), "--name", name,
                        "--telemetry", mode, *args, cwd=ROOT, stderr=log, env={**os.environ, "GOMOKU_TIMING": "1"},
                    )
                    try:
                        player = await online_player(arena, proc, name)
                        for budget in (50, 250, 2000):
                            for label in ("midgame",)*3 + ("game23-28",):
                                config, record = await play_one(arena, player, label, budget, 113)
                                observation = observe(record, label, mode)
                                if profile=="C": observation["reserve_ms"]=min(120,13+budget*.045)
                                request = next(v for (gid, _), v in timings.items() if gid == record["game_id"])
                                rows.append(dict(group=profile, telemetry_mode=mode, seed=113,
                                                 referee_clock=request, **observation))
                                store.save_tournament(config)
                                store.save_game(record)
                    finally:
                        if proc.returncode is None:
                            proc.terminate()
                        await proc.wait()
    finally:
        listener.close()
        await arena.close()
        await listener.wait_closed()
    save(output / "environment.json", {
        "platform": platform.platform(), "python": platform.python_version(),
        "cpu_identifier": platform.processor(), "logical_cpu": os.cpu_count(),
        "perf_counter": vars(time.get_clock_info("perf_counter")),
        "monotonic": vars(time.get_clock_info("monotonic")),
        "start_method": "loopback TCP real subprocess",
    })
    save(output/"observations.json", rows)
    problems = [r for r in rows if not r["valid"] or
                (r["group"] == "M8" and r["opening"] == "game23-28" and r["budget_ms"] >= 250
                 and (r["move"] != [4,6] or r["telemetry"].get("simulations") != 0
                      or r["telemetry"].get("vcf_probe", {}).get("status") != "proven"))]
    print(f"{len(rows)} real TCP moves, {len(problems)} discrepancies")
    for r in problems:
        print(json.dumps(r, ensure_ascii=False))
    return bool(problems)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    return asyncio.run(validate(args.output))


if __name__ == "__main__":
    raise SystemExit(main())

