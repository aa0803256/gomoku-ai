import { BOARD_SIZE, emptyBoard, formatTelemetry, replayPosition } from "./replay.mjs";

const $ = (id) => document.getElementById(id);
const form = $("tournament-form");
const historySelect = $("tournament-history");
const slider = $("replay-slider");
const canvas = $("board");
const context = canvas.getContext("2d");
const columns = "ABCDEFGHIJKLMNO";
const blank = emptyBoard();
const boardInset = 36;
const boardStep = (600 - 2 * boardInset) / (BOARD_SIZE - 1);

const tournamentStatuses = {
  RUNNING: "赛事进行中",
  PAUSED_IO: "赛事因保存失败暂停",
  COMPLETED: "赛事已完成",
  INTERRUPTED: "赛事中断",
  STOPPED: "赛事已停止",
};
const phases = { QUEUED: "待开始", WAIT_READY: "等待选手就绪", WAIT_MOVE: "正在对局", FINISHED: "已结束" };
const outcomes = { BLACK_WIN: "黑方胜", WHITE_WIN: "白方胜", DRAW: "和棋", NO_CONTEST: "未开赛" };
const reasons = {
  FIVE: "五连",
  BOARD_FULL: "棋盘已满",
  ILLEGAL_MOVE: "非法落子",
  MOVE_TIMEOUT: "落子超时",
  DISCONNECT: "选手断线",
  START_TIMEOUT: "就绪超时",
  ABSENT: "选手缺席",
  BOTH_ABSENT: "双方缺席",
  NO_READY: "双方未就绪",
  RESIGN: "玩家认输",
};

let players = [];
let openings = [];
let live = { tournament: null, game: null, save_error: null };
let archive = null;
let replay = null;
let replayStep = 0;
let playback = null;
let turnEnds = null;
let showMoveNumbers = false;
let hoverMove = null;
let moving = false;
let stopping = false;
let connected = false;
let submitting = false;
let saving = false;
let snapshotCount = 0;
let rosterGeneration = 0;
let replayRequest = 0;
let archiveRequest = 0;
let historyRequest = 0;
let pendingReplayId = null;
let playerSignature = null;
let fixtureSignature = null;
let standingsSignature = null;
const selectedPlayers = new Map();
const tournamentHistory = new Map();

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function notify(id, message, tone = "error") {
  const node = $(id);
  node.textContent = message;
  node.dataset.tone = tone;
  node.hidden = !message;
}

async function api(path, options) {
  const response = await fetch(`/api/${path}`, options);
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message || `HTTP ${response.status}`);
  }
  return response.json();
}

function gamePath(gameId) {
  return `games/${encodeURIComponent(gameId)}`;
}

function playerName(id, tournament) {
  if (!id) return "—";
  const original = tournament?.players?.find((player) => player.player_id === id);
  const standing = tournament?.standings?.find((player) => player.player_id === id);
  const current = players.find((player) => player.player_id === id);
  return original?.name || standing?.name || current?.name || id;
}

function openingName(id) {
  return openings.find((opening) => opening.opening_id === id)?.name || id || "—";
}

function activeTournament() {
  return ["RUNNING", "PAUSED_IO"].includes(live.tournament?.status);
}

function renderFormState() {
  // Count checked inputs while the active tournament has locked its form fields.
  const playerCount = $("player-options").querySelectorAll("input:checked").length;
  const openingCount = $("opening-options").querySelectorAll("input:checked").length;
  const fixtureCount = playerCount * (playerCount - 1) * openingCount;
  $("fixture-estimate").textContent = fixtureCount > 0 ?
    `预计 ${fixtureCount} 场对局，每对选手交换执黑与执白。` :
    "选择至少两位在线选手和一种开局。";

  const locked = !connected || submitting || activeTournament();
  for (const input of [$("player-fieldset"), $("opening-fieldset"), $("timeout"), $("seed")]) {
    input.disabled = locked;
  }

  const start = $("start-tournament");
  start.disabled = locked || fixtureCount <= 0;
  const label = submitting ? "正在创建…" : activeTournament() ? "赛事进行中" : "开始赛事";
  if (start.dataset.label !== label) {
    start.dataset.label = label;
    const arrow = element("span", null, "→");
    arrow.setAttribute("aria-hidden", "true");
    start.replaceChildren(label, arrow);
  }
  const humanGame = live.tournament?.kind === "human";
  $("tournament-status").textContent = humanGame && activeTournament() ?
    "人机对战进行中" : tournamentStatuses[live.tournament?.status] || "尚未发起赛事";
  $("start-human").disabled = locked || !$("opponent").value;
  $("opponent").disabled = locked;
  $("human-color").disabled = locked;
  $("resign-human").hidden = !humanGame || live.game?.phase !== "WAIT_MOVE";
  $("resign-human").disabled = !connected || moving;
  const stop = $("stop-tournament");
  stop.hidden = humanGame || !activeTournament();
  stop.disabled = !connected || stopping || Boolean(live.tournament?.stop_requested);
  stop.textContent = live.tournament?.stop_requested ? "本局结束并保存后停止" : "本局结束后停止";
}

function renderPlayers(list) {
  const signature = JSON.stringify(list);
  if (signature === playerSignature) return;
  playerSignature = signature;
  players = list;
  const onlineCount = players.filter((player) => player.online).length;
  $("online-count").textContent = String(onlineCount);

  const opponent = $("opponent");
  const selected = opponent.value;
  opponent.replaceChildren(...players.filter((player) => player.online).map((player) => {
    const option = element("option", null, player.name || player.player_id);
    option.value = player.player_id;
    return option;
  }));
  if (Array.from(opponent.options).some((option) => option.value === selected)) opponent.value = selected;

  const listElement = $("player-options");
  if (!players.length) {
    listElement.replaceChildren(element("p", "empty-note", "等待 AI 选手连接裁判。"));
    renderFormState();
    return;
  }
  const focusedId = listElement.contains(document.activeElement) ? document.activeElement.value : null;
  const options = players.map((player) => {
    const label = element("label", "player-option");
    const input = element("input");
    input.type = "checkbox";
    input.name = "player_ids";
    input.value = player.player_id;
    input.disabled = !player.online;
    input.checked = player.online && (selectedPlayers.get(player.player_id) ?? true);
    const info = element("span", "player-info");
    info.append(element("strong", null, player.name || player.player_id));
    const metadata = [player.algo_tag, player.version].filter(Boolean);
    if (metadata.length) info.append(element("small", null, metadata.join(" · ")));
    const status = element("span", "player-state", player.online ? "在线" : "离线");
    status.dataset.online = player.online;
    label.append(input, info, status);
    return label;
  });
  listElement.replaceChildren(...options);
  renderFormState();
  if (focusedId) {
    const focus = Array.from(listElement.querySelectorAll("input")).find((input) => input.value === focusedId);
    focus?.focus({ preventScroll: true });
  }
}

function renderOpenings(list) {
  openings = list;
  const target = $("opening-options");
  const options = list.map((opening) => {
    const label = element("label", "opening-option");
    const input = element("input");
    input.type = "checkbox";
    input.name = "opening_ids";
    input.value = opening.opening_id;
    input.checked = opening.opening_id === "empty";
    const count = opening.move_count ?? opening.initial_moves?.length;
    label.append(input, document.createTextNode(opening.name));
    if (Number.isInteger(count)) label.append(element("span", "opening-count", `${count} 手`));
    return label;
  });
  target.replaceChildren(...options);
  renderFormState();
  renderTournament();
}

function boardCoordinates(move) {
  return `${columns[move.x]}${move.y + 1}`;
}

function buildMoveNumbers(moveHistory) {
  if (!Array.isArray(moveHistory) || !moveHistory.length) return null;
  const numbers = emptyBoard();
  moveHistory.forEach((move, index) => {
    if (Number.isInteger(move?.x) && Number.isInteger(move?.y) &&
        move.x >= 0 && move.x < BOARD_SIZE && move.y >= 0 && move.y < BOARD_SIZE) {
      numbers[move.y][move.x] = move.turn ?? index + 1;
    }
  });
  return numbers;
}

function drawBoard(board, lastMove, winningLine, moveNumbers) {
  if (!context || !canvas.clientWidth) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const size = Math.round(canvas.clientWidth * dpr);
  if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;
  // Draw on a logical 600-unit canvas across display sizes and device pixel ratios.
  context.setTransform(size / 600, 0, 0, size / 600, 0, 0);
  context.clearRect(0, 0, 600, 600);
  const inset = boardInset;
  const step = boardStep;
  const point = (index) => inset + index * step;
  const end = point(BOARD_SIZE - 1);

  context.beginPath();
  for (let index = 0; index < BOARD_SIZE; index += 1) {
    const line = point(index);
    context.moveTo(inset, line);
    context.lineTo(end, line);
    context.moveTo(line, inset);
    context.lineTo(line, end);
  }
  context.lineWidth = 1.18;
  context.strokeStyle = "#654526";
  context.stroke();
  context.strokeRect(inset, inset, end - inset, end - inset);
  context.fillStyle = "#52361f";
  context.font = "600 15px system-ui, sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  for (let index = 0; index < BOARD_SIZE; index += 1) {
    context.fillText(columns[index], point(index), 17);
    context.fillText(columns[index], point(index), 584);
    context.fillText(String(index + 1), 16, point(index));
    context.fillText(String(index + 1), 584, point(index));
  }
  for (const [x, y] of [[3, 3], [11, 3], [7, 7], [3, 11], [11, 11]]) {
    context.beginPath();
    context.arc(point(x), point(y), 3, 0, Math.PI * 2);
    context.fill();
  }

  const radius = step * .415;
  for (let y = 0; y < BOARD_SIZE; y += 1) {
    for (let x = 0; x < BOARD_SIZE; x += 1) {
      const color = board[y]?.[x];
      if (color !== 1 && color !== 2) continue;
      const cx = point(x);
      const cy = point(y);
      const tint = context.createRadialGradient(cx - 4, cy - 5, 1, cx, cy, radius);
      tint.addColorStop(0, color === 1 ? "#656067" : "#fffef6");
      tint.addColorStop(.58, color === 1 ? "#28272c" : "#eae4d6");
      tint.addColorStop(1, color === 1 ? "#131215" : "#c5bbaa");
      context.save();
      context.beginPath();
      context.arc(cx, cy, radius, 0, Math.PI * 2);
      context.shadowColor = "#32190680";
      context.shadowBlur = 3 * dpr;
      context.shadowOffsetY = 2 * dpr;
      context.fillStyle = tint;
      context.fill();
      context.restore();
      const num = showMoveNumbers ? moveNumbers?.[y]?.[x] : 0;
      if (num > 0) {
        context.fillStyle = color === 1 ? "#f3efe4" : "#231a12";
        context.font = `700 ${num >= 100 ? "10.5px" : "12px"} system-ui, sans-serif`;
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(String(num), cx, cy + 0.5);
      }
    }
  }

  if (canMove() && hoverMove && board[hoverMove.y]?.[hoverMove.x] === 0) {
    const humanColor = live.game.human_id === live.game.black_id ? 1 : 2;
    const cx = point(hoverMove.x);
    const cy = point(hoverMove.y);
    context.save();
    context.globalAlpha = 0.42;
    context.beginPath();
    context.arc(cx, cy, radius, 0, Math.PI * 2);
    context.fillStyle = humanColor === 1 ? "#1c1b20" : "#f7f3e8";
    context.fill();
    context.lineWidth = 1.5;
    context.strokeStyle = humanColor === 1 ? "#d4d0c5" : "#4a331d";
    context.stroke();
    context.restore();
  }

  if (winningLine?.length > 1) {
    const [first, last] = [winningLine[0], winningLine.at(-1)].map((move) => Array.isArray(move) ? move : [move.x, move.y]);
    context.beginPath();
    context.moveTo(point(first[0]), point(first[1]));
    context.lineTo(point(last[0]), point(last[1]));
    context.lineCap = "round";
    context.lineWidth = 6;
    context.strokeStyle = "#123d2e";
    context.stroke();
    context.lineWidth = 3;
    context.strokeStyle = "#b5f2cd";
    context.stroke();
  }
  if (lastMove) {
    const markerRadius = showMoveNumbers && moveNumbers?.[lastMove.y]?.[lastMove.x] ? radius * 0.86 : 6;
    context.beginPath();
    context.arc(point(lastMove.x), point(lastMove.y), markerRadius, 0, Math.PI * 2);
    context.lineWidth = markerRadius > 7 ? 3.2 : 4;
    context.strokeStyle = "#4b1f16";
    context.stroke();
    context.lineWidth = markerRadius > 7 ? 1.6 : 2;
    context.strokeStyle = "#ffc5a7";
    context.stroke();
  }
}

function setCompetitor(side, name, active) {
  $(`${side}-name`).textContent = name || "—";
  $(`${side}-player`).dataset.turn = active;
  $(`${side}-turn`).hidden = !active;
}

function renderBoard() {
  const game = live.game;
  const fixture = live.tournament?.fixtures?.find((row) => row.game_id === game?.game_id);
  const boardMode = replay ? "replay" : "live";
  $("board-mode").dataset.mode = boardMode;
  $("board-mode").textContent = replay ? "棋谱回放" : "实况";
  $("back-live").hidden = !replay;
  $("replay-controls").hidden = !replay;

  let blackName = playerName(game?.black_id, live.tournament);
  let whiteName = playerName(game?.white_id, live.tournament);
  let board = game?.board_state ?? blank;
  let moveNumbers = buildMoveNumbers(game?.move_history);
  let lastMove = game?.last_move;
  let result = game?.result;
  let subtitle = fixture ? `第 ${fixture.sequence} 场 · ${openingName(fixture.opening_id)}` : "等待对局快照";
  let status = "尚无进行中的对局";

  if (replay) {
    const position = replayPosition(replay, replayStep);
    ({ board, moveNumbers, lastMove, result } = position);
    blackName = replay.black.name || replay.black.player_id;
    whiteName = replay.white.name || replay.white.player_id;
    subtitle = `第 ${replay.sequence} 场 · ${openingName(replay.opening_id)}`;
    const end = replay.moves.length;
    slider.max = end;
    slider.value = replayStep;
    slider.disabled = end === 0;
    const stepLabel = `第 ${replayStep} 步，共 ${end} 步`;
    slider.setAttribute("aria-valuetext", stepLabel);
    $("replay-progress").textContent = `${replayStep} / ${end}`;
    $("replay-first").disabled = replayStep === 0;
    $("replay-prev").disabled = replayStep === 0;
    $("replay-next").disabled = replayStep === end;
    $("replay-last").disabled = replayStep === end;
    $("replay-play").disabled = end === 0 || pendingReplayId !== null;
    $("replay-play").textContent = playback === null ? "播放" : "暂停";
    status = replayStep > 0 ? stepLabel : `预置开局 · ${replay.initial_moves.length} 手`;
  } else if (game) {
    status = phases[game.phase] || status;
    if (game.turn && game.phase === "WAIT_MOVE") {
      const side = game.current_player_id === game.black_id ? "黑方" : "白方";
      const yours = game.current_player_id === game.human_id;
      status = `第 ${game.turn} 手 · ${side}执子${yours ? "（轮到你）" : ""}`;
    }
  } else if (!live.tournament) {
    subtitle = "等待第一场比赛";
  }

  if (result) status = [outcomes[result.outcome], reasons[result.reason] || result.reason].filter(Boolean).join(" · ");
  const showTurn = !replay && game?.phase === "WAIT_MOVE";
  setCompetitor("black", blackName, showTurn && game.current_player_id === game.black_id);
  setCompetitor("white", whiteName, showTurn && game.current_player_id === game.white_id);
  $("arena-subtitle").textContent = subtitle;
  $("game-status").textContent = status;
  $("game-status").dataset.result = Boolean(result);
  const latest = lastMove ? `${lastMove.color === 1 ? "黑" : "白"} ${boardCoordinates(lastMove)}` : "—";
  const elapsed = Number.isFinite(lastMove?.elapsed_ms) ? ` · ${lastMove.elapsed_ms} 毫秒` : "";
  $("last-move").textContent = `最近一手 ${latest}${elapsed}`;
  const telemetryItems = formatTelemetry(lastMove?.telemetry);
  const telemetryStrip = $("move-telemetry");
  telemetryStrip.replaceChildren(...telemetryItems.map((item) => {
    const chip = element("span", "telemetry-chip", item.label);
    if (item.highlight) chip.dataset.highlight = "true";
    return chip;
  }));
  telemetryStrip.hidden = telemetryItems.length === 0;
  canvas.setAttribute("aria-label", `15 × 15 棋盘，${status}，最近一手 ${latest}`);
  const playable = canMove();
  if (!playable) hoverMove = null;
  canvas.dataset.playable = playable;
  updateClock();
  drawBoard(board, lastMove, result?.winning_line, moveNumbers);
}

function matchSide(side, name) {
  const node = element("span", "match-side");
  const mark = element("span", `stone ${side}`);
  mark.setAttribute("aria-hidden", "true");
  node.append(mark, element("span", "sr-only", side === "black" ? "黑方 " : "白方 "), element("span", null, name));
  return node;
}

function renderFixtureTable(tournament) {
  const fixtures = tournament?.fixtures ?? [];
  const currentId = live.tournament?.status === "RUNNING" ? live.game?.game_id : null;
  const signature = JSON.stringify([tournament?.tournament_id, fixtures, currentId, replay?.game_id, pendingReplayId, openings]);
  if (signature === fixtureSignature) return;
  fixtureSignature = signature;
  const body = $("fixture-rows");
  const focusedGame = body.contains(document.activeElement) ? document.activeElement.dataset.gameId : undefined;
  const rows = fixtures.map((fixture) => {
    const row = element("tr");
    row.dataset.current = fixture.game_id === currentId;
    row.dataset.replay = fixture.game_id === replay?.game_id;
    const sequence = element("th", null, String(fixture.sequence));
    sequence.scope = "row";
    const pair = element("div", "match-pair");
    pair.append(matchSide("black", playerName(fixture.black_id, tournament)), matchSide("white", playerName(fixture.white_id, tournament)));
    const competitors = element("td");
    competitors.append(pair);
    const result = element("td", "table-result", outcomes[fixture.result?.outcome] || phases[fixture.phase] || "—");
    if (fixture.result?.reason) result.append(element("small", null, reasons[fixture.result.reason] || fixture.result.reason));
    const record = element("td");
    if (fixture.record_saved) {
      const label = pendingReplayId === fixture.game_id ? "加载中…" : "回放";
      const button = element("button", "button button-secondary", label);
      button.type = "button";
      button.dataset.gameId = fixture.game_id;
      button.setAttribute("aria-label", `回放第 ${fixture.sequence} 场`);
      button.setAttribute("aria-busy", String(pendingReplayId === fixture.game_id));
      if (fixture.game_id === replay?.game_id) button.setAttribute("aria-current", "true");
      record.append(button);
    } else {
      record.className = "muted-cell";
      record.textContent = fixture.phase === "FINISHED" ? "待保存" : "—";
    }
    row.append(sequence, competitors, element("td", null, openingName(fixture.opening_id)), result, record);
    return row;
  });
  $("fixture-table").hidden = !rows.length;
  $("schedule-empty").hidden = Boolean(rows.length);
  body.replaceChildren(...rows);
  if (focusedGame) {
    const button = Array.from(body.querySelectorAll("button")).find((node) => node.dataset.gameId === focusedGame);
    button?.focus({ preventScroll: true });
  }
}

function renderStandings(tournament) {
  const standings = tournament?.standings ?? [];
  const signature = JSON.stringify([tournament?.tournament_id, standings]);
  if (standingsSignature === signature) return;
  standingsSignature = signature;
  const rows = standings.map((standing) => {
    const row = element("tr");
    const name = element("th", null, playerName(standing.player_id, tournament));
    name.scope = "row";
    const breakdown = Object.entries(standing.by_reason || {}).filter(([, count]) => count > 0);
    if (breakdown.length) {
      const description = breakdown.map(([reason, count]) => `${reasons[reason] || reason} ${count}`).join(" · ");
      name.append(element("small", "standing-reasons", description));
    }
    row.append(name, ...[standing.wins, standing.draws, standing.losses, standing.no_contests]
      .map((count) => element("td", "stat-number", String(count ?? 0))));
    return row;
  });
  $("standings-table").hidden = !rows.length;
  $("standings-empty").hidden = Boolean(rows.length);
  $("standing-rows").replaceChildren(...rows);
}

function renderTournament() {
  const observed = live.tournament;
  const savedCount = (tournament) => tournament?.fixtures?.filter((fixture) => fixture.record_saved).length ?? 0;
  $("fixture-count").textContent = observed ? `${savedCount(observed)} / ${observed.fixtures.length}` : "—";
  const tournament = archive || observed;
  const activeFixture = !archive && activeTournament() &&
    observed.fixtures.find((fixture) => fixture.game_id === live.game?.game_id);
  const current = activeFixture ? ` · 当前第 ${activeFixture.sequence} 场` : "";
  $("schedule-summary").textContent = tournament ?
    `${tournamentStatuses[tournament.status] || tournament.status} · ${savedCount(tournament)} / ${tournament.fixtures.length} 场已保存${current}` :
    "等待赛事";
  renderFixtureTable(tournament);
  renderStandings(tournament);

  if (!saving) notify("save-error", live.save_error || "");
  $("save-notice").hidden = !live.save_error;
  $("retry-save").disabled = saving || !live.game?.game_id || !connected;
  renderFormState();
}

function renderHistoryOptions() {
  const selection = historySelect.value;
  const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
  const options = Array.from(tournamentHistory.values())
    .filter((entry) => entry.tournament_id !== live.tournament?.tournament_id || entry.tournament_id === selection)
    .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""))
    .map((entry) => {
      const date = new Date(entry.created_at);
      const label = Number.isNaN(date.getTime()) ? entry.tournament_id : dateFormat.format(date);
      const status = tournamentStatuses[entry.status] || entry.status;
      const mode = entry.kind === "human" ? " · 人机" : "";
      const option = element("option", null, `${label}${mode} · ${status} · ${entry.tournament_id.slice(-6)}`);
      option.value = entry.tournament_id;
      return option;
    });
  const current = element("option", null, "当前赛事");
  current.value = "";
  historySelect.replaceChildren(current, ...options);
  historySelect.value = selection;
  if (historySelect.selectedIndex === -1) historySelect.value = "";
}

async function loadHistory() {
  const request = ++historyRequest;
  try {
    const entries = await api("tournaments");
    if (request !== historyRequest) return;
    const selected = historySelect.value;
    tournamentHistory.clear();
    for (const tournament of entries) tournamentHistory.set(tournament.tournament_id, tournament);
    if (live.tournament) tournamentHistory.set(live.tournament.tournament_id, live.tournament);
    renderHistoryOptions();
    if (selected && !historySelect.value) {
      archiveRequest += 1;
      archive = null;
      notify("history-message", "该赛事已不在历史列表中。");
      renderTournament();
    }
  } catch (error) {
    if (request === historyRequest) notify("history-message", `无法加载赛事历史。${error.message}`);
  }
}

function acceptSnapshot(snapshot) {
  snapshotCount += 1;
  const previous = live.tournament;
  live = snapshot;
  turnEnds = Number.isFinite(snapshot.game?.remaining_ms) ?
    performance.now() + snapshot.game.remaining_ms : null;
  if (previous?.tournament_id !== live.tournament?.tournament_id) notify("stop-message", "");
  if (previous?.tournament_id) tournamentHistory.set(previous.tournament_id, previous);
  if (live.tournament?.tournament_id) tournamentHistory.set(live.tournament.tournament_id, live.tournament);
  if (snapshot.players) {
    rosterGeneration += 1;
    renderPlayers(snapshot.players);
  }
  if (previous?.tournament_id !== live.tournament?.tournament_id) renderHistoryOptions();
  renderBoard();
  renderTournament();
}

function showConnection(state, label) {
  connected = state === "online";
  $("connection").dataset.state = state;
  $("connection").textContent = label;
  renderBoard();
  renderTournament();
}

function connectLive() {
  const url = new URL("/ws/live", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  let retryDelay = 800;
  function openSocket() {
    let lastRevision = -Infinity;
    const socket = new WebSocket(url);
    socket.addEventListener("message", (event) => {
      let snapshot;
      try {
        snapshot = JSON.parse(event.data);
      } catch {
        return;
      }
      if (snapshot.type !== "SNAPSHOT" || !Number.isFinite(snapshot.revision) || snapshot.revision <= lastRevision) return;
      const firstFrame = lastRevision === -Infinity;
      lastRevision = snapshot.revision;
      retryDelay = 800;
      if (!connected) showConnection("online", "实况已连接");
      acceptSnapshot(snapshot);
      if (firstFrame) {
        loadHistory();
        if (historySelect.value) selectArchive(historySelect.value);
      }
    });
    socket.addEventListener("error", () => socket.close());
    socket.addEventListener("close", () => {
      showConnection("offline", "连接中断，正在重连");
      setTimeout(openSocket, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 6000);
    });
  }
  openSocket();
}

form.addEventListener("change", (event) => {
  const input = event.target;
  if (input.name === "player_ids") selectedPlayers.set(input.value, input.checked);
  notify("form-message", "");
  renderFormState();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitting || activeTournament() || !connected || !form.reportValidity()) return;
  const formData = new FormData(form);
  const playerIds = formData.getAll("player_ids");
  const openingIds = formData.getAll("opening_ids");
  if (playerIds.length < 2 || !openingIds.length) return;
  const payload = { player_ids: playerIds, opening_ids: openingIds, timeout_ms: Number(formData.get("timeout_ms")) };
  const seed = formData.get("base_seed");
  if (seed !== "") payload.base_seed = Number(seed);
  const before = snapshotCount;
  submitting = true;
  notify("form-message", "");
  renderFormState();
  try {
    const tournament = await api("tournaments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (snapshotCount === before) {
      const previous = live.tournament;
      if (previous) tournamentHistory.set(previous.tournament_id, previous);
      live = { tournament, game: null, save_error: null };
    }
    archiveRequest += 1;
    archive = null;
    historySelect.value = "";
    notify("history-message", "");
    closeReplay();
    renderHistoryOptions();
  } catch (error) {
    notify("form-message", `无法开始赛事。${error.message}`);
  } finally {
    submitting = false;
    renderFormState();
  }
});

async function selectArchive(id) {
  const request = ++archiveRequest;
  notify("history-message", "");
  if (!id) {
    archive = null;
    renderTournament();
    return;
  }
  notify("history-message", "正在加载赛事…", "info");
  try {
    const tournament = await api(`tournaments/${encodeURIComponent(id)}`);
    if (request !== archiveRequest) return;
    archive = tournament;
    notify("history-message", "");
    renderTournament();
  } catch (error) {
    if (request !== archiveRequest) return;
    historySelect.value = archive?.tournament_id || "";
    notify("history-message", `无法加载指定赛事。${error.message}`);
  }
}

historySelect.addEventListener("change", () => selectArchive(historySelect.value));

$("fixture-rows").addEventListener("click", async (event) => {
  const id = event.target.closest("button[data-game-id]")?.dataset.gameId;
  if (!id || id === pendingReplayId) return;
  stopPlayback();
  const request = ++replayRequest;
  pendingReplayId = id;
  renderBoard();
  notify("history-message", "");
  renderTournament();
  try {
    const record = await api(gamePath(id));
    if (request !== replayRequest) return;
    replay = record;
    replayStep = 0;
    renderBoard();
    $("arena-title").focus({ preventScroll: true });
    $("arena").scrollIntoView({ block: "start" });
  } catch (error) {
    if (request === replayRequest) notify("history-message", `无法读取棋谱。${error.message}`);
  } finally {
    if (request === replayRequest) {
      pendingReplayId = null;
      renderBoard();
      renderTournament();
    }
  }
});

function closeReplay() {
  stopPlayback();
  replayRequest += 1;
  pendingReplayId = null;
  replay = null;
  renderBoard();
  renderTournament();
}

function stopPlayback() {
  clearInterval(playback);
  playback = null;
}

function startPlayback() {
  if (!replay || !replay.moves.length || pendingReplayId) return;
  if (replayStep === replay.moves.length) replayStep = 0;
  playback = setInterval(() => stepTo(replayStep + 1), 1000 / Number($("replay-speed").value));
  renderBoard();
}

$("replay-play").addEventListener("click", () => {
  if (playback === null) startPlayback();
  else {
    stopPlayback();
    renderBoard();
  }
});
$("replay-speed").addEventListener("change", () => {
  if (playback === null) return;
  stopPlayback();
  startPlayback();
});

function stepTo(step) {
  if (!replay) return;
  replayStep = Math.max(0, Math.min(replay.moves.length, step));
  if (replayStep === replay.moves.length) stopPlayback();
  renderBoard();
}

$("back-live").addEventListener("click", () => {
  closeReplay();
  $("arena-title").focus();
});
slider.addEventListener("input", () => stepTo(Number(slider.value)));
$("replay-first").addEventListener("click", () => stepTo(0));
$("replay-prev").addEventListener("click", () => stepTo(replayStep - 1));
$("replay-next").addEventListener("click", () => stepTo(replayStep + 1));
$("replay-last").addEventListener("click", () => stepTo(replay?.moves.length));
document.addEventListener("keydown", (event) => {
  if (!replay || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
      event.target.closest("input, select, textarea, [contenteditable]")) return;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  stopPlayback();
  stepTo(replayStep + (event.key === "ArrowLeft" ? -1 : 1));
});
window.addEventListener("pagehide", stopPlayback);

function updateClock() {
  const game = live.game;
  const clock = $("turn-clock");
  clock.hidden = !connected || Boolean(replay) || game?.phase !== "WAIT_MOVE";
  if (clock.hidden) return;
  clock.textContent = turnEnds === null ? "玩家不限时" :
    `剩余 ${(Math.max(0, turnEnds - performance.now()) / 1000).toFixed(1)} 秒`;
}
setInterval(updateClock, 100);

function post(path, payload) {
  return api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

$("stop-tournament").addEventListener("click", async () => {
  stopping = true;
  notify("stop-message", "");
  renderFormState();
  try {
    await api(`tournaments/${live.tournament.tournament_id}/stop`, { method: "POST" });
  } catch (error) {
    notify("stop-message", error.message);
  } finally {
    stopping = false;
    renderFormState();
  }
});

$("human-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if ($("start-human").disabled) return;
  const options = { opponent_id: $("opponent").value, color: $("human-color").value };
  submitting = true;
  notify("human-message", "");
  notify("move-message", "");
  renderFormState();
  try {
    await post("human-games", options);
    archiveRequest += 1;
    archive = null;
    historySelect.value = "";
    closeReplay();
    renderHistoryOptions();
    $("arena").scrollIntoView({ block: "start" });
  } catch (error) {
    notify("human-message", error.message);
  } finally {
    submitting = false;
    renderFormState();
  }
});

function canMove() {
  const game = live.game;
  return connected && !replay && !moving && game?.phase === "WAIT_MOVE" &&
    Boolean(game.human_id) && game.current_player_id === game.human_id;
}

async function humanAction(payload) {
  const gameId = live.game?.game_id;
  if (!gameId || moving || !connected) return;
  moving = true;
  canvas.dataset.playable = false;
  notify("move-message", "");
  renderFormState();
  try {
    await post(`human-games/${gameId}/move`, payload);
  } catch (error) {
    notify("move-message", error.message);
  } finally {
    moving = false;
    canvas.dataset.playable = canMove();
    renderFormState();
  }
}

function boardIntersectionAt(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const grid = (offset, size) => (offset * 600 / size - boardInset) / boardStep;
  const column = grid(clientX - rect.left, rect.width);
  const row = grid(clientY - rect.top, rect.height);
  const x = Math.round(column);
  const y = Math.round(row);
  if (Math.abs(column - x) > 0.45 || Math.abs(row - y) > 0.45 ||
      live.game?.board_state?.[y]?.[x] !== 0) return null;
  return { x, y };
}

canvas.addEventListener("mousemove", (event) => {
  if (!canMove()) {
    if (hoverMove) {
      hoverMove = null;
      renderBoard();
    }
    return;
  }
  const next = boardIntersectionAt(event.clientX, event.clientY);
  if (next?.x !== hoverMove?.x || next?.y !== hoverMove?.y) {
    hoverMove = next;
    renderBoard();
  }
});
canvas.addEventListener("mouseleave", () => {
  if (hoverMove) {
    hoverMove = null;
    renderBoard();
  }
});
canvas.addEventListener("click", (event) => {
  if (!canMove()) return;
  const point = boardIntersectionAt(event.clientX, event.clientY);
  if (!point) return;
  hoverMove = null;
  humanAction({ ...point, turn: live.game.turn });
});
$("toggle-numbers").addEventListener("click", () => {
  showMoveNumbers = !showMoveNumbers;
  const button = $("toggle-numbers");
  button.setAttribute("aria-pressed", String(showMoveNumbers));
  button.textContent = showMoveNumbers ? "隐藏手数" : "显示手数";
  renderBoard();
});
$("resign-human").addEventListener("click", () => humanAction({ resign: true }));

$("retry-save").addEventListener("click", async () => {
  const gameId = live.game?.game_id;
  if (!gameId || !live.save_error || saving) return;
  const before = snapshotCount;
  saving = true;
  notify("save-error", "正在重试保存棋谱…", "info");
  renderTournament();
  try {
    const tournament = await api(`${gamePath(gameId)}/retry-save`, { method: "POST" });
    if (snapshotCount === before) live = { ...live, tournament, save_error: null };
    renderTournament();
  } catch (error) {
    notify("save-error", `棋谱保存仍未成功。${error.message}`);
  } finally {
    saving = false;
    $("retry-save").disabled = !connected || !live.save_error;
  }
});

new ResizeObserver(renderBoard).observe(canvas);
renderBoard();
renderFormState();
const firstRoster = rosterGeneration;
api("players").then((list) => {
  if (rosterGeneration === firstRoster) renderPlayers(list);
}).catch((error) => {
  if (rosterGeneration === firstRoster) {
    $("player-options").replaceChildren(element("p", "feedback", `无法加载选手。${error.message}`));
  }
});
api("openings").then(renderOpenings).catch((error) => {
  $("opening-options").replaceChildren(element("p", "feedback", `无法加载开局。${error.message}`));
});
loadHistory();
connectLive();
