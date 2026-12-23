from stage4 import *
from gomoku.bots.mcts import MCTS
from collections import Counter
from tactical_ablation import reference_targets
from gomoku.bots.tactics import immediate_threats

class Counted(MCTS):
    def _simulate(self,board,node,deadline):
        if node.winner:
            self.hits[id(node)]+=1
        else:
            self.calls+=1
        return super()._simulate(board,node,deadline)

def measure():
    rows=[]
    for group in ['M4','M8','C','noOwn']:
        for f in fixtures():
            engine=create_engine('mcts',**CONFIGS[group])
            engine.__class__=Counted
            engine.hits=Counter()
            engine.calls=0
            engine.trace=True
            engine.start_game(6653)
            b=Board.from_opening(f['opening'])
            r=engine.choose_move(b,b.color,time.monotonic()+.25)
            rows.append(dict(group=group,id=f['id'],attempted_nonterminal=engine.calls,
                             terminal_visits=sum(engine.hits.values()),unique=len(engine.hits),
                             top=max(engine.hits.values(),default=0),stats=r.rollout_stats))
    save(out/'distribution.json',rows)

def speed():
    rows=[]
    for i in range(6):
        for f in fixtures()[2:4]:
            results=[]
            for g in (['F','M8'] if i%2 else ['M8','F']):
                r=observe(f,g,200+i,256,5000)
                results.append((r['move'],r['telemetry']['mcts_trace'],r['telemetry']['rollout_stats']))
                rows.append(r)
            assert results[0]==results[1]
    save(out/'speed.json',rows)
    for g in ['F','M8']:
        print(g,statistics.median(r['elapsed_ms'] for r in rows if r['group']==g))

if __name__=='__main__':
    if "speed" in sys.argv: speed()
    measure()
