from mcts_ablation import *
import cProfile,pstats
from gomoku.bots.tactics import reply_risk
fs=fixtures()
for f in fs[2:4]:
 b=Board.from_opening(f['opening'])
 e=create_engine('greedy',profile='tactical')
 print(f['id'],e.choose_move(b,b.color,math.inf))
 p=build_candidates(b,b.color,math.inf,e.candidate_options,jump=True)
 print([(r.move,r.rank,reply_risk(b,r.move,b.color,math.inf)) for r in p.selected])
 b.play(8,6,b.color)
 path=[]
 print(find_vcf(b,b.color,math.inf,path=path),path)
pr=cProfile.Profile()
pr.enable()
for f in fs[2:6]: observe(f,'M8',113,40,5000)
pr.disable()
pstats.Stats(pr).strip_dirs().sort_stats('time').print_stats()
