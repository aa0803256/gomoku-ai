from mcts_ablation import *
from concurrent.futures import ThreadPoolExecutor
out=ROOT/'docs/experiments/stage4'
if __name__=='__main__' and sys.argv[1] != 'pos':
    out = out/'verified'
    out.mkdir(exist_ok=True)
base=CONFIGS['M8']
changes=dict(static=dict(guard='static'),D=dict(guard='dynamic'),O=dict(opponent_vcf=True),
             F=dict(fast_order=True),T=dict(adaptive=True),tree4=dict(candidate_scope='tree'),
             quota=dict(reserve_limit=2),noOwn=dict(vcf=False,opponent_vcf=True),
             C=dict(guard='dynamic',fast_order=True,adaptive=True),
             CO=dict(guard='dynamic',fast_order=True,adaptive=True,opponent_vcf=True))
CONFIGS.update({k:{**base,**v} for k,v in changes.items()})
groups=['M1','M4','M7','M8',*changes]
anchors=dict(M0='mcts',M1='mcts:profile=correctness',M8=bot_spec('a',base)[2:].split(',simulations')[0],
             G=ANCHORS['greedy'][7:],A=ANCHORS['alpha'][7:],E=ANCHORS['enhanced'][7:])
def run(job):
 stage,anchor,names=job
 cap=stage=='work'
 final=stage in ('final','extra')
 dest=out/(stage+'-'+anchor)
 spec=anchors[anchor]
 if cap and spec.startswith('mcts'):
    spec+=(',' if ':' in spec else ':')+'simulations=48'
 args=['-B','-X','utf8','scripts/match_runner.py','--output',str(dest),'--allow-dirty','--mode','gauntlet','--target','ref'+anchor,'--openings','huayue' if stage=='extra' else 'knight' if final else 'balanced','--timeout-ms',str(2000 if final or cap else 250),'--seed',str(9143 if stage=='extra' else 8271 if final else 6653),'--bot','ref'+anchor+':'+spec+(',' if ':' in spec else ':')+'telemetry=full']
 for n in names:
    s=bot_spec(n,CONFIGS[n])
    args+=['--bot',(s if cap else s.split(',simulations')[0])+',telemetry=full']
 save(dest.with_suffix('.json'),args)
 with dest.with_suffix('.log').open('x') as log:
    subprocess.run([sys.executable,*args],stdout=log,stderr=subprocess.STDOUT,check=True)
 print(dest,flush=True)
if __name__=='__main__':
 stage=sys.argv[1]
 if stage=='pos':
    fs=fixtures()
    for cap,ms in [(96,3000),(None,250)]:
        rows=[observe(f,g,6653,cap,ms) for f in fs for g in groups]
        save(out/f'pos{ms}.json',rows)
        for g in groups:
            a=[r for r in rows if r['group']==g]
            print(ms,g,sum(r['correct'] for r in a),round(sum(r['elapsed_ms'] for r in a)),sum(r['simulations'] for r in a))
 else:
    jobs=[(stage,k,['C']) for k in anchors]
    if stage=='screen': jobs[3]=(stage,'G',groups)
    with ThreadPoolExecutor(3) as pool: list(pool.map(run,jobs))

