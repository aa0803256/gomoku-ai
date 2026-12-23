# Browser acceptance record

Tested with the real Codex in-app browser against the local referee and web
server. The arena showed three live TCP clients, the exact algorithm metadata,
and the registered baseline/release labels. Browser checks used the actual
records under review/games, plus the historical game 23 shortcut.

| Fixture | Observed browser behavior |
|---|---|
| greedy-score, turn 11 | Greedy score detail and attack/defense scoring frame |
| greedy-composite, turn 15 | Composite scoring, protected candidate, dynamic guard configuration |
| defense-one, turn 15 | Root review eliminated ten proved losing candidate moves |
| defense-two, turn 18 | Root review eliminated ten proved losing candidate moves |
| mcts-tree, turn 11 | Actual M8 registration, heuristic rollout, 314 simulations, recorded snapshots, heatmap control, and search-tree preview. Switched to decision analysis and opened the actual expansion frame to inspect first expansion, visits and mean return. |
| vcf-e7, turn 28 | The actual TCP decision was E7. The historical shortcut separately displayed its marked post-game E7 replay. |
| ab-depth, turn 11 | Depth 5 and principal variation. Switched to decision analysis and opened the actual pruning frame, which displayed 365 cutoffs. |
| guard-fallback, turn 11 | Engine fallback to a legal move under a 20 ms referee clock. |
 
The review summary lists source game IDs, actual turns, and raw telemetry.
These one-move probe records are omitted from the competitive standings.
The independent, unplayed test fixtures are stored separately.
