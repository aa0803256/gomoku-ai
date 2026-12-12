"""Board state shared by the referee and each independent engine."""

SIZE = 15
BLACK = 1
WHITE = 2
DIRECTIONS = ((1, 0), (0, 1), (1, 1), (1, -1))


class Board:
    def __init__(self, rows=None):
        if rows is None:
            self.cells = [[0] * SIZE for _ in range(SIZE)]
        else:
            if len(rows) != SIZE or any(len(row) != SIZE for row in rows):
                raise ValueError("棋盘必须为 15 × 15")
            if any(type(cell) is not int or cell not in (0, BLACK, WHITE)
                   for row in rows for cell in row):
                raise ValueError("棋盘含无效格值")
            self.cells = [list(row) for row in rows]
        self.empty_count = sum(row.count(0) for row in self.cells)
        self.move_stack = []

    @property
    def turn(self):
        return SIZE * SIZE - self.empty_count + 1

    @property
    def color(self):
        return BLACK if self.turn % 2 else WHITE

    @staticmethod
    def inside(x, y):
        return 0 <= x < SIZE and 0 <= y < SIZE

    def legal(self, x, y):
        return (type(x) is int and type(y) is int
                and self.inside(x, y) and self.cells[y][x] == 0)

    def play(self, x, y, color):
        if not self.legal(x, y) or type(color) is not int or color not in (BLACK, WHITE):
            raise ValueError("落子坐标或棋子颜色无效")
        self.move_stack.append({"turn": self.turn, "x": x, "y": y, "color": color})
        self.cells[y][x] = color
        self.empty_count -= 1

    def undo(self):
        move = self.move_stack.pop()
        self.cells[move["y"]][move["x"]] = 0
        self.empty_count += 1
        return move

    def snapshot(self):
        return [row.copy() for row in self.cells]

    def winning_line(self, x, y):
        color = self.cells[y][x]
        if not color:
            return []
        for dx, dy in DIRECTIONS:
            start_x, start_y = x, y
            while (self.inside(start_x - dx, start_y - dy)
                   and self.cells[start_y - dy][start_x - dx] == color):
                start_x -= dx
                start_y -= dy
            line = []
            while self.inside(start_x, start_y) and self.cells[start_y][start_x] == color:
                line.append({"x": start_x, "y": start_y})
                start_x += dx
                start_y += dy
            if len(line) >= 5:
                return line
        return []

    @classmethod
    def from_opening(cls, moves):
        if not isinstance(moves, list):
            raise ValueError("开局着法必须是列表")
        board = cls()
        for move in moves:
            if not isinstance(move, dict) or set(move) != {"x", "y"}:
                raise ValueError("开局着法必须包含 x 和 y")
            x, y = move["x"], move["y"]
            board.play(x, y, board.color)
            if board.winning_line(x, y) or board.empty_count == 0:
                raise ValueError("预置开局已终局")
        return board
