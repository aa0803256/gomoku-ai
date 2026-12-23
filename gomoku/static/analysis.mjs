import { decisionFacts, duration, vcfFact } from "./replay.mjs";
import { relativeVisits } from "./decision.mjs";

import { columns } from "./board.mjs";
export const point = ([x,y]) => columns[x]+(y+1);
const shapeNames = ["成五","活四","冲四","活三","眠三","跳三","跳四","双三","双四","四三","多方向威胁"];
const retentionNames = ["普通排序入选","战术保留","已证双胜点","立即获胜","立即防守"];
const riskNames = ["本次核验无成五应手","存在一个成五威胁","对手可构造双胜点","对手可立即成五"];
const maskText = (bits, names) => bits < 0 ? "未分析" :
  names.filter((_,index)=>bits & (1<<index)).join("、") || "—";

function node(tag, text, cls="") {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = cls;
  return el;
}

function searchTree(panel, data, total, chosen, preview) {
  const box=node("div","","search-tree");
  const info=node("div","","node-info");
  const root=node("button","根节点 · "+(total ?? "未记录")+" 次模拟","root");
  const branches=node("div","","branches");
  box.append(root,branches,info);
  panel.append(box);
  const expand=(b,content,show)=>{
    content.hidden=!show;
    b.setAttribute("aria-expanded",String(show));
  };
  expand(root,branches,true);
  root.onclick=()=>expand(root,branches,branches.hidden);
  const selected=data.mcts.find(r=>point(r)===chosen);
  const replies=selected ? data.replies || [] : [];
  const defaultInfo="点击落点预览，悬停查看统计。"+(replies.length?"仅记录 "+chosen+" 下的部分应手。":"未记录下一层。");
  info.textContent=defaultInfo;
  function level(rows,parent) {
    const wrap=node("div","","level");
    const rail=node("div","","rail");
    const weights=relativeVisits(rows);
    let offset=0;
    const page=node("div","","pages");
    const prev=node("button","‹"), next=node("button","›"), count=node("span","");
    prev.setAttribute("aria-label","上一组"+(parent?"应手":"候选"));
    next.setAttribute("aria-label","下一组"+(parent?"应手":"候选"));
    page.append(prev,count,next);
    wrap.append(rail,page);
    page.hidden=rows.length<=3;
    function fill() {
      rail.replaceChildren();
      const group=rows.slice(offset,offset+3);
      rail.style.setProperty("--count",group.length);
      if (parent) {
        const anchor=parseFloat(wrap.style.getPropertyValue("--parent"));
        const end=Math.max(50/group.length, Math.min(100-50/group.length,anchor));
        wrap.style.setProperty("--left",Math.min(anchor,end)+"%");
        wrap.style.setProperty("--reach",Math.abs(anchor-end)+"%");
      }
      prev.disabled=!offset;
      next.disabled=offset+3>=rows.length;
      count.textContent=(offset+1)+"–"+(offset+group.length)+" / "+rows.length;
      for (const [i,row] of group.entries()) {
        const actual=row===selected;
        const path=parent?[parent,row]:[row];
        const branch=node("div","",actual?"branch actual":"branch");
        const b=node("button","","leaf");
        b.style.setProperty("--weight",weights[offset+i]);
        b.append(node("strong",point(row)+(actual?" · 实选":"")),node("span","访问 "+row[2]));
        const stats=path.map(point).join(" → ")+" · 访问 "+row[2]+
          (row.length>=5?" · 平均回报 "+(row[3]/10000).toFixed(3)+" · UCT "+(row[4]/10000).toFixed(3):" · 仅记录访问次数");
        b.title=stats;
        b.onmouseenter=b.onfocus=()=>info.textContent=stats;
        b.onmouseleave=b.onblur=()=>info.textContent=defaultInfo;
        b.onclick=()=>{
          box.querySelector(".previewing")?.classList.remove("previewing");
          b.classList.add("previewing");
          preview(path.map(([x,y])=>[x,y]));
        };
        branch.append(b);
        rail.append(branch);
        if (actual && replies.length) {
          const toggle=node("button","","fold");
          const sub=level(replies,row);
          sub.classList.add("replies");
          sub.style.setProperty("--parent",(i+.5)*100/group.length+"%");
          const change=show=>{
            expand(toggle,sub,show);
            toggle.textContent=(show?"收起":"展开")+"应手 "+replies.length;
          };
          toggle.onclick=()=>change(sub.hidden);
          change(true);
          branch.append(toggle);
          wrap.append(sub);
        }
      }
    }
    function jump(delta) {
      wrap.querySelector(".replies")?.remove();
      offset+=delta;
      fill();
    }
    prev.onclick=()=>jump(-3);
    next.onclick=()=>jump(3);
    fill();
    return wrap;
  }
  branches.append(level(data.mcts));
}

export function explain(panel, move, mode, frame, study, turn, preview) {
  panel.replaceChildren();
  let output=panel;
  const add = (text,cls="")=>output.append(node("p",text,cls));
  if (!mode) {
    add(move ? "预置开局，不涉及算法决策。" : "空盘。选择下方棋步或点击下一手开始研究。");
    return;
  }
  const chosen = point([move.x,move.y]);
  const d = frame.data;
  const t = move.telemetry || {};
  const heading = title=>panel.append(node("h3",title));
  const table = (headers, rows, shares=[]) => {
    const grid = document.createElement("table");
    const head = grid.createTHead().insertRow();
    headers.forEach(h=>head.append(node("th",h)));
    const body = grid.createTBody();
    rows.forEach((values,i)=>{
      const row = body.insertRow();
      if ((frame.candidatePlan || d && d===t.analysis) && values[0]===chosen) row.className="pick";
      values.forEach((v,k)=>{
        const cell = row.insertCell();
        cell.textContent=v;
        if (k===1 && shares[i]!=null) {
          cell.className="bar";
          const track=node("span","","bar-track");
          track.append(node("span","","bar-fill"));
          const line=node("div","","bar-line");
          line.append(track,node("span",v));
          cell.replaceChildren(line);
          cell.style.setProperty("--amount",100*shares[i]+"%");
        }
      });
    });
    output.append(grid);
  };
  if (!frame.final && !frame.summary) add(mode.note);
  if (mode.name==="事后复测") {
    const c = study.positions[turn];
    const median = a=>[...a].sort((a,b)=>a-b)[1].toFixed(2);
    heading("原局白 "+chosen+" · VCF 复测白 "+point(c.vcf_on.move));
    add("E7 候选排名 · 搜索仅保留前 12 个落点。两组实验分别对照，每项 3 次。");
    table(["配置","E7 排名","落点","中位耗时 ms"],[
      ["连续棋型",c.contiguous.rank,point(c.contiguous.move),c.contiguous.ms.toFixed(2)],
      ["跳棋型",c.jump.rank,point(c.jump.move),c.jump.ms.toFixed(2)],
      ["VCF 关","—",point(c.vcf_off.move),median(c.vcf_off.elapsed_ms)],
      ["VCF 开","—",point(c.vcf_on.move),median(c.vcf_on.elapsed_ms)]
    ]);
    add(turn===28 ? "跳棋型排序将 E7 纳入候选，搜索最终选择了 E7。" :
      "E7 已进入候选，但普通搜索仍选 F7。VCF 单独验证了 E7 的连续冲四。");
    add("白先推演 · "+(frame.path.map(point).join(" → ") || "等待第一步"),"route");
    if (frame.targets) add("白方有 "+frame.targets.map(point).join("、")+" 两个成五点，黑方无法同时封堵。");
    return;
  }
  if (frame.sample) {
    add(point(frame.sample)+" · 领先点访问 "+frame.sample[2]+" 次","route");
    return;
  }
  if (frame.final) {
    add("实战选择  "+chosen+" · "+duration(move.elapsed_ms),"route");
    const [state, reason, ...outcomes] = decisionFacts(t);
    add(state+" · "+reason);
    if (outcomes.length) add(outcomes.join(" · "));
    if (t.search_clock) {
      const {engine_deadline_us: deadline, engine_headroom_us: remaining} = t.search_clock;
      add("客户端搜索截止 "+(deadline/1000).toFixed(2)+" ms · 组包前余量 "+
          (remaining/1000).toFixed(2)+" ms");
    }
  }
  if ((frame.final || frame.candidatePlan) && t.guard) {
    const g=t.guard;
    heading("根部核验 · 排除 "+g.excluded+" 个确定败点");
    add("应手 "+g.risk_us+" μs · 对手 VCF 及整理 "+(g.total_us-g.risk_us)+
        " μs · 总计 "+g.total_us+" / "+g.budget_us+" μs");
    const statuses={skip:"未检查",timeout:"超时未知",unknown:"未找到证明",limit:"已查至上限，未知",proven:"已证明"};
    table(["试下","应手风险","对手 VCF","用时 μs","证明线路","处理"],
      g.rows.map(([x,y,r,status,us,path])=>[point([x,y]),
        r===-2?"超时未知":riskNames[r] || "未核验",statuses[status],us,
        path.map(point).join(" → ") || "—",
        (r>=2 || status==="proven")?(g.excluded?"排除":"全败保留"):"保留"]));
  }
  if ((frame.final || frame.path && t.vcf===1) && t.vcf_probe) {
    const fact=vcfFact(t.vcf_probe);
    if (fact) add(fact);
    if (t.vcf_probe.status==="proven" && t.simulations===0) add("战术求解直接落子，本手没有运行 MCTS 模拟。");
  }
  if (frame.postMove && frame.targets) {
    const wins=frame.targets.filter(r=>r[2]===1).map(point);
    const extensions=frame.targets.filter(r=>r[2]===2).map(point);
    if (wins.length) add("成五点 "+wins.join("、"),"route");
    if (extensions.length) add("可形成活四的延伸点 "+extensions.join("、"),"route");
    return;
  }
  if (frame.expanded) {
    heading("已完成模拟的最大树深 "+frame.expanded.depth);
    add("扩展编号取自实际尝试序号。首次战术正回报来自终局或模拟判定。");
    table(["落点","首次展开","访问次数","平均回报","首次战术正回报"],
      frame.expanded.roots.map(([x,y,first,visits,reward,proof])=>[
        point([x,y]),first,visits,visits ? (reward/10000).toFixed(3) : "—",proof || "—",
      ]));
    return;
  }
  const candidatePlan=frame.candidatePlan || (frame.final && !d ? t.candidates : null);
  if (candidatePlan?.rows?.length) {
    heading("根候选 · 邻域 "+candidatePlan.nearby+" · 入选 "+candidatePlan.entered+
      " · 战术保护 "+candidatePlan.protected);
    if (!candidatePlan.complete) add("增强分析到达截止点，保留已完成的结果。");
    add("评分名次来自走子前的候选排序。MCTS 访问名次见搜索树，实际落点见棋谱。");
    table(["落点","评分名次","进攻","防守","综合","棋型（攻／防）","入选依据","应手核验"],
      candidatePlan.rows.map(([x,y,attack,defense,total,own,other,reason,rank,risk])=>[
        point([x,y]),rank || "未定",attack,defense < 0 ? "未评估" : defense,total,
        maskText(own,shapeNames)+"／"+maskText(other,shapeNames),
        maskText(reason,retentionNames),riskNames[risk] || (t.guard?"见根部核验":"未核验"),
      ]));
    return;
  }
  if (frame.path) add("推演  "+frame.path.map(point).join(" → "),"route");
  if (d?.greedy) {
    heading("评估 "+d.evaluated+" 点 · 保留 "+d.greedy.length+" 个优先候选");
    add("先成五，再必防。常规分 = 进攻 + 2 × 防守。空心圈表示候选排名。");
    if (frame.pointsOnly) return add(d.greedy.map((r,i)=>"#"+(i+1)+" "+point(r)).join("　 "),"route");
    const scores=d.greedy.map(([, ,a,b])=>a+2*Math.max(0,b));
    table(["落点","综合","进攻","防守"],d.greedy.map(([x,y,a,b],i)=>[
      point([x,y]),b<0?"成五":b===1000000?"必防":scores[i],a,b<0?"未计算":b
    ]),scores.map(s=>s/Math.max(1,...scores)));
  } else if (d?.mcts) {
    const total=d.simulations ?? t.simulations;
    const switcher=node("div","","views");
    const treeButton=node("button","搜索树局部快照");
    const tableButton=node("button","候选对比");
    const treePanel=node("div","");
    const comparison=node("div","");
    const selectView=showTree=>{
      treeButton.setAttribute("aria-pressed",String(showTree));
      tableButton.setAttribute("aria-pressed",String(!showTree));
      treePanel.hidden=!showTree;
      comparison.hidden=showTree;
    };
    treeButton.onclick=()=>selectView(true);
    tableButton.onclick=()=>selectView(false);
    switcher.append(treeButton,tableButton);
    panel.append(switcher,treePanel,comparison);
    searchTree(treePanel,d,total,d===t.analysis ? chosen : null,preview);
    selectView(!frame.compare);
    output=comparison;
    const wins=new Map((d.wins||[]).map(r=>[point(r),r[2]]));
    const note=wins.size ? (t.rollout_stats ? "终局胜占比仅统计实际走到终局的胜局，分母为该分支所有访问。" :
      "胜率为该分支模拟获胜次数占全部访问的比例，包含未决模拟。") :
      "没有独立胜局计数。平均回报范围为 −1 到 1，不能直接视作胜率。";
    table(["落点","访问次数",...(wins.size?[t.rollout_stats ? "终局胜占比" : "胜率"]:[]),"平均回报","UCT"],d.mcts.map(r=>[
      point(r),r[2],...(wins.size?[wins.has(point(r))?(100*wins.get(point(r))/r[2]).toFixed(1)+"%":"—"]:[]),
      (r[3]/10000).toFixed(3),(r[4]/10000).toFixed(3)
    ]),relativeVisits(d.mcts));
    add(note);
    add("UCT 按该时点的统计量计算。最终选点优先比较访问次数，同次数比较平均回报。");
  } else if (d?.roots) {
    heading("截断 "+d.cutoffs+" 次 · 根节点返回值");
    if (!frame.cuts) {
      if (d.pv?.length && frame.final) add("主变化  "+d.pv.map(point).join(" → "),"route");
      if (d.roots.length) {
        add("候选按根节点返回值从高到低排列，相同值保留搜索顺序。");
        table(["落点","返回值","α","β"],[...d.roots].sort((a,b)=>b[2]-a[2]).map(r=>[point(r),...r.slice(2)]));
      } else add("该时点没有已返回的根分支。");
    }
    if (d.cuts?.length && (frame.cuts || frame.final)) {
      heading("截断样例 · 局部分支");
      for (const [x,y,a,b,lo,hi,depth] of d.cuts)
        add(point([x,y])+" → "+point([a,b])+"  ·  余深 "+depth+"  ·  α "+lo+" ≥ β "+hi,"cut");
    }
  } else if (d?.vcf_path) add("连续冲四  "+d.vcf_path.map(point).join(" → "));
  else if (!frame.path) add(t.vcf ? "VCF 命中，仅记录首着。" :
    t.tactical && t.simulations === 0 ? "本手完成模拟 0 次，没有搜索树记录。" : "没有可展示的候选分支。");
}
