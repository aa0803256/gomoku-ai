"""Regression for the optional full-legal late board proof experiment."""
import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"scripts"))
from terminal5 import prove_last_cells
from gomoku.board import Board, SIZE


def oracle(board, color):
    result = {}
    for y in range(SIZE):
        for x in range(SIZE):
            if not board.legal(x,y):
                continue
            board.play(x,y,color)
            try:
                if board.winning_line(x,y):
                    result[x,y]=1
                else:
                    other = oracle(board,3-color)
                    result[x,y] = -max(other.values()) if other else 0
            finally:
                board.undo()
    return result


class LateProofTests(unittest.TestCase):
    def test_all_lexically_legal_cells_and_symmetry(self):
        for row in range(3):
            cells = [[1+((x//2+y)%2) for x in range(SIZE)] for y in range(SIZE)]
            for x,y in ((0,row),(3,row),(8,3),(12,14)):
                cells[y][x]=0
            board = Board(cells)
            before = board.snapshot(), board.empty_count, board.move_stack.copy()
            for side in (1,2):
                exact = prove_last_cells(board,side,math.inf)
                expected = oracle(board,side)
                self.assertEqual(dict(exact.legal_results),expected)
                self.assertEqual(exact.outcome,max(expected.values()))
                self.assertEqual(before,(board.cells,board.empty_count,board.move_stack))

    def test_deadline_and_frontier_size_are_unknown(self):
        board=Board()
        self.assertIsNone(prove_last_cells(board,1,math.inf))
        late=Board([[0 if (x,y)==(8,8) else 1+((x//2+y)%2) for x in range(SIZE)] for y in range(SIZE)])
        before=late.snapshot()
        self.assertIsNone(prove_last_cells(late,1,0))
        self.assertEqual(before,late.cells)
