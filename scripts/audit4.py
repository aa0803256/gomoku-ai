"""Audit registered engine options, color swaps, and move-level totals."""
from stage4 import *
from collections import defaultdict
from match_runner import parse_bot_spec

def read(p):
    return json.loads(p.read_text('utf8'))
def quant(a):
    return [round(sorted(a)[math.ceil(q*len(a))-1],3) for q in (.5,.95,.99)] if a else []
def score(rows):
    s=Counter(r['score'] for r in rows)
    return [s[1],s[.5],s[0],s[1]+s[.5]/2]
def audit():
    pairs=defaultdict(list)
    for path in sorted((out/'verified').glob('*/games/*.json')):
        folder=path.parents[1]
        stage,anchor=folder.name.split('-')
        args=read(folder.with_suffix('.json'))
        specs=[parse_bot_spec(args[i+1]) for i,x in enumerate(args) if x=='--bot']
        g=read(path)
        assert g['rule']=='freestyle'
        assert g['opening_id']==args[args.index('--openings')+1]
        for side in ('black','white'):
            player=g[side]
            spec=next(s for s in specs if s['name']==player['name'])
            opts={k:(v=='1' if k in ('vcf','fast_order','adaptive','opponent_vcf') else int(v) if v.isdigit() else v)
                  for k,v in spec['options'].items() if k!='telemetry'}
            assert player['algo_tag']==spec['algo']
            assert player['config']==engine_config(create_engine(spec['algo'],**opts),opts.get('profile','baseline'),'full'),path
        color=2 if g['black']['name'].startswith('ref') else 1
        target=g['white' if color==2 else 'black']
        winner=g['result']['winner']
        moves=[m for m in g['moves'] if m['color']==color]
        sims=[m['telemetry']['simulations'] for m in moves]
        stats=Counter()
        for m in moves:
            stats.update(m['telemetry']['rollout_stats'])
        assert sum(stats.values())-stats['timeout']==sum(sims)
        pairs[stage,anchor,target['name']].append(dict(id=g['game_id'],color=color,
            seeds=g['seeds'],reason=g['result']['reason'],moves=len(moves),stats=stats,
            score=.5 if not winner else int(winner==target['player_id']),
            depth=[m['telemetry'].get('mcts_trace',{}).get('depth',0) for m in moves],
            ms=[m['elapsed_ms'] for m in moves],sims=sims))
    data={}
    for key,rows in pairs.items():
        assert sorted(r['color'] for r in rows)==[1,2]
        assert rows[0]['seeds']==rows[1]['seeds']
        data['/'.join(key)]=rows
    audit_path = out / 'audit.json'
    if audit_path.exists():
        assert read(audit_path) == data
    else:
        save(audit_path, data)
    for stage in ('work','screen','final','extra'):
        for name in (groups if stage=='screen' else ['CO' if stage=='extra' else 'C']):
            selected=[v for (s,a,n),v in pairs.items() if s==stage and n==name]
            if not selected: continue
            rows=sum(selected,[])
            good=sum([v for v in selected if all(r['reason']!='MOVE_TIMEOUT' for r in v)],[])
            stats=sum((r['stats'] for r in rows),Counter())
            print(stage,name,score(rows),score(good),sum(r['reason']=='MOVE_TIMEOUT' for r in rows),
                  sum(sum(r['sims']) for r in rows),quant(sum([r['depth'] for r in rows],[])),
                  quant(sum([r['ms'] for r in rows],[])),dict(stats))
    for k,v in data.items():
        if '/C' in k: print(k,score(v),[r['reason'] for r in v])
def tcp():
    root = out / (sys.argv[1] if len(sys.argv) > 1 else "tcp-final")
    all_rows = []
    for load in ("isolated", "parallel"):
        for path in sorted(root.glob(load + "*/observations.json")):
            timing = {}
            for log in path.parent.glob("*.log"):
                for line in log.read_text(errors="replace").splitlines():
                    if "TIMING " in line:
                        game_id, _, *values = line.split("TIMING ")[-1].split()
                        timing[game_id] = list(map(int, values))
            for row in read(path):
                row["load"] = load
                row["replicate"] = path.parent.name
                if values := timing.get(row["game_id"]):
                    client, encode, send, size, engine, received, encoded = values
                    ref = row["referee_clock"]
                    request, frame = ref["request_ns"], ref.get("frame_ns")
                    row.update(client_us=client, engine_us=engine, encode_us=encode,
                               send_us=send, bytes=size, dispatch_us=(received-request)/1000)
                    if frame is not None:
                        row.update(roundtrip_us=(frame-request)/1000, return_us=(frame-encoded)/1000)
                if row["valid"]:
                    assert row["roundtrip_us"] > 0 and row["bytes"] <= 8193
                all_rows.append(row)
    joined = root / "joined.json"
    if joined.exists():
        assert read(joined) == all_rows
    else:
        save(joined, all_rows)
    fields = ("roundtrip_us", "engine_us", "client_us", "encode_us", "send_us",
              "dispatch_us", "return_us")
    print("|负载|预算 ms|已超时 / 总数|最小裁判余量 ms|全程 ms p50/95/99|"
          "引擎 ms p50/95/99|客户端 ms p50/95/99|编码 μs p50/95/99|写入及 drain μs p50/95/99|"
          "请求链路 ms p50/95/99|返回链路 ms p50/95/99|最大帧 B|")
    print("|" + "---|"*12)
    for load in ("isolated", "parallel"):
        for budget in (50, 250, 2000):
            subset = [row for row in all_rows if row["load"] == load and row["budget_ms"] == budget]
            valid = [row for row in subset if row["valid"]]
            assert len(subset) == (16 if load == "isolated" else 48)
            failures = sum(row["reason"] == "MOVE_TIMEOUT" for row in subset)
            assert failures == len(subset) - len(valid)
            values = [load, budget, f"{failures}/{len(subset)}", min(r["margin_ms"] for r in valid)]
            for key in fields:
                scale = 1 if key in ("encode_us", "send_us") else 1000
                values.append("/".join(f"{x:g}" for x in quant([row[key]/scale for row in valid])))
            values.append(max(row["bytes"] for row in valid))
            print("|" + "|".join(map(str, values)) + "|")
if __name__ == "__main__":
    audit()
    tcp()


