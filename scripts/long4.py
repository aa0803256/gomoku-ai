from stage4 import *
rows=[observe(f,g,9337,None,2000) for f in fixtures() for g in ('M8','C','CO')]
save(out/'pos2000.json',rows)
for g in ('M8','C','CO'):
    a=[r for r in rows if r['group']==g]
    print(g,sum(r['correct'] for r in a),sum(r['simulations'] for r in a),max(r['packet_bytes'] for r in a))
