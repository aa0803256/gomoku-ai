"""Record MCTS decisions through the production subprocess, TCP referee and replay store."""

import argparse
import asyncio
import json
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
    cases = ("midgame", "game23-28")
    arena = Arena()
    listener = await arena.listen("127.0.0.1", 0)
    port = listener.sockets[0].getsockname()[1]
    store = RecordStore(output / "replays")
    rows = []
    try:
        for profile in ("M1", "M8"):
            args = ("--ordering", "jump", "--candidate-policy", "protected", "--candidate-scope", "root",
                    "--rollout", "heuristic", "--vcf") if profile == "M8" else ()
            for mode in ("basic", "full"):
                name = f"{profile}-{mode}"
                with (output / f"{name}.log").open("wb") as log:
                    proc = await asyncio.create_subprocess_exec(
                        sys.executable, "-B", "-m", "gomoku.bots", "--algo", "mcts",
                        "--profile", "correctness", "--port", str(port), "--name", name,
                        "--telemetry", mode, *args, cwd=ROOT, stderr=log,
                    )
                    try:
                        player = await online_player(arena, proc, name)
                        for budget in (50, 250, 2000):
                            for label in cases:
                                config, record = await play_one(arena, player, label, budget, 113)
                                observation = observe(record, label, mode)
                                rows.append(dict(group=profile, telemetry_mode=mode, seed=113, **observation))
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

