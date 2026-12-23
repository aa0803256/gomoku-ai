import { BOARD_SIZE, emptyBoard, duration, engineConfigLabel, formatTelemetry } from "./replay.mjs";

import { drawBoard, columns, boardInset, boardStep } from "./board.mjs";
import { Spectator } from "./spectator.mjs";

const $ = (id) => document.getElementById(id);
const form = $("tournament-form");
const historySelect = $("tournament-history");
const canvas = $("board");
const blank = emptyBoard();

const tournamentStatuses = {
  RUNNING: "赛事进行中",
  PAUSED_IO: "赛事因保存失败暂停",
  COMPLETED: "赛事已完成",
  INTERRUPTED: "赛事中断",
  STOPPED: "赛事已停止",
};
const phases = { INTERRUPTED: "已中断", WATCH: "观战中", QUEUED: "待开始", WAIT_READY: "等待选手就绪", WAIT_MOVE: "正在对局", FINISHED: "已结束" };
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
let archiveRequest = 0;
let historyRequest = 0;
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
    const option = element("option", null, (player.name || player.player_id)+
      (player.config?.profile ? " · "+player.config.profile : ""));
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
    const metadata = [player.algo_tag, player.version, engineConfigLabel(player)].filter(Boolean);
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

function setCompetitor(side, name, active) {
  $(`${side}-name`).textContent = name || "—";
  $(`${side}-player`).dataset.turn = active;
  $(`${side}-turn`).hidden = !active;
}

let spectator = new Spectator();
let paused = false;
let timer;
function scheduleFrame() {
  clearTimeout(timer);
  timer = null;
  if (paused || !spectator.queue.length) return;
  const delay = Number($("pace").value) / Number($("rate").value);
  timer = setTimeout(() => {
    timer = null;
    if (spectator.advance()) {
      renderBoard();
      scheduleFrame();
    }
  }, delay);
}
function pauseWatch(value) {
  paused = value;
  $("pause-live").textContent = paused ? "继续" : "暂停";
  scheduleFrame();
}
$("pace").onchange = $("rate").onchange = scheduleFrame;
$("pause-live").onclick = () => { pauseWatch(!paused); renderBoard(); };
$("step-live").onclick = () => {
  pauseWatch(true);
  spectator.advance();
  renderBoard();
};
function renderBoard() {
  const progress = live.game?.progress;
  const progressPanel = $("search-progress");
  progressPanel.hidden = Boolean(!progress || paused);
  if (!progressPanel.hidden) {
    const count = progress.mcts ? "模拟 " + progress.simulations + " 次" :
      "深度 " + progress.depth + " · " + progress.nodes + " 节点";
    progressPanel.textContent = `实况 · 第 ${live.game.turn} 手思考中 · ${count}`;
  }
  const watching = live.game && !live.game.human_id;
  $("spectator").hidden = Boolean(live.game?.human_id);
  $("pause-live").disabled = $("step-live").disabled = !watching;
  const game = watching ? spectator.frame : live.game;
  const behind = spectator.queue.reduce((n,it)=>n+it.moves.length-it.step,0);
  $("backlog").textContent = !watching ? "可提前设置速度" :
    behind ? "待播 " + behind + " 手 · 赛程实时更新" : "已同步";
  const fixture = live.tournament?.fixtures?.find((row) => row.game_id === game?.game_id);
  const lab = $("current-lab");
  const latestFixture = live.tournament?.fixtures?.findLast(f => f.record_saved || f.draft);
  lab.hidden = !game && !latestFixture;
  lab.textContent = game ? "复盘本局 ↗" : "复盘最近一局 ↗";
  if (game || latestFixture) lab.href = labURL(game?.game_id || latestFixture.game_id, game?.move_history?.length || 0);

  let blackName = playerName(game?.black_id, live.tournament);
  let whiteName = playerName(game?.white_id, live.tournament);
  let board = game?.board_state ?? blank;
  let moveNumbers = buildMoveNumbers(game?.move_history);
  let lastMove = game?.last_move;
  let result = game?.result;
  let subtitle = fixture ? `第 ${fixture.sequence} 场 · ${openingName(fixture.opening_id)}` : "等待对局快照";
  let status = "尚无进行中的对局";

  if (game) {
    status = game.phase === "WATCH" ? "观战 · 第 " + game.move_history.length + " 手" : phases[game.phase] || status;
    if (game.turn && game.phase === "WAIT_MOVE") {
      const side = game.current_player_id === game.black_id ? "黑方" : "白方";
      const yours = game.current_player_id === game.human_id;
      status = `第 ${game.turn} 手 · ${side}执子${yours ? "（轮到你）" : ""}`;
    }
  } else if (!live.tournament) {
    subtitle = "等待第一场比赛";
  } else if (!game && live.tournament?.status !== "RUNNING") {
    subtitle = "已恢复最近赛事 · 在赛程中选择复盘";
  }

  if (result) status = [outcomes[result.outcome], reasons[result.reason] || result.reason].filter(Boolean).join(" · ");
  const showTurn = game?.phase === "WAIT_MOVE";
  setCompetitor("black", blackName, showTurn && game.current_player_id === game.black_id);
  setCompetitor("white", whiteName, showTurn && game.current_player_id === game.white_id);
  $("arena-subtitle").textContent = subtitle;
  $("game-status").textContent = status;
  $("game-status").dataset.result = Boolean(result);
  const latest = lastMove ? `${lastMove.color === 1 ? "黑" : "白"} ${boardCoordinates(lastMove)}` : "—";
  const elapsed = Number.isFinite(lastMove?.elapsed_ms) ? ` · ${duration(lastMove.elapsed_ms)}` : "";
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
  drawBoard(canvas, board, lastMove, result?.winning_line, moveNumbers, {
    showMoveNumbers, hoverMove: playable ? hoverMove : null,
    humanColor: game?.human_id === game?.black_id ? 1 : 2,
  });
  const moveKey = game ? game.game_id + "/" + game.move_history?.length : "";
  if (moveKey && canvas.dataset.move !== moveKey && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    canvas.dataset.move = moveKey;
    if (result?.winning_line?.length) {
      canvas.animate([{filter:"brightness(1.23)"}, {filter:"none"}], {duration:650});
    } else if (lastMove) {
      const dot = element("span", "arrival");
      dot.style.left = (boardInset + lastMove.x * boardStep) / 6 + "%";
      dot.style.top = (boardInset + lastMove.y * boardStep) / 6 + "%";
      canvas.parentElement.append(dot);
      dot.addEventListener("animationend", () => dot.remove(), {once:true});
    }
  }
}

function labURL(id, step = 0) {
  return `/static/lab.html?game=${encodeURIComponent(id)}&step=${step}`;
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
  const signature = JSON.stringify([tournament?.tournament_id, fixtures, currentId, openings]);
  if (signature === fixtureSignature) return;
  fixtureSignature = signature;
  const body = $("fixture-rows");
  const focusedGame = body.contains(document.activeElement) ? document.activeElement.dataset.gameId : undefined;
  const rows = fixtures.map((fixture) => {
    const row = element("tr");
    row.dataset.current = fixture.game_id === currentId;
    const sequence = element("th", null, String(fixture.sequence));
    sequence.scope = "row";
    const pair = element("div", "match-pair");
    pair.append(matchSide("black", playerName(fixture.black_id, tournament)), matchSide("white", playerName(fixture.white_id, tournament)));
    const competitors = element("td");
    competitors.append(pair);
    const result = element("td", "table-result", outcomes[fixture.result?.outcome] || phases[fixture.phase] || "—");
    if (fixture.result?.reason) result.append(element("small", null, reasons[fixture.result.reason] || fixture.result.reason));
    const record = element("td");
    if (fixture.record_saved || fixture.draft) {
      const button = element("a", "button button-secondary", fixture.draft ? "中断复盘" : "复盘");
      button.href = labURL(fixture.game_id);
      button.dataset.gameId = fixture.game_id;
      button.setAttribute("aria-label", `复盘第 ${fixture.sequence} 场`);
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
    const button = Array.from(body.querySelectorAll("a[data-game-id]")).find((node) => node.dataset.gameId === focusedGame);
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
  $("remove-one").disabled = activeTournament() || !tournament || Boolean(tournament.source);
  $("remove-all").disabled = activeTournament() || !observed;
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
      const mode = entry.source ? " · 实验 " + entry.source : entry.kind === "human" ? " · 人机" : "";
      const option = element("option", null, `${label}${mode} · ${status} · ${entry.tournament_id.slice(-6)}`);
      option.value = entry.tournament_id;
      return option;
    });
  const current = element("option", null, live.tournament?.name || "当前赛事");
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
  if (previous?.tournament_id !== snapshot.tournament?.tournament_id) {
    spectator = new Spectator();
    pauseWatch(false);
  }
  live = snapshot;
  if (live.game && !live.game.human_id) {
    spectator.push(live.game);
    if (!spectator.frame && !paused) spectator.advance();
    if (!timer) scheduleFrame();
  }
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
    let receiving = Promise.resolve();
    socket.addEventListener("message", (event) => {
      receiving = receiving.then(() => receive(event)).catch(error => {
        notify("history-message", "正在重新同步棋谱。" + error.message);
        socket.close();
      });
    });
    async function receive(event) {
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
      // A reconnect may span entire games. Fill missing fixtures before applying deltas.
      if (firstFrame && snapshot.game && !snapshot.game.human_id &&
          snapshot.tournament?.tournament_id === live.tournament?.tournament_id && spectator.seen.size) {
        const fixtures = snapshot.tournament.fixtures;
        const last = [...spectator.seen.keys()].at(-1);
        const start = fixtures.findIndex(f => f.game_id === last);
        for (const f of fixtures.slice(start)) {
          if (f.game_id === snapshot.game.game_id) break;
          if (f.record_saved && !spectator.seen.get(f.game_id)?.result) {
            const record = await api(gamePath(f.game_id));
            spectator.push({...record, black_id:f.black_id, white_id:f.white_id});
          }
        }
      }
      if (socket.readyState !== WebSocket.OPEN) return;
      acceptSnapshot(snapshot);
      if (firstFrame) {
        loadHistory();
        if (historySelect.value) selectArchive(historySelect.value);
      }
    }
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
      spectator = new Spectator();
      pauseWatch(false);
      live = { tournament, game: null, save_error: null };
    }
    archiveRequest += 1;
    archive = null;
    historySelect.value = "";
    notify("history-message", "");
    renderBoard();
    renderTournament();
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

async function removeHistory(all) {
  const key = all ? "all" : (archive || live.tournament)?.tournament_id;
  if (!key || !confirm((all ? "重置全部本地历史" : "移除此赛事") + "？仅从列表隐藏，保留磁盘原件。")) return;
  try {
    await api("tournaments/" + key, { method: "DELETE" });
    historySelect.value = "";
    await selectArchive("");
    renderBoard();
    renderTournament();
    await loadHistory();
  } catch (err) { notify("history-message", err.message); }
}
$("remove-one").onclick = () => removeHistory(false);
$("remove-all").onclick = () => removeHistory(true);

historySelect.addEventListener("change", () => selectArchive(historySelect.value));

function updateClock() {
  const game = live.game;
  const clock = $("turn-clock");
  const caughtUp = game?.human_id || (!paused && spectator.frame?.game_id === game?.game_id &&
    spectator.frame?.move_history.length === game?.move_history.length);
  clock.hidden = !connected || !caughtUp || game?.phase !== "WAIT_MOVE";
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
    renderBoard();
    renderTournament();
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
  return connected && !moving && game?.phase === "WAIT_MOVE" &&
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
