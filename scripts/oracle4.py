"""Replay the archived 32-position oracle and validate bounded opponent lines."""
from stage4 import *
from gomoku.bots.tactics import immediate_threats
from tactical_ablation import reference_targets

def check_line(board,row):
    x,y,risk,status,us,line=row
    b=Board(board.cells)
    color=board.color
    b.play(x,y,color)
    for i,(x,y) in enumerate(line):
        assert b.legal(x,y)
        b.play(x,y,(3-color if i%2==0 else color))
        if i%2==0:
            wins=immediate_threats(b,math.inf)
            if i==len(line)-1:
                assert b.winning_line(x,y) or (not wins[color] and len(wins[3-color])>=2)
            else:
                assert not wins[color] and wins[3-color]=={tuple(line[i+1])}

with ZipFile(ROOT/'docs/experiments/2026-12-16-stage2-tactical/raw-data.zip') as archive:
    cases=json.loads(archive.read('archived-offline/fixtures.json'))['positions']
rows=[]
for f in cases:
    if f['kind']=='archival_vcf': continue
    b=Board.from_opening(f['opening'])
    kind,targets=reference_targets(b)
    assert kind==f['kind'] and set(map(tuple,f['targets']))==set(map(tuple,targets))
    for g in ('G','GD','M8','D','O','C','CO'):
        if g.startswith('G'):
            e=create_engine('greedy',profile='tactical',guard='dynamic' if g=='GD' else 'off')
        else:
            e=create_engine('mcts',simulations=96,**CONFIGS[g])
        e.trace=True
        e.start_game(6653)
        r=e.choose_move(b,b.color,time.monotonic()+3)
        for row in (r.guard or {}).get('rows',[]):
            if row[3]=='proven': check_line(b,row)
        rows.append(dict(group=g,id=f['id'],kind=kind,move=[r.x,r.y],
                         correct=(r.x,r.y) in set(map(tuple,targets)),telemetry=r.telemetry()))
save(out/'oracle.json',rows)
print(Counter((r['group'],r['kind']) for r in rows if not r['correct']))
print(Counter(row[3] for r in rows for row in r['telemetry'].get('guard',{}).get('rows',[])))

