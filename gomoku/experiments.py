"""Read-only research catalogue. Only curated evidence under docs is indexed."""

from collections import defaultdict
from functools import lru_cache
import hashlib
import json
from pathlib import Path
from statistics import median
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1] / "docs" / "experiments"
STAGE2 = "2026-12-16-stage2-tactical/results.json"
STAGE3 = "2026-12-16-stage3-mcts/results.json"
HISTORICAL = {
    "2026-12-12-195617-alpha-beta-match": "Alpha-Beta 基础与增强",
    "2026-12-12-200645-four-engine-round-robin": "四引擎循环赛",
    "2026-12-12-vcf-on-off/run": "VCF 开关对照",
    "2026-12-13-cpp-vs-python": "C++ 与 Python 实战",
    "2026-12-13-jump-ordering/match": "跳型排序实战",
    "2026-12-13-mcts-2s-gauntlet": "MCTS 两秒挑战赛",
    "2026-12-13-mcts-heuristic-gauntlet": "启发式 Rollout 挑战赛",
}


def read(path):
    if isinstance(path, str) and "!" in path:
        filename, member = path.split("!", 1)
        with ZipFile(ROOT / filename) as bundle:
            return json.loads(bundle.read(member))
    return json.loads((ROOT / path).read_bytes())


def archive(key, title, stage, kind, source, budget, **payload):
    return dict(id=key, title=title, stage=stage, kind=kind, source=source,
                budget=budget, **payload)


def match(key, title, stage, folder, budget=None, base_seed=None):
    games, players, pairs = {}, {}, defaultdict(list)
    for path in sorted((ROOT / folder).rglob("games/*.json")):
        game = read(path)
        gid = game["game_id"]
        black, white = game["black"], game["white"]
        for player in (black, white):
            entry = {k: player.get(k) for k in ("algo_tag", "version", "config")}
            if players.setdefault(player["name"], entry) != entry:
                raise ValueError(f"Conflicting configurations in {folder}")
        row = dict(id=gid, tournament=game["tournament_id"], seq=game["sequence"],
                   black=black["name"], white=white["name"], seeds=game.get("seeds"),
                   blackId=black["player_id"], whiteId=white["player_id"],
                   opening=game["opening_id"], limit=game["timeout_ms"],
                   moves=len(game["moves"]), initial=len(game["initial_moves"]),
                   reason=game["result"]["reason"], outcome=game["result"]["outcome"])
        if gid in games:
            if games[gid] != row:
                raise ValueError(f"Conflicting archive {gid}")
            continue
        games[gid] = row
        identity = (row["tournament"], row["opening"], row["limit"],
                    tuple(sorted((row["blackId"], row["whiteId"]))),
                    json.dumps(game["initial_moves"], sort_keys=True))
        pairs[identity].append(row)
    if not games:
        raise ValueError(f"No games in {folder}")
    for rows in pairs.values():
        if len(rows) == 2 and rows[0]["blackId"] == rows[1]["whiteId"] and (
                rows[0]["seeds"] and rows[0]["seeds"] == rows[1]["seeds"]):
            for row in rows:
                row["pair"] = min(r["id"] for r in rows)
    limits = sorted({r["limit"] for r in games.values()})
    return archive(key, title, stage, "对战", folder, budget or
                   " / ".join(map(str, limits)) + " ms", seed=base_seed,
                   games=sorted(games.values(), key=lambda g: (g["tournament"], g["seq"])),
                   players=players)


def tactics(rows):
    groups = defaultdict(list)
    for row in rows:
        if row.get("scored", True):
            groups[row["group"]].append(row)
    results = []
    for group, samples in groups.items():
        ids = [s.get("fixture", s.get("id")) for s in samples]
        if len(set(ids)) != len(ids) or any(type(s["correct"]) is not bool for s in samples):
            raise ValueError("Invalid tactical observations")
        errors = [s for s in samples if not s["correct"]]
        times = [s["ms"] for s in samples if s.get("ms") is not None]
        results.append(dict(name=group, total=len(samples), correct=len(samples)-len(errors),
                            attack=sum(s["kind"] in ("win", "fork", "vcf") for s in errors),
                            defense=sum(s["kind"] in ("block", "deny") for s in errors),
                            ms=median(times) if times else None))
    return results


def probe(key, title, stage, source):
    data = read(source)
    samples = data["samples"] if isinstance(data, dict) else data
    groups = defaultdict(list)
    for s in samples:
        label = f'{s["budget_ms"]} ms'
        if s.get("fixed_work"):
            label += " · 固定工作量"
        groups[label].append(s)
    return archive(key, title, stage, "性能", source, "TCP 单手探针",
                   parameters={"种子": sorted({s["seed"] for s in samples}),
                               "开局": sorted({s["opening"] for s in samples}),
                               "遥测": sorted({s.get("telemetry_mode", s.get("mode")) for s in samples})},
                   rows=[
        dict(name=label, total=len(rows), timeout=sum(s["reason"] == "MOVE_TIMEOUT" for s in rows),
             margin=min((s["margin_ms"] for s in rows if s.get("margin_ms") is not None), default=None))
        for label, rows in groups.items()])


@lru_cache(maxsize=1)
def catalogue():
    plan = read("stage5/plan.json")
    batches = [match(key, title, 5, "stage5/" + key,
                     "固定工作量 · 2,000 ms 保护" if key == "work" else None,
                     plan["seed_by_phase"][key])
               for key, title in (("final", "六引擎换先决赛"), ("screen", "短时限筛选"),
                                  ("choose", "配置选型"), ("work", "固定工作量对照"))]
    fixtures = "stage5/tactical-fixtures.json"
    fingerprint = hashlib.sha256((ROOT / fixtures).read_bytes()).hexdigest()
    suite = read(fixtures)
    configs = read("stage5/configs.json")
    for key, file, title in (("new", "results", "独立新题 · 首轮"),
                             ("compiled", "compiled", "独立新题 · 重编译验证")):
        source = f"stage5/tactical-{file}.json"
        raw = read(source)
        if raw["fixture_sha256"] != fingerprint:
            raise ValueError("Tactical suite fingerprint mismatch")
        expected = {item["id"]: item["scored"] for item in suite["positions"]}
        for group in configs:
            samples = [s for s in raw["rows"] if s["group"] == group]
            if len(samples) != len(expected) or {s["fixture"]: s["scored"] for s in samples} != expected:
                raise ValueError("Tactical suite incomplete")
        batches.append(archive(key, title, 5, "战术", source, f'{suite["budget_ms"]} ms',
                               parameters={k: v["effective"] for k, v in configs.items()},
                               rows=tactics(raw["rows"]), seed=suite["engine_seed"],
                               observations=len(raw["rows"]), fixtures=len(suite["positions"]),
                               fingerprint=fingerprint))
    for key, title, stage, source in (
        ("history", "历史困难集回归", 5, "stage5/historical-regression.json"),
        ("guard", "MCTS 防守核验", 4, "stage4/oracle.json"),
    ):
        samples = read(source)
        batches.append(archive(key, title, stage, "战术" if stage == 5 else "消融",
                               source, "历史困难集", rows=tactics(samples), observations=len(samples)))

    stage2 = read(STAGE2)
    greedy_settings = read("2026-12-16-stage2-tactical/raw-data.zip!archived-offline/summary.json")
    greedy = stage2["offline"]["archived-offline"]
    batches.append(archive("greedy", "Greedy 战术候选增强", 2, "消融", STAGE2, "250 ms",
                           parameters=greedy_settings["effective"],
                           rows=[dict(name=k, total=v["positions"], correct=v["correct_moves"],
                                      attack=v["missed_wins"], defense=v["missed_defenses"],
                                      ms=v["p50_ms"]) for k, v in greedy.items()],
                           counts=[s["games"] for s in stage2["series"].values()]))
    stage3 = read(STAGE3)
    environment = read("2026-12-16-stage3-mcts/raw-data.zip!stage3-primary-hires/environment.json")
    mcts = stage3["positions"]["primary"]["comparison"]["256"]
    batches.append(archive("mcts", "MCTS 根候选与 Rollout", 3, "消融", STAGE3, "256 次模拟",
                           seed=environment["seed"], parameters={k: environment["effective"][k] for k in mcts},
                           rows=[dict(name=k, total=v["n"], correct=v["correct"], ms=v["p50"],
                                      speed=v["sim_per_s"]) for k, v in mcts.items()],
                           counts=[s["games"] for s in stage3["matches"].values()],
                           timeouts=[s["reasons"]["MOVE_TIMEOUT"] for s in stage3["matches"].values()]))
    cpp = "2026-12-13-cpp-benchmark/summary.json"
    batches.append(archive("pvs", "Alpha-Beta · PVS 开关", 0, "消融", cpp, "固定深度",
                           rows=[dict(name=k, depth=v["depth"], before=v["cpp_pvs_off"]["median_nodes"],
                                      after=v["cpp_pvs_on"]["median_nodes"],
                                      off=v["cpp_pvs_off"]["median_elapsed_ms"],
                                      on=v["cpp_pvs_on"]["median_elapsed_ms"])
                                 for k, v in read(cpp)["results"]["fixed_depth"].items()]))
    for key, title, source in (("tcp", "TCP 稳定性 · 最终批", "tcp-final/joined.json"),
                               ("qpc", "TCP 高精度测量", "tcp-qpc/joined.json"),
                               ("solo", "TCP 早期隔离测量", "isolated-joined.json"),
                               ("load", "TCP 早期并行测量", "parallel-joined.json")):
        batches.append(probe(key, title, 4, "stage4/" + source))
    batches.append(probe("correctness", "正确性与限时回退", 1, "../baselines/correctness-tcp-observations.json"))
    for name, title in (("stage3-tcp", "阶段三并行"), ("stage3-tcp-quiet", "阶段三隔离")):
        batches.append(probe(name, "TCP " + title, 3,
                             f"2026-12-16-stage3-mcts/raw-data.zip!{name}/observations.json"))
    for key, title in (("work", "固定工作量"), ("screen", "短时限筛选"),
                       ("final", "正式复核"), ("extra", "补充对照")):
        groups = [match(folder.name, title, 4, folder.relative_to(ROOT).as_posix())
                  for folder in sorted((ROOT / "stage4/verified").glob(key + "-*")) if folder.is_dir()]
        games = [g for group in groups for g in group["games"]]
        players = {k: v for group in groups for k, v in group["players"].items()}
        batches.append(archive("s4-" + key, "阶段四 · " + title, 4, "对战", "stage4/verified/" + key + "-*",
                               ("固定工作量 · " if key == "work" else "") + groups[0]["budget"],
                               games=games, players=players))
    for folder, title in HISTORICAL.items():
        summary = read(folder + "/summary.json")
        batch = match(folder.split("/")[0], title, 0, folder,
                      base_seed=summary.get("settings", {}).get("base_seed"))
        if summary.get("elo"):
            batch["elo"] = summary["elo"]
        batches.append(batch)
    ids = [game["id"] for run in batches for game in run.get("games", [])]
    if len(ids) != len(set(ids)):
        raise ValueError("Game appears in multiple competitive batches")
    return batches
