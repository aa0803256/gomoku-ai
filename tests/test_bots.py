import asyncio
import json
import json
from pathlib import Path
import random
import time
import unittest
from unittest.mock import patch

from gomoku.board import Board
from gomoku.bots import create_engine
from gomoku.bots.alphabeta import Position
from gomoku.bots.client import run_client
from gomoku.bots.common import WIN_SCORE, SearchExpired, check_deadline, evaluate, patterns_at, ranked_moves
from gomoku.bots.mcts import Node, _ThreatTracker, immediate_threats, select_child


ALGORITHMS = ('greedy', 'mcts', 'alphabeta', 'enhanced')
OPENING = ((7, 7, 1), (8, 7, 2), (8, 8, 1), (6, 6, 2))


def make_board(moves=()):
    board = Board()
    for x, y, color in moves:
        board.play(x, y, color)
    return board


def exhaustively_search(board, color, depth, deadline):
    if board.empty_count == 0:
        return 0
    if depth == 0:
        return evaluate(board, color)
    scores = []
    for x, y in ranked_moves(board, color, deadline):
        board.play(x, y, color)
        try:
            if board.winning_line(x, y):
                scores.append(WIN_SCORE)
            else:
                scores.append(-exhaustively_search(board, 3 - color, depth - 1, deadline))
        finally:
            board.undo()
    return max(scores)


class BotTests(unittest.TestCase):
    def test_all_bots_open_in_the_center(self):
        for algorithm in ALGORITHMS:
            with self.subTest(algorithm=algorithm):
                decision = create_engine(algorithm).choose_move(Board(), 1, time.monotonic() + 2)
                self.assertEqual((decision.x, decision.y), (7, 7))

    def test_all_bots_take_an_immediate_win_before_defending(self):
        board = make_board([(x, 4, 1) for x in range(3, 7)] + [(x, 9, 2) for x in range(7, 11)])
        before = board.snapshot()
        for algorithm in ALGORITHMS:
            with self.subTest(algorithm=algorithm):
                decision = create_engine(algorithm).choose_move(board, 1, time.monotonic() + 2)
                self.assertIn((decision.x, decision.y), {(2, 4), (7, 4)})
                self.assertEqual(board.snapshot(), before)

    def test_all_bots_block_a_unique_opponent_win(self):
        board = make_board([(0, 0, 1)] + [(x, 0, 2) for x in range(1, 5)])
        for algorithm in ALGORITHMS:
            with self.subTest(algorithm=algorithm):
                decision = create_engine(algorithm).choose_move(board, 1, time.monotonic() + 2)
                self.assertEqual((decision.x, decision.y), (5, 0))

    def test_expired_search_returns_a_legal_fallback_and_keeps_the_board(self):
        board = make_board(OPENING)
        before = board.snapshot()
        for algorithm in ALGORITHMS:
            with self.subTest(algorithm=algorithm):
                decision = create_engine(algorithm).choose_move(board, 1, time.monotonic() - 1)
                self.assertTrue(board.legal(decision.x, decision.y))
                self.assertEqual(board.snapshot(), before)

    def test_mcts_can_replay_a_seed_and_simulation_count(self):
        board = make_board(OPENING)
        engine = create_engine('mcts', simulations=12)
        results = []
        for _ in range(2):
            engine.start_game(41)
            results.append(engine.choose_move(board, 1, time.monotonic() + 10))
        self.assertEqual(results[0].simulations, 12)
        self.assertEqual(results[0], results[1])
        self.assertEqual(board.empty_count, 221)

    def test_mcts_takes_forced_win_without_running_playouts(self):
        board = make_board([(x, 4, 1) for x in range(3, 7)])
        decision = create_engine('mcts', simulations=5).choose_move(board, 1, time.monotonic() + 2)
        self.assertIn((decision.x, decision.y), {(2, 4), (7, 4)})
        self.assertEqual(decision.simulations, 0)

    def test_mcts_rollout_detects_broken_five_and_board_edge_threats(self):
        board = make_board([(1, 10, 1), (2, 11, 1), (4, 13, 1), (5, 14, 1)]
                           + [(x, 2, 2) for x in range(4)])
        _, black, white = immediate_threats(board, time.monotonic() + 1)
        self.assertEqual(black, {(3, 12)})
        self.assertEqual(white, {(4, 2)})

    def test_mcts_uct_prefers_the_defense_from_the_opponent_perspective(self):
        parent = Node(move=(7, 7), color=1, visits=20)
        defense = Node(move=(5, 0), color=2, visits=10, reward=3)
        blunder = Node(move=(6, 0), color=2, visits=10, reward=-10)
        parent.children.extend((defense, blunder))
        self.assertIs(select_child(parent, random.Random(41)), defense)

    def test_alpha_beta_variants_match_exhaustive_minimax(self):
        board = make_board(OPENING)
        deadline = time.monotonic() + 10
        expected = exhaustively_search(board, 1, 2, deadline)
        for algorithm in ('alphabeta', 'enhanced'):
            with self.subTest(algorithm=algorithm):
                decision = create_engine(algorithm, depth=2).choose_move(board, 1, deadline)
                self.assertEqual(decision.depth, 2)
                self.assertEqual(decision.score, expected)
                self.assertGreater(decision.nodes, 0)

    def test_incremental_evaluation_matches_full_recomputation(self):
        board = make_board(OPENING)
        position = Position(board)
        opening_hash = position.key(1)
        moves = ((9, 9, 1), (6, 7, 2), (10, 10, 1), (5, 7, 2))
        for x, y, color in moves:
            position.play(x, y, color)
            for perspective in (1, 2):
                self.assertEqual(position.evaluate(perspective), evaluate(board, perspective))
        for x, y, color in reversed(moves):
            position.undo(x, y, color)
            for perspective in (1, 2):
                self.assertEqual(position.evaluate(perspective), evaluate(board, perspective))
        self.assertEqual(position.key(1), opening_hash)
        self.assertNotEqual(position.key(1), position.key(2))

    def test_enhanced_search_returns_a_completed_depth_when_interrupted(self):
        board = make_board(OPENING)
        reference = create_engine('alphabeta', depth=1).choose_move(board, 1, time.monotonic() + 5)
        checks = 0

        def search_clock(deadline):
            nonlocal checks
            checks += 1
            if checks > 18:
                raise SearchExpired
            check_deadline(deadline)

        with patch('gomoku.bots.alphabeta.check_deadline', search_clock):
            decision = create_engine('enhanced', depth=3).choose_move(board, 1, time.monotonic() + 5)
        self.assertEqual(decision.depth, 1)
        self.assertEqual(decision.score, reference.score)
        self.assertEqual((decision.x, decision.y), (reference.x, reference.y))
        self.assertEqual(board.snapshot(), make_board(OPENING).snapshot())

    def test_enhanced_search_reuses_and_resets_the_transposition_table(self):
        board = make_board(OPENING)
        engine = create_engine('enhanced', depth=2)
        first = engine.choose_move(board, 1, time.monotonic() + 5)
        second = engine.choose_move(board, 1, time.monotonic() + 5)
        self.assertGreater(second.tt_hits, 0)
        self.assertEqual(second.score, first.score)
        self.assertLess(second.nodes, first.nodes)
        engine.start_game(41)
        new_game = engine.choose_move(board, 1, time.monotonic() + 5)
        self.assertEqual(new_game, first)

    def test_jump_patterns_score_jump_fours_threes_twos_without_double_counting(self):
        # O_OOO, OO_OO, OOO_O => >= 10_000
        for stones, empty_pt in (
            (((4, 7), (6, 7), (7, 7), (8, 7)), (5, 7)),
            (((4, 7), (5, 7), (7, 7), (8, 7)), (6, 7)),
            (((4, 7), (5, 7), (6, 7), (8, 7)), (7, 7)),
        ):
            board = make_board([(x, y, 1) for x, y in stones])
            self.assertGreaterEqual(patterns_at(board.cells, *empty_pt, 1, jump=True), 10_000)

        # OOO_._OOO => two separate jump fours on the same line -> 100_000
        double_jump = make_board([(x, 7, 1) for x in (3, 4, 5, 9, 10, 11)])
        self.assertEqual(patterns_at(double_jump.cells, 7, 7, 1, jump=True), 100_000)

        # XOOOO_O: playing at (8,7) extends left contiguous 3 to 4 (length==4), must NOT double count
        blocked_four = make_board([(4, 7, 2)] + [(x, 7, 1) for x in (5, 6, 7, 10)])
        self.assertEqual(patterns_at(blocked_four.cells, 8, 7, 1, jump=True), 10_000)

        # _O_OO_, XO_OO_, XO_OOX when playing at (5, 7)
        jump_open3 = make_board([(7, 7, 1), (8, 7, 1)])
        self.assertEqual(patterns_at(jump_open3.cells, 5, 7, 1, jump=True), 800)
        jump_sleep3 = make_board([(4, 7, 2), (7, 7, 1), (8, 7, 1)])
        self.assertEqual(patterns_at(jump_sleep3.cells, 5, 7, 1, jump=True), 80)
        jump_dead3 = make_board([(4, 7, 2), (7, 7, 1), (8, 7, 1), (9, 7, 2)])
        self.assertEqual(patterns_at(jump_dead3.cells, 5, 7, 1, jump=True), 0)

        # _O_O_ when playing at (5, 7) => jump two = 20
        jump_open2 = make_board([(7, 7, 1)])
        self.assertEqual(patterns_at(jump_open2.cells, 5, 7, 1, jump=True), 20)

    def test_jump_ordering_recovers_game23_vcf_start_into_top_12(self):
        game_path = (
            Path(__file__).resolve().parent.parent
            / "docs" / "experiments" / "2026-12-12-200645-four-engine-round-robin"
            / "games" / "f1a4620f44b94a8dba58e42302847a6c.json"
        )
        record = json.loads(game_path.read_text(encoding="utf-8"))
        for target_turn in (28, 36):
            board = Board.from_opening(record["initial_moves"])
            for move in record["moves"]:
                if move["turn"] == target_turn:
                    break
                board.play(move["x"], move["y"], move["color"])
            deadline = time.monotonic() + 5
            base = ranked_moves(board, board.color, deadline, jump=False)
            jumped = ranked_moves(board, board.color, deadline, jump=True)
            self.assertNotIn((4, 6), base)
            self.assertIn((4, 6), jumped)

    def test_mcts_threat_tracker_matches_full_scan_across_sequence(self):
        board = make_board(OPENING)
        tracker = _ThreatTracker(board, time.monotonic() + 2)
        rng = random.Random(41)
        for _ in range(20):
            empty = [(x, y) for y in range(15) for x in range(15) if board.cells[y][x] == 0]
            mv = rng.choice(empty)
            board.play(*mv, board.color)
            tracker.update(*mv)
            expected = immediate_threats(board, time.monotonic() + 2)
            self.assertEqual(set(tracker.counts[1]), expected[1])
            self.assertEqual(set(tracker.counts[2]), expected[2])

    def test_mcts_heuristic_rollout_reproducible_tactical_and_safe(self):
        board = make_board(OPENING)
        before = board.snapshot()
        engine = create_engine('mcts', simulations=12, rollout='heuristic')
        runs = []
        for _ in range(2):
            engine.start_game(41)
            runs.append(engine.choose_move(board, 1, time.monotonic() + 10))
        self.assertEqual(runs[0].simulations, 12)
        self.assertEqual(runs[0], runs[1])
        self.assertEqual(board.snapshot(), before)

        win_board = make_board([(x, 4, 1) for x in range(3, 7)])
        win_dec = create_engine('mcts', simulations=5, rollout='heuristic').choose_move(
            win_board, 1, time.monotonic() + 2)
        self.assertIn((win_dec.x, win_dec.y), {(2, 4), (7, 4)})
        self.assertEqual(win_dec.simulations, 0)

        block_board = make_board([(0, 0, 1)] + [(x, 0, 2) for x in range(1, 5)])
        block_dec = create_engine('mcts', simulations=5, rollout='heuristic').choose_move(
            block_board, 1, time.monotonic() + 2)
        self.assertEqual((block_dec.x, block_dec.y), (5, 0))

        expired = create_engine('mcts', rollout='heuristic').choose_move(
            board, 1, time.monotonic() - 1)
        self.assertTrue(board.legal(expired.x, expired.y))
        self.assertEqual(board.snapshot(), before)

        for algo in ('greedy', 'alphabeta', 'enhanced'):
            with self.subTest(algo=algo), self.assertRaises(ValueError):
                create_engine(algo, rollout='heuristic')


class ClientTests(unittest.IsolatedAsyncioTestCase):
    async def test_real_connection_registers_and_responds_to_two_games(self):
        observed = asyncio.get_running_loop().create_future()

        async def referee(reader, writer):
            async def receive():
                return json.loads(await asyncio.wait_for(reader.readline(), 3))

            async def send(packet):
                writer.write((json.dumps(packet) + '\n').encode('utf-8'))
                await writer.drain()

            try:
                registration = await receive()
                await send({'type': 'REGISTERED', 'protocol_version': 1, 'player_id': 'c' * 32})
                moves = []
                for game_id, color in (('a' * 32, 1), ('b' * 32, 2)):
                    initial = [] if color == 1 else [{'x': 7, 'y': 7}]
                    board = Board() if color == 1 else make_board([(7, 7, 1)])
                    await send({'type': 'GAME_START', 'game_id': game_id, 'color': color,
                                'board_size': 15, 'rule': 'freestyle', 'timeout_ms': 2000,
                                'opening_id': 'default', 'initial_moves': initial, 'seed': 41})
                    ready = await receive()
                    await send({'type': 'YOUR_TURN', 'game_id': game_id, 'turn': color,
                                'board_state': board.snapshot(), 'remain_ms': 8})
                    move = await receive()
                    moves.append((ready, move, board))
                    await send({'type': 'GAME_OVER', 'game_id': game_id, 'outcome': 'ABORTED',
                                'winner': None, 'reason': 'TEST', 'final_board': board.snapshot(),
                                'winning_line': []})
                observed.set_result((registration, moves))
            except Exception as error:
                observed.set_exception(error)
            finally:
                writer.close()
                await writer.wait_closed()

        server = await asyncio.start_server(referee, '127.0.0.1', 0)
        async with server:
            port = server.sockets[0].getsockname()[1]
            await asyncio.wait_for(run_client('127.0.0.1', port, '测试选手', 'greedy'), 5)
        registration, moves = observed.result()
        self.assertEqual(registration['type'], 'REGISTER')
        self.assertEqual(registration['protocol_version'], 1)
        self.assertEqual(registration['name'], '测试选手')
        self.assertEqual(registration['algo_tag'], 'greedy')
        for turn, (ready, move, board) in enumerate(moves, 1):
            self.assertEqual(ready, {'type': 'READY', 'game_id': 'ab'[turn - 1] * 32})
            self.assertEqual(move['type'], 'MOVE')
            self.assertEqual(move['game_id'], ready['game_id'])
            self.assertEqual(move['turn'], turn)
            self.assertTrue(board.legal(move['x'], move['y']))
