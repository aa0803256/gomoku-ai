import asyncio
import sys
import time
import unittest
from unittest.mock import patch

from gomoku.board import BLACK, SIZE, WHITE, Board
from gomoku.bots import create_engine
from gomoku.bots.common import WIN_SCORE, MoveDecision, SearchExpired
from gomoku.protocol import VERSION, encode_frame, read_frame


def position(*, white=(), black=()):
    board = Board()
    for color, moves in ((WHITE, white), (BLACK, black)):
        for x, y in moves:
            board.play(x, y, color)
    return board


FORK = ((5, 7), (6, 7), (8, 7))
COUNTER = ((0, 0), (1, 0), (2, 0), (3, 0))
CHAIN = (*FORK, (7, 6), (7, 9))


class VcfTests(unittest.TestCase):
    def solve(self, board, *, max_attacks=5):
        from gomoku.bots import vcf

        before = board.snapshot(), board.empty_count, [move.copy() for move in board.move_stack]
        try:
            return vcf.find_vcf(board, WHITE, time.monotonic() + 1, max_attacks=max_attacks)
        finally:
            self.assertEqual((board.cells, board.empty_count, board.move_stack), before)

    def test_takes_immediate_five_even_when_defender_can_win(self):
        board = position(white=((0, 8), (1, 8), (2, 8), (3, 8)), black=COUNTER)
        self.assertEqual(self.solve(board, max_attacks=1), (4, 8))

    def test_five_window_detects_overline(self):
        board = position(white=((0, 8), (1, 8), (2, 8), (4, 8), (5, 8)))
        self.assertEqual(self.solve(board, max_attacks=1), (3, 8))

    def test_open_four_proves_two_distinct_winning_points(self):
        self.assertEqual(self.solve(position(white=FORK), max_attacks=2), (7, 7))

    def test_same_winning_point_in_two_windows_is_not_double_threat(self):
        board = position(white=((5, 7), (6, 7), (9, 7), (10, 7)))
        self.assertIsNone(self.solve(board, max_attacks=2))

    def test_tracks_forced_defense_then_proves_a_follow_up(self):
        board = position(white=CHAIN, black=((4, 7),))
        self.assertEqual(self.solve(board, max_attacks=3), (7, 7))

    def test_prefers_a_shorter_proof_over_the_center_first_move(self):
        # (9,8) 迫使对手挡 (7,6)，随后 (9,6) 形成纵向双点。
        board = position(white=((6, 5), (6, 7), (8, 7), (9, 7), (9, 9), (10, 9)),
                         black=((10, 7),))
        self.assertEqual(self.solve(board), (9, 8))

    def test_does_not_claim_a_win_beyond_attack_depth(self):
        board = position(white=CHAIN, black=((4, 7),))
        self.assertIsNone(self.solve(board, max_attacks=2))

    def test_rejects_an_open_four_when_defender_can_win_instead(self):
        self.assertIsNone(self.solve(position(white=FORK, black=COUNTER)))

    def test_blocks_unique_counter_win_while_creating_an_open_four(self):
        board = position(white=((4, 3), (4, 4), (4, 6)),
                         black=tuple((x, 5) for x, _ in COUNTER))
        self.assertEqual(self.solve(board), (4, 5))

    def test_discards_a_proof_when_its_deadline_expires_during_search(self):
        checks = 0

        def expire_after_initial_scan(_deadline):
            nonlocal checks
            checks += 1
            if checks >= 2:
                raise SearchExpired

        with patch('gomoku.bots.vcf.check_deadline', side_effect=expire_after_initial_scan):
            self.assertIsNone(self.solve(position(white=FORK)))

    def test_does_not_search_after_a_game_is_already_won(self):
        board = position(white=FORK, black=(*COUNTER, (4, 0)))
        self.assertIsNone(self.solve(board))


class VcfEngineTests(unittest.TestCase):
    def test_only_opt_in_returns_a_proof_instead_of_shallow_alpha_beta(self):
        board = position(white=CHAIN, black=((4, 7),))
        ordinary = create_engine('enhanced', depth=1).choose_move(board, WHITE, time.monotonic() + 1)
        tactical = create_engine('enhanced', depth=1, vcf=True).choose_move(
            board, WHITE, time.monotonic() + 1)
        self.assertEqual(ordinary.depth, 1)
        self.assertNotEqual(ordinary.score, WIN_SCORE)
        self.assertEqual((tactical.x, tactical.y, tactical.score), (7, 7, WIN_SCORE))
        self.assertIsNone(tactical.depth)
        self.assertEqual(tactical.vcf, 1)

    def test_falls_back_to_alpha_beta_when_defender_can_counter(self):
        board = position(white=FORK, black=COUNTER)
        decision = create_engine('enhanced', depth=1, vcf=True).choose_move(
            board, WHITE, time.monotonic() + 1)
        self.assertEqual((decision.x, decision.y, decision.depth), (4, 0, 1))
        self.assertNotEqual(decision.score, WIN_SCORE)

    def test_vcf_budget_is_capped_and_alpha_beta_keeps_the_original_deadline(self):
        board = position(white=FORK)
        engine = create_engine('enhanced', vcf=True)
        for deadline, expected in ((3.5, 3.05), (5.0, 3.1)):
            with (self.subTest(deadline=deadline),
                  patch('gomoku.bots.alphabeta.time.monotonic', return_value=3.0),
                  patch('gomoku.bots.alphabeta.find_vcf', return_value=None) as solver,
                  patch('gomoku.bots.alphabeta.AlphaBeta.choose_move',
                        return_value=MoveDecision(7, 7)) as ordinary):
                self.assertEqual(engine.choose_move(board, WHITE, deadline), MoveDecision(7, 7))
                solver.assert_called_once_with(board, WHITE, expected)
                ordinary.assert_called_once_with(board, WHITE, deadline)

    def test_expired_engine_budget_still_returns_the_original_legal_fallback(self):
        board = position(white=FORK)
        deadline = time.monotonic() - 1
        actual = create_engine('enhanced', vcf=True).choose_move(board, WHITE, deadline)
        ordinary = create_engine('enhanced').choose_move(board, WHITE, deadline)
        self.assertEqual(actual, ordinary)
        self.assertTrue(board.legal(actual.x, actual.y))

    def test_rejects_opt_in_on_other_algorithms(self):
        for algorithm in ('greedy', 'mcts', 'alphabeta'):
            with self.subTest(algorithm=algorithm), self.assertRaises(ValueError):
                create_engine(algorithm, vcf=True)


class VcfCliTests(unittest.IsolatedAsyncioTestCase):
    async def test_standalone_opt_in_sends_proven_move_over_tcp(self):
        connected = asyncio.get_running_loop().create_future()

        def accept(reader, writer):
            connected.set_result((reader, writer))

        server = await asyncio.start_server(accept, '127.0.0.1', 0)
        async with server:
            port = server.sockets[0].getsockname()[1]
            process = await asyncio.create_subprocess_exec(
                sys.executable, '-B', '-m', 'gomoku.bots', '--algo', 'enhanced',
                '--depth', '1', '--vcf', '--port', str(port),
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
            try:
                reader, writer = await asyncio.wait_for(asyncio.shield(connected), 3)

                async def exchange(packet):
                    writer.write(encode_frame(packet))
                    await writer.drain()
                    return await asyncio.wait_for(read_frame(reader), 3)

                registration = await asyncio.wait_for(read_frame(reader), 3)
                self.assertEqual(registration['algo_tag'], 'enhanced')
                writer.write(encode_frame({'type': 'REGISTERED', 'protocol_version': VERSION,
                                           'player_id': 'c' * 32}))
                game_id = 'a' * 32
                ready = await exchange({'type': 'GAME_START', 'game_id': game_id, 'color': WHITE,
                                        'board_size': SIZE, 'rule': 'freestyle',
                                        'initial_moves': [], 'seed': 41})
                self.assertEqual(ready, {'type': 'READY', 'game_id': game_id})
                board = position(white=CHAIN, black=((4, 7), (0, 0), (14, 0), (0, 14),
                                                     (14, 14), (2, 3)))
                move = await exchange({'type': 'YOUR_TURN', 'game_id': game_id, 'turn': board.turn,
                                       'board_state': board.snapshot(), 'remain_ms': 2000})
                self.assertEqual((move['type'], move['turn'], move['x'], move['y']),
                                 ('MOVE', board.turn, 7, 7))
                self.assertNotIn('depth', move['telemetry'])
                self.assertEqual(move['telemetry'].get('vcf'), 1)
                writer.close()
                await writer.wait_closed()
                self.assertEqual(await asyncio.wait_for(process.wait(), 3), 0)
            finally:
                if connected.done():
                    connected.result()[1].close()
                if process.returncode is None:
                    process.terminate()
                    await process.wait()
