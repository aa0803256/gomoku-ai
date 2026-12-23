import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

test("竞技场和复盘页面的入口脚本能作为浏览器模块解析", () => {
  for (const entry of ["app.js", "lab.mjs"]) {
    const input = readFileSync(new URL("../gomoku/static/" + entry, import.meta.url));
    execFileSync(process.execPath, ["--input-type=module", "--check", "-"], { input });
  }
});

const record = {
  initial_moves: [{ x: 4, y: 7 }, { x: 5, y: 6 }, { x: 5, y: 7 }],
  moves: [
    { x: 7, y: 3, color: 2 }, { x: 6, y: 7, color: 1 },
    { x: 1, y: 2, color: 2 }, { x: 7, y: 7, color: 1 },
    { x: 1, y: 3, color: 2 }, { x: 8, y: 7, color: 1 },
  ],
  result: { outcome: "BLACK_WIN", winning_line: [[4, 7], [5, 7], [6, 7], [7, 7], [8, 7]] },
};

test("step zero displays the alternating opening at row y, column x", async () => {
  const { replayPosition } = await import("../gomoku/static/replay.mjs");
  const start = replayPosition(record, 0);
  assert.equal(start.board[7][4], 1);
  assert.equal(start.board[6][5], 2);
  assert.equal(start.board[7][5], 1);
  assert.equal(start.board[4][7], 0);
  assert.equal(start.board[3][7], 0);
  assert.deepEqual(start.lastMove, { x: 5, y: 7, color: 1 });
  assert.equal(start.result, null);
});

test("scrubbing applies only the selected formal moves and shows the result at the end", async () => {
  const { replayPosition } = await import("../gomoku/static/replay.mjs");
  const middle = replayPosition(record, 1);
  const end = replayPosition(record, 6);
  assert.deepEqual(middle.lastMove, { x: 7, y: 3, color: 2 });
  assert.equal(middle.board[3][7], 2);
  assert.equal(middle.board[7][8], 0);
  assert.equal(middle.result, null);
  assert.equal(end.board[7][8], 1);
  assert.equal(end.result, record.result);
  assert.equal(replayPosition(record, 0).board[7][8], 0);
});

test("replayPosition tracks 1-based moveNumbers across opening and formal moves", async () => {
  const { replayPosition } = await import("../gomoku/static/replay.mjs");
  const start = replayPosition(record, 0);
  assert.equal(start.moveNumbers[7][4], 1);
  assert.equal(start.moveNumbers[6][5], 2);
  assert.equal(start.moveNumbers[7][5], 3);
  assert.equal(start.moveNumbers[3][7], 0);

  const end = replayPosition(record, 6);
  assert.equal(end.moveNumbers[3][7], 4);
  assert.equal(end.moveNumbers[7][8], 9);
});

test("formatTelemetry formats VCF hits, alpha-beta stats, MCTS sims, and empty telemetry", async () => {
  const { formatTelemetry } = await import("../gomoku/static/replay.mjs");
  assert.deepEqual(formatTelemetry(null), []);
  assert.deepEqual(formatTelemetry({}), []);
  assert.deepEqual(
    formatTelemetry({ vcf: 1, nodes: 42, elapsed_ms: 3 }),
    [
      { label: "VCF 算杀命中", highlight: true },
      { label: "节点 42", highlight: false },
      { label: "3 ms", highlight: false },
    ],
  );
  assert.deepEqual(
    formatTelemetry({ depth: 10, nodes: 12345, tt_hits: 678, elapsed_ms: 1811 }),
    [
      { label: "深度 10 层", highlight: false },
      { label: "节点 12,345", highlight: false },
      { label: "置换表 678", highlight: false },
      { label: "1811 ms", highlight: false },
    ],
  );
  assert.deepEqual(
    formatTelemetry({ simulations: 1244, elapsed_ms: 1810 }),
    [
      { label: "模拟 1,244 次", highlight: false },
      { label: "1810 ms", highlight: false },
    ],
  );
});

test("ordered spectator deltas survive duplicates, reconnect and fixture changes", async () => {
  const { Spectator } = await import("../gomoku/static/spectator.mjs");
  const viewer = new Spectator();
  for (const game_id of ["one", "two"]) {
    const game = {game_id, initial_moves:record.initial_moves, moves:record.moves.slice(0,2)};
    viewer.push(game);
    viewer.push(game);
    viewer.push({...game, offset:2, moves:record.moves.slice(2,4)});
    viewer.push({...game, moves:record.moves, result:record.result});
  }
  for (const game_id of ["one", "two"]) {
    for (const [i,move] of record.moves.entries()) {
      const frame = viewer.advance();
      assert.equal(frame.game_id,game_id);
      assert.deepEqual(frame.last_move,move);
      assert.equal(frame.result,i === record.moves.length-1 ? record.result : null);
    }
  }
  assert.equal(viewer.advance(),undefined);
});

test("official archives reconstruct every position and arbitrary backward jumps", async () => {
  const { readdirSync, readFileSync, existsSync } = await import("node:fs");
  const { join, dirname, basename } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { replayPosition, emptyBoard } = await import("../gomoku/static/replay.mjs");
  const root = fileURLToPath(new URL("../docs/experiments/",import.meta.url));
  let games = 0, moves = 0;
  for (const file of readdirSync(root,{recursive:true})) {
    const folder = dirname(join(root,file));
    if (basename(folder) !== "games" || !file.endsWith(".json") ||
        !existsSync(join(folder,"..","summary.json"))) continue;
    const stage4 = file.split(/[\\/]/)[0] ?.match(/^stage[45]$/);
    const game = JSON.parse(readFileSync(join(root,file),"utf8"));
    const board = emptyBoard();
    game.initial_moves.forEach(({x,y},i) => board[y][x] = 1+i%2);
    for (const [i,m] of game.moves.entries()) {
      assert.equal(board[m.y][m.x],0);
      board[m.y][m.x] = m.color;
      const position = replayPosition(game,i+1);
      assert.deepEqual(position.board,board);
      assert.deepEqual(position.result,i+1 === game.moves.length ? game.result : null);
      if (!stage4) moves++;
    }
    for (const p of game.result.winning_line)
      assert.equal(board[p.y][p.x],game.result.outcome === "BLACK_WIN" ? 1 : 2);
    for (const i of [Math.floor(game.moves.length*.8),Math.min(1,game.moves.length),0,Math.floor(game.moves.length*.31)]) {
      const pos = replayPosition(game,i);
      assert.equal(pos.board.flat().filter(Boolean).length,game.initial_moves.length+i);
    }
    if (!stage4) games++;
  }
  assert.deepEqual([games,moves],[120,5080]);
});

test("decision timeline stays on the pre-move board and ignores foreign snapshots", async () => {
  const { normalizeGame, timelines, positionAt } = await import("../gomoku/static/decision.mjs");
  const game=normalizeGame(structuredClone(record));
  const move=game.moves[3];
  move.elapsed_ms=600;
  move.snapshots=[3,4,4].map((turn,i)=>({turn,elapsed_ms:i*250,analysis:{simulations:i*20,mcts:[[7,3,20,500,13000]]}}));
  move.telemetry={simulations:50,analysis:{mcts:[[7,3,50,1000,14000]]}};
  const modes=timelines(move,4);
  assert.deepEqual(modes.map(m=>m.name),["实录快照","决策分析"]);
  assert.deepEqual(modes[0].frames.map(f=>f.title),["模拟 20 次","模拟 40 次","最终统计","实际落子"]);
  const first=positionAt(game,4,modes[0].frames[0]);
  assert.equal(first.board[3][7],0);
  assert.equal(first.candidates[0][2],20);
  assert.equal(positionAt(game,4,modes[0].frames.at(-1)).board[3][7],2);
  assert.equal(timelines(game.moves[4],5)[0].frames.length,1);
  assert.deepEqual(timelines(game.moves[0],1),[]);
});

test("case 23 proof starts before the selected move and cannot alter the recorded line", async () => {
  const { normalizeGame, timelines, positionAt } = await import("../gomoku/static/decision.mjs");
  const { readFileSync }=await import("node:fs");
  const read=path=>JSON.parse(readFileSync(new URL(path,import.meta.url),"utf8"));
  const study=read("../gomoku/static/case23.json");
  const g=normalizeGame(read("../docs/experiments/2026-12-12-200645-four-engine-round-robin/games/"+study.game+".json"));
  for (const turn of [28,36]) {
    const move=g.moves[turn-1];
    const [actual,offline]=timelines(move,turn,study);
    assert.equal(actual.name,"原局记录");
    assert.equal(offline.name,"事后复测");
    assert.equal(offline.frames.length,7);
    assert.equal(positionAt(g,turn,offline.frames[0]).board[move.y][move.x],0);
    const end=positionAt(g,turn,offline.frames.at(-1));
    assert.equal(end.board[6][4],2);
    assert.deepEqual(end.threats,[[4,8],[9,3]]);
    assert.equal(end.result,null);
    const original=positionAt(g,turn,actual.frames[0]);
    assert.equal(original.board[6][4],0);
    assert.equal(original.board[move.y][move.x],2);
  }
});

test("MCTS branch previews preserve the actual board and distinguish timing precision", async () => {
  const {normalizeGame,previewAt,positionAt,timelines,relativeVisits}=await import("../gomoku/static/decision.mjs");
  const {duration}=await import("../gomoku/static/replay.mjs");
  const g=normalizeGame(structuredClone(record));
  const move=g.moves[3];
  move.telemetry={simulations:8,analysis:{samples:[[1,2,3,1],[4,3,2,3]],mcts:[[7,3,6,0,100],[2,3,2,0,100]]}};
  const modes=timelines(move,4);
  assert.deepEqual(modes.map(m=>m.name),["搜索过程","决策分析"]);
  assert.deepEqual(modes[0].frames.map(f=>f.title),["采样 1 次","采样 4 次","最终统计","实际落子"]);
  assert.deepEqual(relativeVisits(move.telemetry.analysis.mcts),[1,1/3]);
  const branch=previewAt(g,4,[[2,3],[3,2]]);
  assert.deepEqual([branch.board[3][7],branch.board[3][2],branch.board[2][3]],[0,2,1]);
  const original=positionAt(g,4,modes[0].frames.at(-1));
  assert.deepEqual([original.board[3][7],original.board[3][2],original.board[2][3]],[2,0,0]);
  assert.deepEqual([duration(0),duration(null),duration(12)],["不足 1 ms","未记录","12 ms"]);
});
test("recorded tactical decisions do not manufacture a search tree", async () => {
  const { timelines } = await import("../gomoku/static/decision.mjs");
  const { decisionFacts } = await import("../gomoku/static/replay.mjs");
  const move = {x:4, y:0, telemetry:{simulations:0,
    tactical:{state:"block", reason:"block"}}};
  const [mode] = timelines(move, 8);
  assert.equal(mode.name, "决策分析");
  assert.equal(mode.frames.length, 1);
  assert.equal(mode.frames[0].data, undefined);
  assert.deepEqual(decisionFacts(move.telemetry).slice(0,2),
    ["发现唯一必防点", "必防落子"]);
  assert.ok(decisionFacts({simulations:4}).includes("模拟结果分类未记录"));
});

test("recorded candidate ranks and tactical highlights occupy their own replay frames", async () => {
  const {timelines, positionAt} = await import("../gomoku/static/decision.mjs");
  const {engineConfigLabel} = await import("../gomoku/static/replay.mjs");
  const move={x:4,y:6,color:1,telemetry:{simulations:14,candidates:{
    rows:[[4,6,12000,100,12200,68,0,2,47,-1]],targets:[[5,6,1]],entered:1,nearby:91,protected:1,complete:true,
  },analysis:{mcts:[[4,6,14,0,0]]}}};
  const record={initial_moves:[],moves:[move]};
  const [mode]=timelines(move,1);
  const candidate=mode.frames.find(f=>f.candidatePlan);
  const target=mode.frames.find(f=>f.postMove);
  assert.equal(candidate.candidatePlan.rows[0][8],47);
  assert.equal(positionAt(record,1,candidate).board[6][4],0);
  assert.deepEqual(positionAt(record,1,candidate).candidateRanks,["47"]);
  assert.equal(positionAt(record,1,target).board[6][4],1);
  assert.deepEqual(positionAt(record,1,target).threats,[[5,6,1]]);
  assert.ok(mode.frames.some(f=>f.data?.mcts?.[0][2]===14));
  assert.match(engineConfigLabel({config:{profile:"tactical", ordering:"jump",
    candidate_policy:"protected",candidate_limit:12,reserve_limit:8,reply_check:true}}),/tactical.*jump.*保留配额 8.*应手核验/);
  assert.equal(engineConfigLabel({}),"配置未记录");
});

test("MCTS shows actual expansion separately and VCF creates no expansion frame", async () => {
  const {timelines,positionAt} = await import("../gomoku/static/decision.mjs");
  const {vcfFact} = await import("../gomoku/static/replay.mjs");
  const move={x:4,y:6,color:1,telemetry:{simulations:4,mcts_trace:{depth:3,roots:[
    [5,5,1,1,10000,1],[4,6,2,3,2000,0]
  ]},analysis:{mcts:[[4,6,3,2000,12000],[5,5,1,10000,15000]]}}};
  const expansion=timelines(move,1).find(mode=>mode.name==="决策分析").frames[0];
  assert.equal(expansion.title,"实际扩展顺序");
  assert.deepEqual(positionAt({initial_moves:[],moves:[move]},1,expansion).candidateRanks,["1","2"]);
  const forced={x:4,y:6,color:1,telemetry:{simulations:0,vcf:1,
    vcf_probe:{status:"proven",elapsed_us:3000},analysis:{vcf_path:[[4,6],[5,6],[7,5]]}}};
  const [mode]=timelines(forced,1);
  assert.equal(mode.frames.length,4);
  assert.ok(mode.frames.every(frame=>!frame.expanded && !frame.data?.mcts));
  assert.match(vcfFact(forced.telemetry.vcf_probe),/已找到证明.*3.00 ms/);
  assert.match(vcfFact({status:"timeout",elapsed_us:5000}),/结论未知/);
});

test("根核验复盘区分未知、未查、反杀证明和排除", async () => {
  const {explain} = await import("../gomoku/static/analysis.mjs");
  const labels = [];
  const element = () => ({
    append(){}, replaceChildren(){}, createTHead:element, createTBody:element,
    insertRow:element, insertCell:element, set textContent(value){labels.push(value);}
  });
  const previous = globalThis.document;
  globalThis.document = {createElement:element};
  try {
    const guard = {excluded:1,risk_us:10,total_us:30,budget_us:50,rows:[
      [8,6,-1,"proven",12,[[9,6]]],[7,4,-2,"timeout",8,[]],[7,3,-1,"skip",0,[]]
    ]};
    explain(element(),{x:7,y:4,elapsed_ms:40,telemetry:{guard}},
            {name:"决策分析"},{final:true},null,15);
    for (const name of ["未核验","超时未知","已证明","排除","未检查","J7"]) assert.ok(labels.includes(name),name);
  } finally {
    globalThis.document=previous;
  }
});

test("release matchup labels use the complete recorded config", async () => {
  const { engineConfigLabel } = await import("../gomoku/static/replay.mjs");
  const groups = JSON.parse(readFileSync(new URL("../docs/experiments/stage5/configs.json", import.meta.url)));
  const label = (name) => engineConfigLabel({algo_tag:groups[name].algorithm, config:groups[name].effective});
  assert.match(label("M8"), /推荐配置 M8.*heuristic/);
  assert.match(label("CO"), /实验增强.*动态根核验.*对手 VCF.*动态时间管理/);
  assert.match(label("M1"), /正确性修复/);
  assert.match(label("G0"), /基线/);
  assert.equal(engineConfigLabel({algo_tag:"greedy"}), "配置未记录");
  assert.doesNotMatch(engineConfigLabel({
    algo_tag:"mcts",
    config:{...groups.M8.effective, simulations:96}
  }), /推荐配置/);
});
