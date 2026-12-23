"""Re-run the developer-exposed 32 positions under one fixed-work budget."""
import json
import time
from zipfile import ZipFile
from tactical5 import ARCHIVE
from stage5 import CONFIGS, DATA, dump
from gomoku.board import Board
from gomoku.bots import create_engine

def main():
    with ZipFile(ARCHIVE) as archive:
        positions = json.loads(archive.read("archived-offline/fixtures.json"))["positions"]
    rows=[]
    for f in positions:
        if f["kind"] not in ("fork","deny"):
            continue
        for group in ("G0","G1","GP","GD","GT","M1","M7","M8","D","C","CO"):
            algo, options = CONFIGS[group]
            engine=create_engine(algo, **options, **({"simulations":96} if algo=="mcts" else {}))
            engine.trace=True
            engine.start_game(6653)
            b=Board.from_opening(f["opening"])
            orig=b.snapshot()
            t=time.perf_counter_ns()
            r=engine.choose_move(b,b.color,time.monotonic()+3)
            elapsed=(time.perf_counter_ns()-t)/1e6
            assert b.cells==orig and b.legal(r.x,r.y)
            point=[r.x,r.y]
            rows.append(dict(id=f["id"],kind=f["kind"],group=group,move=point,
                             correct=point in f["targets"],ms=elapsed,trace=r.telemetry()))
    dump(DATA/"historical-regression.json",rows)
    for group in dict.fromkeys(row["group"] for row in rows):
        group_rows=[r for r in rows if r["group"]==group]
        print(group,sum(r["correct"] for r in group_rows),len(group_rows))
if __name__=="__main__":
    main()
