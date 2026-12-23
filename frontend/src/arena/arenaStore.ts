import { createStore } from 'zustand/vanilla';
import { arenaApi } from './protocol';
import type { Player, Snapshot, Summary, Tournament, TournamentOptions } from './protocol';
import { advance, backlog, fromRecord, newLedger, playbackDelay, putRecord, receiveGame, renderPosition, sameBoard } from './playback';
import type { Ledger, Speed, View } from './playback';
import { openLiveSocket, subscribeLive } from './connection';
import type { Connection } from './connection';
import { checkCreation, submitCreation } from './createRequest';
import type { CreateAttempt, CreateOutcome } from './createRequest';
import { isBusy } from './tournamentModel';

type Archive = { key: string; tournament?: Tournament; game?: View; pending: boolean; error?: string };

export function createArenaStore() {
  return createStore(() => ({
    connection: 'connecting' as Connection,
    connectionMessage: undefined as string | undefined,
    snapshot: null as Snapshot | null,
    players: [] as Player[],
    history: [] as Summary[],
    historyError: undefined as string | undefined,
    ledger: newLedger(),
    visible: null as View | null,
    waiting: 0,
    paused: false,
    speed: 1 as Speed,
    realtime: false,
    showNumbers: false,
    archive: null as Archive | null,
    createdId: null as string | null,
    pendingCreation: null as CreateAttempt | null,
    stoppingId: null as string | null,
  }));
}

export type ArenaStore = ReturnType<typeof createArenaStore>;

function sameSchedule(current: Tournament | null | undefined, next: Tournament | null) {
  return current && next && current.tournament_id === next.tournament_id && current.status === next.status
    && current.stop_requested === next.stop_requested
    && current.fixtures.length === next.fixtures.length && current.fixtures.every((fixture, i) => {
      const other = next.fixtures[i];
      return fixture.game_id === other.game_id && fixture.phase === other.phase && fixture.record_saved === other.record_saved
        && fixture.draft === other.draft && fixture.result?.outcome === other.result?.outcome
        && fixture.result?.reason === other.result?.reason;
    });
}

export function startArena(store: ArenaStore) {
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  let archiveRequest: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let historyRequest = 0;

  function show(visible: View | null, ledger: Ledger) {
    return { visible, waiting: backlog(ledger, visible) };
  }

  function toHead(ledger: Ledger) {
    const id = ledger.order.at(-1);
    const game = id && ledger.games.get(id);
    return show(game ? renderPosition(game, game.moves.length) : null, ledger);
  }

  function tick() {
    const { ledger, visible } = store.getState();
    const next = advance(ledger, visible);
    if (next) store.setState(show(renderPosition(ledger.games.get(next.gameId)!, next.step), ledger));
  }

  function schedule(reset = false) {
    if (reset) { clearTimeout(timer); timer = undefined; }
    const { ledger, visible, paused, speed, realtime } = store.getState();
    if (timer !== undefined || paused || !advance(ledger, visible)) return;
    const delay = visible?.result?.reason === 'FIVE' ? Math.max(425, playbackDelay(speed)) : playbackDelay(speed);
    timer = setTimeout(() => {
      timer = undefined;
      if (realtime) store.setState(toHead(store.getState().ledger));
      else tick();
      schedule();
    }, realtime ? 0 : delay);
  }

  async function loadHistory() {
    const request = ++historyRequest;
    try {
      const history = await arenaApi.history(signal);
      if (request === historyRequest && !signal.aborted) store.setState({ history, historyError: undefined });
    } catch (error) {
      if (request === historyRequest && !signal.aborted) store.setState({
        historyError: error instanceof Error ? error.message : '无法读取赛事列表',
      });
    }
  }

  async function accept(snapshot: Snapshot, first: boolean, socketSignal: AbortSignal) {
    const before = store.getState();
    const newTournament = snapshot.tournament?.tournament_id !== before.snapshot?.tournament?.tournament_id;
    const game = snapshot.game;
    let ledger = newTournament ? newLedger() : before.ledger;

    if (first && game && snapshot.tournament && ledger.order.length) {
      const fixtures = snapshot.tournament.fixtures;
      const start = fixtures.findIndex(f => f.game_id === ledger.order.at(-1));
      const end = fixtures.findIndex(f => f.game_id === game.game_id);
      if (start >= 0 && end > start) {
        const missing = fixtures.slice(start, end).filter(f => f.record_saved && !ledger.games.get(f.game_id)?.result);
        const records = await Promise.all(missing.map(f => arenaApi.game(f.game_id, socketSignal)));
        for (const record of records) ledger = putRecord(ledger, fromRecord(record));
      }
    }
    if (socketSignal.aborted) return;
    if (game) ledger = receiveGame(ledger, game, first);

    const current = store.getState();
    let visible = newTournament ? null : current.visible;
    if (!visible && game && first) {
      visible = toHead(ledger).visible;
    } else if (!visible && game && (newTournament || !current.paused)) {
      visible = renderPosition(ledger.games.get(game.game_id)!, 0);
    } else if (first && visible && game?.game_id === visible.gameId) {
      const entry = ledger.games.get(visible.gameId)!;
      const restored = renderPosition(entry, Math.min(visible.step, entry.moves.length));
      if (restored.result !== visible.result || !sameBoard(restored.board, visible.board)) visible = restored;
    }

    const past = current.snapshot?.tournament;
    const tournament = sameSchedule(past, snapshot.tournament) ? past! : snapshot.tournament;
    const players = current.players.length === snapshot.players.length && current.players.every((player, i) => {
      const other = snapshot.players[i];
      return player.player_id === other.player_id && player.name === other.name
        && player.algo_tag === other.algo_tag && player.online === other.online;
    }) ? current.players : snapshot.players;
    store.setState({
      snapshot: { ...snapshot, tournament }, players, ledger, ...show(visible, ledger),
      paused: newTournament ? false : current.paused,
      stoppingId: isBusy(tournament) && tournament?.tournament_id === current.stoppingId ? current.stoppingId : null,
    });
    schedule(newTournament);
    const savedCount = (event?: Tournament | null) => event?.fixtures.filter(fixture => fixture.record_saved).length;
    if (first || newTournament || tournament?.status !== past?.status || savedCount(tournament) !== savedCount(past)) void loadHistory();
  }

  void arenaApi.players(signal).then(players => {
    if (!signal.aborted && !store.getState().snapshot) store.setState({ players });
  }).catch(() => {});
  void loadHistory();

  const disconnect = subscribeLive({
    open: openLiveSocket, accept,
    status: (connection, connectionMessage) => store.setState({ connection, connectionMessage }),
  });

  function changeArchive(key: string, gameId?: string) {
    archiveRequest?.abort();
    if (!key) { store.setState({ archive: null }); return; }
    archiveRequest = new AbortController();
    const request = archiveRequest.signal;
    const previous = store.getState().archive;
    const known = key === previous?.key ? previous.tournament : undefined;
    store.setState({ archive: { key, tournament: known, pending: true } });
    void (async () => {
      const tournament = known ?? await arenaApi.tournament(key, request);
      const ready = tournament.fixtures.filter(fixture => fixture.record_saved || fixture.draft);
      const fixture = gameId ? ready.find(f => f.game_id === gameId) : ready.at(-1);
      if (request.aborted) return;
      store.setState({ archive: { key, tournament, pending: Boolean(fixture) } });
      if (!fixture) return;
      const record = await arenaApi.game(fixture.game_id, request);
      if (request.aborted) return;
      const game = renderPosition(fromRecord(record), record.moves.length);
      if (record.final_board && !sameBoard(game.board, record.final_board)) throw new Error('存档棋谱与终盘不一致');
      store.setState({ archive: { key, tournament, game, pending: false } });
    })().catch(error => {
      if (!request.aborted) store.setState({
        archive: { ...store.getState().archive!, pending: false, error: error instanceof Error ? error.message : '读取存档失败' },
      });
    });
  }

  function followCreation(outcome: CreateOutcome) {
    if (signal.aborted) return false;
    if ('unresolved' in outcome) {
      store.setState({ pendingCreation: outcome.unresolved });
      return false;
    }
    store.setState({ pendingCreation: null, createdId: outcome.id });
    changeArchive('');
    void loadHistory();
    return true;
  }

  return {
    togglePause() {
      store.setState(state => ({ paused: !state.paused }));
      schedule(true);
    },
    step() {
      store.setState({ paused: true });
      schedule(true);
      tick();
    },
    chase() {
      const { ledger } = store.getState();
      store.setState({ ...toHead(ledger), paused: false });
      schedule(true);
    },
    setSpeed(speed: Speed) { store.setState({ speed }); schedule(true); },
    setRealtime(realtime: boolean) { store.setState({ realtime }); schedule(true); },
    showNumbers(showNumbers: boolean) { store.setState({ showNumbers }); },
    changeArchive,
    async createTournament(options: TournamentOptions) {
      function verify() {
        const state = store.getState();
        if (state.connection !== 'online' || isBusy(state.snapshot?.tournament) || state.pendingCreation) {
          throw new Error('当前无法新建赛事，请核对实况连接和赛事状态。');
        }
      }
      verify();
      return followCreation(await submitCreation(options, signal, verify));
    },
    async checkCreation() {
      const attempt = store.getState().pendingCreation;
      return attempt ? followCreation(await checkCreation(attempt, signal)) : false;
    },
    async hideHistory(key: string) {
      const archive = store.getState().archive;
      if (archive?.key !== key || !archive.tournament || archive.tournament.source) return;
      const history = await arenaApi.hideHistory(key, signal);
      if (signal.aborted) return;
      historyRequest++;
      store.setState({ history, historyError: undefined });
      if (store.getState().archive?.key === key) changeArchive('');
    },
    async stopAfterGame(tournamentId: string, gameId: string) {
      const { archive, snapshot, connection } = store.getState();
      const tournament = snapshot?.tournament;
      const game = snapshot?.game;
      if (archive || connection !== 'online' || tournament?.tournament_id !== tournamentId || tournament.source
        || tournament.kind === 'human' || tournament.stop_requested || tournament.status !== 'RUNNING'
        || game?.game_id !== gameId || (game.phase !== 'WAIT_READY' && game.phase !== 'WAIT_MOVE')) {
        throw new Error('赛事或裁判棋局已变更，请核对实况后重新确认。');
      }
      const acknowledged = await arenaApi.stop(tournamentId, signal);
      const current = store.getState().snapshot?.tournament;
      if (!signal.aborted && acknowledged.stop_requested && current?.tournament_id === tournamentId && isBusy(current)) {
        store.setState({ stoppingId: tournamentId });
      }
    },
    async retrySave(gameId: string) {
      const { snapshot, archive, connection } = store.getState();
      if (archive || connection !== 'online' || !snapshot?.save_error || snapshot.game?.game_id !== gameId) {
        throw new Error('待保存棋局已变更，请核对实况。');
      }
      await arenaApi.retrySave(gameId, signal);
      if (!signal.aborted) void loadHistory();
    },
    dispose() {
      lifetime.abort();
      archiveRequest?.abort();
      clearTimeout(timer);
      disconnect();
    },
  };
}

export type ArenaControls = ReturnType<typeof startArena>;
