import { createStore } from 'zustand/vanilla';
import { openLiveSocket, subscribeLive } from '../arena/connection';
import type { Connection } from '../arena/connection';
import { fromRecord, newLedger, receiveGame, renderPosition, sameBoard } from '../arena/playback';
import type { Entry, View } from '../arena/playback';
import { arenaApi, ArenaHttpError } from '../arena/protocol';
import type { HumanAction, HumanOptions, LiveGame, Player, Point, Snapshot, Tournament } from '../arena/protocol';
import { isBusy } from '../arena/tournamentModel';
import { canPlace, humanFixture, humanOptions, isEmpty, matchesSetup } from './humanModel';
import type { Setup } from './humanModel';

type Match = { event: Tournament; game?: LiveGame; entry?: Entry; view: View | null };
type Attempt = { options: HumanOptions; setup: Setup; before: Set<string> };
type Pending = { id: string; step: number; syncing: boolean };
const timed = (signal: AbortSignal, ms = 6000) => AbortSignal.any([signal, AbortSignal.timeout(ms)]);
const errorText = (error: unknown) => error instanceof Error ? error.message : '请求失败，请核对实况。';

export function createHumanStore() {
  return createStore(() => ({
    connection: 'connecting' as Connection, snapshot: null as Snapshot | null, match: null as Match | null,
    players: [] as Player[], pending: null as Pending | null, creating: false, syncing: false, saving: false,
    uncertain: null as Attempt | null, setup: null as Setup | null, error: '', soundCue: 0, animatedStep: false,
  }));
}
export type HumanStore = ReturnType<typeof createHumanStore>;

export function startHumanSession(store: HumanStore) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let disconnect: (() => void) | undefined;
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  const seen = new Set<string>();
  let lastTournament: string | undefined;

  async function accept(snapshot: Snapshot, full: boolean, socketSignal: AbortSignal) {
    const state = store.getState();
    const event = snapshot.tournament;
    const fixture = humanFixture(event);
    const eventId = event?.tournament_id;
    if (eventId && !full && seen.has(eventId) && lastTournament !== eventId) return;
    if (eventId) seen.add(eventId);
    lastTournament = eventId;
    let match = state.match;
    let newStep = false;
    if (event && fixture) {
      const old = match?.event.tournament_id === eventId ? match : null;
      const game = snapshot.game?.game_id === fixture.game_id ? snapshot.game : undefined;
      match = { event, game, view: old?.view ?? null, entry: old?.entry };
      if (game) {
        if (game.human_id !== fixture.human_id) throw new Error('人机身份与裁判不一致，正在同步');
        if (!full && old?.entry && (game.offset + game.moves.length < old.entry.moves.length || old.view?.result && !game.result)) return;
        const ledger = old?.entry ? { games: new Map([[game.game_id, old.entry]]), order: [game.game_id] } : newLedger();
        const entry = receiveGame(ledger, game, full).games.get(game.game_id)!;
        const view = entry === old?.entry && old.view ? old.view : renderPosition(entry, entry.moves.length);
        if (!sameBoard(view.board, game.board_state)) throw new Error('裁判棋盘有更新，正在同步');
        match = { event, game, view, entry };
        newStep = !full && state.connection === 'online' && Boolean(old?.view && view.step === old.view.step + 1);
      } else if (!match.view && fixture.record_saved) {
        const record = await arenaApi.game(fixture.game_id, socketSignal);
        const entry = fromRecord(record);
        const view = renderPosition(entry, entry.moves.length);
        if (record.final_board && !sameBoard(view.board, record.final_board)) throw new Error('存档终盘与棋谱不一致');
        match = { event, entry, view };
      }
    } else if (match && !match.view?.result) match = null;
    if (socketSignal.aborted) return;
    const current = store.getState();
    const pending = current.pending;
    const confirmed = pending && (match?.view?.gameId !== pending.id || match.view.step > pending.step || match.view.result);
    if (confirmed || full) clearTimeout(pendingTimer);
    const recovered = current.uncertain && event && !current.uncertain.before.has(event.tournament_id) && matchesSetup(event, current.uncertain.options);
    store.setState({ snapshot, match, players: snapshot.players, syncing: false,
      pending: confirmed || full ? null : pending,
      uncertain: recovered ? null : current.uncertain,
      setup: recovered ? current.uncertain!.setup : current.setup,
      error: confirmed || recovered ? '' : current.error,
      soundCue: current.soundCue + Number(newStep), animatedStep: newStep || !full && match?.view === state.match?.view && state.animatedStep,
    });
  }

  function connect() {
    disconnect?.();
    disconnect = subscribeLive({ open: openLiveSocket, accept, status: connection => store.setState({ connection }) });
  }
  connect();
  function resync() {
    if (signal.aborted) return;
    store.setState({ syncing: true, animatedStep: false });
    connect();
  }
  async function reloadPlayers() {
    const snapshot = store.getState().snapshot;
    try {
      const players = await arenaApi.players(timed(signal));
      if (!signal.aborted && store.getState().snapshot === snapshot) store.setState({ players });
    } catch (error) { if (!signal.aborted) store.setState({ error: errorText(error) }); }
  }
  async function reconcile(attempt: Attempt) {
    const active = store.getState().snapshot?.tournament;
    if (active && !attempt.before.has(active.tournament_id) && matchesSetup(active, attempt.options)) return active;
    const query = timed(signal);
    const recent = (await arenaApi.history(query)).filter(item => item.kind === 'human' && !attempt.before.has(item.tournament_id)
      && item.players.some(player => player.player_id === attempt.options.opponent_id));
    const matches = (await Promise.all(recent.map(item => arenaApi.tournament(item.tournament_id, query))))
      .filter(event => matchesSetup(event, attempt.options));
    return matches.length === 1 ? matches[0] : null;
  }
  function startConfirmed(event: Tournament, setup: Setup) {
    if (signal.aborted) return false;
    sessionStorage.setItem('gomoku-human-setup:' + event.tournament_id, setup.mode);
    store.setState({ setup, uncertain: null, error: '' });
    if (store.getState().match?.event.tournament_id !== event.tournament_id) resync();
    return true;
  }
  async function create(setup: Setup) {
    const state = store.getState();
    if (state.creating || state.syncing || state.connection !== 'online') return false;
    const held = state.uncertain;
    if (!held && isBusy(state.snapshot?.tournament)) return false;
    store.setState({ creating: true, error: '' });
    try {
      if (held) {
        const event = await reconcile(held);
        if (event) return startConfirmed(event, held.setup);
        store.setState({ error: '仍未找到唯一的已创建对局，请刷新实况后再核对。' });
        return false;
      }
      const [players, history] = await Promise.all([arenaApi.players(timed(signal)), arenaApi.history(timed(signal))]);
      if (!players.some(player => player.online && player.player_id === setup.opponent)) throw new Error('对手已离线，请重新选择。');
      const current = store.getState();
      if (current.connection !== 'online' || isBusy(current.snapshot?.tournament)) throw new Error('裁判正忙或连接中断。');
      const options = humanOptions(setup);
      const attempt = { setup, options, before: new Set(history.map(item => item.tournament_id)) };
      try { return startConfirmed(await arenaApi.createHuman(options, timed(signal, 8000)), setup); }
      catch (error) {
        if (signal.aborted || error instanceof ArenaHttpError && error.code && (error.status < 500 || error.code === 'SAVE_FAILED')) throw error;
        const event = await reconcile(attempt).catch(() => null);
        if (event) return startConfirmed(event, setup);
        if (!signal.aborted) store.setState({ uncertain: attempt, error: '创建结果未确认。可核对实况，避免重复开局。' });
        return false;
      }
    } catch (error) {
      if (!signal.aborted) store.setState({ error: errorText(error) });
      return false;
    } finally { if (!signal.aborted) store.setState({ creating: false }); }
  }

  async function action(point: Point | null, expectedId: string) {
    const state = store.getState();
    const view = state.match?.view, game = state.match?.game;
    if (state.connection !== 'online' || state.syncing || state.pending || !view || view.result || !game
      || game.game_id !== expectedId || game.phase !== 'WAIT_MOVE') return;
    if (point && (!canPlace(game) || !isEmpty(view.board, point))) return;
    const payload: HumanAction = point ? { ...point, turn: game.turn! } : { resign: true };
    const pending = { id: expectedId, step: view.step, syncing: false };
    store.setState({ pending, error: '' });
    const stillPending = () => !signal.aborted && store.getState().pending === pending;
    function check(message: string) {
      if (!stillPending()) return;
      store.setState({ pending: { ...pending, syncing: true }, error: message });
      resync();
    }
    try {
      await arenaApi.humanAction(expectedId, payload, timed(signal, 4500));
      if (stillPending()) pendingTimer = setTimeout(() => check('正在核对裁判确认的棋步。'), 2400);
    } catch (error) { check(error instanceof ArenaHttpError ? error.message : '提交响应未确认，已从裁判重新同步。'); }
  }

  async function retrySave(id: string) {
    const state = store.getState();
    if (state.connection !== 'online' || state.saving || state.snapshot?.game?.game_id !== id || !state.snapshot.save_error) return;
    store.setState({ saving: true, error: '' });
    try { await arenaApi.retrySave(id, timed(signal)); }
    catch (error) { if (!signal.aborted) { store.setState({ error: errorText(error) }); resync(); } }
    finally { if (!signal.aborted) store.setState({ saving: false }); }
  }
  return { create, action, retrySave, reloadPlayers, dispose() { clearTimeout(pendingTimer); lifetime.abort(); disconnect?.(); } };
}
export type HumanSession = ReturnType<typeof startHumanSession>;
