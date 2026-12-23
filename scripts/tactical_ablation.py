"""Paired Greedy ablations on a sealed, independently labelled tactical holdout."""

import argparse
from collections import defaultdict
from datetime import datetime, timezone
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

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from gomoku.board import DIRECTIONS, SIZE, Board
from gomoku.bots import create_engine, engine_config
from gomoku.bots.candidates import CandidateOptions, build_candidates
from gomoku.bots.vcf import find_vcf
from gomoku.protocol import encode_frame


CONFIGS = {
    "baseline": {},
    "correctness": {"profile": "correctness"},
    "jump": {"profile": "correctness", "ordering": "jump"},
    "retention": {"profile": "correctness", "candidate_policy": "protected"},
    "composite": {"profile": "correctness", "composite_scoring": True},
    "reply": {"profile": "correctness", "reply_check": True},
    "combined": {"profile": "tactical"},
}
FIXTURE_SEED = 761492
ALL = (1 << (SIZE * SIZE)) - 1


def bit(x, y):
    return 1 << (y * SIZE + x)


def bits(mask):
    while mask:
        mark = mask & -mask
        yield mark
        mask ^= mark


def coords(mask):
    result = []
    for mark in bits(mask):
        cell = mark.bit_length() - 1
        result.append((cell % SIZE, cell // SIZE))
    return result


def reference_windows():
    for x in range(SIZE):
        for y in range(SIZE):
            for dx, dy in DIRECTIONS:
                endpoint = x + 4*dx, y + 4*dy
                if 0 <= endpoint[0] < SIZE and 0 <= endpoint[1] < SIZE:
                    yield sum(bit(x+i*dx, y+i*dy) for i in range(5))


WINDOWS = tuple(reference_windows())


def reference_wins(own, enemy):
    result = 0
    for window in WINDOWS:
        men = own & window
        if men.bit_count() == 4 and not enemy & window:
            result |= window ^ men
    return result


def reference_forks(own, enemy):
    futures = defaultdict(int)
    for window in WINDOWS:
        men = window & own
        if men.bit_count() == 3 and not window & enemy:
            a, b = bits(window ^ men)
            futures[a] |= b
            futures[b] |= a
    return sum(p for p, follow in futures.items() if follow.bit_count() >= 2)


def reference_targets(board):
    colors = [0, 0, 0]
    for y, line in enumerate(board.cells):
        for x, color in enumerate(line):
            if color:
                colors[color] |= bit(x, y)
    own, opp = colors[board.color], colors[3-board.color]
    wins, blocks = reference_wins(own, opp), reference_wins(opp, own)
    if wins:
        return "win", coords(wins)
    if blocks.bit_count() == 1:
        return "block", coords(blocks)
    if blocks:
        return "lost", []
    if forks := reference_forks(own, opp):
        return "fork", coords(forks)
    if reference_forks(opp, own):
        safe = 0
        for p in bits(ALL ^ (own | opp)):
            played = own | p
            threats = reference_wins(played, opp)
            forks = reference_forks(opp, played)
            if not (forks if not threats else forks & threats):
                safe |= p
        if safe:
            return "deny", coords(safe)
    return "quiet", []


# Four independent tactical families. The holdout was declared before comparison.
QUIET = [(2, 3), (6, 4), (9, 9), (11, 3), (13, 6), (2, 12)]
MOTIFS = {
    "win": ([(3, 7), (4, 7), (6, 7), (7, 7), (8, 7)], QUIET[:5]),
    "block": ([(8, 8), (11, 9), (12, 13), (8, 12)], [(0, 5), (1, 5), (2, 5), (3, 5)]),
    "fork": ([(4, 7), (5, 7), (6, 7), (7, 4), (7, 5), (7, 6)], QUIET),
    "deny": ([(3, 4), (8, 9), (10, 9)], [(5, 7), (6, 7), (7, 7)]),
}


def transform(p, rotation, mirror):
    x, y = p
    if mirror:
        x = SIZE - 1 - x
    for _ in range(rotation):
        x, y = SIZE - 1 - y, x
    return x, y


def holdout():
    rng = random.Random(FIXTURE_SEED)
    points = [(x, y) for y in range(SIZE) for x in range(SIZE)]
    for family, (own, opp) in MOTIFS.items():
        for case in range(12):
            mirror, rotation = bool(case % 2), case % 4
            stone_lists = [[transform(p, rotation, mirror) for p in stones] for stones in (own, opp)]
            if case % 3 == 1:
                stone_lists.reverse()
            empty = sorted(set(points) - set(stone_lists[0]) - set(stone_lists[1]))
            for _ in range(100):
                black, white = (stones.copy() for stones in stone_lists)
                extra = rng.sample(empty, 4 + int(case % 3 == 1))
                black.extend(extra[::2])
                white.extend(extra[1::2])
                sequence = [p for pair in zip(black, white) for p in pair] + black[len(white):]
                opening = [dict(x=x, y=y) for x, y in sequence]
                try:
                    board = Board.from_opening(opening)
                except ValueError:
                    continue
                kind, targets = reference_targets(board)
                if family == kind:
                    yield {"id": f"{family}-{case+1:02}", "opening": opening, "color": board.color,
                           "kind": kind, "targets": targets}
                    break
            else:
                raise AssertionError(f"Cannot build sealed fixture {family}/{case}")


def archival_cases():
    p = next((ROOT / "docs/experiments").rglob("f1a4620f44b94a8dba58e42302847a6c.json"))
    record = json.loads(p.read_text(encoding="utf-8"))
    for turn in (28, 36):
        opening = record["initial_moves"] + [{k: m[k] for k in ("x", "y")}
                                             for m in record["moves"] if m["turn"] < turn]
        board = Board.from_opening(opening)
        target = find_vcf(board, board.color, math.inf)
        assert target == (4, 6)
        yield {"id": f"game23-{turn}", "opening": opening, "color": board.color,
               "kind": "archival_vcf", "targets": [target]}


def archived_holdout():
    """Sample tactical decisions from other games without using engine predictions."""
    root = ROOT / "docs/experiments"
    archives = (list(root.glob("2026-12-13-mcts-*/games/*.json"))
                + list(root.glob("2026-12-13-cpp-vs-python/games/*.json")))
    rng = random.Random(FIXTURE_SEED + 1)
    files = sorted(archives)
    rng.shuffle(files)
    remaining = {"fork": 16, "deny": 16}
    for path in files:
        if not any(remaining.values()):
            break
        record = json.loads(path.read_text(encoding="utf-8"))
        opening = record["initial_moves"].copy()
        positions = []
        for move in record["moves"]:
            if 10 <= move["turn"] <= 65:
                positions.append((move["turn"], opening.copy()))
            opening.append({k: move[k] for k in ("x", "y")})
        rng.shuffle(positions)
        for turn, opening in positions:
            board = Board.from_opening(opening)
            kind, targets = reference_targets(board)
            if remaining.get(kind, 0) and 1 <= len(targets) <= 8:
                remaining[kind] -= 1
                yield {"id": f"archive-{record['game_id']}-{turn}", "opening": opening,
                       "color": board.color, "kind": kind, "targets": targets,
                       "source": path.relative_to(ROOT).as_posix(), "turn": turn}
                break
    if any(remaining.values()):
        raise AssertionError(f"Insufficient independent archival fixtures: {remaining}")


def observations(fixture, group, repeat, full, budget_ms):
    engine = create_engine("greedy", **CONFIGS[group])
    color = fixture["color"]
    engine.start_game(FIXTURE_SEED + repeat)
    engine.trace = full
    board = Board.from_opening(fixture["opening"])
    start = time.perf_counter_ns()
    decision = engine.choose_move(board, color, time.monotonic() + budget_ms/1000)
    elapsed = (time.perf_counter_ns() - start)/1_000_000
    chosen = decision.x, decision.y
    assert board.legal(*chosen)
    telemetry = decision.telemetry()
    packet = dict(type="MOVE", game_id="a"*32, turn=board.turn, x=decision.x, y=decision.y,
                  telemetry=telemetry)
    return {"fixture": fixture["id"], "group": group, "repeat": repeat, "full": full,
            "elapsed_ms": round(elapsed, 5), "over_budget": elapsed >= budget_ms,
            "reason": decision.reason, "tactic": decision.tactic, "move": chosen,
            "correct": chosen in fixture["targets"], "packet_bytes": len(encode_frame(packet)),
            "telemetry": telemetry if full else None}


def candidate_observations(fixture, group):
    engine = create_engine("greedy", **CONFIGS[group])
    board = Board.from_opening(fixture["opening"])
    options = engine.candidate_options or CandidateOptions()
    plan = build_candidates(board, board.color, math.inf, options, jump=engine.jump_ordering)
    targets = set(fixture["targets"])
    rank = next((i for i, row in enumerate(plan.ranked, 1) if row.move in targets), None)
    return {"fixture": fixture["id"], "group": group, "nearby": len(plan.physical),
            "entered": len(plan.selected), "first_target_rank": rank,
            "neighborhood_hits": len(plan.physical & targets),
            "ranked_hits": sum(row.move in targets for row in plan.ranked[:options.limit]),
            "retained_hits": sum(p in targets for p in plan.moves),
            "protected_hits": sum(row.move in targets and bool(row.reason & 6) for row in plan.selected),
            "rows": [row.row() for row in plan.selected]}


def percentile(values, fraction):
    ordered = sorted(values)
    return ordered[max(0, math.ceil(fraction*len(ordered))-1)]


def summary(fixtures, rows, candidates):
    kind = {f["id"]: f["kind"] for f in fixtures}
    return {group: summarize_group(
        [r for r in rows if r["group"] == group and not r["full"] and kind[r["fixture"]] != "archival_vcf"],
        [r for r in rows if r["group"] == group and r["full"] and kind[r["fixture"]] != "archival_vcf"],
        [r for r in candidates if r["group"] == group and kind[r["fixture"]] != "archival_vcf"], kind)
        for group in CONFIGS}


def summarize_group(basic, full, candidates, kind):
    decisions = [r for r in basic if r["repeat"] == 0]
    timing = [r["elapsed_ms"] for r in basic]
    return {
        "positions": len(decisions),
        "correct_moves": sum(r["correct"] for r in decisions),
        "missed_wins": sum(not r["correct"] and kind[r["fixture"]] in ("win", "fork") for r in decisions),
        "missed_defenses": sum(not r["correct"] and kind[r["fixture"]] in ("block", "deny") for r in decisions),
        "annotated_root_correct": sum(r["tactic"] ==
                                      {"win": "win", "block": "block"}.get(kind[r["fixture"]], "clear")
                                      for r in decisions) if decisions[0]["tactic"] is not None else None,
        "candidate_counts": {"median": statistics.median(r["entered"] for r in candidates),
                             "max": max(r["entered"] for r in candidates)},
        "recall": {metric: sum(r[metric] > 0 for r in candidates)
                   for metric in ("neighborhood_hits", "ranked_hits", "retained_hits", "protected_hits")},
        "p50_ms": statistics.median(timing), "p95_ms": percentile(timing, .95),
        "p99_ms": percentile(timing, .99), "timeouts": sum(r["over_budget"] for r in basic),
        "full_p50_ms": statistics.median(r["elapsed_ms"] for r in full),
        "full_max_bytes": max(r["packet_bytes"] for r in full),
        "paired_moves_equal": all(r["move"] == next(other["move"] for other in decisions
                                                  if other["fixture"] == r["fixture"])
                                  for r in basic + full),
    }


def save(path, value):
    with path.open("x", encoding="utf-8") as output:
        json.dump(value, output, ensure_ascii=False, indent=2)
        output.write("\n")


def main():
    argp = argparse.ArgumentParser(description=__doc__)
    argp.add_argument("--output", required=True, type=Path)
    argp.add_argument("--budget-ms", type=int, default=250)
    argp.add_argument("--repetitions", type=int, default=5)
    argp.add_argument("--holdout", choices=("synthetic", "archived"), default="synthetic")
    args = argp.parse_args()
    if args.budget_ms < 1 or args.repetitions < 1:
        argp.error("positive budget and repetitions are required")
    args.output.mkdir(parents=True, exist_ok=False)
    fixtures = list(archived_holdout() if args.holdout == "archived" else holdout()) + list(archival_cases())
    save(args.output/"fixtures.json", {"seed": FIXTURE_SEED, "holdout": args.holdout, "positions": fixtures})
    data = []
    rng = random.Random(FIXTURE_SEED)
    for repeat in range(args.repetitions):
        order = fixtures.copy()
        rng.shuffle(order)
        for fixture in order:
            trials = [(name, full) for name in CONFIGS for full in (False, True)]
            rng.shuffle(trials)
            data.extend(observations(fixture, name, repeat, full, args.budget_ms)
                        for name, full in trials)
    candidates = [candidate_observations(f, name) for f in fixtures for name in CONFIGS]
    save(args.output/"observations.json", data)
    save(args.output/"candidates.json", candidates)
    metadata = {
        "git_head": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "git_status": subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT, text=True).splitlines(),
        "python": platform.python_version(), "platform": platform.platform(), "cpu": platform.processor(),
        "recorded_at": datetime.now(timezone.utc).isoformat(), "configs": CONFIGS,
        "effective": {name: engine_config(create_engine("greedy", **opts), opts.get("profile","baseline"), "basic")
                      for name, opts in CONFIGS.items()},
        "budget_ms": args.budget_ms, "repetitions": args.repetitions, "holdout": args.holdout,
        "candidate_settings": {
            name: getattr(create_engine("greedy", **opts), "candidate_options").config()
            for name, opts in CONFIGS.items() if name in ("retention", "composite", "reply", "combined")
        },
        "source_sha256": {p.relative_to(ROOT).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                          for folder in ("gomoku", "scripts") for p in (ROOT/folder).rglob("*.py")},
        "results": summary(fixtures, data, candidates),
    }
    save(args.output/"summary.json", metadata)
    print(json.dumps(metadata["results"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

