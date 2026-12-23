"""Paired MCTS position ablations and reproducible loopback match schedules."""

import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path
import platform
import random
import statistics
import subprocess
import sys
import time
from zipfile import ZipFile

from tactical_ablation import ROOT, archival_cases, holdout, percentile, save

from gomoku.board import Board
from gomoku.bots import create_engine, engine_config
from gomoku.bots.candidates import CandidateOptions, build_candidates
from gomoku.bots.vcf import find_vcf
from gomoku.protocol import encode_frame


M1 = {"profile": "correctness"}
M4 = {**M1, "ordering": "jump", "candidate_policy": "protected", "candidate_scope": "root"}
CONFIGS = {
    "M0": {}, "M1": M1, "M2": {**M1, "ordering": "jump", "candidate_scope": "root"},
    "M3": {**M1, "candidate_policy": "protected", "candidate_scope": "root"},
    "M4": M4, "M5": {**M4, "expansion": "tactical"},
    "M6": {**M4, "rollout": "heuristic"}, "M7": {**M4, "vcf": True},
    "M8": {**M4, "rollout": "heuristic", "vcf": True},
    "tree": {**M4, "candidate_scope": "tree"},
    "small": {**M4, "candidate_limit": 8}, "large": {**M4, "candidate_limit": 20},
    "reserve2": {**M4, "reserve_limit": 2},
    "ranked": {**M4, "expansion": "ranked"}, "mixed": {**M4, "expansion": "tactical-mixed"},
    "plies": {**M4, "rollout": "heuristic", "rollout_plies": 8},
    "sample": {**M4, "rollout": "heuristic", "rollout_sample": 3},
    "neutral": {**M4, "rollout": "heuristic", "rollout_cutoff": "neutral"},
    "proof": {**M4, "root_proof": True},
}
PRIMARY = tuple(f"M{i}" for i in range(9))
SEED = 113
ANCHORS = {
    "mcts": "anchor:mcts:profile=correctness,simulations=48",
    "greedy": "anchor:greedy:profile=correctness,ordering=jump,candidate_policy=protected",
    "alpha": "anchor:alphabeta:depth=3",
    "enhanced": "anchor:enhanced:depth=5",
}


def fixtures():
    with ZipFile(ROOT/"docs/experiments/2026-12-16-stage2-tactical/raw-data.zip") as archive:
        old = json.loads(archive.read("archived-offline/fixtures.json"))["positions"]
        decisions = json.loads(archive.read("archived-offline/observations.json"))
    misses = {r["fixture"] for r in decisions if r["group"] == "combined" and not r["full"]
              and not r["correct"] and r["repeat"] == 0}
    archived = [dict(f, suite="historical-defense") for f in old
                if f["id"] in misses and f["kind"] == "deny"]
    assert len(archived) == 2
    rng = random.Random(SEED)
    unseen = []
    for kind in ("fork", "deny"):
        pool = [dict(f, suite="holdout") for f in old if f["kind"] == kind and f["id"] not in misses]
        unseen.extend(rng.sample(pool, 3))
    direct = [dict(f, suite="direct") for f in holdout() if f["id"] in ("win-02", "block-02")]
    result = [dict(f, suite="historical-vcf") for f in archival_cases()] + archived + unseen + direct
    for f in result:
        f["targets"] = [tuple(p) for p in f["targets"]]
    return result


def observe(f, group, seed, simulations, budget_ms, full=True):
    config = CONFIGS[group]
    engine = create_engine("mcts", simulations=simulations, **config)
    engine.start_game(seed)
    engine.trace = full
    board = Board.from_opening(f["opening"])
    expected = set(f["targets"])
    plan = build_candidates(board, board.color, math.inf, engine.candidate_options or CandidateOptions(),
                            jump=engine.jump_ordering)
    before = board.snapshot(), board.empty_count, board.move_stack.copy()
    measured_at = time.perf_counter_ns()
    deadline = time.monotonic() + budget_ms/1000
    result = engine.choose_move(board, board.color, deadline)
    elapsed = (time.perf_counter_ns()-measured_at)/1_000_000
    assert (board.cells, board.empty_count, board.move_stack) == before
    move = result.x, result.y
    assert board.legal(*move)
    trace = result.mcts_trace or {"roots": [], "depth": 0}
    roots = trace["roots"]
    target_roots = [r for r in roots if tuple(r[:2]) in expected]
    telemetry = result.telemetry()
    if "rollout_stats" not in telemetry and full:
        telemetry["diagnostic_rollouts"] = engine.diagnostic_rollouts
    packet = dict(type="MOVE", game_id="a"*32, turn=board.turn, x=move[0], y=move[1],
                  telemetry=result.telemetry())
    direct = result.simulations == 0 and result.reason in ("win", "block", "proof", "vcf", "unavoidable_loss")
    return {"fixture": f["id"], "suite": f["suite"], "kind": f["kind"], "group": group,
            "color": board.color, "seed": seed, "sim_cap": simulations, "budget_ms": budget_ms,
            "full": full, "elapsed_ms": round(elapsed, 4), "deadline_exceeded": elapsed >= budget_ms,
            "move": move, "correct": move in expected, "tactic": result.tactic,
            "reason": result.reason, "direct": direct, "simulations": result.simulations,
            "work_completed": direct or simulations is None or result.simulations == simulations,
            "simulations_per_s": round(result.simulations * 1000 / elapsed, 2) if elapsed else None,
            "depth": trace["depth"] if full else None,
            "target_candidate": bool(expected & set(plan.moves)),
            "target_candidate_native": any(tuple(row[:2]) in expected for row in (result.candidates or {}).get("rows", []))
            if result.candidates is not None else None,
            "target_eligible": [list(p) for p in plan.moves if p in expected],
            "target_expanded": bool(target_roots), "target_roots": target_roots,
            "first_proven_rollout": min((r[5] for r in roots if r[5]), default=None),
            "first_target_proven_rollout": min((r[5] for r in target_roots if r[5]), default=None),
            "packet_bytes": len(encode_frame(packet)), "telemetry": telemetry}


def summary(rows):
    active = [r for r in rows if not r["direct"]]
    sampled = active or rows
    elapsed = [r["elapsed_ms"] for r in sampled]
    rates = [r["simulations_per_s"] for r in sampled if r["simulations_per_s"] is not None]
    stats = Counter()
    for row in rows:
        stats.update(row["telemetry"].get("rollout_stats", row["telemetry"].get("diagnostic_rollouts", {})))
    return {
        "trials": len(rows), "positions": len({r["fixture"] for r in rows}),
        "correct": sum(r["correct"] for r in rows),
        "direct": sum(r["direct"] for r in rows),
        "recalled": sum(r["target_candidate"] for r in rows),
        "expanded": sum(r["target_expanded"] for r in rows),
        "work_incomplete": sum(not r["work_completed"] for r in rows),
        "fallbacks": sum(r["reason"] in ("legal_fallback", "tactical_fallback") for r in rows),
        "deadline_exceeded": sum(r["deadline_exceeded"] for r in rows),
        "vcf": dict(Counter(r["telemetry"]["vcf_probe"]["status"] for r in rows if "vcf_probe" in r["telemetry"])),
        "correct_immediate": sum(r["correct"] for r in rows if r["kind"] in ("win", "block")),
        "median_simulations": statistics.median(r["simulations"] for r in sampled),
        "median_simulations_per_s": statistics.median(rates) if rates else None,
        "median_depth": statistics.median(r["depth"] or 0 for r in sampled),
        "p50_ms": statistics.median(elapsed), "p95_ms": percentile(elapsed, .95),
        "p99_ms": percentile(elapsed, .99), "max_frame_bytes": max(r["packet_bytes"] for r in rows),
        "rollout_counts": dict(stats),
    }


def node_probe(f, seed):
    root = Board.from_opening(f["opening"])
    opts = create_engine("mcts", **M4).candidate_options
    plan = build_candidates(root, root.color, math.inf, opts, jump=True)
    color = root.color
    rows = []
    for index, row in enumerate(plan.selected[:3], 1):
        root.play(*row.move, color)
        try:
            start = time.perf_counter_ns()
            path, status = [], {}
            result = find_vcf(root, 3-color, time.monotonic() + .005, max_attacks=3, path=path, status=status)
            rows.append(dict(fixture=f["id"], root_move=row.move, ordinal=index,
                             result=result, path=path, status=status,
                             ms=round((time.perf_counter_ns()-start)/1_000_000, 4)))
        finally:
            root.undo()
    return rows


def positions(output, suite):
    data = fixtures()
    rng = random.Random(SEED)
    schedule = []
    for f in data:
        if suite == "primary":
            for name in PRIMARY:
                for budget in (250, 2000):
                    schedule.append((f, name, SEED, None, budget, True))
                for work in (64, 256, 1024):
                    if work != 1024 or f["suite"] in ("historical-vcf", "historical-defense"):
                        schedule.append((f, name, SEED, work, 30000, True))
                if f["suite"] in ("historical-vcf", "historical-defense"):
                    schedule.append((f, name, SEED+1, 64, 30000, True))
        else:
            if f["suite"] == "direct":
                continue
            for name in ("M4", "M5", "M6", *(n for n in CONFIGS if n not in PRIMARY)):
                schedule.append((f, name, SEED, 64, 30000, True))
                schedule.append((f, name, SEED, None, 250, True))
            if f["suite"] in ("historical-vcf", "historical-defense"):
                for name in ("M1", "M4", "M6", "M8", "tree"):
                    for traced in (False, True):
                        schedule.append((f, name, SEED, 64, 30000, traced))
    rng.shuffle(schedule)
    save(output/"fixtures.json", data)
    groups = {}
    with (output/"observations.jsonl").open("x", encoding="utf-8") as out:
        for args in schedule:
            row = observe(*args)
            print(json.dumps(row, ensure_ascii=False, separators=(",",":")), file=out, flush=True)
            key = (row["group"], row["sim_cap"], row["budget_ms"], row["full"])
            groups.setdefault(key, []).append(row)
    save(output/"summary.json", {str(key): summary(rows) for key, rows in groups.items()})
    if suite == "secondary":
        save(output/"node-vcf-probe.json", [r for f in data for r in node_probe(f, SEED)])
    print(f"{suite}: {len(schedule)} observed decisions", flush=True)


def bot_spec(name, config):
    args = {**config, "simulations": 48}
    return f"{name}:mcts:" + ",".join(f"{key}={int(value) if isinstance(value, bool) else value}"
                                      for key, value in args.items())


def matches(output, suite):
    plans = []
    if suite == "screen":
        plans = [(anchor, PRIMARY, 41) for anchor in ("mcts", "greedy")]
        plans += [(anchor, ("M1", "M4", "M6", "M7", "M8"), 41) for anchor in ("alpha", "enhanced")]
    else:
        plans = [(anchor, ("M1", "M7", "M8"), seed)
                 for anchor in ANCHORS for seed in (141, 241)]
    commands = []
    for anchor, groups, seed in plans:
        args = ["-B", "scripts/match_runner.py", "--output", str(output / f"{anchor}-{seed}"),
                "--allow-dirty", "--mode", "gauntlet", "--target", "anchor",
                "--openings", "balanced,diagonal", "--timeout-ms", "250", "--seed", str(seed),
                "--bot", ANCHORS[anchor]]
        for name in groups:
            args.extend(("--bot", bot_spec(name, CONFIGS[name])))
        commands.append(args)
    save(output/"commands.json", commands)
    for args in commands:
        with (Path(args[3]).with_suffix(".log")).open("x", encoding="utf-8") as log:
            subprocess.run([sys.executable, *args], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, check=True)
        print(f"completed {args[3]}", flush=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("suite", choices=("primary", "secondary", "screen", "confirm"))
    ap.add_argument("--output", required=True, type=Path)
    args = ap.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    save(args.output/"environment.json", {
        "utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "platform": platform.platform(), "cpu": platform.processor(), "python": sys.version,
        "head": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "dirty": bool(subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT)),
        "sha256": {p.relative_to(ROOT).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                   for p in sorted(list((ROOT/"gomoku").rglob("*.py")) + list((ROOT/"scripts").glob("*.py")))},
        "effective": {k: engine_config(create_engine("mcts", **v), v.get("profile", "baseline"), "full")
                      for k, v in CONFIGS.items()},
        "options": CONFIGS, "seed": SEED,
    })
    if args.suite in ("primary", "secondary"):
        positions(args.output, args.suite)
    else:
        matches(args.output, args.suite)


if __name__ == "__main__":
    main()

