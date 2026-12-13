"""Bradley-Terry Elo rating estimation and game record aggregation."""

from collections import Counter
import math
from statistics import median


COUNTS = ("wins", "draws", "losses", "no_contests")


def compute_elo(player_names, matches, *, base=1500.0, scale=400.0, prior_draws=0.5,
                max_iter=1000, tol=1e-9):
    """Estimate centered Bradley-Terry Elo ratings with weak virtual-draw regularization.

    `matches` is an iterable of `(black_name, white_name, outcome)` tuples.
    Only `BLACK_WIN`, `WHITE_WIN`, and `DRAW` enter the likelihood; `NO_CONTEST` is skipped.
    `prior_draws` adds virtual draws against a virtual baseline player so undefeated/winless
    players do not diverge to +/-infinity.
    """
    names = list(dict.fromkeys(player_names))
    if not names:
        return {"ratings": {}, "extremal": [], "prior_draws": prior_draws,
                "note": "No players provided."}

    wins = {name: 0.0 for name in names}
    games = {name: 0 for name in names}
    pair_games = Counter()

    for black, white, outcome in matches:
        if black == white or black not in wins or white not in wins:
            continue
        if outcome == "BLACK_WIN":
            b_score, w_score = 1.0, 0.0
        elif outcome == "WHITE_WIN":
            b_score, w_score = 0.0, 1.0
        elif outcome == "DRAW":
            b_score, w_score = 0.5, 0.5
        else:
            continue
        wins[black] += b_score
        wins[white] += w_score
        games[black] += 1
        games[white] += 1
        pair_games[black, white] += 1
        pair_games[white, black] += 1

    # Regularized MM iteration (Hunter 2004) with virtual draws against anchor strength=1.0
    strengths = {name: 1.0 for name in names}
    if any(games.values()):
        for _ in range(max_iter):
            updated = {}
            max_delta = 0.0
            for name in names:
                numerator = wins[name] + 0.5 * prior_draws
                denominator = (prior_draws / (strengths[name] + 1.0)) if prior_draws > 0 else 0.0
                for other in names:
                    count = pair_games[name, other]
                    if count:
                        denominator += count / (strengths[name] + strengths[other])
                if numerator <= 0.0 or denominator <= 0.0:
                    new_strength = strengths[name]
                else:
                    new_strength = numerator / denominator
                updated[name] = new_strength
                rel = abs(math.log(new_strength) - math.log(strengths[name]))
                if rel > max_delta:
                    max_delta = rel
            # Re-normalize geometric mean to 1.0
            geo_log = sum(math.log(v) for v in updated.values()) / len(names)
            factor = math.exp(geo_log)
            strengths = {name: val / factor for name, val in updated.items()}
            if max_delta < tol:
                break

    log_base = scale / math.log(10.0)
    raw_ratings = {name: base + log_base * math.log(strengths[name]) for name in names}
    mean_rating = sum(raw_ratings.values()) / len(names)
    ratings = {}
    extremal = []
    for name in names:
        played = games[name]
        score = wins[name]
        is_extremal = played > 0 and (score == 0.0 or score == float(played))
        if is_extremal:
            extremal.append(name)
        ratings[name] = {
            "elo": round(raw_ratings[name] - mean_rating + base, 1),
            "games": played,
            "points": round(score, 2),
            "win_rate": round(score / played, 4) if played else None,
            "extremal": is_extremal,
        }

    note = (
        f"Bradley-Terry MLE centered at {base:.0f} (scale={scale:.0f}, "
        f"prior_draws={prior_draws} against virtual anchor)."
    )
    if extremal:
        note += f" Extremal (100%/0%) regularized players: {', '.join(extremal)}."
    return {
        "ratings": ratings,
        "extremal": extremal,
        "prior_draws": prior_draws,
        "note": note,
    }


def summarize_games(player_names, games):
    """Summarize total, by-color, head-to-head, timing, and search telemetry from game records.

    Each item in `games` is expected to have:
      black, white, outcome, reason, moves (list of move dicts or int count),
      optional move_details (list of move dicts if `moves` is an int).
    """
    names = list(dict.fromkeys(player_names))
    overall = {name: Counter() for name in names}
    by_color = {name: {"black": Counter(), "white": Counter()} for name in names}
    head_to_head = {
        a: {b: Counter() for b in names if b != a}
        for a in names
    }
    reasons = Counter()
    move_times = {name: [] for name in names}
    depths = {name: Counter() for name in names}
    simulations = {name: [] for name in names}
    matches = []

    for game in games:
        black = game["black"]
        white = game["white"]
        outcome = game["outcome"]
        reason = game["reason"]
        reasons[reason] += 1
        matches.append((black, white, outcome))

        if outcome == "BLACK_WIN":
            b_res, w_res = "wins", "losses"
        elif outcome == "WHITE_WIN":
            b_res, w_res = "losses", "wins"
        elif outcome == "DRAW":
            b_res, w_res = "draws", "draws"
        else:
            b_res, w_res = "no_contests", "no_contests"

        if black in overall:
            overall[black][b_res] += 1
            by_color[black]["black"][b_res] += 1
            if white in head_to_head[black]:
                head_to_head[black][white][b_res] += 1
        if white in overall:
            overall[white][w_res] += 1
            by_color[white]["white"][w_res] += 1
            if black in head_to_head[white]:
                head_to_head[white][black][w_res] += 1

        move_list = game.get("move_details")
        if move_list is None and isinstance(game.get("moves"), list):
            move_list = game["moves"]
        if move_list:
            for mv in move_list:
                side = black if mv["color"] == 1 else white
                if side not in move_times:
                    continue
                if "elapsed_ms" in mv:
                    move_times[side].append(mv["elapsed_ms"])
                telemetry = mv.get("telemetry") or {}
                if "depth" in telemetry:
                    depths[side][str(telemetry["depth"])] += 1
                if "simulations" in telemetry:
                    simulations[side].append(telemetry["simulations"])

    def _pack_counts(counter):
        return {key: counter[key] for key in COUNTS}

    telemetry_summary = {}
    for name in names:
        times = move_times[name]
        sims = simulations[name]
        telemetry_summary[name] = {
            "moves": len(times),
            "median_elapsed_ms": median(times) if times else None,
            "max_elapsed_ms": max(times, default=None),
            "depth_distribution": dict(sorted(depths[name].items(), key=lambda kv: int(kv[0]))) if depths[name] else None,
            "simulations": {
                "count": len(sims),
                "min": min(sims),
                "median": median(sims),
                "max": max(sims),
            } if sims else None,
        }

    return {
        "standings": {name: _pack_counts(overall[name]) for name in names},
        "by_color": {
            name: {
                "black": _pack_counts(by_color[name]["black"]),
                "white": _pack_counts(by_color[name]["white"]),
            }
            for name in names
        },
        "head_to_head": {
            a: {b: _pack_counts(c) for b, c in row.items()}
            for a, row in head_to_head.items()
        },
        "reasons": dict(reasons),
        "telemetry": telemetry_summary,
        "elo": compute_elo(names, matches),
    }
