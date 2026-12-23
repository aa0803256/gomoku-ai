"""Record actual adapter decisions for browser acceptance."""
import asyncio
import json
import sys
from pathlib import Path

from stage5 import DATA, ROOT, spec, dump
from match_runner import parse_bot_spec
from check_correctness_tcp import POSITIONS, online_player, play_one
from mcts_ablation import fixtures
from gomoku.arena import Arena
from gomoku.service import RecordStore


async def run():
    directory = DATA/"review"
    directory.mkdir(exist_ok=False)
    new = json.loads((DATA/"tactical-fixtures.json").read_text("utf8"))["positions"]
    old = fixtures()
    for case in new+old:
        POSITIONS[case["id"]]=[(m["x"],m["y"]) for m in case["opening"]]
    compound = next(r["id"] for r in new if r["family"]=="compound")
    misses = [r for r in old if r["suite"]=="historical-defense"]
    tasks = [
        ("greedy-score","G0","midgame",250),
        ("greedy-composite","GT",compound,250),
        ("defense-one","GD",misses[0]["id"],250),
        ("defense-two","GD",misses[1]["id"],250),
        ("mcts-tree","M8","midgame",600),
        ("vcf-e7","M8","game23-28",250),
        ("ab-depth","E","midgame",600),
        ("guard-fallback","C","midgame",20),
    ]
    store=RecordStore(directory)
    arena=Arena()
    listener=await arena.listen("127.0.0.1",0)
    port=listener.sockets[0].getsockname()[1]
    refs=[]
    try:
        for case, group, opening, budget in tasks:
            cli=parse_bot_spec(spec(group))["cli_args"]
            with (directory/(case+".log")).open("wb") as log:
                process=await asyncio.create_subprocess_exec(
                    sys.executable,*cli,"--port",str(port),cwd=ROOT,stdout=log,stderr=log)
                try:
                    online=await online_player(arena,process,group)
                    config,record=await play_one(arena,online,opening,budget,72431)
                    config["name"]="第五阶段验收 · "+case
                    store.save_tournament(config)
                    store.save_game(record)
                    moves=record["moves"]
                    refs.append(dict(
                        case=case, group=group, game=record["game_id"],
                        step=len(record["initial_moves"])+1 if moves else len(record["initial_moves"]),
                        reason=record["result"]["reason"],
                        move=moves[0] if moves else None))
                finally:
                    if process.returncode is None:
                        process.terminate()
                    await process.wait()
    finally:
        listener.close()
        await arena.close()
        await listener.wait_closed()
    dump(directory/"summary.json",{"cases":refs,"kind":"actual TCP browser cases; excluded from league standings"})


if __name__=="__main__":
    asyncio.run(run())
