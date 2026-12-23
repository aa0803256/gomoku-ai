"""Create and evaluate a frozen, independently labelled tactical fixture set."""
import argparse
from collections import Counter
import hashlib
import itertools
import json
import math
import random
import time
from zipfile import ZipFile

from stage5 import DATA, ROOT, CONFIGS, dump
from tactical_ablation import bit, bits, coords, reference_forks, reference_wins, reference_targets, transform
from gomoku.board import Board, SIZE
from gomoku.bots import create_engine
from gomoku.bots.candidates import CandidateOptions, build_candidates

SEED = 589327
POINTS = [(x, y) for x in range(SIZE) for y in range(SIZE)]
FULL = (1 << (SIZE*SIZE)) - 1
ARCHIVE = ROOT / "docs/experiments/2026-12-16-stage2-tactical/raw-data.zip"

# Each entry declares the expected rule mechanism before any engine is run.
MOTIFS = {
    "immediate_five": ([(4,6),(5,6),(6,6),(7,6)], [(3,6),(13,11)], "win"),
    "unique_block": ([(5,6),(9,10)], [(10,3),(10,4),(10,5),(10,6),(10,7)], "block"),
    "two_wins": ([(4,8),(5,8),(6,8),(7,5),(7,6),(7,7)], [], "fork"),
    "block_two_wins": ([(3,4),(8,11)], [(5,3),(6,4),(7,5)], "deny"),
    "jump": ([(4,9),(6,9),(7,9)], [], "fork"),
    "compound": ([(4,7),(5,7),(7,7),(6,4),(6,6),(6,8)], [], "fork"),
    "counterkill": ([(4,4),(5,4),(6,4),(7,3)], [(8,8),(9,8),(10,8),(11,8),(12,8)], "block"),
    "edge": ([(9,0),(10,0),(11,0),(12,0)], [(8,0)], "win"),
    "corner": ([(1,1),(2,2),(3,3),(4,4)], [(5,5)], "win"),
    "continued_four": ([(4,7),(5,7),(7,7),(6,4),(6,6),(6,8)], [(3,7),(6,3)], "vcf"),
    "quiet": ([(5,7),(8,9)], [(9,7),(5,9)], "quiet"),
}
# These are the actual four-stone block motifs. The spare white stone in each
# case is remote so it cannot complete a five before the position is reached.
MOTIFS["unique_block"] = ([(10,2),(5,6),(9,10)], [(10,3),(10,4),(10,5),(10,6),(12,12)], "block")
MOTIFS["counterkill"] = ([(7,8),(4,4),(5,4),(6,4)], [(8,8),(9,8),(10,8),(11,8)], "block")


def masks(board):
    return tuple(sum(bit(x, y) for x, y in POINTS if board.cells[y][x] == color)
                 for color in (board.color, 3-board.color))


def forcing_proofs(own, opponent, remaining):
    """All first moves proved by independent five-window checks, with one example line each."""
    wins = reference_wins(own, opponent)
    if wins:
        return {move: [move] for move in bits(wins)}
    if remaining < 2:
        return {}
    counters = reference_wins(opponent, own)
    verified = {}
    for move in bits(FULL ^ (own | opponent)):
        if counters & ~move:
            continue
        replies = reference_wins(own | move, opponent)
        if replies.bit_count() >= 2:
            verified[move] = [move]
        elif replies:
            continuation = forcing_proofs(own | move, opponent | replies, remaining - 1)
            if continuation:
                verified[move] = [move, replies, *next(iter(continuation.values()))]
    return verified


def canonical(board):
    groups = [[p for p in POINTS if board.cells[p[1]][p[0]] == side] for side in (board.color, 3-board.color)]
    return min(tuple(tuple(sorted(transform(p, turn, mirror) for p in group)) for group in groups)
               for turn in range(4) for mirror in (False, True))


def make_position(rng, family, index, seen):
    own, opp, expected = MOTIFS[family]
    for _ in range(600):
        rotation, mirror = index % 4, index % 2
        black, white = [[transform(p, rotation, mirror) for p in stones] for stones in (own, opp)]
        white_to_move = index % 2 == 1
        if white_to_move:
            black, white = white, black
        pool = sorted(set(POINTS)-set(black)-set(white))
        rng.shuffle(pool)
        total_white = max(len(black) - white_to_move, len(white)) + 1
        total_black = total_white + white_to_move
        black.extend(pool.pop() for _ in range(total_black-len(black)))
        white.extend(pool.pop() for _ in range(total_white-len(white)))
        sequence = list(itertools.chain.from_iterable(zip(black,white))) + black[len(white):]
        opening = [dict(x=x,y=y) for x,y in sequence]
        try:
            board = Board.from_opening(opening)
        except ValueError:
            continue
        key = canonical(board)
        if key in seen:
            continue
        kind, targets = reference_targets(board)
        mine, other = masks(board)
        if family == "counterkill" and not reference_forks(mine,other):
            continue
        lines = {}
        if expected == "vcf":
            if kind != "quiet":
                continue
            proofs = forcing_proofs(mine, other, 4)
            if not proofs:
                continue
            targets = [coords(p)[0] for p in proofs]
            lines = {f"{x},{y}": [coords(p)[0] for p in path]
                     for (x,y), path in zip(targets, proofs.values())}
            kind = "vcf"
        if kind != expected:
            continue
        if kind == "quiet":
            targets = coords(FULL ^ (mine|other))
        seen.add(key)
        return dict(id=f"{family}-{index+1}", family=family, kind=kind, opening=opening,
                    color=board.color, targets=targets, lines=lines, scored=kind!="quiet")
    raise RuntimeError(f"Unable to label {family}-{index}")


def freeze():
    with ZipFile(ARCHIVE) as archive:
        old = json.loads(archive.read("archived-offline/fixtures.json"))["positions"]
    seen = {canonical(Board.from_opening(row["opening"])) for row in old}
    rng = random.Random(SEED)
    cases = [make_position(rng, family, index, seen)
             for family in MOTIFS for index in range(2)]
    target = DATA / "tactical-fixtures.json"
    dump(target, {"seed":SEED, "budget_ms":250, "engine_seed":701039, "positions":cases,
                  "quiet_policy":"Excluded from accuracy. Report legality only.",
                  "correctness_policy":"Immediate win, unique block, two-win attack/defense, or forcing proof within four attacks.",
                  "design":"Two newly constructed positions per family. Same-family samples share motifs."})
    (DATA/"tactical-fixtures.sha256").write_text(hashlib.sha256(target.read_bytes()).hexdigest()+"\n","ascii")


def evaluate(filename="tactical-results.json"):
    fixture = DATA / "tactical-fixtures.json"
    digest = hashlib.sha256(fixture.read_bytes()).hexdigest()
    assert digest == (DATA/"tactical-fixtures.sha256").read_text("ascii").strip()
    metadata = json.loads(fixture.read_text("utf8"))
    rows=[]
    for f in metadata["positions"]:
        for name,(algo,options) in CONFIGS.items():
            engine = create_engine(algo, **options)
            engine.start_game(metadata["engine_seed"])
            engine.trace = True
            if algo == "cpp_enhanced" and (DATA/"gomoku_engine.exe").is_file():
                engine.executable = DATA/"gomoku_engine.exe"
            board = Board.from_opening(f["opening"])
            targets = {tuple(p) for p in f["targets"]}
            try:
                policy = getattr(engine, "candidate_options", None)
                candidates = build_candidates(board, board.color, math.inf, policy or CandidateOptions(),
                                              jump=engine.jump_ordering).moves if policy else None
                started = time.perf_counter_ns()
                result = engine.choose_move(board, board.color, time.monotonic()+metadata["budget_ms"]/1000)
                elapsed = (time.perf_counter_ns()-started)/1e6
            finally:
                if hasattr(engine,"close"):
                    engine.close()
            move=(result.x,result.y)
            assert board.legal(*move)
            trace = result.telemetry()
            actual = trace.get("candidates")
            rows.append(dict(fixture=f["id"], kind=f["kind"], group=name, scored=f["scored"],
                             move=move, correct=move in targets, ms=elapsed,
                             candidate_plan_recall=bool(targets.intersection(candidates)) if candidates else None,
                             recorded_recall=(any(tuple(r[:2]) in targets for r in actual["rows"])
                                              if actual else None),
                             trace=trace))
    dump(DATA/filename, {"fixture_sha256":digest,"rows":rows})
    for name in CONFIGS:
        selected=[r for r in rows if r["group"]==name and r["scored"]]
        print(name,sum(r["correct"] for r in selected),len(selected),flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action",choices=("freeze","evaluate"))
    parser.add_argument("--result", default="tactical-results.json")
    args=parser.parse_args()
    if args.action == "freeze":
        freeze()
    else:
        evaluate(args.result)
