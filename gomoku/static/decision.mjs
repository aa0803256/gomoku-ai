// All indexes include opening stones. An intermediate frame uses the pre-move board.
import { replayPosition, duration } from "./replay.mjs";

export function normalizeGame(game) {
  return { ...game, initial_moves: [], moves: [
    ...game.initial_moves.map((m,i) => ({...m, color:i%2+1, opening:true})),
    ...game.moves
  ] };
}

export function timelines(move, turn, study) {
  if (!move || move.opening) return [];
  const t = move.telemetry || {};
  const a = t.analysis;
  const modes = [];
  const final = { title:"实际落子", data:a, final:true };
  const frames = (move.snapshots || []).filter(s => s.turn === turn && s.analysis &&
    Number.isFinite(s.elapsed_ms) && s.elapsed_ms <= move.elapsed_ms);
  if (frames.length) {
    modes.push({name:"实录快照", note:"按裁判收到的顺序展示，间隔为播放速度设定值。", frames:[
      ...frames.map(s=>({title:s.analysis.mcts ? "模拟 "+s.analysis.simulations+" 次" : "搜索深度 "+s.analysis.depth+" 层",
        detail:duration(s.elapsed_ms),data:s.analysis})),final
    ]});
  }
  if (a?.samples?.length) {
    modes.push({name:"搜索过程", note:"原始采样只记录当时的领先点和访问量。",frames:[
      ...a.samples.map(([n,x,y,k])=>({title:"采样 "+n+" 次",sample:[x,y,k]})),final
    ]});
  }
  const summary = [];
  if (t.candidates?.rows?.length) {
    summary.push({title:"根候选入选依据",candidatePlan:t.candidates});
    if (t.candidates.targets?.length) summary.push({
      title:"落子后的实际威胁点",targets:t.candidates.targets,postMove:true,
    });
  }
  if (t.mcts_trace?.roots?.length) summary.push({title:"实际扩展顺序",expanded:t.mcts_trace});
  if (a?.greedy?.length) {
    summary.push({title:"候选分布",data:a,pointsOnly:true},{title:"攻防评分",data:a});
  } else if (a?.mcts?.length) {
    summary.push({title:"根节点分布",data:a,pointsOnly:true},{title:"访问与回报",data:a,compare:true});
  } else if (a?.roots) {
    summary.push({title:"根节点评估",data:a});
    if (a.cuts?.length) summary.push({title:"剪枝样例",data:a,cuts:true});
    if (a.pv?.length) summary.push({title:"主变化",data:a,path:a.pv});
  }
  if (a?.vcf_path?.length) {
    a.vcf_path.forEach((_,i)=>summary.push({title:"VCF 第 "+(i+1)+" 步",path:a.vcf_path.slice(0,i+1)}));
  }
  if (summary.length) modes.push({name:"决策分析", note:"根据本手最终摘要分解，阶段顺序仅用于讲解。",frames:[...summary,final]});
  else if (t.tactical || t.rollout_stats || t.vcf_probe || t.guard || t.search_clock) modes.push({name:"决策分析",frames:[final]});
  if (!modes.length) modes.push({name:"原局记录", note:"未采集决策过程，仅显示已有记录。",frames:[final]});
  if (study?.positions[turn]) {
    const path = study.proof.sequence_with_unique_replies;
    modes.push({name:"事后复测",note:"取自两组离线实验，以本手落子前的局面为起点。",frames:[
      {title:"排序对照",path:[]},
      ...path.map((_,i)=>({title:i%2 ? "唯一应手" : "白方进攻",path:path.slice(0,i+1)})),
      {title:"两个胜点",path,targets:study.proof.remaining_wins_after_last_attack}
    ]});
  }
  // The last sample need not be the final search result.
  for (const mode of modes) {
    if ((mode.name==="搜索过程" || mode.name==="实录快照") && (a?.mcts?.length || a?.roots?.length)) {
      mode.frames.splice(-1,0,{title:"最终统计",data:a,summary:true});
    }
  }
  return modes;
}

export function positionAt(record, step, frame, markers=true) {
  const base = replayPosition(record, frame && !frame.final && !frame.postMove ? Math.max(0,step-1) : step);
  const a = frame?.data;
  const rows = frame?.targets || (frame?.sample ? [frame.sample] :
    frame?.expanded?.roots || frame?.candidatePlan?.rows || a?.greedy || a?.mcts || a?.roots || []);
  base.threats = frame?.targets || [];
  base.candidates = markers && !frame?.targets && !frame?.cuts && !frame?.path ? rows : [];
  if (a?.roots) base.candidates = [...base.candidates].sort((a,b)=>b[2]-a[2]);
  if (a?.mcts) base.weights = relativeVisits(rows);
  if (frame?.expanded) {
    base.candidateRanks = rows.map(r=>String(r[2]));
    base.weights = relativeVisits(rows.map(([x,y,_,visits])=>[x,y,visits]));
  }
  if (frame?.candidatePlan) {
    const scores = rows.map(r=>r[4]);
    base.weights = scores.map(n=>Math.sqrt(n/Math.max(1,...scores)));
    base.candidateRanks = rows.map(r=>r[8] ? String(r[8]) : "—");
  }
  if (a?.greedy) {
    base.threats=rows.filter(r=>r[3]===1000000 && !base.board[r[1]][r[0]]);
    const scores = rows.map(([, ,attack,defense])=>attack+2*Math.max(0,defense));
    base.weights = scores.map(n=>Math.sqrt(n/Math.max(1,...scores)));
  }
  for (const [i,[x,y]] of (frame?.path || []).entries()) {
    if (base.board[y]?.[x] !== 0) break;
    const color = (step-1+i)%2+1;
    base.board[y][x] = color;
    base.moveNumbers[y][x] = step+i;
    base.lastMove = {x,y,color};
  }
  return base;
}

export function relativeVisits(rows) {
  const max=Math.max(1,...rows.map(r=>r[2]));
  return rows.map(r=>r[2]/max);
}

// Preview always branches from the position before the actual move.
export function previewAt(game,step,path) {
  const pos=positionAt(game,step,{path});
  pos.preview=path;
  return pos;
}
