import { drawBoard } from "./board.mjs";
import { normalizeGame, timelines, positionAt, previewAt } from "./decision.mjs";
import { explain, point } from "./analysis.mjs";
import { duration, engineConfigLabel, formatTelemetry } from "./replay.mjs";

const $ = id=>document.getElementById(id);
const params = new URLSearchParams(location.search);
const study = await fetch("./case23.json").then(r=>r.json()).catch(()=>null);
const request = async path=>{
  const r=await fetch("/api/"+path);
  if (!r.ok) throw Error("暂时无法读取棋谱，请重新选择棋局。");
  return r.json();
};
const names = {greedy:"Greedy",mcts:"MCTS",alphabeta:"Alpha-Beta",enhanced:"增强 Alpha-Beta",cpp_enhanced:"C++ Alpha-Beta",human:"人类玩家"};
const outcomes = {BLACK_WIN:"黑胜",WHITE_WIN:"白胜",NO_CONTEST:"未开赛",DRAW:"和棋"};
const reasons = {FIVE:"五连",RESIGN:"认输",MOVE_TIMEOUT:"超时",BOARD_FULL:"满盘",ILLEGAL_MOVE:"非法落子",DISCONNECT:"断开连接"};
const uid = value=>/^[a-f0-9]{32}$/.test(value);
let preview=null, game, tournament, step=0, modes=[], mode, index=0, marks, timer, playing, generation=0;
const current=()=>game.moves[step-1];
const frame=()=>mode?.frames[index];
const clamp=(n,max)=>Math.min(Math.max(0,Math.trunc(Number(n)||0)),max);
const special=()=>game.game_id===study?.game ? study : null;
const button=(text,action)=>{
  const b=document.createElement("button");
  b.textContent=text;
  b.onclick=action;
  return b;
};
function report(error) {
  $("notice").hidden=false;
  $("notice").textContent=error.message;
}

// Only read the first full snapshot. The lab cursor never follows live moves.
function liveRecord(id) {
  return new Promise((resolve,reject)=>{
    const socket=new WebSocket((location.protocol==="https:"?"wss":"ws")+"://"+location.host+"/ws/live");
    const fail=()=>{socket.close();reject(Error("当前棋局已切换，请从赛程重新进入。"));};
    const timeout=setTimeout(fail,5000);
    socket.onerror=fail;
    socket.onmessage=event=>{
      clearTimeout(timeout);
      socket.close();
      const {game:g,tournament:t}=JSON.parse(event.data);
      if (g?.game_id!==id) return fail();
      const f=t.fixtures.find(row=>row.game_id===id);
      const player=pid=>t.players.find(p=>p.player_id===pid);
      resolve({...g, tournament_id:t.tournament_id,sequence:f.sequence,black:player(g.black_id),
        white:player(g.white_id),timeout_ms:t.timeout_ms,live:!g.result});
    };
  });
}

function showFixtures(id) {
  const fixtures=tournament.fixtures.filter(f=>f.record_saved || f.draft || f.game_id===id ||
    ["WAIT_MOVE","WAIT_READY"].includes(f.phase));
  const name=pid=>tournament.players.find(p=>p.player_id===pid)?.name || "未知";
  $("game").replaceChildren(...fixtures.map(f=>new Option(
    "#"+f.sequence+"  "+name(f.black_id)+" / "+name(f.white_id)+(f.draft?" · 中断":""),f.game_id)));
  if (id) $("game").value=id;
  return $("game").value;
}

async function openGame(id, at=0, requestedMode, eventId) {
  const requestId=++generation;
  stop();
  $("desk").hidden=true;
  $("notice").hidden=false;
  $("notice").textContent="正在读取棋谱…";
  try {
    if (eventId) {
      const t=await request("tournaments/"+eventId);
      if (requestId!==generation) return;
      tournament=t;
      id=showFixtures();
    }
    if (!uid(id)) throw Error("该赛事暂时没有可复盘的棋局。");
    const record=await request("games/"+id).catch(async ()=>{
      try { return await liveRecord(id); }
      catch { return request("games/"+id); }
    });
    const t=tournament?.tournament_id===record.tournament_id ? tournament : await request("tournaments/"+record.tournament_id);
    if (requestId!==generation) return;
    tournament=t;
    $("event").value=t.tournament_id;
    showFixtures(id);
    game=normalizeGame(record);
    marks=new Set();
    try {
      const saved=JSON.parse(localStorage.getItem("marks:"+id)||"[]");
      marks=new Set(saved.filter(n=>Number.isInteger(n)&&n>0&&n<=game.moves.length));
    } catch {}
    $("notice").hidden=true;
    $("desk").hidden=false;
    $("players").textContent="#"+game.sequence+"   ● "+game.black.name+"   /   ○ "+game.white.name;
    $("result").textContent=game.result ? "对局结果："+outcomes[game.result.outcome]+"（"+(reasons[game.result.reason] || game.result.reason)+"）" :
      game.live?"实况截面 · 刷新更新":"中断 · 无赛果";
    $("steps").max=$("jump").max=game.moves.length;
    $("total").textContent=game.moves.length;
    $("meta").textContent=[
      "开局 "+record.initial_moves.length+" 手", "时限 "+(game.timeout_ms ?? "未记录")+" ms",
      "开始 "+(game.started_at ? new Date(game.started_at).toLocaleString() : "未记录"),
      "黑白累计用时 "+(game.elapsed_by_color_ms ? duration(game.elapsed_by_color_ms.black)+" / "+duration(game.elapsed_by_color_ms.white):"未记录")
    ].join("  ·  ");
    $("moves").replaceChildren(...game.moves.map((m,i)=>{
      const key=m.telemetry?.vcf || special()?.positions[i+1] || (i===game.moves.length-1 && game.result?.reason==="FIVE");
      const b=button((key?"◆ ":"")+(i+1)+(m.color===1?" ● ":" ○ ")+point([m.x,m.y]),()=>seek(i+1));
      b.title=m.opening?"预置开局":duration(m.elapsed_ms);
      return b;
    }));
    showMarks();
    seek(at,requestedMode);
  } catch (error) { if (requestId===generation) report(error); }
}

function showMarks() {
  $("marks").replaceChildren(...[...marks].sort((a,b)=>a-b).map(n=>button("★ "+n,()=>seek(n))));
  for (const [i,m] of game.moves.entries()) {
    if (m.telemetry?.vcf || special()?.positions[i+1] || (i===game.moves.length-1 && game.result?.reason==="FIVE"))
      $("marks").append(button("◆ "+(i+1)+(special()?.positions[i+1]?" 复测":m.telemetry?.vcf?" VCF":" 五连"),
        ()=>seek(i+1,"事后复测")));
  }
}

function seek(n, requestedMode, auto=false) {
  if (!auto) stop();
  step=clamp(n,game.moves.length);
  modes=timelines(current(),step,special());
  mode=modes.find(m=>m.name===requestedMode)||modes[0];
  index=mode && mode.name!=="事后复测" ? mode.frames.length-1 : 0;
  $("steps").value=$("jump").value=step;
  $("prev").disabled=$("first").disabled=!step;
  $("next").disabled=$("last").disabled=step===game.moves.length;
  $("play").disabled=!game.moves.length;
  $("bookmark").disabled=!step;
  $("bookmark").textContent=marks.has(step)?"取消书签":"添加书签";
  const list=$("moves");
  list.querySelector("[aria-pressed]")?.removeAttribute("aria-pressed");
  const active=list.children[step-1];
  if (active) {
    active.setAttribute("aria-pressed","true");
    if (active.offsetTop<list.scrollTop || active.offsetTop+active.offsetHeight>list.scrollTop+list.clientHeight)
      list.scrollTop=active.offsetTop-list.clientHeight/2;
  } else list.scrollTop=0;
  $("modes").replaceChildren(...modes.map(m=>{
    const b=button(m.name,()=>{stop();mode=m;index=0;render();});
    return b;
  }));
  render();
}

function paint() {
  if (!game) return;
  const pos=preview ? previewAt(game,step,preview) : positionAt(game,step,frame());
  for (const [id,available] of [["ranks",pos.candidates.length],["heat",pos.weights?.length && pos.candidates.length],["threats",pos.threats.length]]) {
    $(id).parentElement.hidden=!available;
  }
  $("heat-name").textContent=frame()?.data?.greedy || frame()?.candidatePlan ? "评分热力图":"访问热力图";
  $("clear-preview").hidden=!preview;
  drawBoard($("board"),pos.board,pos.lastMove,pos.result?.winning_line,pos.moveNumbers,{
    showMoveNumbers:$("numbers").checked,candidates:pos.candidates,
    ranks:$("ranks").checked,candidateRanks:pos.candidateRanks,weights:$("heat").checked ? pos.weights : [],
    threats:$("threats").checked ? pos.threats : [],preview:preview || frame()?.path || []
  });
}

function previewBranch(path) {
  stop();
  preview=path;
  $("position").textContent="第 "+step+" 手前 · 预览 "+path.map(point).join(" → ");
  $("board").setAttribute("aria-label",$("position").textContent);
  paint();
}

function showStages() {
  const stages=$("stages");
  stages.hidden=!mode || mode.frames.length<2;
  if (stages.hidden) return;
  stages.replaceChildren(...mode.frames.map((item,i)=>{
    const label=item.title.replace(/^采样 (\d+) 次$/, "采样 $1");
    const b=button(label,()=>phase(i));
    b.title=[item.title,item.detail].filter(Boolean).join(" · ");
    b.className=i<=index?"passed":"";
    if (i===index) b.setAttribute("aria-current","step");
    return b;
  }));
  const active=stages.children[index];
  stages.scrollLeft=active.offsetLeft-(stages.clientWidth-active.offsetWidth)/2;
}

function render() {
  preview=null;
  const f=frame(),m=current();
  const count=mode?.frames.length || 0;
  const side=m?.color===1 ? game.black : game.white;
  const alg=names[side.algo_tag] || side.algo_tag || side.name;
  const coord=m?point([m.x,m.y]):"";
  $("position").textContent=!m?"空盘":f && !f.final && !f.postMove ?
    "第 "+step+" 手前"+(f.path?.length?" · 推演 "+f.path.length+" 步":"") :
    "第 "+step+" 手 · "+(m.color===1?"黑 ":"白 ")+coord;
  $("board").setAttribute("aria-label",$("position").textContent);
  showStages();
  $("engine").textContent=!m?"选择棋步":m.opening?"预置开局":alg+" · 第 "+step+" 手";
  $("source").textContent=mode?.name==="事后复测"?"离线实验 / 事后分析":mode?.name==="决策分析"?"实战摘要 / 分阶段讲解":
    mode?.name==="实录快照" || mode?.name==="搜索过程"?"实战采样 / 按记录顺序":"原始棋谱";
  const metrics=f && !f.final && f.data?.nodes!=null ? f.data :
    f && !f.final && f.data?.simulations!=null ? f.data : f?.final ? m.telemetry : null;
  const facts=formatTelemetry(metrics);
  if (m && !m.opening && side.algo_tag!=="human") {
    const version=side.version ? "v"+side.version+" · " : "";
    facts.push({label:version+engineConfigLabel(side)});
  }
  $("facts").replaceChildren(...facts.map(item=>{
    const el=document.createElement("span");el.textContent=item.label;return el;
  }));
  $("frames").max=Math.max(0,count-1);
  $("frames").value=index;
  $("frames").disabled=$("rate").disabled=$("run").disabled=count<2;
  $("before").disabled=!index;
  $("after").disabled=index+1>=count;
  $("stage").textContent=count>1?(index+1)+" / "+count+" · "+f.title+(f.detail?" · "+f.detail:""):"无过程记录";
  [...$("modes").children].forEach((b,i)=>b.setAttribute("aria-pressed",String(modes[i]===mode)));
  explain($("detail"),m,mode,f,special(),step,previewBranch);
  $("detail").scrollTop=f?.targets || f?.path?.length && mode?.name==="事后复测" ? $("detail").scrollHeight : 0;
  paint();
  const url=new URL(location.href);
  url.searchParams.set("game",game.game_id);
  url.searchParams.set("step",step);
  if (mode?.name==="事后复测") url.searchParams.set("study","1");
  else url.searchParams.delete("study");
  history.replaceState(null,"",url);
}

function stop() {
  clearInterval(timer);
  playing=null;
  $("play").textContent="播放棋局";
  $("run").textContent="播放决策";
}
function toggle(kind) {
  const old=playing;
  stop();
  if (old===kind) return;
  const board=kind==="play";
  if (board && step===game.moves.length) seek(0);
  else if (board && (preview || frame() && !frame().final)) seek(step);
  if (!board && (preview || index===mode.frames.length-1)) {
    if (index===mode.frames.length-1) index=0;
    render();
  }
  playing=kind;
  $(kind).textContent="暂停";
  timer=setInterval(()=>{
    if (board) seek(step+1,null,true);
    else {index++;render();}
    if (board ? step===game.moves.length : index===mode.frames.length-1) stop();
  },1000/Number($(board?"speed":"rate").value));
}
function phase(n) {
  stop();
  index=clamp(n,mode.frames.length-1);
  render();
}
for (const [id,kind] of [["speed","play"],["rate","run"]]) {
  $(id).replaceChildren(...[.25,.5,1,2,4].map(v=>new Option(v+"×",v,false,v===1)));
  $(id).onchange=()=>{if (playing===kind) {stop();toggle(kind);}};
  $(kind).onclick=()=>toggle(kind);
}
$("frames").oninput=e=>phase(e.target.value);
$("before").onclick=()=>phase(index-1);
$("after").onclick=()=>phase(index+1);
$("steps").oninput=e=>seek(e.target.value);
$("jump").onchange=e=>seek(e.target.value);
$("first").onclick=()=>seek(0);
$("prev").onclick=()=>seek(step-1);
$("next").onclick=()=>seek(step+1);
$("last").onclick=()=>seek(game.moves.length);
for (const id of ["numbers","heat","ranks","threats"]) $(id).onchange=paint;
$("clear-preview").onclick=render;
$("event").onchange=e=>openGame(null,0,null,e.target.value);
$("game").onchange=e=>openGame(e.target.value);
$("bookmark").onclick=()=>{
  if (marks.has(step)) marks.delete(step); else marks.add(step);
  try { localStorage.setItem("marks:"+game.game_id,JSON.stringify([...marks])); }
  catch { report(Error("书签仅本次有效，浏览器未允许保存。")); }
  showMarks();
  $("bookmark").textContent=marks.has(step)?"取消书签":"添加书签";
};
for (const n of [28,36]) {
  $("case"+n).disabled=!study;
  $("case"+n).onclick=()=>openGame(study.game,n,"事后复测");
}
document.addEventListener("keydown",e=>{
  if (!game || $("desk").hidden || e.target.closest("select,input") || e.altKey || e.ctrlKey || e.metaKey) return;
  if (["ArrowLeft","ArrowRight"].includes(e.key)) {
    e.preventDefault();
    seek(step+(e.key==="ArrowLeft"?-1:1));
  }
});
window.addEventListener("pagehide",stop);
new ResizeObserver(paint).observe($("board"));
try {
  const events=await request("tournaments");
  $("event").replaceChildren(...events.map(t=>new Option(
    (t.source || (t.kind==="human"?"人机":"循环赛"))+" · "+new Date(t.created_at).toLocaleString()+" · "+t.tournament_id.slice(-6),t.tournament_id)));
  const id=params.get("game");
  if (id) await openGame(id,params.get("step"),params.get("study")==="1"?"事后复测":null);
  else {
    const latest=events.find(t=>t.completed_count || t.status==="RUNNING");
    if (latest) await openGame(null,0,null,latest.tournament_id);
    else report(Error("暂无可复盘的棋谱。"));
  }
} catch (error) {report(error);}
