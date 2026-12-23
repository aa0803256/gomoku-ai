export const BOARD_SIZE = 15;

export function emptyBoard() {
  return Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(0));
}

export function replayPosition(record, step) {
  const opening = record.initial_moves.map((move, index) => ({
    ...move,
    color: (index % 2) + 1,
  }));
  const moves = opening.concat(record.moves.slice(0, step));
  const board = emptyBoard();
  const moveNumbers = emptyBoard();
  moves.forEach(({ x, y, color }, index) => {
    board[y][x] = color;
    moveNumbers[y][x] = index + 1;
  });
  return {
    board,
    moveNumbers,
    lastMove: moves.at(-1) ?? null,
    result: step === record.moves.length ? record.result : null,
  };
}

export function duration(ms) {
  if (!Number.isFinite(ms)) return "未记录";
  return ms < 1 ? "不足 1 ms" : ms+" ms";
}

const tacticalStates = {
  win: "发现立即获胜点",
  block: "发现唯一必防点",
  lost: "一步无法解除全部成五威胁",
  clear: "无立即战术结论",
  unknown: "战术判断未完成",
};
const decisionReasons = {
  win: "必胜落子",
  block: "必防落子",
  search: "常规搜索决策",
  proof: "两个不同成五点且对手无法反杀",
  vcf: "VCF 已证明连续冲四获胜",
  reply_guard: "应手核验后避开已发现的强制反杀",
  unavoidable_loss: "已证无单手解，选择合法落点",
  tactical_fallback: "回退到已确定的战术落点",
  legal_fallback: "回退到普通合法落点",
};
const rolloutLabels = {
  terminal_win: "真实终局胜", terminal_loss: "真实终局负",
  proven_win: "一步战术证胜", proven_loss: "一步战术证负",
  draw: "真实和棋", estimated: "静态估值截断", unresolved: "未决截断",
  timeout: "超时中断（未计入完成次数）",
};

export function decisionFacts(telemetry) {
  const tactical = telemetry?.tactical;
  const facts = [
    Object.hasOwn(tacticalStates, tactical?.state) ? tacticalStates[tactical.state] : "战术判断未记录",
    Object.hasOwn(decisionReasons, tactical?.reason) ? decisionReasons[tactical.reason] : "决策原因未记录",
  ];
  if (Number.isSafeInteger(telemetry?.simulations)) {
    const stats = telemetry.rollout_stats;
    if (stats && Object.keys(rolloutLabels).every(key => Number.isSafeInteger(stats[key]) && stats[key] >= 0)) {
      facts.push(...Object.entries(rolloutLabels).map(([key,label])=>label+" "+stats[key]+" 次"));
    } else {
      facts.push("模拟结果分类未记录");
    }
  }
  return facts;
}

export function vcfFact(probe) {
  if (!probe) return null;
  const labels = {proven:"已找到证明", unknown:"预算范围内结论未知",
    timeout:"限时中断，结论未知", skipped:"剩余时间不足，跳过"};
  if (!Object.hasOwn(labels, probe.status)) return null;
  return "VCF · "+labels[probe.status]+" · "+(probe.elapsed_us/1000).toFixed(2)+" ms";
}

// Frozen Stage 5 representative configurations. Telemetry is a transport option.
const releaseConfigs = {
  GP: ["greedy", {"profile": "correctness", "depth": null, "simulations": null, "ordering": "jump", "rollout": null, "vcf": false, "pvs": false, "candidate_policy": "protected", "candidate_radius": 2, "candidate_limit": 12, "reserve_limit": 8, "composite_scoring": false, "reply_check": false}],
  M8: ["mcts", {"profile": "correctness", "depth": null, "simulations": null, "ordering": "jump", "rollout": "heuristic", "vcf": true, "pvs": false, "candidate_policy": "protected", "candidate_radius": 2, "candidate_limit": 12, "reserve_limit": 8, "composite_scoring": false, "reply_check": false, "candidate_scope": "root", "expansion": "random", "rollout_plies": 12, "rollout_sample": 6, "rollout_cutoff": "static", "vcf_attacks": 5, "vcf_ms": 100, "root_proof": false}],
  A: ["alphabeta", {"profile": "baseline", "depth": 3, "simulations": null, "ordering": "contiguous", "rollout": null, "vcf": false, "pvs": false, "candidate_policy": "ranked", "candidate_radius": 2, "candidate_limit": 12, "reserve_limit": 0, "composite_scoring": false, "reply_check": false}],
  E: ["enhanced", {"profile": "baseline", "depth": 5, "simulations": null, "ordering": "contiguous", "rollout": null, "vcf": false, "pvs": false, "candidate_policy": "ranked", "candidate_radius": 2, "candidate_limit": 12, "reserve_limit": 0, "composite_scoring": false, "reply_check": false}],
};
function matchesRelease(player, algorithm, expected) {
  if (player.algo_tag !== algorithm) return false;
  const actual = Object.entries(player.config).filter(([key]) => key !== "telemetry");
  return actual.length === Object.keys(expected).length &&
    actual.every(([key, value]) => Object.hasOwn(expected, key) && expected[key] === value);
}

export function engineConfigLabel(player) {
  const config = player?.config;
  if (!config?.profile) return "配置未记录";
  const recommended = Object.entries(releaseConfigs).find(
    ([, [algorithm, expected]]) => matchesRelease(player, algorithm, expected)
  )?.[0];
  const experimental = config.guard && config.guard !== "off" ||
    config.opponent_vcf || config.fast_order || config.adaptive || config.root_proof;
  const label = recommended ? "推荐配置 "+recommended : experimental ? "实验增强" :
    config.profile === "baseline" ? "基线" : config.profile === "correctness" ? "正确性修复" : "战术增强";
  const details = [label, config.profile, config.ordering, config.candidate_policy];
  if (Number.isInteger(config.candidate_radius)) details.push("半径 "+config.candidate_radius);
  if (Number.isInteger(config.candidate_limit)) details.push("上限 "+config.candidate_limit);
  if (config.candidate_policy === "protected") details.push("保留配额 "+config.reserve_limit);
  if (config.composite_scoring === true) details.push("复合评分");
  if (config.reply_check === true) details.push("应手核验");
  if (Number.isInteger(config.depth)) details.push("深度 "+config.depth);
  if (config.rollout) {
    details.push(config.rollout, config.simulations == null ? "限时模拟" : "模拟上限 "+config.simulations);
    if (config.candidate_scope) details.push(config.candidate_scope==="root" ? "仅根候选增强" : "全树候选");
    if (config.expansion) details.push("扩展 "+config.expansion);
    if (config.rollout_plies) details.push(config.rollout_plies+" 手截断");
    if (config.rollout_sample) details.push("抽样 "+config.rollout_sample);
    if (config.rollout_cutoff) details.push("截断 "+config.rollout_cutoff);
  }
  if (config.vcf === true) details.push(config.vcf_attacks ?
    "根 VCF ≤"+config.vcf_attacks+" 攻击手／"+config.vcf_ms+" ms" : "VCF");
  if (config.root_proof === true) details.push("根双胜点直接求解");
  if (config.guard === "dynamic") details.push("动态根核验");
  if (config.guard === "static") details.push("静态根核验");
  if (config.opponent_vcf === true) details.push("对手 VCF");
  if (config.fast_order === true) details.push("排序缓存");
  if (config.adaptive === true) details.push("动态时间管理");
  if (config.pvs === true) details.push("PVS");
  details.push(config.telemetry ? "遥测 "+config.telemetry : "遥测未记录");
  return details.filter(Boolean).join(" · ");
}

export function formatTelemetry(telemetry) {
  if (!telemetry || typeof telemetry !== "object") return [];
  const items = [];
  if (telemetry.vcf === 1) {
    items.push({ label: "VCF 算杀命中", highlight: true });
  }
  if (Object.hasOwn(tacticalStates, telemetry.tactical?.state)) {
    items.push({ label: tacticalStates[telemetry.tactical.state], highlight: false });
  }
  if (Number.isInteger(telemetry.depth)) {
    items.push({ label: `深度 ${telemetry.depth} 层`, highlight: false });
  }
  if (Number.isInteger(telemetry.nodes)) {
    items.push({ label: `节点 ${telemetry.nodes.toLocaleString("en-US")}`, highlight: false });
  }
  if (Number.isInteger(telemetry.tt_hits)) {
    items.push({ label: `置换表 ${telemetry.tt_hits.toLocaleString("en-US")}`, highlight: false });
  }
  if (Number.isInteger(telemetry.simulations)) {
    items.push({ label: `模拟 ${telemetry.simulations.toLocaleString("en-US")} 次`, highlight: false });
  }
  if (Number.isInteger(telemetry.elapsed_ms)) {
    items.push({ label: duration(telemetry.elapsed_ms), highlight: false });
  }
  return items;
}
