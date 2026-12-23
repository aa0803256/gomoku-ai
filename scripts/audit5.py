"""Re-audit stage five chess records and compute budget-separated statistics."""
from collections import Counter, defaultdict
from hashlib import sha256
from itertools import batched
from pathlib import Path
from zipfile import ZipFile
import json
import math
import sys

from stage5 import CONFIGS, DATA, ROOT, definition, dump
from gomoku.board import Board
from gomoku.bots import create_engine, engine_config


def read(path):
    return json.loads(path.read_text("utf-8-sig"))


def quantiles(values):
    values=sorted(values)
    return [values[math.ceil(q*len(values))-1] for q in (.5,.95,.99)] if values else None


def recheck_game(game, fixture, phase, opening, names):
    b=Board.from_opening(opening)
    assert game["rule"]=="freestyle" and game["initial_moves"]==opening
    assert game["seeds"]==fixture["seeds"]
    assert (game["black"]["player_id"],game["white"]["player_id"])==(fixture["black_id"],fixture["white_id"])
    assert set(game[side]["name"] for side in ("black","white"))==set(names)
    for side in ("black","white"):
        player=game[side]
        algo, opts=definition(player["name"], phase=="work")
        assert player["algo_tag"]==algo
        assert player["config"]==engine_config(create_engine(algo,**opts),opts.get("profile","baseline"),"full")
    winning=[]
    for move in game["moves"]:
        assert not winning and b.legal(move["x"],move["y"])
        assert b.color==move["color"] and b.turn==move["turn"]
        assert 0<=move["elapsed_ms"]<=game["timeout_ms"]
        b.play(move["x"],move["y"],move["color"])
        winning=b.winning_line(move["x"],move["y"])
    assert b.cells==game["final_board"]
    reason=game["result"]["reason"]
    if reason=="FIVE":
        assert winning==game["result"]["winning_line"]
        side="white" if b.color==1 else "black"
        assert game["result"]["winner"]==game[side]["player_id"]
    elif reason=="BOARD_FULL":
        assert not winning and not b.empty_count and game["result"]["winner"] is None
    else:
        assert reason=="MOVE_TIMEOUT" and not winning,game["result"]
        side="black" if b.color==2 else "white"
        assert game["result"]["winner"]==game[side]["player_id"]


def results(games):
    standings=defaultdict(lambda:dict(wdl=[0,0,0],black=[0,0,0],white=[0,0,0],
                  ms=[],sims=[],depth=[],rollouts=Counter(),timeout_losses=0))
    matrix=defaultdict(lambda:defaultdict(float))
    for game in games:
        winner=game["result"]["winner"]
        for side,other,color in (("black","white",1),("white","black",2)):
            player,opp=game[side],game[other]
            row=standings[player["name"]]
            points=float(winner==player["player_id"]) if winner else .5
            index={1:0,.5:1,0:2}[points]
            row["wdl"][index]+=1
            row[side][index]+=1
            matrix[player["name"]][opp["name"]]+=points
            if not points and game["result"]["reason"]=="MOVE_TIMEOUT":
                row["timeout_losses"]+=1
            for move in game["moves"]:
                if move["color"]!=color:
                    continue
                row["ms"].append(move["elapsed_ms"])
                t=move.get("telemetry",{})
                if "simulations" in t:
                    row["sims"].append(t["simulations"])
                depth=t.get("depth",t.get("mcts_trace",{}).get("depth"))
                if depth is not None:
                    row["depth"].append(depth)
                row["rollouts"].update(t.get("rollout_stats",{}))
    for row in standings.values():
        win,draw,loss=row["wdl"]
        row["points"]=win+draw*.5
        row["score_rate"]=row["points"]/(win+draw+loss)
        row["moves"]=len(row["ms"])
        row["elapsed_total_ms"]=sum(row["ms"])
        row["sim_total"]=sum(row["sims"]) if row["sims"] else None
        for key in ("ms","sims","depth"):
            row[key+"_p50_p95_p99"]=quantiles(row.pop(key))
        if row["rollouts"]:
            assert sum(row["rollouts"].values())-row["rollouts"].get("timeout",0)==row["sim_total"]
    return dict(games=len(games),reason=Counter(g["result"]["reason"] for g in games),
                standings=standings,matrix=matrix)


def verify():
    ledger={}
    sources={}
    seen=set()
    current_openings=read(DATA/"openings.json")
    expected_games={"screen":14,"choose":10,"final":30,"work":6}
    for phase,expected in expected_games.items():
        pairs=[]
        for summary in sorted((DATA/phase).glob("*/summary.json")):
            folder=summary.parent
            source=read(summary)
            settings=source["settings"]
            opening_id,=settings["openings"]
            names,=settings["pairings"]
            fixtures={}
            for p in (folder/"tournaments").glob("*.json"):
                record=read(p)
                fixtures.update({f["game_id"]:f for f in record["fixtures"]})
            games=[read(p) for p in (folder/"games").glob("*.json")]
            assert len(games)==2 and set(fixtures)=={g["game_id"] for g in games}
            for game in games:
                assert game["game_id"] not in seen
                assert game["opening_id"]==opening_id and game["timeout_ms"]==settings["time_limit_ms"]
                recheck_game(game,fixtures[game["game_id"]],phase,current_openings[opening_id],names)
                seen.add(game["game_id"])
            assert games[0]["black"]["name"]==games[1]["white"]["name"]
            assert games[0]["white"]["name"]==games[1]["black"]["name"]
            assert games[0]["seeds"]==games[1]["seeds"]
            sources[str(folder.relative_to(DATA))]=source["source_sha256"]
            pairs.append((folder.name,games))
        games=[g for _, pair in pairs for g in pair]
        assert len(games)==expected, (phase,len(games))
        kept=[g for _, pair in pairs if all(g["result"]["reason"]!="MOVE_TIMEOUT" for g in pair) for g in pair]
        ledger[phase]=dict(all=results(games),no_timeout_pairs=results(kept),pairs={
            name: {
                "points":results(pair)["matrix"], "ids":[g["game_id"] for g in pair], "seed":pair[0]["seeds"],
                "reasons":[g["result"]["reason"] for g in pair],
                "colors":{g["game_id"]:[g["black"]["name"],g["white"]["name"]] for g in pair},
            } for name,pair in pairs
        })
    for files in sources.values():
        for source,h in files.items():
            assert sha256((ROOT/source).read_bytes()).hexdigest()==h, source
    return ledger,sources


def tactics():
    primary=read(DATA/"tactical-results.json")
    digest=sha256((DATA/"tactical-fixtures.json").read_bytes()).hexdigest()
    assert primary["fixture_sha256"]==digest
    summary={}
    for name in CONFIGS:
        rows=[r for r in primary["rows"] if r["group"]==name]
        by_kind=defaultdict(lambda:[0,0])
        for row in rows:
            if row["scored"]:
                by_kind[row["kind"]][int(row["correct"])]+=1
        scored=[r for r in rows if r["scored"]]
        plan=[r["candidate_plan_recall"] for r in scored if r["candidate_plan_recall"] is not None]
        recorded=[r["recorded_recall"] for r in scored if r["recorded_recall"] is not None]
        summary[name]=dict(correct=sum(r["correct"] for r in scored),total=len(scored),
                           legal_quiet=sum(r["correct"] for r in rows if not r["scored"]),
                           milliseconds=quantiles([r["ms"] for r in rows]),
                           oracle_plan=[sum(plan),len(plan)], recorded_candidates=[sum(recorded),len(recorded)],
                           vcf=Counter(r["trace"]["vcf_probe"]["status"] for r in rows if "vcf_probe" in r["trace"]),
                           opponent_vcf=Counter(row[3] for r in rows for row in r["trace"].get("guard",{}).get("rows",[])),
                           by_kind=by_kind,
                           errors=[r["fixture"] for r in scored if not r["correct"]])
    return summary


def history_check():
    verified={}
    for path in sorted(DATA.parent.glob("2026-12-16-stage*/raw-data.zip")):
        with ZipFile(path) as archive:
            assert archive.testzip() is None,path
            verified[path.parent.name]={"crc_verified_entries":len(archive.namelist()),"sha256":sha256(path.read_bytes()).hexdigest()}
    with ZipFile(DATA.parent/"stage4/source-evidence.zip") as archive:
        for files in json.loads(archive.read("match-source-index.json")).values():
            for source,h in files.items():
                assert sha256(archive.read(f"match/{h}/{source}")).hexdigest()==h
        verified["stage4"]={"source_sha256_verified":True}
    return verified


def main():
    ledger,sources=verify()
    summary=dict(tactical=tactics(), matches=ledger, source_hashes=sources, history=history_check())
    dest=DATA/"audit.json"
    if dest.exists():
        assert read(dest)==summary
    else:
        dump(dest,summary)
    for phase,data in ledger.items():
        for method in ("all","no_timeout_pairs"):
            s=data[method]
            print(phase,method,s["games"],s["reason"])
            print({k:(v["wdl"],v["points"],v["black"],v["white"]) for k,v in s["standings"].items()})


if __name__=="__main__":
    main()
