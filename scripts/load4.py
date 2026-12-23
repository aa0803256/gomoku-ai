from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import subprocess,sys,os,time,platform,json
out=Path(sys.argv[1]) if len(sys.argv) > 1 else Path("docs/experiments/stage4/tcp-qpc")
def probe(name):
    with (out/(name+".log")).open("x") as log:
        return subprocess.call([sys.executable,"-B","-X","utf8","scripts/tcp4.py","--output",str(out/name)],stdout=log,stderr=subprocess.STDOUT)
if __name__=="__main__":
    out.mkdir(parents=True, exist_ok=True)
    print(probe("isolated"),flush=True)
    with ThreadPoolExecutor(3) as pool:
        print(list(pool.map(probe,["parallel1","parallel2","parallel3"])))

