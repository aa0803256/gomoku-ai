"""Candidate retention separated from rule checks and heuristic scores."""

from dataclasses import dataclass

from ..board import SIZE
from .common import CANDIDATE_LIMIT, WIN_SCORE, SearchExpired, check_deadline, move_order, ranked_moves
from .tactics import MoveShape, Shape, classify_move, reply_risk


TOP_RANKED = 1
RESERVED = 2
PROVEN = 4
IMMEDIATE = 8
BLOCK = 16
REPLY_CHECK_LIMIT = 4
DEFAULT_RESERVE = 8
TRACE_LIMIT = 12
DEFENSE_WEIGHT = 2
FOURS = Shape.OPEN_FOUR | Shape.RUSH_FOUR
COMPOUND = Shape.DOUBLE_THREE | Shape.DOUBLE_FOUR | Shape.FOUR_THREE
# A single bonus per side prevents overlapping labels from inflating a score.
SHAPE_BONUSES = {
    Shape.SLEEP_THREE: 60, Shape.OPEN_THREE: 600,
    Shape.DOUBLE_THREE: 3_000, Shape.RUSH_FOUR: 12_000,
    Shape.FOUR_THREE: 18_000, Shape.OPEN_FOUR: 24_000, Shape.DOUBLE_FOUR: 30_000,
}


@dataclass(frozen=True, slots=True)
class CandidateOptions:
    radius: int = 2
    limit: int = CANDIDATE_LIMIT
    reserve: int = DEFAULT_RESERVE
    protected: bool = False
    composite: bool = False
    replies: bool = False

    def config(self):
        return {"radius": self.radius, "limit": self.limit, "reserve": self.reserve,
                "protected": self.protected, "composite": self.composite, "replies": self.replies}


@dataclass(slots=True)
class Candidate:
    move: tuple
    attack: int
    defense: int
    own: MoveShape | None = None
    enemy: MoveShape | None = None
    reason: int = 0
    rank: int = 0
    risk: int = -1

    @property
    def total(self):
        return self.attack + DEFENSE_WEIGHT * max(0, self.defense)

    def row(self):
        return [*self.move, self.attack, self.defense, self.total,
                int(self.own.flags) if self.own is not None else -1,
                int(self.enemy.flags) if self.enemy is not None else -1,
                self.reason, self.rank, self.risk]


@dataclass(slots=True)
class CandidateSet:
    physical: frozenset
    ranked: list[Candidate]
    selected: list[Candidate]
    complete: bool = True

    @property
    def moves(self):
        return [candidate.move for candidate in self.selected]

    def telemetry(self, chosen):
        shown = self.selected[:TRACE_LIMIT]
        picked = next((row for row in self.selected if row.move == chosen), None)
        if picked is not None and not any(row is picked for row in shown):
            shown[-1:] = [picked]
        targets = []
        if picked is not None and picked.own is not None:
            targets = [[*p, 1] for p in sorted(picked.own.wins, key=move_order)]
            targets.extend([*p, 2] for p in sorted(picked.own.open_extensions, key=move_order)
                           if p not in picked.own.wins)
        return {"nearby": len(self.physical), "entered": len(self.selected),
                "protected": sum(bool(c.reason & (RESERVED | PROVEN)) for c in self.selected),
                "complete": self.complete,
                "rows": [row.row() for row in shown], "targets": targets[:TRACE_LIMIT]}


def _bonus(shape):
    return max((bonus for flag, bonus in SHAPE_BONUSES.items() if shape.flags & flag), default=0)


def _priority(candidate):
    # Prefer attacks that create a legitimate four, then denying opposing fours,
    # then the remaining compound shapes. Base rank breaks ties within a tier.
    if candidate.own.flags & FOURS and not candidate.own.counterwins:
        return 1
    if candidate.enemy.flags & FOURS:
        return 2
    if (candidate.own.flags | candidate.enemy.flags) & COMPOUND:
        return 3
    return 0


def build_candidates(board, color, deadline, options, *, jump=False):
    scores = {}
    base = ranked_moves(board, color, deadline, SIZE * SIZE, jump=jump, scores=scores,
                        radius=options.radius)
    physical = frozenset(scores)
    raw = [Candidate(p, *scores[p], rank=i) for i, p in enumerate(base, 1)]
    if not raw:
        return CandidateSet(physical, raw, [])
    rule = IMMEDIATE if raw[0].attack == WIN_SCORE else BLOCK if raw[0].defense == WIN_SCORE else 0
    if rule:
        for row in raw:
            row.reason = rule
        return CandidateSet(physical, raw, raw)

    ordinary = raw[:options.limit]
    for row in ordinary:
        row.reason = TOP_RANKED
    if not (options.protected or options.composite):
        return CandidateSet(physical, raw, ordinary)

    counts = [sum(line.count(c) for line in board.cells) for c in (color, 3 - color)]
    # The legacy full ranking has already established that neither side has an
    # immediate five. Every immediate five is adjacent to a stone, even at radius 1.
    enriched, proven = [], []
    try:
        for row in raw:
            check_deadline(deadline)
            own = (classify_move(board, row.move, color, deadline, opponent_wins=())
                   if counts[0] >= 2 else MoveShape())
            enemy = (classify_move(board, row.move, 3 - color, deadline, opponent_wins=())
                     if counts[1] >= 2 else MoveShape())
            a = row.attack + (_bonus(own) if options.composite else 0)
            d = row.defense + (_bonus(enemy) if options.composite else 0)
            candidate = Candidate(row.move, a, d, own, enemy)
            enriched.append(candidate)
            if options.protected and own.forced_win:
                candidate.reason = PROVEN
                proven.append(candidate)
    except SearchExpired:
        if proven:
            return CandidateSet(physical, raw, proven, complete=False)
        return CandidateSet(physical, raw, ordinary, complete=False)

    if options.composite:
        enriched.sort(key=lambda item: (-item.total, move_order(item.move)))
    for rank, row in enumerate(enriched, 1):
        row.rank = rank
    if proven:
        return CandidateSet(physical, enriched, [row for row in enriched if row.reason == PROVEN])

    retained = []
    if options.protected and options.reserve:
        tactical = [(priority, row.rank, row) for row in enriched if (priority := _priority(row))]
        for _, _, row in sorted(tactical)[:min(options.reserve, options.limit)]:
            row.reason = RESERVED
            retained.append(row)
    for row in enriched:
        if len(retained) >= options.limit:
            break
        if not row.reason:
            row.reason = TOP_RANKED
            retained.append(row)
    retained.sort(key=lambda row: row.rank)
    return CandidateSet(physical, enriched, retained)


def greedy_choice(board, color, deadline, plan, options):
    best = plan.selected[0]
    if best.reason & PROVEN:
        return best, "proof"
    if not plan.complete:
        return best, "legal_fallback"
    if not options.replies:
        return best, "search"
    # Check only the first few eligible candidates, using actual opponent replies
    # and immediate winning cells. A zero-risk alternative is preferred to a known loss.
    checked = []
    interrupted = False
    try:
        for candidate in plan.selected[:REPLY_CHECK_LIMIT]:
            candidate.risk = reply_risk(board, candidate.move, color, deadline)
            checked.append(candidate)
            if candidate.risk < 2:
                break
    except SearchExpired:
        interrupted = True
    if checked and best.risk >= 2:
        safer = min(checked, key=lambda row: (row.risk, row.rank))
        if safer is not best:
            return safer, "reply_guard"
    return best, "legal_fallback" if interrupted else "search"

