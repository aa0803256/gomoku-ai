"""Automated real-TCP match runner supporting round-robin and gauntlet experiments."""

import argparse
import asyncio
from collections import Counter
from contextlib import ExitStack
from datetime import datetime
import hashlib
import json
from pathlib import Path
import platform
import subprocess
import sys
from time import perf_counter

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from gomoku.board import Board  # noqa: E402
from gomoku.bots import ALGORITHMS, CANDIDATE_POLICIES, PROFILES  # noqa: E402
from scripts.elo import summarize_games  # noqa: E402


TRACKED_FILES = (
    "gomoku/board.py",
    "gomoku/arena.py",
    "gomoku/service.py",
    "gomoku/protocol.py",
    "gomoku/bots/__init__.py",
    "gomoku/bots/__main__.py",
    "gomoku/bots/client.py",
    "gomoku/bots/candidates.py",
    "gomoku/bots/common.py",
    "gomoku/bots/greedy.py",
    "gomoku/bots/mcts.py",
    "gomoku/bots/alphabeta.py",
    "gomoku/bots/cpp_engine.py",
    "gomoku/bots/tactics.py",
    "gomoku/bots/guard.py",
    "gomoku/bots/vcf.py",
    "cpp/gomoku_engine.cpp",
)


def parse_bot_spec(spec):
    """Parse `name:algo[:k=v,...]` into an engine spawn configuration."""
    parts = spec.split(":", 2)
    if len(parts) < 2 or not parts[0] or parts[1] not in ALGORITHMS:
        raise ValueError(f"无效的选手定义：{spec}，期望 name:algo[:key=val,...]")
    name, algo = parts[0], parts[1]
    options = {}
    if len(parts) == 3 and parts[2]:
        for item in parts[2].split(","):
            if "=" not in item:
                raise ValueError(f"无效的选项 {item!r}，期望 key=val")
            key, raw_val = item.split("=", 1)
            options[key.strip()] = raw_val.strip()

    cli_args = ["-B", "-m", "gomoku.bots", "--algo", algo, "--name", name]
    if "depth" in options:
        cli_args.extend(["--depth", str(int(options["depth"]))])
    if "simulations" in options:
        cli_args.extend(["--simulations", str(int(options["simulations"]))])
    if "vcf" in options:
        flag = options["vcf"].lower()
        if flag in ("1", "true", "yes", "on"):
            cli_args.append("--vcf")
        elif flag not in ("0", "false", "no", "off"):
            raise ValueError(f"无效的 vcf 开关：{options['vcf']}")
    if "ordering" in options:
        ordering = options["ordering"]
        if ordering not in ("contiguous", "jump"):
            raise ValueError(f"无效的 ordering：{ordering}")
        cli_args.extend(["--ordering", ordering])
    if "rollout" in options:
        rollout = options["rollout"]
        if rollout not in ("random", "heuristic"):
            raise ValueError(f"无效的 rollout：{rollout}")
        cli_args.extend(["--rollout", rollout])
    if "pvs" in options:
        flag = options["pvs"].lower()
        if flag in ("1", "true", "yes", "on"):
            cli_args.append("--pvs")
        elif flag not in ("0", "false", "no", "off"):
            raise ValueError(f"无效的 pvs 开关：{options['pvs']}")
    if "profile" in options:
        profile = options["profile"]
        if profile not in PROFILES or profile != "baseline" and algo == "cpp_enhanced":
            raise ValueError(f"选手 {algo} 不支持配置 {profile}")
        cli_args.extend(["--profile", profile])
    if "candidate_policy" in options:
        policy = options["candidate_policy"]
        if policy not in CANDIDATE_POLICIES:
            raise ValueError(f"无效的候选策略：{policy}")
        cli_args.extend(["--candidate-policy", policy])
    if "telemetry" in options:
        if options["telemetry"] not in ("off", "basic", "full"):
            raise ValueError(f"无效的遥测配置：{options['telemetry']}")
        cli_args.extend(["--telemetry", options["telemetry"]])
    for key in ("candidate_radius", "candidate_limit", "reserve_limit", "rollout_plies",
                "rollout_sample", "vcf_attacks", "vcf_ms"):
        if key in options:
            cli_args.extend(["--" + key.replace("_", "-"), str(int(options[key]))])
    for key in ("composite_scoring", "reply_check"):
        if key in options:
            switch = "--" + key.replace("_", "-")
            if options[key].lower() in ("1", "true", "yes", "on"):
                cli_args.append(switch)
            elif options[key].lower() in ("0", "false", "no", "off"):
                cli_args.append("--no-" + switch[2:])
            else:
                raise ValueError(f"无效的 {key} 开关：{options[key]}")
    for key in ("candidate_scope", "expansion", "rollout_cutoff", "guard"):
        if key in options:
            cli_args.extend(["--" + key.replace("_", "-"), options[key]])
    if "root_proof" in options:
        if options["root_proof"].lower() in ("1", "true", "yes", "on"):
            cli_args.append("--root-proof")
        elif options["root_proof"].lower() not in ("0", "false", "no", "off"):
            raise ValueError(f"无效 root_proof：{options['root_proof']}")
    for key in ("fast_order", "adaptive", "opponent_vcf"):
        if key in options:
            if options[key] in ("1","true"):
                cli_args.append("--"+key.replace("_","-"))
            elif options[key] not in ("0","false"):
                raise ValueError(key)
    unknown = set(options) - {"guard","fast_order","adaptive","opponent_vcf","depth", "simulations", "vcf", "ordering", "rollout", "pvs", "profile",
                              "candidate_policy", "candidate_radius", "candidate_limit", "reserve_limit",
                              "composite_scoring", "reply_check", "telemetry", "candidate_scope",
                              "expansion", "rollout_plies", "rollout_sample", "rollout_cutoff",
                              "vcf_attacks", "vcf_ms", "root_proof"}
    if unknown:
        raise ValueError(f"不支持的选手参数：{', '.join(sorted(unknown))}")
    return {"name": name, "algo": algo, "options": options, "cli_args": cli_args}


def build_pairings(bot_names, mode, target=None):
    if mode == "round-robin":
        return [bot_names]
    if mode == "gauntlet":
        if not target or target not in bot_names:
            raise ValueError(f"--target 必须是已定义的选手之一：{bot_names}")
        opponents = [name for name in bot_names if name != target]
        if not opponents:
            raise ValueError("gauntlet 模式至少需要一名对手")
        return [[target, opponent] for opponent in opponents]
    raise ValueError(f"未知模式：{mode}")


def verify_and_extract_game(record, fixture, names_by_id, openings_by_id, timeout_ms):
    """Replay every move from scratch with Board and assert referee consistency."""
    assert record["result"] == fixture["result"]
    assert record["seeds"] == fixture["seeds"]
    assert record["opening_id"] == fixture["opening_id"]
    assert record["timeout_ms"] == timeout_ms
    assert (record["black"]["player_id"], record["white"]["player_id"]) == (
        fixture["black_id"],
        fixture["white_id"],
    )
    assert record["initial_moves"] == openings_by_id[record["opening_id"]]["initial_moves"]

    black = names_by_id[fixture["black_id"]]
    white = names_by_id[fixture["white_id"]]
    board = Board.from_opening(record["initial_moves"])
    line = []
    for move in record["moves"]:
        assert not line and board.empty_count
        assert (move["turn"], move["color"]) == (board.turn, board.color)
        point = (move["x"], move["y"])
        assert board.legal(*point)
        assert 0 <= move["elapsed_ms"] <= timeout_ms
        board.play(*point, board.color)
        line = board.winning_line(*point)

    reason = record["result"]["reason"]
    winner = names_by_id.get(record["result"]["winner"])
    if reason == "FIVE":
        assert line and line == record["result"]["winning_line"]
        assert winner == (black, white)[record["moves"][-1]["color"] - 1]
    elif reason == "BOARD_FULL":
        assert not line and not board.empty_count and winner is None
    else:
        assert not line and board.empty_count

    return {
        "game_id": record["game_id"],
        "tournament_id": record["tournament_id"],
        "sequence": fixture["sequence"],
        "opening_id": record["opening_id"],
        "black": black,
        "white": white,
        "winner": winner,
        "outcome": record["result"]["outcome"],
        "reason": reason,
        "formal_moves": len(record["moves"]),
        "initial_moves": len(record["initial_moves"]),
        "move_details": record["moves"],
    }


def _git_state(project, allow_dirty):
    def git(*arguments):
        return subprocess.check_output(["git", *arguments], cwd=project, text=True).strip()

    dirty = bool(git("status", "--porcelain"))
    if dirty and not allow_dirty:
        raise SystemExit("Run from a clean Git checkout, or pass --allow-dirty.")
    return git("rev-parse", "HEAD"), dirty


async def run_match(args):
    from aiohttp.test_utils import TestClient, TestServer
    from gomoku.arena import Arena
    from gomoku.service import TournamentService
    from gomoku.web import create_app

    bots_cfg = [parse_bot_spec(spec) for spec in args.bot]
    if args.bots_json:
        loaded = json.loads(Path(args.bots_json).read_text(encoding="utf-8"))
        for entry in loaded:
            bots_cfg.append(parse_bot_spec(entry) if isinstance(entry, str) else entry)
    if len(bots_cfg) < 2:
        raise SystemExit("至少需要两位选手")
    bot_names = [b["name"] for b in bots_cfg]
    if len(set(bot_names)) != len(bot_names):
        raise SystemExit("选手名称必须唯一")

    custom_openings = json.loads(args.opening_file.read_text("utf8")) if args.opening_file else {}
    opening_ids = [item.strip() for item in args.openings.split(",") if item.strip()]
    pairings = build_pairings(bot_names, args.mode, args.target)
    commit, dirty = _git_state(PROJECT_ROOT, args.allow_dirty)

    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    run_config = {
        "commit": commit,
        "dirty": dirty,
        "mode": args.mode,
        "target": args.target,
        "platform": platform.platform(),
        "python": platform.python_version(),
        "cpu_identifier": platform.processor(),
        "time_limit_ms": args.timeout_ms,
        "base_seed": args.seed,
        "openings": opening_ids,
        "custom_openings": custom_openings,
        "pairings": pairings,
        "bots": {b["name"]: b["cli_args"] for b in bots_cfg},
    }
    (output / "run-config.json").write_text(
        json.dumps(run_config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    arena = Arena()
    listener = await arena.listen("127.0.0.1", 0)
    port = listener.sockets[0].getsockname()[1]
    service = TournamentService(arena, output)
    for opening_id, moves in custom_openings.items():
        if opening_id in service._openings:
            raise ValueError(f"开局 ID 与内置配置冲突：{opening_id}")
        Board.from_opening(moves)
        service._openings[opening_id] = {
            "opening_id": opening_id, "name": opening_id,
            "move_count": len(moves), "initial_moves": moves,
        }
    openings_by_id = {o["opening_id"]: o for o in service.openings()}
    for oid in opening_ids:
        if oid not in openings_by_id:
            raise SystemExit(f"未知开局 ID：{oid}")

    web = TestClient(TestServer(create_app(service)))
    processes = []
    started = perf_counter()
    started_at = datetime.now().astimezone().isoformat()
    all_games = []
    tournament_ids = []
    try:
        await web.start_server()
        async with web.ws_connect("/ws/live") as socket:
            with ExitStack() as stack:
                for cfg in bots_cfg:
                    log = stack.enter_context((output / f"{cfg['name']}.log").open("wb"))
                    processes.append(await asyncio.create_subprocess_exec(
                        sys.executable, *cfg["cli_args"], "--port", str(port),
                        cwd=PROJECT_ROOT, stdout=log, stderr=subprocess.STDOUT,
                    ))
            async with asyncio.timeout(15):
                while True:
                    snapshot = await socket.receive_json()
                    online = {
                        player["name"]: player["player_id"]
                        for player in snapshot["players"]
                        if player["online"]
                    }
                    if set(bot_names) <= set(online):
                        break

            names_by_id = {player_id: name for name, player_id in online.items()}
            total_expected = sum(len(group) * (len(group) - 1) * len(opening_ids) for group in pairings)
            done_count = 0

            for round_idx, group in enumerate(pairings, start=1):
                options = {
                    "player_ids": [online[name] for name in group],
                    "opening_ids": opening_ids,
                    "timeout_ms": args.timeout_ms,
                    "base_seed": args.seed,
                }
                async with web.post("/api/tournaments", json=options) as resp:
                    if resp.status != 201:
                        raise RuntimeError(await resp.text())
                    created = await resp.json()
                tournament_ids.append(created["tournament_id"])
                printed = set()
                async with asyncio.timeout(3600):
                    while True:
                        snapshot = await socket.receive_json()
                        tournament = snapshot["tournament"]
                        if not tournament or tournament["tournament_id"] != created["tournament_id"]:
                            continue
                        for fixture in tournament["fixtures"]:
                            if fixture["record_saved"] and fixture["game_id"] not in printed:
                                printed.add(fixture["game_id"])
                                done_count += 1
                                res = fixture["result"]
                                b_name = names_by_id[fixture["black_id"]]
                                w_name = names_by_id[fixture["white_id"]]
                                w_label = names_by_id.get(res["winner"])
                                print(
                                    f"[{done_count}/{total_expected}] R{round_idx} "
                                    f"{fixture['opening_id']}: {b_name}(B) vs {w_name}(W) -> "
                                    f"{w_label} ({res['reason']})",
                                    flush=True,
                                )
                        if tournament["status"] != "RUNNING":
                            break
                assert tournament["status"] == "COMPLETED", tournament["status"]
                assert all(p["online"] for p in snapshot["players"])
                assert all(proc.returncode is None for proc in processes)

                pairs = Counter(
                    (row["opening_id"], row["black_id"], row["white_id"])
                    for row in tournament["fixtures"]
                )
                expected_pairs = Counter(
                    (oid, online[a], online[b])
                    for oid in opening_ids
                    for i, a in enumerate(group)
                    for j, b in enumerate(group)
                    if i != j
                )
                assert pairs == expected_pairs

                for fixture in tournament["fixtures"]:
                    gid = fixture["game_id"]
                    assert fixture["record_saved"]
                    async with web.get(f"/api/games/{gid}") as resp:
                        assert resp.status == 200
                        record = await resp.json()
                    disk_record = json.loads((output / "games" / f"{gid}.json").read_text(encoding="utf-8"))
                    assert record == disk_record
                    all_games.append(verify_and_extract_game(
                        record, fixture, names_by_id, openings_by_id, args.timeout_ms
                    ))

        finished_at = datetime.now().astimezone().isoformat()
        duration_s = round(perf_counter() - started, 3)
        aggregated = summarize_games(bot_names, all_games)
        compact_games = [
            {k: v for k, v in g.items() if k != "move_details"}
            for g in all_games
        ]
        summary = {
            "started_at": started_at,
            "finished_at": finished_at,
            "duration_s": duration_s,
            "tournament_ids": tournament_ids,
            "settings": run_config,
            "source_sha256": {
                rel: hashlib.sha256((PROJECT_ROOT / rel).read_bytes()).hexdigest()
                for rel in TRACKED_FILES
            },
            "total_games": len(compact_games),
            "total_formal_moves": sum(g["formal_moves"] for g in compact_games),
            "all_records_replayed": True,
            "all_clients_online_after_games": True,
            **aggregated,
            "games": compact_games,
        }
        (output / "summary.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(json.dumps({
            "total_games": summary["total_games"],
            "duration_s": summary["duration_s"],
            "reasons": summary["reasons"],
            "standings": summary["standings"],
            "elo": summary["elo"],
            "telemetry": summary["telemetry"],
        }, ensure_ascii=False, indent=2), flush=True)
    finally:
        listener.close()
        await web.close()
        await service.close()
        await arena.close()
        await listener.wait_closed()
        for proc in processes:
            if proc.returncode is None:
                proc.terminate()
                try:
                    await asyncio.wait_for(proc.wait(), 3)
                except TimeoutError:
                    proc.kill()
                    await proc.wait()


def main(argv=None):
    parser = argparse.ArgumentParser(description="五子棋多进程真实 TCP 自动化对局与统计脚本")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--openings", default="empty,balanced,diagonal")
    parser.add_argument("--opening-file", type=Path, help="自定义开局 JSON，键为 ID，值为走子数组")
    parser.add_argument("--timeout-ms", type=int, default=2000)
    parser.add_argument("--seed", type=int, default=41)
    parser.add_argument("--mode", choices=("round-robin", "gauntlet"), default="round-robin")
    parser.add_argument("--target", help="gauntlet 模式下的核心测试选手名称")
    parser.add_argument("--bot", action="append", default=[],
                        help="选手定义：name:algo[:depth=N,simulations=M,vcf=1]")
    parser.add_argument("--bots-json", type=Path, help="包含选手定义列表的 JSON 文件")
    parser.add_argument("--allow-dirty", action="store_true")
    args = parser.parse_args(argv)
    asyncio.run(run_match(args))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
