// Persistent C++17 Gomoku search engine communicating over line-buffered stdin/stdout.
// Semantics (board layout, Zobrist hashing, line_score, patterns_at, ranked_moves,
// TT replacement/usability, and bounded bitboard VCF) mirror the Python baseline.

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

namespace {

constexpr int SIZE = 15;
constexpr int CELLS = SIZE * SIZE;
constexpr int CENTER = SIZE / 2;
constexpr int WIN_SCORE = 1000000;
constexpr int INFINITY_SCORE = WIN_SCORE + 1;
constexpr int CANDIDATE_LIMIT = 12;
constexpr int NUM_LINES = 88;
constexpr int NUM_WINDOWS = 572;
constexpr size_t TT_SIZE = 1u << 20;  // 1,048,576 entries
constexpr size_t TT_MASK = TT_SIZE - 1;

constexpr int DIRS[4][2] = {{1, 0}, {0, 1}, {1, 1}, {1, -1}};
constexpr int PATTERNS[5][3] = {
    {0, 0, 0},
    {0, 0, 0},
    {0, 10, 40},
    {0, 100, 1000},
    {0, 10000, 100000},
};

struct SearchExpired {};

struct Point {
    int x;
    int y;
};

constexpr int idx_of(int x, int y) { return y * SIZE + x; }
constexpr bool inside(int x, int y) { return x >= 0 && x < SIZE && y >= 0 && y < SIZE; }

struct Tables {
    std::array<int, CELLS> center_first{};
    std::array<int, CELLS> center_rank{};  // rank index in CENTER_FIRST (matches Python move_order)
    std::array<std::vector<int>, CELLS> neighbors{};
    std::array<std::vector<int>, NUM_LINES> lines{};
    std::array<std::vector<int>, CELLS> lines_at{};
    std::array<std::array<uint64_t, 3>, CELLS> zobrist_pieces{};
    std::array<uint64_t, 3> zobrist_turns{};
};

Tables build_tables() {
    Tables t;
    std::array<std::pair<std::tuple<int, int, int>, int>, CELLS> order_items;
    for (int y = 0; y < SIZE; ++y) {
        for (int x = 0; x < SIZE; ++x) {
            int p = idx_of(x, y);
            int dist = (x - CENTER) * (x - CENTER) + (y - CENTER) * (y - CENTER);
            order_items[p] = {{dist, y, x}, p};
        }
    }
    std::sort(order_items.begin(), order_items.end(),
              [](const auto& a, const auto& b) { return a.first < b.first; });
    for (int rank = 0; rank < CELLS; ++rank) {
        int p = order_items[rank].second;
        t.center_first[rank] = p;
        t.center_rank[p] = rank;
    }

    for (int y = 0; y < SIZE; ++y) {
        for (int x = 0; x < SIZE; ++x) {
            int p = idx_of(x, y);
            for (int ny = std::max(0, y - 2); ny < std::min(SIZE, y + 3); ++ny) {
                for (int nx = std::max(0, x - 2); nx < std::min(SIZE, x + 3); ++nx) {
                    if (nx != x || ny != y) {
                        t.neighbors[p].push_back(idx_of(nx, ny));
                    }
                }
            }
        }
    }

    int line_idx = 0;
    for (int d = 0; d < 4; ++d) {
        int dx = DIRS[d][0];
        int dy = DIRS[d][1];
        for (int y = 0; y < SIZE; ++y) {
            for (int x = 0; x < SIZE; ++x) {
                if (inside(x - dx, y - dy)) {
                    continue;
                }
                int cx = x;
                int cy = y;
                while (inside(cx, cy)) {
                    int p = idx_of(cx, cy);
                    t.lines[line_idx].push_back(p);
                    t.lines_at[p].push_back(line_idx);
                    cx += dx;
                    cy += dy;
                }
                ++line_idx;
            }
        }
    }
    if (line_idx != NUM_LINES) {
        std::abort();
    }

    // SplitMix64 seeded deterministically for independent Zobrist keys
    uint64_t seed = 31572193ULL;
    auto next64 = [&seed]() -> uint64_t {
        seed += 0x9e3779b97f4a7c15ULL;
        uint64_t z = seed;
        z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
        z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
        return z ^ (z >> 31);
    };
    for (int p = 0; p < CELLS; ++p) {
        t.zobrist_pieces[p][0] = 0;
        t.zobrist_pieces[p][1] = next64();
        t.zobrist_pieces[p][2] = next64();
    }
    t.zobrist_turns[0] = 0;
    t.zobrist_turns[1] = next64();
    t.zobrist_turns[2] = next64();
    return t;
}

const Tables& TABLES = build_tables();

// 225-bit bitboard indexed by center_rank (0..224) for VCF search
struct Bits225 {
    uint64_t w[4]{0, 0, 0, 0};

    bool any() const { return (w[0] | w[1] | w[2] | w[3]) != 0; }

    int popcount() const {
        return __builtin_popcountll(w[0]) + __builtin_popcountll(w[1]) +
               __builtin_popcountll(w[2]) + __builtin_popcountll(w[3]);
    }

    int first_bit() const {
        for (int k = 0; k < 4; ++k) {
            if (w[k]) {
                return (k << 6) + __builtin_ctzll(w[k]);
            }
        }
        return -1;
    }

    void set_bit(int bit) { w[bit >> 6] |= (1ULL << (bit & 63)); }

    Bits225 operator&(const Bits225& o) const {
        return {{w[0] & o.w[0], w[1] & o.w[1], w[2] & o.w[2], w[3] & o.w[3]}};
    }
    Bits225 operator|(const Bits225& o) const {
        return {{w[0] | o.w[0], w[1] | o.w[1], w[2] | o.w[2], w[3] | o.w[3]}};
    }
    Bits225 operator^(const Bits225& o) const {
        return {{w[0] ^ o.w[0], w[1] ^ o.w[1], w[2] ^ o.w[2], w[3] ^ o.w[3]}};
    }
    bool operator==(const Bits225& o) const {
        return w[0] == o.w[0] && w[1] == o.w[1] && w[2] == o.w[2] && w[3] == o.w[3];
    }
};

std::vector<Bits225> build_five_windows() {
    std::vector<Bits225> windows;
    windows.reserve(NUM_WINDOWS);
    for (int l = 0; l < NUM_LINES; ++l) {
        const auto& line = TABLES.lines[l];
        if (line.size() < 5) continue;
        for (size_t start = 0; start + 4 < line.size(); ++start) {
            Bits225 mask;
            for (size_t k = 0; k < 5; ++k) {
                mask.set_bit(TABLES.center_rank[line[start + k]]);
            }
            windows.push_back(mask);
        }
    }
    return windows;
}

const std::vector<Bits225>& FIVE_WINDOWS = build_five_windows();

inline int signed_score(int black_score, int color) {
    int s = (color == 1) ? black_score : -black_score;
    if (s > WIN_SCORE - 1) return WIN_SCORE - 1;
    if (s < 1 - WIN_SCORE) return 1 - WIN_SCORE;
    return s;
}

inline int line_score(const std::array<uint8_t, CELLS>& cells, const std::vector<int>& line) {
    int score = 0;
    const int n = static_cast<int>(line.size());
    int start = 0;
    while (start < n) {
        uint8_t c = cells[line[start]];
        if (c == 0) {
            ++start;
            continue;
        }
        int end = start + 1;
        while (end < n && cells[line[end]] == c) {
            ++end;
        }
        int length = end - start;
        int ends = ((start > 0 && cells[line[start - 1]] == 0) ? 1 : 0) +
                   ((end < n && cells[line[end]] == 0) ? 1 : 0);
        int weight = (length >= 5) ? WIN_SCORE : PATTERNS[length][ends];
        score += (c == 1) ? weight : -weight;
        start = end;
    }
    return score;
}

inline std::pair<int, bool> jump_extension(const std::array<uint8_t, CELLS>& cells,
                                           int x, int y, int dx, int dy, uint8_t color) {
    int nx = x + dx;
    int ny = y + dy;
    int length = 0;
    while (inside(nx, ny) && cells[idx_of(nx, ny)] == color) {
        ++length;
        nx += dx;
        ny += dy;
    }
    bool end_open = inside(nx, ny) && cells[idx_of(nx, ny)] == 0;
    return {length, end_open};
}

inline int patterns_at(const std::array<uint8_t, CELLS>& cells, int p, uint8_t color, bool jump) {
    int x = p % SIZE;
    int y = p / SIZE;
    int score = 0;
    for (int d = 0; d < 4; ++d) {
        int dx = DIRS[d][0];
        int dy = DIRS[d][1];
        auto [neg_len, neg_open] = jump_extension(cells, x, y, -dx, -dy, color);
        auto [pos_len, pos_open] = jump_extension(cells, x, y, dx, dy, color);
        int length = 1 + neg_len + pos_len;
        int ends = (neg_open ? 1 : 0) + (pos_open ? 1 : 0);
        if (length >= 5) {
            return WIN_SCORE;
        }
        int line_best = PATTERNS[length][ends];
        if (jump) {
            int jump_fours = 0;
            struct Side {
                int dir;
                int len;
                bool open;
                bool other_open;
            };
            const Side sides[2] = {
                {-1, neg_len, neg_open, pos_open},
                {1, pos_len, pos_open, neg_open},
            };
            for (const auto& s : sides) {
                if (!s.open) continue;
                int sx = dx * s.dir;
                int sy = dy * s.dir;
                int jx = x + sx * (s.len + 2);
                int jy = y + sy * (s.len + 2);
                if (!inside(jx, jy) || cells[idx_of(jx, jy)] != color) continue;
                auto [extra_tail, tail_open] = jump_extension(cells, jx, jy, sx, sy, color);
                int side_jump = 1 + extra_tail;
                int total = length + side_jump;
                if (length < 4 && total >= 4) {
                    ++jump_fours;
                } else if (length < 3 && total == 3) {
                    int outer = (s.other_open ? 1 : 0) + (tail_open ? 1 : 0);
                    if (outer == 2) {
                        line_best = std::max(line_best, 800);
                    } else if (outer == 1) {
                        line_best = std::max(line_best, 80);
                    }
                } else if (length == 1 && side_jump == 1 && s.other_open && tail_open) {
                    line_best = std::max(line_best, 20);
                }
            }
            if (jump_fours >= 2) {
                line_best = std::max(line_best, 100000);
            } else if (jump_fours == 1) {
                line_best = std::max(line_best, 10000);
            }
        }
        score += line_best;
    }
    return score;
}

struct Position {
    std::array<uint8_t, CELLS> cells{};
    std::array<int, NUM_LINES> scores{};
    std::array<uint8_t, CELLS> neighbor_count{};
    int black_score = 0;
    uint64_t stone_key = 0;
    int empty_count = CELLS;

    explicit Position(const std::array<uint8_t, CELLS>& initial) : cells(initial) {
        empty_count = 0;
        for (int p = 0; p < CELLS; ++p) {
            uint8_t c = cells[p];
            if (c == 0) {
                ++empty_count;
            } else {
                stone_key ^= TABLES.zobrist_pieces[p][c];
                for (int n : TABLES.neighbors[p]) {
                    ++neighbor_count[n];
                }
            }
        }
        for (int l = 0; l < NUM_LINES; ++l) {
            scores[l] = line_score(cells, TABLES.lines[l]);
            black_score += scores[l];
        }
    }

    void play(int p, uint8_t color) {
        cells[p] = color;
        --empty_count;
        stone_key ^= TABLES.zobrist_pieces[p][color];
        for (int n : TABLES.neighbors[p]) {
            ++neighbor_count[n];
        }
        for (int l : TABLES.lines_at[p]) {
            int changed = line_score(cells, TABLES.lines[l]);
            black_score += changed - scores[l];
            scores[l] = changed;
        }
    }

    void undo(int p, uint8_t color) {
        cells[p] = 0;
        ++empty_count;
        stone_key ^= TABLES.zobrist_pieces[p][color];
        for (int n : TABLES.neighbors[p]) {
            --neighbor_count[n];
        }
        for (int l : TABLES.lines_at[p]) {
            int changed = line_score(cells, TABLES.lines[l]);
            black_score += changed - scores[l];
            scores[l] = changed;
        }
    }

    int evaluate(int color) const { return signed_score(black_score, color); }

    uint64_t key(int color) const { return stone_key ^ TABLES.zobrist_turns[color]; }

    bool winning_at(int p) const {
        uint8_t color = cells[p];
        if (!color) return false;
        int x = p % SIZE;
        int y = p / SIZE;
        for (int d = 0; d < 4; ++d) {
            int dx = DIRS[d][0];
            int dy = DIRS[d][1];
            int count = 1;
            int nx = x + dx, ny = y + dy;
            while (inside(nx, ny) && cells[idx_of(nx, ny)] == color) {
                ++count;
                nx += dx;
                ny += dy;
            }
            nx = x - dx;
            ny = y - dy;
            while (inside(nx, ny) && cells[idx_of(nx, ny)] == color) {
                ++count;
                nx -= dx;
                ny -= dy;
            }
            if (count >= 5) return true;
        }
        return false;
    }

    std::vector<int> ranked_moves(uint8_t color, bool jump) const {
        if (empty_count == 0) return {};
        if (empty_count == CELLS) return {idx_of(CENTER, CENTER)};
        uint8_t opp = 3 - color;
        std::vector<int> wins;
        std::vector<int> blocks;
        struct Item {
            int neg_total;
            int rank;
            int p;
        };
        std::vector<Item> ordinary;
        ordinary.reserve(64);

        for (int p = 0; p < CELLS; ++p) {
            if (cells[p] != 0 || neighbor_count[p] == 0) continue;
            int atk = patterns_at(cells, p, color, jump);
            if (atk == WIN_SCORE) {
                wins.push_back(p);
                continue;
            }
            int dfd = patterns_at(cells, p, opp, jump);
            if (dfd == WIN_SCORE) {
                blocks.push_back(p);
            } else {
                ordinary.push_back({-(atk + 2 * dfd), TABLES.center_rank[p], p});
            }
        }
        if (!wins.empty()) {
            std::sort(wins.begin(), wins.end(),
                      [](int a, int b) { return TABLES.center_rank[a] < TABLES.center_rank[b]; });
            return wins;
        }
        if (!blocks.empty()) {
            std::sort(blocks.begin(), blocks.end(),
                      [](int a, int b) { return TABLES.center_rank[a] < TABLES.center_rank[b]; });
            return blocks;
        }
        std::sort(ordinary.begin(), ordinary.end(), [](const Item& a, const Item& b) {
            if (a.neg_total != b.neg_total) return a.neg_total < b.neg_total;
            return a.rank < b.rank;
        });
        std::vector<int> result;
        int take = std::min(CANDIDATE_LIMIT, static_cast<int>(ordinary.size()));
        result.reserve(take);
        for (int i = 0; i < take; ++i) {
            result.push_back(ordinary[i].p);
        }
        return result;
    }
};

enum Bound : uint8_t { BOUND_NONE = 0, BOUND_EXACT = 1, BOUND_UPPER = 2, BOUND_LOWER = 3 };

struct TTEntry {
    uint64_t key = 0;
    int32_t score = 0;
    int16_t depth = -1;
    uint8_t bound = BOUND_NONE;
    int16_t move = -1;

    bool usable(int d, int alpha, int beta) const {
        if (depth < d) return false;
        if (bound == BOUND_EXACT) return true;
        if (bound == BOUND_UPPER && score <= alpha) return true;
        if (bound == BOUND_LOWER && score >= beta) return true;
        return false;
    }
};

using Clock = std::chrono::steady_clock;

struct SearchCtx {
    Clock::time_point deadline;
    std::vector<TTEntry>& tt;
    uint64_t nodes = 0;
    uint64_t hits = 0;
    bool jump_ordering = false;
    bool use_pvs = false;

    inline void check_deadline() const {
        if ((nodes & 255ULL) == 0 && Clock::now() >= deadline) {
            throw SearchExpired{};
        }
    }

    inline void check_deadline_now() const {
        if (Clock::now() >= deadline) {
            throw SearchExpired{};
        }
    }

    const TTEntry* probe(uint64_t key) const {
        const TTEntry& entry = tt[key & TT_MASK];
        if (entry.bound != BOUND_NONE && entry.key == key) {
            return &entry;
        }
        return nullptr;
    }

    void store(uint64_t key, int depth, int score, uint8_t bound, int move) {
        TTEntry& slot = tt[key & TT_MASK];
        if (slot.bound != BOUND_NONE && slot.key == key) {
            if (slot.depth > depth || (slot.depth == depth && slot.bound == BOUND_EXACT)) {
                return;
            }
        }
        slot.key = key;
        slot.score = score;
        slot.depth = static_cast<int16_t>(depth);
        slot.bound = bound;
        slot.move = static_cast<int16_t>(move);
    }
};

std::pair<int, int> negamax(Position& pos, int color, int depth, int alpha, int beta,
                            SearchCtx& ctx, int last_move, const std::vector<int>* root_moves) {
    ctx.check_deadline();
    ++ctx.nodes;
    if (last_move >= 0 && pos.winning_at(last_move)) {
        return {-WIN_SCORE, -1};
    }
    if (pos.empty_count == 0) {
        return {0, -1};
    }
    if (depth == 0) {
        return {pos.evaluate(color), -1};
    }

    const uint64_t key = pos.key(color);
    const TTEntry* entry = ctx.probe(key);
    int tt_move = -1;
    if (entry != nullptr) {
        tt_move = entry->move;
        if (entry->usable(depth, alpha, beta)) {
            ++ctx.hits;
            return {entry->score, tt_move};
        }
    }

    std::vector<int> local_moves;
    const std::vector<int>* base_moves = root_moves;
    if (base_moves == nullptr) {
        local_moves = pos.ranked_moves(static_cast<uint8_t>(color), ctx.jump_ordering);
        base_moves = &local_moves;
    }
    if (base_moves->empty()) {
        return {0, -1};
    }

    std::vector<int> ordered;
    const std::vector<int>* moves = base_moves;
    if (tt_move >= 0 && tt_move != (*base_moves)[0]) {
        auto it = std::find(base_moves->begin(), base_moves->end(), tt_move);
        if (it != base_moves->end()) {
            ordered.reserve(base_moves->size());
            ordered.push_back(tt_move);
            for (int m : *base_moves) {
                if (m != tt_move) ordered.push_back(m);
            }
            moves = &ordered;
        }
    }

    const int original_alpha = alpha;
    int best_score = -INFINITY_SCORE;
    int best_move = (*moves)[0];
    bool first = true;

    for (int move : *moves) {
        pos.play(move, static_cast<uint8_t>(color));
        int score = 0;
        try {
            if (ctx.use_pvs && !first) {
                score = -negamax(pos, 3 - color, depth - 1, -alpha - 1, -alpha, ctx, move, nullptr).first;
                if (score > alpha && score < beta) {
                    score = -negamax(pos, 3 - color, depth - 1, -beta, -alpha, ctx, move, nullptr).first;
                }
            } else {
                score = -negamax(pos, 3 - color, depth - 1, -beta, -alpha, ctx, move, nullptr).first;
            }
        } catch (...) {
            pos.undo(move, static_cast<uint8_t>(color));
            throw;
        }
        pos.undo(move, static_cast<uint8_t>(color));
        first = false;

        if (score > best_score) {
            best_score = score;
            best_move = move;
        }
        if (score > alpha) {
            alpha = score;
        }
        if (alpha >= beta) {
            break;
        }
    }

    ctx.check_deadline_now();
    uint8_t bound = BOUND_EXACT;
    if (best_score <= original_alpha) {
        bound = BOUND_UPPER;
    } else if (best_score >= beta) {
        bound = BOUND_LOWER;
    }
    ctx.store(key, depth, best_score, bound, best_move);
    return {best_score, best_move};
}

// Bitboard VCF matching gomoku/bots/vcf.py
int prove_vcf(const Bits225& attackers, const Bits225& defenders, int attacks_left,
              Clock::time_point deadline, uint64_t& vcf_nodes) {
    if ((vcf_nodes++ & 63ULL) == 0 && Clock::now() >= deadline) {
        throw SearchExpired{};
    }
    Bits225 wins;
    Bits225 counters;
    std::array<Bits225, CELLS> threats{};
    std::array<bool, CELLS> has_threat{};

    for (const auto& window : FIVE_WINDOWS) {
        Bits225 own = window & attackers;
        Bits225 enemy = window & defenders;
        bool own_any = own.any();
        bool enemy_any = enemy.any();
        if (own_any && enemy_any) continue;
        if (own == window || enemy == window) return -1;
        if (own_any) {
            int count = own.popcount();
            if (count == 4) {
                wins = wins | (window ^ own);
            } else if (count == 3 && attacks_left > 1) {
                Bits225 empty = window ^ own;
                int b1 = empty.first_bit();
                Bits225 rest = empty;
                rest.w[b1 >> 6] &= ~(1ULL << (b1 & 63));
                int b2 = rest.first_bit();
                threats[b1].set_bit(b2);
                threats[b2].set_bit(b1);
                has_threat[b1] = true;
                has_threat[b2] = true;
            }
        } else if (enemy.popcount() == 4) {
            counters = counters | (window ^ enemy);
        }
    }

    if (wins.any()) {
        return wins.first_bit();
    }

    std::vector<int> candidates;
    candidates.reserve(24);
    for (int b = 0; b < CELLS; ++b) {
        if (has_threat[b]) candidates.push_back(b);
    }
    std::sort(candidates.begin(), candidates.end(), [&threats](int a, int b) {
        bool a_single = threats[a].popcount() == 1;
        bool b_single = threats[b].popcount() == 1;
        if (a_single != b_single) return a_single < b_single;  // multi-threat (False) first
        return a < b;
    });

    for (int bit : candidates) {
        if ((vcf_nodes++ & 63ULL) == 0 && Clock::now() >= deadline) {
            throw SearchExpired{};
        }
        Bits225 rem = counters;
        rem.w[bit >> 6] &= ~(1ULL << (bit & 63));
        if (rem.any()) continue;

        const Bits225& replies = threats[bit];
        if (replies.popcount() > 1) {
            return bit;
        }
        Bits225 next_atk = attackers;
        next_atk.set_bit(bit);
        Bits225 next_def = defenders | replies;
        if (prove_vcf(next_atk, next_def, attacks_left - 1, deadline, vcf_nodes) >= 0) {
            return bit;
        }
    }
    return -1;
}

int find_vcf(const Position& pos, int color, Clock::time_point deadline, uint64_t& vcf_nodes) {
    if (pos.empty_count == 0) return -1;
    try {
        if (Clock::now() >= deadline) return -1;
        Bits225 stones[3];
        for (int rank = 0; rank < CELLS; ++rank) {
            int p = TABLES.center_first[rank];
            uint8_t c = pos.cells[p];
            if (c) stones[c].set_bit(rank);
        }
        if (stones[color].popcount() < 3) return -1;
        for (int limit = 1; limit <= 5; ++limit) {
            int bit = prove_vcf(stones[color], stones[3 - color], limit, deadline, vcf_nodes);
            if (Clock::now() >= deadline) return -1;
            if (bit >= 0) {
                return TABLES.center_first[bit];
            }
        }
    } catch (const SearchExpired&) {
        return -1;
    }
    return -1;
}

int fallback_move(const Position& pos) {
    for (int p : TABLES.center_first) {
        if (pos.cells[p] == 0) return p;
    }
    return -1;
}

}  // namespace

int main() {
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);

    std::vector<TTEntry> tt(TT_SIZE);
    std::string line;

    while (std::getline(std::cin, line)) {
        if (!line.empty() && line.back() == '\r') {
            line.pop_back();
        }
        if (line.empty()) continue;

        std::istringstream iss(line);
        std::string cmd;
        iss >> cmd;

        if (cmd == "PING") {
            std::cout << "PONG\n" << std::flush;
        } else if (cmd == "QUIT") {
            break;
        } else if (cmd == "NEWGAME") {
            std::fill(tt.begin(), tt.end(), TTEntry{});
            std::cout << "OK\n" << std::flush;
        } else if (cmd == "SEARCH") {
            int color = 0;
            int max_depth = 1;
            int budget_ms = 0;
            int ordering_flag = 0;
            int vcf_flag = 0;
            int pvs_flag = 0;
            std::string board_str;
            if (!(iss >> color >> max_depth >> budget_ms >> ordering_flag >> vcf_flag >> pvs_flag >>
                  board_str) ||
                board_str.size() != CELLS || (color != 1 && color != 2) || max_depth < 1) {
                std::cout << "ERROR invalid_search_args\n" << std::flush;
                continue;
            }

            std::array<uint8_t, CELLS> cells{};
            bool valid_board = true;
            for (int i = 0; i < CELLS; ++i) {
                char ch = board_str[i];
                if (ch < '0' || ch > '2') {
                    valid_board = false;
                    break;
                }
                cells[i] = static_cast<uint8_t>(ch - '0');
            }
            if (!valid_board) {
                std::cout << "ERROR invalid_board\n" << std::flush;
                continue;
            }

            const auto now = Clock::now();
            const auto total_deadline = now + std::chrono::milliseconds(std::max(0, budget_ms));
            Position pos(cells);
            int move = fallback_move(pos);
            if (move < 0) {
                std::cout << "ERROR board_full\n" << std::flush;
                continue;
            }

            uint64_t vcf_nodes = 0;
            if (vcf_flag && budget_ms > 0) {
                int vcf_ms = std::min(100, budget_ms / 10);
                if (vcf_ms > 0) {
                    int vcf_move = find_vcf(pos, color, now + std::chrono::milliseconds(vcf_ms),
                                            vcf_nodes);
                    if (vcf_move >= 0) {
                        std::cout << "MOVE " << (vcf_move % SIZE) << ' ' << (vcf_move / SIZE)
                                  << ' ' << WIN_SCORE << " -1 " << vcf_nodes << " 0 1\n"
                                  << std::flush;
                        continue;
                    }
                }
            }

            SearchCtx ctx{total_deadline, tt, 0, 0, ordering_flag != 0, pvs_flag != 0};
            int best_score = 0;
            int completed = 0;
            try {
                ctx.check_deadline_now();
                std::vector<int> root_moves =
                    pos.ranked_moves(static_cast<uint8_t>(color), ctx.jump_ordering);
                if (!root_moves.empty()) {
                    move = root_moves[0];
                    for (int depth = 1; depth <= max_depth; ++depth) {
                        auto [sc, mv] = negamax(pos, color, depth, -INFINITY_SCORE, INFINITY_SCORE,
                                                ctx, -1, &root_moves);
                        best_score = sc;
                        if (mv >= 0) move = mv;
                        completed = depth;
                        if (std::abs(best_score) == WIN_SCORE) {
                            break;
                        }
                    }
                }
            } catch (const SearchExpired&) {
            }

            std::cout << "MOVE " << (move % SIZE) << ' ' << (move / SIZE) << ' ' << best_score
                      << ' ' << completed << ' ' << ctx.nodes << ' ' << ctx.hits << " 0\n"
                      << std::flush;
        } else {
            std::cout << "ERROR unknown_command\n" << std::flush;
        }
    }
    return 0;
}
