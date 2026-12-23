from mcts_ablation import *
from gomoku.bots.mcts import _ThreatTracker, Node, select_child
from gomoku.bots.common import *
from gomoku.bots.tactics import *
from timeit import repeat
b=Board.from_opening(fixtures()[2]['opening'])
t=_ThreatTracker(b,math.inf)
e=create_engine('mcts',**CONFIGS['M8'])
e.trace=True
d=e.choose_move(b,b.color,time.monotonic()+.1)
n=Node(None,1,visits=12,children=[Node(p,2,visits=1) for p in CENTER_FIRST[:12]])
front=nearby_moves(b,math.inf)
order={p:i for i,p in enumerate(CENTER_FIRST)}
for stmt in ['Board(b.cells)','b.play(0,0,1); b.undo()', 'build_candidates(b,b.color,math.inf,e.candidate_options,jump=True)','patterns_at(b.cells,8,6,1,jump=True)','immediate_threats(b,math.inf)','t.update(8,6)','select_child(n,e.random)','e._rollout_heuristic(Board(b.cells),1,math.inf)','evaluate(b,1)','find_vcf(b,1,math.inf)','d.telemetry()','encode_frame(d.telemetry())','sorted(front,key=move_order)','sorted(front,key=order.__getitem__)']:
 print(stmt,[round(v*10000,3) for v in repeat(stmt,globals=globals(),number=100,repeat=3)])
