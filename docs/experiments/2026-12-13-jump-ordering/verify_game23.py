"""Offline verification of contiguous vs jump ordering on Game 23 turns 28 and 36."""

import json
from pathlib import Path
import platform
from statistics import median
import subprocess
import sys
import time

PROJECT_ROOT = Path(__file__).resolve().parents[3]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from gomoku.board import Board  # noqa: E402
from gomoku.bots import create_engine  # noqa: E402
from gomoku.bots.common import ranked_moves  # noqa: E402


GAME_FILE = (
    PROJECT_ROOT / "docs" / "experiments"
    / "2026-12-12-200645-four-engine-round-robin" / "games"
    / "f1a4620f44b94a8dba58e42302847a6c.json"
)
TARGET_MOVE = (4, 6)
BUDGET_MS = 1800
REPETITIONS = 3


def rebuild_turn(record, turn):
    board = Board.from_opening(record["initial_moves"])
    for move in record["moves"]:
        if move["turn"] == turn:
            break
        board.play(move["x"], move["y"], move["color"])
    return board


def main():
    record = json.loads(GAME_FILE.read_text(encoding="utf-8"))
    commit = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=PROJECT_ROOT, text=True
    ).strip()
    positions = []

    for turn in (28, 36):
        board = rebuild_turn(record, turn)
        color = board.color
        ranks = {}
        for mode in ("contiguous", "jump"):
            candidates = ranked_moves(board, color, time.monotonic() + 5, limit=225, jump=(mode == "jump"))
            top12 = candidates[:12]
            ranks[mode] = {
                "rank_1_based": candidates.index(TARGET_MOVE) + 1 if TARGET_MOVE in candidates else None,
                "in_top_12": TARGET_MOVE in top12,
                "top12": [list(pt) for pt in top12],
            }

        runs = {"contiguous": [], "jump": []}
        for rep in range(REPETITIONS):
            order = ("contiguous", "jump") if rep % 2 == 0 else ("jump", "contiguous")
            for mode in order:
                engine = create_engine("enhanced", depth=8, vcf=False, ordering=mode)
                engine.start_game(41)
                start = time.perf_counter()
                decision = engine.choose_move(board, color, time.monotonic() + BUDGET_MS / 1000.0)
                elapsed_ms = round((time.perf_counter() - start) * 1000.0, 3)
                runs[mode].append({
                    "move": [decision.x, decision.y],
                    "depth": decision.depth,
                    "nodes": decision.nodes,
                    "tt_hits": decision.tt_hits,
                    "score": decision.score,
                    "elapsed_ms": elapsed_ms,
                })

        summary = {}
        for mode in ("contiguous", "jump"):
            items = runs[mode]
            summary[mode] = {
                "candidate_info": ranks[mode],
                "move": items[0]["move"],
                "score": items[0]["score"],
                "median_depth": int(median(r["depth"] for r in items)),
                "median_nodes": int(median(r["nodes"] for r in items)),
                "median_elapsed_ms": round(median(r["elapsed_ms"] for r in items), 3),
                "runs": items,
            }
        positions.append({"turn": turn, "color": color, **summary})

    output = {
        "commit": commit,
        "platform": platform.platform(),
        "python": platform.python_version(),
        "budget_ms": BUDGET_MS,
        "repetitions": REPETITIONS,
        "target_move": list(TARGET_MOVE),
        "positions": positions,
    }
    out_path = Path(__file__).with_name("game23-replay.json")
    out_path.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(output, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
