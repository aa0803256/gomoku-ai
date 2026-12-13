"""Offline single-variable ablation experiments for the α–β search baseline."""

import argparse
from collections import OrderedDict
from datetime import datetime
import hashlib
import json
from pathlib import Path
import platform
from statistics import median
import subprocess
import sys
import time

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from gomoku.board import Board  # noqa: E402
from gomoku.bots.alphabeta import (  # noqa: E402
    INFINITY,
    FullPosition,
    Position,
    Search,
    negamax,
)
from gomoku.bots.common import WIN_SCORE, fallback_move, ranked_moves  # noqa: E402


DEFAULT_BASELINE_JSON = PROJECT_ROOT / "docs" / "experiments" / "2026-12-12-search-baseline.json"
TRACKED_FILES = (
    "gomoku/board.py",
    "gomoku/bots/common.py",
    "gomoku/bots/alphabeta.py",
)


def sha256_file(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def git_info(project_root):
    def _run(*args):
        return subprocess.check_output(["git", *args], cwd=project_root, text=True).strip()

    try:
        commit = _run("rev-parse", "HEAD")
        dirty = bool(_run("status", "--porcelain"))
    except (OSError, subprocess.CalledProcessError):
        commit = None
        dirty = None
    return commit, dirty


def load_baseline_cases(baseline_path=DEFAULT_BASELINE_JSON):
    data = json.loads(Path(baseline_path).read_text(encoding="utf-8"))
    cases = {}
    for name, item in data["cases"].items():
        opening = [{"x": x, "y": y} for x, y in item["opening"]]
        board = Board.from_opening(opening)
        cases[name] = {
            "opening": item["opening"],
            "reference": item.get("reference", []),
            "board": board,
            "color": board.color,
        }
    return cases


def run_search_once(board, color, *, position_cls, depths, use_table, budget_ms):
    backup = fallback_move(board)
    assert backup is not None
    table = OrderedDict() if use_table else None
    deadline = time.monotonic() + budget_ms / 1000.0
    start = time.perf_counter()
    search = Search(deadline, table)
    move, score, completed = backup, None, 0
    expired = False
    snapshot = Board(board.cells)
    try:
        root_moves = ranked_moves(snapshot, color, deadline)
        move = root_moves[0]
        position = position_cls(snapshot)
        for depth in depths:
            score, move = negamax(position, color, depth, -INFINITY, INFINITY,
                                  search, root_moves=root_moves)
            completed = depth
            if abs(score) == WIN_SCORE:
                break
    except Exception as exc:
        if exc.__class__.__name__ == "SearchExpired":
            expired = True
        else:
            raise
    elapsed_ms = round((time.perf_counter() - start) * 1000.0, 3)
    return {
        "move": list(move),
        "score": score,
        "depth": completed,
        "nodes": search.nodes,
        "tt_hits": search.hits if use_table else 0,
        "elapsed_ms": elapsed_ms,
        "expired": expired,
    }


def _median_metrics(runs):
    return {
        "move": runs[0]["move"],
        "score": runs[0]["score"],
        "depth": int(median(r["depth"] for r in runs)),
        "nodes": int(median(r["nodes"] for r in runs)),
        "tt_hits": int(median(r["tt_hits"] for r in runs)),
        "median_elapsed_ms": round(median(r["elapsed_ms"] for r in runs), 3),
    }


def run_ablation_suite(cases, *, repetitions=3, budget_ms=2000,
                       fixed_depths=(3, 4), id_max_depth=8):
    # Warm up imports / globals briefly on a fresh board copy
    first_case = next(iter(cases.values()))
    run_search_once(first_case["board"], first_case["color"],
                    position_cls=Position, depths=(1,), use_table=False, budget_ms=500)

    incremental_results = {}
    for depth in fixed_depths:
        depth_key = f"depth_{depth}"
        incremental_results[depth_key] = {}
        for case_name, case in cases.items():
            full_runs, inc_runs = [], []
            for rep in range(repetitions):
                order = ("full", "inc") if rep % 2 == 0 else ("inc", "full")
                for kind in order:
                    cls = FullPosition if kind == "full" else Position
                    res = run_search_once(case["board"], case["color"],
                                          position_cls=cls, depths=(depth,),
                                          use_table=False, budget_ms=max(budget_ms, 30_000))
                    if kind == "full":
                        full_runs.append(res)
                    else:
                        inc_runs.append(res)
            for f_run, i_run in zip(full_runs, inc_runs):
                if (f_run["score"] != i_run["score"]
                        or f_run["move"] != i_run["move"]
                        or f_run["nodes"] != i_run["nodes"]):
                    raise AssertionError(
                        f"Incremental mismatch at {case_name} depth={depth}: "
                        f"full={f_run} vs inc={i_run}"
                    )
            f_med = _median_metrics(full_runs)
            i_med = _median_metrics(inc_runs)
            speedup = round(f_med["median_elapsed_ms"] / i_med["median_elapsed_ms"], 2) if i_med["median_elapsed_ms"] > 0 else None
            incremental_results[depth_key][case_name] = {
                "full": {**f_med, "runs": full_runs},
                "incremental": {**i_med, "runs": inc_runs},
                "exact_match": True,
                "speedup": speedup,
            }

    tt_fixed_results = {}
    fixed_tt_depth = max(fixed_depths)
    for case_name, case in cases.items():
        off_runs, on_runs = [], []
        for rep in range(repetitions):
            order = (False, True) if rep % 2 == 0 else (True, False)
            for use_tt in order:
                res = run_search_once(case["board"], case["color"],
                                      position_cls=Position, depths=(fixed_tt_depth,),
                                      use_table=use_tt, budget_ms=max(budget_ms, 30_000))
                (on_runs if use_tt else off_runs).append(res)
        for off_r, on_r in zip(off_runs, on_runs):
            if off_r["score"] != on_r["score"]:
                raise AssertionError(
                    f"TT fixed-depth score mismatch at {case_name} depth={fixed_tt_depth}: "
                    f"off={off_r} vs on={on_r}"
                )
        off_med = _median_metrics(off_runs)
        on_med = _median_metrics(on_runs)
        node_reduction = round(1.0 - on_med["nodes"] / off_med["nodes"], 4) if off_med["nodes"] else 0.0
        tt_fixed_results[case_name] = {
            "depth": fixed_tt_depth,
            "tt_off": {**off_med, "runs": off_runs},
            "tt_on": {**on_med, "runs": on_runs},
            "score_match": True,
            "node_reduction_ratio": node_reduction,
        }

    tt_id_results = {}
    depths_id = tuple(range(1, id_max_depth + 1))
    for case_name, case in cases.items():
        off_runs, on_runs = [], []
        for rep in range(repetitions):
            order = (False, True) if rep % 2 == 0 else (True, False)
            for use_tt in order:
                res = run_search_once(case["board"], case["color"],
                                      position_cls=Position, depths=depths_id,
                                      use_table=use_tt, budget_ms=budget_ms)
                (on_runs if use_tt else off_runs).append(res)
        tt_id_results[case_name] = {
            "budget_ms": budget_ms,
            "max_depth": id_max_depth,
            "tt_off": {**_median_metrics(off_runs), "runs": off_runs},
            "tt_on": {**_median_metrics(on_runs), "runs": on_runs},
        }

    return {
        "incremental_vs_full": incremental_results,
        "tt_fixed_depth": tt_fixed_results,
        "tt_iterative_deepening": tt_id_results,
    }


def format_markdown_summary(report):
    lines = ["# 单变量消融实验汇总", ""]
    inc = report["results"]["incremental_vs_full"]
    for depth_key, cases in inc.items():
        lines.append(f"## 1. 增量评估 vs 全量评估（{depth_key}，无置换表）")
        lines.append("")
        lines.append("| 局面 | 共同分值 | 节点 | 全量中位 (ms) | 增量中位 (ms) | 加速比 |")
        lines.append("| --- | ---: | ---: | ---: | ---: | ---: |")
        for name, item in cases.items():
            lines.append(
                f"| {name} | {item['full']['score']} | {item['full']['nodes']} | "
                f"{item['full']['median_elapsed_ms']:.3f} | "
                f"{item['incremental']['median_elapsed_ms']:.3f} | {item['speedup']}× |"
            )
        lines.append("")

    lines.append("## 2. 置换表开关对照（固定深度，含增量评估）")
    lines.append("")
    lines.append("| 局面 | 深度 | 分值 | 关闭节点 / ms | 开启节点 / ms | TT 命中 | 节点变化 |")
    lines.append("| --- | ---: | ---: | ---: | ---: | ---: | ---: |")
    for name, item in report["results"]["tt_fixed_depth"].items():
        off_m, on_m = item["tt_off"], item["tt_on"]
        lines.append(
            f"| {name} | {item['depth']} | {off_m['score']} | "
            f"{off_m['nodes']} / {off_m['median_elapsed_ms']:.3f} | "
            f"{on_m['nodes']} / {on_m['median_elapsed_ms']:.3f} | "
            f"{on_m['tt_hits']} | {item['node_reduction_ratio']*100:.2f}% |"
        )
    lines.append("")

    lines.append("## 3. 置换表开关对照（迭代加深 1..8，2000 ms 预算）")
    lines.append("")
    lines.append("| 局面 | 关闭（完成深度 / 节点 / ms） | 开启（完成深度 / 节点 / TT命中 / ms） |")
    lines.append("| --- | ---: | ---: |")
    for name, item in report["results"]["tt_iterative_deepening"].items():
        off_m, on_m = item["tt_off"], item["tt_on"]
        lines.append(
            f"| {name} | {off_m['depth']} / {off_m['nodes']} / {off_m['median_elapsed_ms']:.3f} | "
            f"{on_m['depth']} / {on_m['nodes']} / {on_m['tt_hits']} / {on_m['median_elapsed_ms']:.3f} |"
        )
    return "\n".join(lines) + "\n"


def main(argv=None):
    parser = argparse.ArgumentParser(description="运行五子棋搜索单变量离线消融实验")
    parser.add_argument("--baseline", type=Path, default=DEFAULT_BASELINE_JSON)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--repetitions", type=int, default=3)
    parser.add_argument("--budget-ms", type=int, default=2000)
    args = parser.parse_args(argv)

    commit, dirty = git_info(PROJECT_ROOT)
    cases = load_baseline_cases(args.baseline)
    results = run_ablation_suite(cases, repetitions=args.repetitions, budget_ms=args.budget_ms)
    report = {
        "measured_at": datetime.now().astimezone().isoformat(),
        "commit": commit,
        "dirty": dirty,
        "environment": {
            "platform": platform.platform(),
            "python": platform.python_version(),
            "cpu_identifier": platform.processor(),
        },
        "source_sha256": {
            rel: sha256_file(PROJECT_ROOT / rel) for rel in TRACKED_FILES
        },
        "settings": {
            "baseline_file": str(args.baseline),
            "repetitions": args.repetitions,
            "budget_ms": args.budget_ms,
            "fixed_depths": [3, 4],
            "id_max_depth": 8,
        },
        "results": results,
    }
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "summary.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    summary_md = format_markdown_summary(report)
    (args.output / "summary.md").write_text(summary_md, encoding="utf-8")
    print(summary_md)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
