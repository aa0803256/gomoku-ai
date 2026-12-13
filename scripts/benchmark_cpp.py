"""Offline benchmark comparing Python EnhancedAlphaBeta vs C++17 (with/without PVS)."""

import argparse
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
from gomoku.bots import create_engine  # noqa: E402


DEFAULT_BASELINE_JSON = PROJECT_ROOT / "docs" / "experiments" / "2026-12-12-search-baseline.json"
TRACKED_FILES = (
    "gomoku/board.py",
    "gomoku/bots/common.py",
    "gomoku/bots/alphabeta.py",
    "gomoku/bots/cpp_engine.py",
    "cpp/gomoku_engine.cpp",
)


def sha256_file(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def git_info(project_root):
    def _run(*args):
        return subprocess.check_output(["git", *args], cwd=project_root, text=True).strip()

    try:
        return _run("rev-parse", "HEAD"), bool(_run("status", "--porcelain"))
    except (OSError, subprocess.CalledProcessError):
        return None, None


def load_cases(baseline_path=DEFAULT_BASELINE_JSON):
    data = json.loads(Path(baseline_path).read_text(encoding="utf-8"))
    cases = {}
    for name, item in data["cases"].items():
        board = Board.from_opening([{"x": x, "y": y} for x, y in item["opening"]])
        cases[name] = {
            "opening": item["opening"],
            "board": board,
            "color": board.color,
        }
    return cases


def _run_once(engine, board, color, budget_ms):
    engine.start_game(41)
    start = time.perf_counter()
    decision = engine.choose_move(board, color, time.monotonic() + budget_ms / 1000.0)
    elapsed_ms = round((time.perf_counter() - start) * 1000.0, 3)
    return {
        "move": [decision.x, decision.y],
        "score": decision.score,
        "depth": decision.depth,
        "nodes": decision.nodes,
        "tt_hits": decision.tt_hits or 0,
        "elapsed_ms": elapsed_ms,
    }


def _aggregate(runs):
    med_nodes = int(median(r["nodes"] for r in runs))
    med_ms = round(median(r["elapsed_ms"] for r in runs), 3)
    nps = round(med_nodes * 1000.0 / med_ms, 1) if med_ms > 0 else None
    return {
        "move": runs[0]["move"],
        "score": runs[0]["score"],
        "median_depth": int(median(r["depth"] for r in runs)),
        "median_nodes": med_nodes,
        "median_tt_hits": int(median(r["tt_hits"] for r in runs)),
        "median_elapsed_ms": med_ms,
        "nodes_per_sec": nps,
        "runs": runs,
    }


def run_benchmark(cases, *, fixed_depth=4, budget_ms=2000, repetitions=3):
    py_fixed = create_engine("enhanced", depth=fixed_depth, vcf=False, ordering="contiguous")
    cpp_fixed_off = create_engine("cpp_enhanced", depth=fixed_depth, vcf=False, ordering="contiguous", pvs=False)
    cpp_fixed_on = create_engine("cpp_enhanced", depth=fixed_depth, vcf=False, ordering="contiguous", pvs=True)

    py_timed = create_engine("enhanced", depth=8, vcf=False, ordering="contiguous")
    cpp_timed_off = create_engine("cpp_enhanced", depth=14, vcf=False, ordering="contiguous", pvs=False)
    cpp_timed_on = create_engine("cpp_enhanced", depth=14, vcf=False, ordering="contiguous", pvs=True)

    try:
        # Warm up C++ subprocess once outside measured loop
        first_case = next(iter(cases.values()))
        _run_once(cpp_fixed_off, first_case["board"], first_case["color"], 200)
        _run_once(cpp_fixed_on, first_case["board"], first_case["color"], 200)

        fixed_results = {}
        for name, case in cases.items():
            buckets = {"py_enhanced": [], "cpp_pvs_off": [], "cpp_pvs_on": []}
            configs = (
                ("py_enhanced", py_fixed),
                ("cpp_pvs_off", cpp_fixed_off),
                ("cpp_pvs_on", cpp_fixed_on),
            )
            for rep in range(repetitions):
                ordered = configs if rep % 2 == 0 else tuple(reversed(configs))
                for label, eng in ordered:
                    buckets[label].append(_run_once(eng, case["board"], case["color"], 30_000))

            for rep in range(repetitions):
                s_py = buckets["py_enhanced"][rep]["score"]
                s_off = buckets["cpp_pvs_off"][rep]["score"]
                s_on = buckets["cpp_pvs_on"][rep]["score"]
                if not (s_py == s_off == s_on):
                    raise AssertionError(
                        f"Score mismatch at {name} depth={fixed_depth}: "
                        f"py={s_py}, cpp_off={s_off}, cpp_on={s_on}"
                    )

            agg = {label: _aggregate(runs) for label, runs in buckets.items()}
            py_ms = agg["py_enhanced"]["median_elapsed_ms"]
            cpp_ms = agg["cpp_pvs_off"]["median_elapsed_ms"]
            pvs_off_nodes = agg["cpp_pvs_off"]["median_nodes"]
            pvs_on_nodes = agg["cpp_pvs_on"]["median_nodes"]
            fixed_results[name] = {
                "depth": fixed_depth,
                "score_match": True,
                "cpp_speedup_vs_py": round(py_ms / cpp_ms, 2) if cpp_ms > 0 else None,
                "pvs_node_reduction": (
                    round(1.0 - pvs_on_nodes / pvs_off_nodes, 4) if pvs_off_nodes else 0.0
                ),
                **agg,
            }

        timed_results = {}
        for name, case in cases.items():
            buckets = {"py_enhanced": [], "cpp_pvs_off": [], "cpp_pvs_on": []}
            configs = (
                ("py_enhanced", py_timed),
                ("cpp_pvs_off", cpp_timed_off),
                ("cpp_pvs_on", cpp_timed_on),
            )
            for rep in range(repetitions):
                ordered = configs if rep % 2 == 0 else tuple(reversed(configs))
                for label, eng in ordered:
                    buckets[label].append(_run_once(eng, case["board"], case["color"], budget_ms))
            timed_results[name] = {label: _aggregate(runs) for label, runs in buckets.items()}
    finally:
        for eng in (cpp_fixed_off, cpp_fixed_on, cpp_timed_off, cpp_timed_on):
            eng.close()

    return {"fixed_depth": fixed_results, "timed_2000ms": timed_results}


def format_markdown(report):
    lines = ["# C++17 增强版与 PVS 离线评测汇总", ""]
    lines.append("## 1. 固定深度（depth=4，无 VCF）等价性与速度/PVS 消融")
    lines.append("")
    lines.append("| 局面 | 共同分值 | Python 耗时 (ms) | C++ PVS关 (ms / 节点) | C++ PVS开 (ms / 节点) | C++ 加速比 | PVS 节点变化 |")
    lines.append("| --- | ---: | ---: | ---: | ---: | ---: | ---: |")
    for name, item in report["results"]["fixed_depth"].items():
        py_m = item["py_enhanced"]
        off_m = item["cpp_pvs_off"]
        on_m = item["cpp_pvs_on"]
        lines.append(
            f"| {name} | {py_m['score']} | {py_m['median_elapsed_ms']:.3f} | "
            f"{off_m['median_elapsed_ms']:.3f} / {off_m['median_nodes']} | "
            f"{on_m['median_elapsed_ms']:.3f} / {on_m['median_nodes']} | "
            f"{item['cpp_speedup_vs_py']}× | {item['pvs_node_reduction']*100:.2f}% |"
        )
    lines.append("")
    lines.append(f"## 2. 同预算 {report['settings']['budget_ms']} ms（Python depth<=8 vs C++ depth<=14）")
    lines.append("")
    lines.append("| 局面 | Python (深度 / 节点 / ms) | C++ PVS关 (深度 / 节点 / nodes/s / ms) | C++ PVS开 (深度 / 节点 / nodes/s / ms) |")
    lines.append("| --- | ---: | ---: | ---: |")
    for name, item in report["results"]["timed_2000ms"].items():
        py_m = item["py_enhanced"]
        off_m = item["cpp_pvs_off"]
        on_m = item["cpp_pvs_on"]
        lines.append(
            f"| {name} | {py_m['median_depth']} / {py_m['median_nodes']} / {py_m['median_elapsed_ms']:.3f} | "
            f"{off_m['median_depth']} / {off_m['median_nodes']} / {off_m['nodes_per_sec']:.0f} / {off_m['median_elapsed_ms']:.3f} | "
            f"{on_m['median_depth']} / {on_m['median_nodes']} / {on_m['nodes_per_sec']:.0f} / {on_m['median_elapsed_ms']:.3f} |"
        )
    return "\n".join(lines) + "\n"


def main(argv=None):
    parser = argparse.ArgumentParser(description="离线评测 C++17 增强版与 PVS")
    parser.add_argument("--baseline", type=Path, default=DEFAULT_BASELINE_JSON)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--repetitions", type=int, default=3)
    parser.add_argument("--budget-ms", type=int, default=2000)
    args = parser.parse_args(argv)

    commit, dirty = git_info(PROJECT_ROOT)
    cases = load_cases(args.baseline)
    results = run_benchmark(cases, repetitions=args.repetitions, budget_ms=args.budget_ms)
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
            "fixed_depth": 4,
            "budget_ms": args.budget_ms,
            "repetitions": args.repetitions,
        },
        "results": results,
    }
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "summary.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    md = format_markdown(report)
    (args.output / "summary.md").write_text(md, encoding="utf-8")
    print(md)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
