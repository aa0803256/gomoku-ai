"""Stage five frozen configurations and bounded real TCP schedules."""
from concurrent.futures import ThreadPoolExecutor
from itertools import combinations
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

from mcts_ablation import ROOT, CONFIGS as MCTS_CONFIGS
from gomoku.bots import create_engine, engine_config

DATA = ROOT / "docs/experiments/stage5"
GREEDY = {"profile": "correctness", "ordering": "jump", "candidate_policy": "protected"}
M8 = MCTS_CONFIGS["M8"]
C = {**M8, "guard": "dynamic", "fast_order": True, "adaptive": True}
CONFIGS = {
    "G0": ("greedy", {}),
    "G1": ("greedy", {"profile": "correctness"}),
    "GP": ("greedy", GREEDY),
    "GD": ("greedy", {**GREEDY, "guard": "dynamic"}),
    "GT": ("greedy", {"profile": "tactical", "guard": "dynamic"}),
    "M1": ("mcts", MCTS_CONFIGS["M1"]),
    "M7": ("mcts", MCTS_CONFIGS["M7"]),
    "M8": ("mcts", M8),
    "D": ("mcts", {**M8, "guard": "dynamic"}),
    "C": ("mcts", C),
    "CO": ("mcts", {**C, "opponent_vcf": True}),
    "A": ("alphabeta", {"depth": 3}),
    "E": ("enhanced", {"depth": 5}),
    "X": ("cpp_enhanced", {"depth": 12}),
}
OPENINGS = {
    "screen5": [(7, 7), (8, 9), (6, 6), (9, 8), (7, 9), (5, 8)],
    "select5": [(7, 7), (8, 6), (6, 8), (9, 7), (5, 7), (7, 9)],
    "league5": [(7, 7), (6, 8), (9, 8), (8, 9), (7, 5), (5, 7)],
    "work5": [(7, 7), (8, 7), (6, 9), (7, 9), (9, 6), (5, 8)],
}
SEEDS = {"screen": 508091, "choose": 519193, "final": 593531, "work": 501241}
FROZEN_SCREEN = [
    ("GP", "GD"), ("GP", "GT"), ("G0", "G1"), ("M1", "M7"),
    ("M8", "D"), ("M8", "C"), ("M8", "CO"),
]
FROZEN_CHOOSE = [
    ("GP", "GD"), ("GP", "GT"), ("M8", "D"), ("M8", "C"), ("M8", "CO"),
]


def dump(path, data):
    with path.open("x", encoding="utf8") as stream:
        json.dump(data, stream, indent=2, ensure_ascii=False)
        stream.write("\n")


def definition(name, fixed_work=False):
    algo, settings = CONFIGS[name]
    settings = {**settings}
    if fixed_work and algo == "mcts":
        settings["simulations"] = 96
    return algo, settings


def spec(name, fixed_work=False):
    algo, settings = definition(name, fixed_work)
    args = {**settings, "telemetry": "full"}
    return f"{name}:{algo}:" + ",".join(
        f"{key}={int(value) if type(value) is bool else value}" for key, value in args.items())


def play(phase, pair, output_root):
    opening = {"screen": "screen5", "choose": "select5", "final": "league5", "work": "work5"}[phase]
    budget = 250 if phase == "screen" else 2000
    dest = output_root / phase / ("-".join(pair))
    options = ["--output", str(dest), "--allow-dirty", "--openings", opening,
               "--opening-file", str(DATA / "openings.json"), "--timeout-ms", str(budget),
               "--seed", str(SEEDS[phase])]
    for name in pair:
        options.extend(["--bot", spec(name, fixed_work=phase == "work")])
    with dest.with_suffix(".log").open("xb") as log:
        subprocess.run([sys.executable, "-B", "-X", "utf8", "scripts/match_runner.py", *options],
                       cwd=ROOT, stdout=log, stderr=subprocess.STDOUT,
                       env={**os.environ, "PYTHONUTF8": "1"}, check=True)
    print(phase, *pair, flush=True)


def freeze():
    dump(DATA / "openings.json", {k: [dict(x=x, y=y) for x, y in v] for k, v in OPENINGS.items()})
    dump(DATA / "plan.json", {
        "screen_pairs": FROZEN_SCREEN, "primary_selection_pairs": FROZEN_CHOOSE,
        "holdout_openings": OPENINGS, "seed_by_phase": SEEDS,
        "limits": {"screen_games": 14, "selection_games": 10, "league_games": 30, "work_games": 6},
        "concurrent_referees": 3,
        "selection_rule": {
            "mcts": "retain M8 unless an experimental candidate wins the primary swap without timeout; tie keeps both as options, M8 as league representative",
            "greedy": "prefer dynamic over unguarded on independently correct defenses if the primary swap is win or tie; prefer fewer options when tied in accuracy and primary score",
        },
    })
    dump(DATA / "configs.json", {name: {
        "spec": spec(name), "algorithm": algo, "options": opts,
        "effective": engine_config(create_engine(algo, **opts), opts.get("profile", "baseline"), "full"),
    } for name, (algo, opts) in CONFIGS.items()})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=["freeze", "screen", "choose", "work", "final"])
    parser.add_argument("--output", type=Path, default=DATA, help="批跑输出根目录。开局及阵容仍读取已冻结配置。")
    args = parser.parse_args()
    phase = args.phase
    if phase == "freeze":
        freeze()
        return
    (args.output / phase).mkdir(parents=True, exist_ok=True)
    if phase == "screen":
        pairs = FROZEN_SCREEN
    elif phase == "choose":
        pairs = FROZEN_CHOOSE
    else:
        roster = json.loads((DATA / "release.json").read_text("utf8"))["league_roster"]
        pairs = list(combinations(roster, 2)) if phase == "final" else [
            (roster[0], roster[1]), (roster[2], roster[3]), (roster[4], roster[5])]
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(lambda pair: play(phase, pair, args.output), pairs))


if __name__ == "__main__":
    main()
