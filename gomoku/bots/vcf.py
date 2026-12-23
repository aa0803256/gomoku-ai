"""有界的连续冲四证明，不使用普通 α–β 的候选上限。"""

from .common import CENTER_FIRST, LINES, SearchExpired, check_deadline


POINT_BITS = {point: 1 << index for index, point in enumerate(CENTER_FIRST)}
FIVE_WINDOWS = tuple(sum(POINT_BITS[point] for point in line[start:start + 5])
                     for line in LINES for start in range(len(line) - 4))


def _prove(attackers, defenders, attacks_left, deadline, line=None):
    check_deadline(deadline)
    wins = counters = 0
    threats = {}
    for window in FIVE_WINDOWS:
        own = window & attackers
        enemy = window & defenders
        if own and enemy:
            continue
        if own == window or enemy == window:
            return 0
        if own:
            count = own.bit_count()
            if count == 4:
                wins |= window ^ own
            elif count == 3 and attacks_left > 1:
                empty = window ^ own
                first = empty & -empty
                second = empty ^ first
                threats[first] = threats.get(first, 0) | second
                threats[second] = threats.get(second, 0) | first
        elif enemy.bit_count() == 4:
            counters |= window ^ enemy

    if wins:
        if line is not None:
            line.append(wins & -wins)
        return wins & -wins
    for move in sorted(threats, key=lambda point: (threats[point].bit_count() == 1, point)):
        check_deadline(deadline)
        # 进攻落子只能消除、不能新增守方的立即成五点；剩下任何一个都能反杀。
        if counters & ~move:
            continue
        replies = threats[move]
        if replies.bit_count() > 1:
            if line is not None:
                line.append(move)
            return move
        # 守方不下唯一挡点就会在下一手输；只需继续验证这个挡法。
        if _prove(attackers | move, defenders | replies, attacks_left - 1, deadline, line):
            if line is not None:
                line[:0] = [move, replies]
            return move
    return 0


def find_vcf(board, color, deadline, *, max_attacks=5, path=None, status=None):
    """返回已证明的首着；没有证明或到达时间、攻击步数上限时返回 None。"""
    if status is not None:
        status["status"] = "unknown"
    if max_attacks < 1 or not board.empty_count:
        return None
    try:
        check_deadline(deadline)
        stones = [0, 0, 0]
        for (x, y), bit in POINT_BITS.items():
            stones[board.cells[y][x]] |= bit
        if stones[color].bit_count() < 3:
            return None
        for limit in range(1, max_attacks + 1):
            if status is not None and status.get("track"):
                status["limit"] = limit
            line = [] if path is not None else None
            move = _prove(stones[color], stones[3 - color], limit, deadline, line)
            check_deadline(deadline)
            if move:
                if status is not None:
                    status["status"] = "proven"
                if path is not None:
                    path.extend(list(CENTER_FIRST[bit.bit_length() - 1]) for bit in line)
                return CENTER_FIRST[move.bit_length() - 1]
    except SearchExpired:
        if status is not None:
            status["status"] = "timeout"
        return None
    return None
