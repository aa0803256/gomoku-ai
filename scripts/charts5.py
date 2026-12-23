"""Render SVG and CSV from audited stage five data (stdlib only)."""
import csv
from html import escape
import json
from pathlib import Path

from stage5 import DATA

FONT = "Microsoft YaHei, Noto Sans CJK SC, sans-serif"
INK = "#14263d"
MUTED = "#475569"
BLUE = "#20738c"
AMBER = "#b95a18"


def text(x, y, value, size=16, fill=INK, anchor="start"):
    return f'<text x="{x}" y="{y}" font-size="{size}" fill="{fill}" text-anchor="{anchor}">{escape(str(value))}</text>'


def rect(x,y,w,h,fill,r=0):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{fill}"/>'


def svg(name, title, context, height, body):
    output=DATA/"figures"/(name+".svg")
    output.write_text(f'''<svg xmlns="http://www.w3.org/2000/svg" width="900" height="{height}"
viewBox="0 0 900 {height}" role="img" font-family="{FONT}">
<title>{escape(title)}</title>
<desc>{escape(context)}</desc>
{rect(0,0,900,height,"#ffffff")}
{text(37,45,title,25)}
{text(37,75,context,14,MUTED)}
{body}
</svg>''',"utf8")


def tactic_chart(audit):
    panels=[
        ("历史回归 · Greedy","correctness、候选保护、tactical + 动态核验",32,
         [("正确性修复",21),("候选保护",30),("动态根核验",32)]),
        ("独立战术题 · 计分题","新题 20 道，另有两道安静局面只验证合法性",20,
         [(name,audit[name]["correct"]) for name in ("G0","GP","GD","M1","M7","M8","D","C","CO","A","E","X")]),
    ]
    for i,(title,subtitle,total,rows) in enumerate(panels):
        body=[]
        for n,(label,value) in enumerate(rows):
            y=105+n*35
            width=583*value/total
            body.extend((text(37,y+18,label,15),rect(197,y,583,24,"#edf2f5",4),
                         rect(197,y,width,24,BLUE if i else AMBER,4),
                         text(795,y+18,f"{value}/{total}",16)))
        svg(("historical-tactics","independent-tactics")[i],title,subtitle,120+len(rows)*35,"\n".join(body))


def league_chart(final):
    names=("G0","GP","M1","M8","A","E")
    colors={0:"#f5e2dc",.5:"#f2e8e0",1:"#edf3f6",1.5:"#c8e1ea",2:"#226f87"}
    body=[text(43,118,"行方对列方得分（每格两局）",15,MUTED),
          text(806,152,"总分/10",15,MUTED,"middle")]
    matrix=final["matrix"]
    for i,name in enumerate(names):
        x=200+i*100
        body.append(text(x+45,152,name,16,INK,"middle"))
    for j,name in enumerate(names):
        y=164+j*60
        body.append(text(169,y+35,name,18,INK,"end"))
        for i,opp in enumerate(names):
            x=200+i*100
            points=matrix[name].get(opp)
            body.append(rect(x,y,90,53,colors.get(points,"#eef0f2"),4))
            body.append(text(x+45,y+34,"—" if points is None else f"{points:g}",
                             19,"white" if points==2 else INK,"middle"))
        body.append(text(806,y+35,f'{final["standings"][name]["points"]:g}',18,INK,"middle"))
    svg("league-matrix","2,000 ms 综合换先得分矩阵","6 个引擎 · 15 对换先 · 30 局 · 1 套独立开局",550,"\n".join(body))
    with (DATA/"figures/league-matrix.csv").open("w",newline="",encoding="utf-8-sig") as file:
        writer=csv.writer(file)
        writer.writerow(["row_bot",*names,"points"])
        for name in names:
            writer.writerow([name,*[matrix[name].get(opp,"") for opp in names],final["standings"][name]["points"]])


def terminal_chart(probe):
    selected=[row for row in probe["rows"] if row["cap"] is None and not row["experimental"]
              and row["case"] in ("late-4","late-3","late-2")]
    max_value=max(row["completed"] for row in selected)
    body=[]
    for i,row in enumerate(selected):
        y=123+i*78
        repeated=row["repeated_terminal_visits"]
        body.extend((text(37,y+18,row["case"].replace("late-","剩余 ")+" 格",15),
                     rect(162,y,660,25,"#edf2f5",4),
                     rect(162,y,660*repeated/max_value,25,BLUE,4),
                     text(162,y+47,f"M8 重复终局 {repeated:,} 次 · 实际 Rollout {row['rollout_calls']} 次 · 精确证明方案结果为和棋",15)))
    svg("terminal-revisits","满盘前的终局重复访问","同一真实和棋切片，250 ms；三个步骤共享同一盘棋。",365,"\n".join(body))


def main():
    (DATA/"figures").mkdir(exist_ok=True)
    audit=json.loads((DATA/"audit.json").read_text("utf8"))
    tactic_chart(audit["tactical"])
    league_chart(audit["matches"]["final"]["all"])
    terminal_chart(json.loads((DATA/"terminal-probe.json").read_text("utf8")))


if __name__=="__main__":
    main()
