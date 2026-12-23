"""Rule-based wins and local shape observations for the Python engines."""

from dataclasses import dataclass
from enum import IntFlag

from .common import LINES, LINES_AT, MoveDecision, SearchExpired, check_deadline, move_order, nearby_moves


WIN_LINE_INDICES = tuple(index for index, line in enumerate(LINES) if len(line) >= 5)


def _windows_at(point):
    for axis, index in enumerate(LINES_AT[point]):
        line = LINES[index]
        center = line.index(point)
        for start in range(max(0, center - 4), min(center, len(line) - 5) + 1):
            yield axis, line[start:start + 5]


FIVE_AT = {point: tuple(_windows_at(point)) for point in LINES_AT}


class Shape(IntFlag):
    FIVE = 1
    OPEN_FOUR = 2
    RUSH_FOUR = 4
    OPEN_THREE = 8
    SLEEP_THREE = 16
    JUMP_THREE = 32
    JUMP_FOUR = 64
    DOUBLE_THREE = 128
    DOUBLE_FOUR = 256
    FOUR_THREE = 512
    MULTI = 1024


@dataclass(frozen=True, slots=True)
class MoveShape:
    flags: Shape = Shape(0)
    wins: frozenset = frozenset()
    open_extensions: frozenset = frozenset()
    counterwins: frozenset = frozenset()

    @property
    def forced_win(self):
        return bool(self.flags & Shape.FIVE) or len(self.wins) >= 2 and not self.counterwins


def classify_move(board, point, color, deadline, *, opponent_wins=None):
    """Describe threats involving the proposed move, without changing the board."""
    if not board.legal(*point):
        raise ValueError("棋型分析需要合法空位")
    check_deadline(deadline)
    fours, threes = {}, {}
    flags = Shape(0)
    cells = board.cells
    for axis, window in FIVE_AT[point]:
        stones, empty = [], []
        for x, y in window:
            p = x, y
            v = color if p == point else cells[y][x]
            if v == color:
                stones.append(p)
            elif v == 0:
                empty.append(p)
            else:
                break
        else:
            key = axis, tuple(stones)
            if not empty:
                if opponent_wins is None:
                    opponent_wins = immediate_threats(board, deadline)[3 - color]
                return MoveShape(Shape.FIVE, counterwins=frozenset(opponent_wins) - {point})
            if len(empty) == 1:
                win = empty[0]
                fours.setdefault(key, set()).add(win)
                if win != window[0] and win != window[-1]:
                    flags |= Shape.JUMP_FOUR
            elif len(empty) == 2:
                a, b = empty
                extensions = threes.setdefault(key, {})
                extensions.setdefault(a, set()).add(b)
                extensions.setdefault(b, set()).add(a)

    wins = frozenset(p for points in fours.values() for p in points)
    four_axes = {axis for axis, _ in fours}
    if any(len(points) >= 2 for points in fours.values()):
        flags |= Shape.OPEN_FOUR
    if any(len(points) == 1 for points in fours.values()):
        flags |= Shape.RUSH_FOUR
    if len(fours) >= 2 and len(wins) >= 2:
        flags |= Shape.DOUBLE_FOUR

    open_axes, open_extensions = set(), set()
    for (axis, stones), extensions in threes.items():
        fresh = {extension: points - wins for extension, points in extensions.items() if extension not in wins}
        opened = {extension for extension, points in fresh.items() if len(points) >= 2}
        if opened:
            open_axes.add(axis)
            open_extensions.update(opened)
            flags |= Shape.OPEN_THREE
        elif any(fresh.values()):
            flags |= Shape.SLEEP_THREE
        if opened or any(fresh.values()):
            x, y = stones[0]
            end_x, end_y = stones[-1]
            if max(abs(x - end_x), abs(y - end_y)) > 2:
                flags |= Shape.JUMP_THREE
    if len(open_axes) >= 2:
        flags |= Shape.DOUBLE_THREE
    if any(a != b for a in four_axes for b in open_axes):
        flags |= Shape.FOUR_THREE
    if len(four_axes | open_axes) >= 2:
        flags |= Shape.MULTI
    if opponent_wins is None:
        opponent_wins = immediate_threats(board, deadline)[3 - color]
    # Adding our stone can only remove an existing opposing win at this point.
    return MoveShape(flags, wins, frozenset(open_extensions), frozenset(opponent_wins) - {point})


def reply_risk(board, point, color, deadline):
    """Check an opponent win or a reply that forces a win one turn later."""
    board.play(*point, color)
    try:
        if board.winning_line(*point) or not board.empty_count:
            return 0
        threats = immediate_threats(board, deadline)
        opponent = 3 - color
        ours, theirs = threats[color], threats[opponent]
        if theirs:
            return 3
        if len(ours) > 1:
            return 0
        replies = ours or nearby_moves(board, deadline)
        risk = 0
        cells = board.cells
        for reply in replies:
            check_deadline(deadline)
            wins = set()
            for _, window in FIVE_AT[reply]:
                empty = [p for p in window if p != reply and cells[p[1]][p[0]] != opponent]
                if len(empty) == 1 and cells[empty[0][1]][empty[0][0]] == 0:
                    wins.add(empty[0])
            if len(wins) > 1:
                return 2
            if wins:
                risk = 1
        return risk
    finally:
        board.undo()


def _line_threats(cells, line):
    """Return the two colors' distinct immediate-five cells on a line."""
    weights = (0, 1, 8)
    stones = [weights[cells[y][x]] for x, y in line]
    window_sum = sum(stones[:4])
    black, white = set(), set()
    for edge in range(4, len(line)):
        start = edge - 4
        window_sum += stones[edge]
        if window_sum == 4:
            black.add(line[stones.index(0, start, edge + 1)])
        elif window_sum == 32:
            white.add(line[stones.index(0, start, edge + 1)])
        window_sum -= stones[start]
    return black, white


def immediate_threats(board, deadline):
    """Scan five-cell windows for an empty cell with four stones of either color."""
    threats = (set(), set(), set())
    for index in WIN_LINE_INDICES:
        check_deadline(deadline)
        black, white = _line_threats(board.cells, LINES[index])
        threats[1].update(black)
        threats[2].update(white)
    return threats


def proven_winner(threats, color):
    if threats[color]:
        return color
    if len(threats[3 - color]) > 1:
        return 3 - color
    return None


def root_tactics(board, color, deadline, backup):
    """Return a decision for a forced or unknown root, or None after a clear scan."""
    try:
        threats = immediate_threats(board, deadline)
    except SearchExpired:
        return MoveDecision(*backup, tactic="unknown", reason="legal_fallback")

    winner = proven_winner(threats, color)
    if winner == color:
        points, state, reason = threats[color], "win", "win"
    elif winner is not None:
        points, state, reason = threats[3 - color], "lost", "unavoidable_loss"
    elif threats[3 - color]:
        points, state, reason = threats[3 - color], "block", "block"
    else:
        return None

    # A completed scan's result is still authoritative at the handoff deadline.
    move = min(points, key=move_order)
    try:
        check_deadline(deadline)
    except SearchExpired:
        reason = "tactical_fallback"
    return MoveDecision(*move, tactic=state, reason=reason)
