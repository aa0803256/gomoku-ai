# P5.0 实验数据审计

审计范围为当前仓库的五个**算法优化阶段**、早期基线、正式赛事、战术与性能留档，以及本机可见棋谱。以现存文件、压缩包及源码为证据。仅执行静态读取、去重、配对核验与现存数据重算。实验脚本、比赛服务和前端均未运行。

## 1. 审计结论

| 核查项 | 结果 | P5 使用原则 |
| --- | --- | --- |
| 棋谱库存 | 检查展开目录和三个原始证据包中的 2,027 份棋谱条目，得到 1,311 个唯一 `game_id`。593 个 ID 有多个副本，同 ID 副本逐字节一致 | 此库存包含竞技赛、探针、试跑和本机对局。按事件类型和棋局 ID 分流，禁止按文件数累加成绩 |
| 阶段五正式比赛 | 60 局、30 对换先，分为筛选、选型、决赛、固定工作量四批。回查棋谱、颜色、开局和选手种子，30 对均匹配，60 局无裁判超时 | 以单批为统计单位。决赛的 M8 9.5/10 仅适用于该开局、种子、阵容和预算 |
| 战术测试 | 阶段二、四、五引用同一套 32 个历史困难题。阶段五独立构造 22 题，其中 20 题计分、2 题仅验合法性 | 历史回归与冻结新题分开展示。同一题的配置、种子、重复和重新编译答题均保留各自分组 |
| 复盘关联 | 252 个实验棋局在可挂载目录中具备赛事、赛程和棋谱关联条件。本机另有 25 个棋谱，含一局人机对战 | 252 是结构核验数，包含 8 局浏览器验证。P5 接入时再以实际 API 可见性决定是否显示复盘链接 |
| 性能口径 | 实战裁判耗时、引擎自报耗时、离线计时及 TCP 高精度分段均有留档，覆盖范围不同 | 每条曲线注明时钟、边界、单位、预算和有效样本数 |
| 证据限度 | 早期若干回归断言只有历史报告与测试支撑。部分归档缺硬件与编译细节，逐次搜索和未记录遥测无法恢复 | 模块可标示证据来源与缺项，严禁用报告数字补造逐手或逐样本记录 |

统计棋谱的范围为 `docs/experiments/**/games/*.json`、`data/**/games/*.json`、阶段二与三的 `raw-data.zip` 及阶段五的 `raw-evidence.zip` 内逐局 JSON。源码快照、前端验收临时目录和仓库外附件不纳入库存。检查了展开目录中的实验 JSON 及上述证据包的 CRC，另检查阶段一基线快照的 CRC。正式落子统一按 `moves.length` 统计，预置子单计。

## 2. 实验文件清单

下表将棋谱和逐次测量记为**原始记录**，将复算台账、表格和图表记为**汇总**。配置、题目、源码快照和环境文件保存实验条件。实验报告作为解释和溯源材料。已读证据包的压缩体积分别为：阶段一工作树 1,001,385 字节，阶段二原始包 746,384 字节，阶段三原始包 1,293,174 字节，阶段四源码证据包 286,083 字节，阶段五原始包 1,518,420 字节。

| 阶段 · 实验 | 原始记录与规模 | 汇总、配置与报告 |
| --- | --- | --- |
| 前置基线 · 历史正式赛事 | 7 组 120 局 / 5,080 手，详见下表。另外有独立浏览器验收 3 局 / 36 手 | 各组 `summary.json`，部分另附赛程、遥测与客户端日志。早期条件见[实验数据与环境溯源](实验数据与环境溯源.md) |
| 前置基线 · 离线耗时、PVS 与置换表 | [search-baseline](experiments/2026-12-12-search-baseline.json) 的 4 个局面及 `timed` 样本。[增量评估与置换表](experiments/2026-12-13-ablation-baseline/summary.json)与 [C++ / PVS](experiments/2026-12-13-cpp-benchmark/summary.json)均为 4 局面、每配置 3 次，文件同时包含 `runs` 和摘要 | [VCF 历史局面复测](experiments/2026-12-12-vcf-on-off/tactical-replay.json)与[第 23 局跳型排序复测](experiments/2026-12-13-jump-ordering/game23-replay.json)是已选历史点的离线证据 |
| 一 · 正确性、遥测兼容和限时回退 | [TCP 逐条 JSON](baselines/correctness-tcp-observations.json) 279 个单手探针。50／200／2,000 ms 各 90 条，另有 2,000 ms 保护下固定 192 次模拟的 9 条。覆盖 5 个引擎配置、种子 49–51、off/basic/full | [阶段一报告](算法正确性与可视化兼容实施报告.md)与[基线清单](baselines/pre-correctness/manifest.json)。[工作树快照](baselines/pre-correctness/worktree.zip) 245 个文件，其中 123 个历史棋谱副本。另有 `data/correctness-browser-20261216` 的 3 局 / 58 手 |
| 二 · Greedy 战术候选与消融 | [raw-data.zip](experiments/2026-12-16-stage2-tactical/raw-data.zip) 265 个条目，146 局 / 11,797 手。112 局筛选、32 局确认、2 局浏览器验证。`offline/` 有 50 局面、3,500 条观测及 350 条候选记录。`archived-offline/` 有 34 局面、2,380 条观测及 238 条候选记录。确认记录另有 340 条观测与 34 条候选 | [汇总](experiments/2026-12-16-stage2-tactical/results.json)、[溯源](experiments/2026-12-16-stage2-tactical/provenance.json)、[源码](experiments/2026-12-16-stage2-tactical/source.zip)、[阶段二报告](Greedy战术候选增强与消融报告.md)。合成题按归档的 `tactical_ablation-original.py` 解释，题面 JSON 的 761492 为基种子，合成分支使用 761493 |
| 三 · MCTS 根候选、Rollout 与己方 VCF | [raw-data.zip](experiments/2026-12-16-stage3-mcts/raw-data.zip) 495 个条目，256 局 / 3,194 手。112 局筛选、96 局确认、24 次并行与 24 次隔离 TCP 探针。包内 `stage3-primary/observations.jsonl` 504 条，`stage3-secondary/observations.jsonl` 300 条，各有相应高精度批次 | [汇总](experiments/2026-12-16-stage3-mcts/results.json)、[清单](experiments/2026-12-16-stage3-mcts/manifest.json)、[源码](experiments/2026-12-16-stage3-mcts/source.zip)、[阶段三报告](MCTS战术增强与消融实验报告.md)。低精度和高精度批次分别保留 |
| 四 · MCTS 防守、搜索性能与稳定性 | [stage4/](experiments/stage4/) 共 690 局 / 5,606 手。其中 `verified/` 64 局、目录顶层试跑 50 局、单手计时探针 576 局。64 局分为固定工作量 12、250 ms 筛选 38、2,000 ms 终验 12、补充 2。逐样本战术与性能另见下表 | [逐局台账](experiments/stage4/audit.json)、[摘要](experiments/stage4/summary.txt)、各组 `run-config.json` 与 `summary.json`、[源码快照](experiments/stage4/source-evidence.zip)和 `start.tar`、[阶段四报告](<MCTS 防守战术、搜索性能与稳定性优化报告.md>) |
| 五 · 冻结配置与最终验收 | [stage5/](experiments/stage5/) 68 局 / 4,464 手，含 60 局正式比赛及 8 局真实 TCP 浏览器验证。[raw-evidence.zip](experiments/stage5/raw-evidence.zip) 295 个条目，含这 68 局副本。独立战术两批各 308 条，历史回归 352 条，另有终局研究 | [配置](experiments/stage5/configs.json)、[计划](experiments/stage5/plan.json)、[开局](experiments/stage5/openings.json)、[发布选型](experiments/stage5/release.json)、[环境与指纹](experiments/stage5/manifest.json)、[配对台账](experiments/stage5/audit.json)、[总报告](<五子棋 AI 算法综合优化与最终实验验收报告.md>)。`figures/` 的 CSV、SVG 是派生展示 |
| 本机和工作目录副本 | `data/games/` 25 局 / 1,123 手，`data/tournaments/` 10 份赛事配置。`data/correctness-baseline-verify`、`data/stage3-baseline` 各 123 局，与早期 120 局及 3 局浏览器验收重叠。阶段二和三分别有 146、256 局的展开副本 | 本机用户对局不计入研究批次。归档、备份和展开目录优先按原赛事来源归属，当作多个存放位置 |

### 2.1 早期七组赛事

早期七组均为自由五子棋，裁判每手 2,000 ms，组内开局和配置见各自摘要。另存的 [3 局浏览器验收](experiments/2026-12-12-browser-acceptance/)独立计数。

| 原路径（位于 `docs/experiments/`） | 局 / 正式手 | 主题 |
| --- | ---: | --- |
| [2026-12-12-195617-alpha-beta-match](experiments/2026-12-12-195617-alpha-beta-match/) | 6 / 161 | Alpha-Beta 基础/增强实战 |
| [2026-12-12-200645-four-engine-round-robin](experiments/2026-12-12-200645-four-engine-round-robin/) | 36 / 1,105 | 四引擎循环赛，含历史第 23 局 |
| [2026-12-12-vcf-on-off/run](experiments/2026-12-12-vcf-on-off/run/) | 6 / 460 | VCF 开关 |
| [2026-12-13-cpp-vs-python](experiments/2026-12-13-cpp-vs-python/) | 12 / 351 | C++ 与 Python 增强整套配置 |
| [2026-12-13-jump-ordering/match](experiments/2026-12-13-jump-ordering/match/) | 12 / 545 | 跳型候选排序 |
| [2026-12-13-mcts-2s-gauntlet](experiments/2026-12-13-mcts-2s-gauntlet/) | 24 / 1,312 | MCTS 两秒实战 |
| [2026-12-13-mcts-heuristic-gauntlet](experiments/2026-12-13-mcts-heuristic-gauntlet/) | 24 / 1,146 | 启发式 Rollout 实战 |

### 2.2 逐样本战术与性能文件

| 文件或成员路径 | 规模 | 口径 |
| --- | ---: | --- |
| 阶段二 ZIP 中 `offline/fixtures.json`、`archived-offline/fixtures.json` | 50、34 | 前者 48 构造局面加 2 个历史步点。后者 32 个历史困难题（16 攻、16 防）加同样 2 个步点。7 配置、若干遥测模式和重复用于同题对照 |
| 阶段三 ZIP 中主/副观测及对应高精度版 | 各 504 / 300 条 | 主设计 12 局面，记录种子 113 及部分 114。分开查看 64/256/1,024 次模拟和 250/2,000 ms |
| [stage4/oracle.json](experiments/stage4/oracle.json)、[pos3000](experiments/stage4/pos3000.json)、[pos250](experiments/stage4/pos250.json)、[pos2000](experiments/stage4/pos2000.json) | 224、168、168、36 条 | 224 为 7 配置 × 32 道历史题。3,000 ms 批的主工作量为 96 次模拟，另两批为固定时限 |
| [stage4/vcf-factorial](experiments/stage4/vcf-factorial.json)、[speed](experiments/stage4/speed.json)、[rollout-paths](experiments/stage4/rollout-paths.json)、[distribution](experiments/stage4/distribution.json) | 192、24、37 条及分布汇总 | VCF 因素、性能样本、路径探针和分布分别入库。另存 [bench.txt](experiments/stage4/bench.txt)、[profile.txt](experiments/stage4/profile.txt) |
| 阶段四 TCP 逐请求记录 | 48 + 144 + 192 + 192 | 早期[隔离](experiments/stage4/isolated-joined.json) 48、[并行](experiments/stage4/parallel-joined.json) 144。[QPC 批](experiments/stage4/tcp-qpc/joined.json)和[最终批](experiments/stage4/tcp-final/joined.json)各 192，每批分 50/250/2,000 ms。另有[时钟环境](experiments/stage4/tcp-final/isolated/environment.json) |
| 阶段五[独立题集](experiments/stage5/tactical-fixtures.json)、[首轮](experiments/stage5/tactical-results.json)、[重编译验证](experiments/stage5/tactical-compiled.json) | 22 题、每批 14 × 22 条 | 两批引用同一冻结题集指纹。20 题计分，2 题只看合法性。同题族两个实例共享战术结构 |
| 阶段五[历史回归](experiments/stage5/historical-regression.json)、[终局探针](experiments/stage5/terminal-probe.json)、[终局压力测试](experiments/stage5/terminal-stress.json)、[浏览器复盘](experiments/stage5/review/summary.json) | 11 × 32、7 题/28 条、4 条、8 局 | 前三类为历史题或终局研究，最后一类为浏览器验收。均从正式联赛指标排除 |

### 2.3 已有入口和历史证据

| 范围 | 已有脚本和测试 | 审计用途 |
| --- | --- | --- |
| 前置、阶段一 | `scripts/{match_runner,check_correctness_tcp,ablation,benchmark_cpp}.py`，`tests/test_correctness.py` 及原有裁判、协议、C++ 集成测试 | 查对选手注册、派生种子、配对流程和时限边界 |
| 阶段二 | `scripts/tactical_ablation.py`、`tests/test_tactical_candidates.py`，ZIP 内归档原脚本 | 查对候选保护、复合评分、单步应手与题集版本 |
| 阶段三 | `scripts/{mcts_ablation,check_mcts_tcp}.py`、`tests/{test_mcts_stage3,test_vcf}.py` | 查对 MCTS 实验分组、观测与 VCF 约束 |
| 阶段四 | `scripts/{stage4,audit4,oracle4,vcf4,rollout4,bench4,profile4,measure4,tcp4,load4,long4,extra4}.py`、`tests/{test_stage4,test_observation}.py` | 查对正式/试跑分流、战术判定和不同计时点 |
| 阶段五 | `scripts/{stage5,audit5,tactical5,historical5,terminal5,review5,charts5}.py`、`tests/test_terminal5.py`、`tests/test_replay.mjs` | 查对冻结账本、历史题、派生图表及可复盘证据 |

## 3. 覆盖范围与比较边界

| 研究问题 | 实际配置与对照 | 可直接比较的范围 |
| --- | --- | --- |
| Greedy 的正确性与候选增强 | 阶段一 `baseline`、`correctness`；阶段二连续/跳型排序、候选保护、复合评分、单步应手；阶段五 G0、G1、GP、GD、GT | 同一局面、预算、遥测设置下的开关消融。阶段二 250 ms 正式对照的 MCTS 固定 12 模拟、Alpha-Beta 固定深度 2，按对手、开局、种子分层。144 局无裁判超时。历史题 21/32 → 30/32，漏杀 9 → 0，仍有 2 次漏防 |
| MCTS 从基线到根战术增强 | 早期随机及启发式 Rollout。阶段三 M0–M8 涉及正确性、根/全树候选、Rollout、VCF。阶段四加入动态根防守核验、对手 VCF、排序缓存和动态预留。阶段五 M1、M7、M8、D、C、CO | 阶段三 208 局中筛选、确认各有 2 局裁判超时。离线固定模拟次数和固定时限分开。阶段四正式 250 ms 批 4/38 局超时，按受影响配对整体排除后剩 30 局。动态核验在同一历史 32 题由 30/32 达到 32/32，适用于开发回归 |
| Alpha-Beta 搜索优化 | 早期固定/增强 Python、C++、增量评估、TT、PVS、VCF 开关。阶段五 A 为 Python 固定深度 3，E 为 Python 增强上限 5，X 为 C++ 增强上限 12 | 单开关、相同局面与深度的离线配对可直接看节点与耗时。早期 C++ 11–1 对手是另一整套配置，PVS 和最高深度（14 对 8）也不同。X 有独立战术与编译回归，未进入最终六引擎联赛 |
| 旧轮次 MCTS 强度趋势 | 早期四引擎赛与两个 gauntlet | 首轮与第二轮共同对手的主角实际种子仅 0/18 匹配。第二、三轮 18/18 匹配，但公共代码也变化。跨轮用作描述性趋势，同轮直接交锋另列 |
| 稳定性和遥测开销 | 阶段一 50/200/2,000 ms。阶段三、四 50/250/2,000 ms，分遥测等级和并行负载 | 阶段三并行探针 1/24 超时、隔离 0/24。阶段四早期隔离 1/48，早期并行 0/144，QPC 与最终两批分别 0/192，最终 50 ms 最小余量 3 ms。只对已记录负载、进程和局面成立 |
| 历史回归和独立战术 | 同一历史困难集 32 题。阶段五冻结新题 20 个计分样本，另 2 个合法性样本 | 同一题集、同一次运行和同一计分规则内比较。重编译批次单列，个别计分会改变，如 M1 首轮 17/20、重编译 16/20。候选计划召回与实录候选召回分母各自保留 |
| 终局与复盘验收 | 阶段五四空位等终局探针、8 个真实浏览器复盘 | 展示个案或测试结果。短探针及测试认输不进入胜率、Elo 或正式比赛分母 |

阶段五四批的实验名、开局及种子来自 `plan.json`。逐对关联 `summary.json.games[].game_id` 与原棋谱，核对选手颜色互换、`opening_id`、`initial_moves`、按选手 ID 保存的种子映射以及终局理由。

| 批次 | 预算 | 开局 / 基种子 | 局 / 配对 / 正式手 | 裁判超时 |
| --- | --- | --- | ---: | ---: |
| `screen` 筛选 | 250 ms | `screen5` / 508091 | 14 / 7 / 1,236 | 0 |
| `choose` 选型 | 2,000 ms | `select5` / 519193 | 10 / 5 / 962 | 0 |
| `final` 决赛 | 2,000 ms | `league5` / 593531 | 30 / 15 / 1,898 | 0 |
| `work` 固定工作量 | MCTS 96 次，A 深度 3、E 深度上限 5，裁判保护 2,000 ms | `work5` / 501241 | 6 / 3 / 360 | 0 |

决赛复算结果为 M8 9 胜 1 和、GP 与 E 各 5 分、G0、M1 与 A 各 3.5 分。30 局中有 25 局五连、5 局满盘和棋。每个对阵只有一对且使用同一开局，适合呈现本批次排名和换先结果，样本不足以推断跨开局的稳定强弱或可信 Elo 排名。

## 4. 可提取指标及证据等级

| 指标 | 可用级别 | 来源与计算口径 |
| --- | --- | --- |
| 胜／和／负、终局原因、黑白双方 | 原始直读 | `game.result.outcome/winner/reason`、`game.black/white`。按赛程身份归组，终止探针单列 |
| 胜率、得分率、配对积分、先后手 | 可计算 | 胜率 W ÷ 已完赛局数，得分率 (W + 0.5D) ÷ 已完赛局数，单对配分以两局求和，按真实执色分组。无有效分母返回空。报告样本量，同时保留含超时与排除整对两种口径 |
| 战术正确率、漏杀、漏防 | 原始直读及可计算 | 读 `fixture`、`kind`、`scored`、`correct` 和允许落点。按当前题集定义区分进攻漏杀与防守漏防。仅缺实录候选时保留该指标为空。未完成、未检查或有限搜索未证实分别保留 |
| 单手耗时、P50/P95/P99 | 原始直读及可计算 | `moves[].elapsed_ms` 为裁判整毫秒，`telemetry.elapsed_ms` 为引擎上报，离线 `ms` 或 `elapsed_ms` 依各归档的测量方式。分计时来源、批次和单位计算分位；真实 0 ms 是该口径的有效读数 |
| 搜索节点、深度、模拟次数、截断、TT 命中 | 条件直读及可计算 | 从逐手遥测、原始观测或快照提取。按算法和统计阶段聚合。已记录 0 保留，缺失为空。节点数、模拟次数和节点访问次数作为不同指标 |
| 候选访问、平均回报、模拟胜局比例 | 条件直读或计算 | 用 `candidates`、`mcts_trace` 和所保存的分项计数。只有胜局与适用分母都存在且匹配时计算比例。同一分支的平均回报与胜局比例分开呈现 |
| 裁判超时率、引擎截止、模拟超时、时间余量 | 原始直读及可计算 | 实战 `result.reason == MOVE_TIMEOUT` 除以正式有效局数。探针超时率按请求数。离线 `deadline_exceeded` 和 `rollout_stats.timeout` 单列。按各样本定义读取 `margin_ms`，保留超预算或负余量 |
| TCP 负载与计时边界 | 条件直读 | 阶段四有 `referee_ms`、`client_us`、`engine_us`、`encode_us`、`send_us`、`dispatch_us`、`roundtrip_us`、`return_us` 和帧字节。部分区间彼此包含或重叠，各自画图 |
| 配置版本、种子、开局、环境 | 条件直读 | 从真实 `player.config`、注册版本、`seeds`、`initial_moves`、`run-config.json`、清单及源指纹提取。旧档缺字段保留未知。当前机器或默认参数不能用于填补缺项 |
| Elo、置信区间、完整搜索树和未记录数据 | 部分只有历史汇总，部分不可恢复 | 若干旧批保存 Elo 表，可按原批定义展示并标为历史汇总。单次决赛不给稳定 Elo。完整 MCTS/Alpha-Beta 树、逐次模拟及未记录的评估状态无可靠来源 |

### 4.1 格式差异与缺口

| 现象 | 影响与处理 |
| --- | --- |
| 检查的早期、本机、阶段四与阶段五逐局文件均使用 `schema_version: 1`，字段能力不同 | 版本号只代表存档外壳。旧正式档主要保存基础耗时、节点、深度、模拟等字段。新档可带 `analysis`、`tactical`、`candidates`、`mcts_trace`、`rollout_stats`、`guard`、`search_clock` 和有限快照，按实际字段驱动展示 |
| 实验结果同时出现 JSON 对象、JSON 数组、JSON Lines、CSV 及文本日志；同一 JSON 也可能混放原始 `runs` 与统计 `summary` | 以来源路径和读入形态分别解析。按 JSON 指针或 JSONL 行号标记证据，派生 CSV 与原始棋谱去重后不叠加 |
| 部分版本和遥测模式缺候选、配置、原因或样本耗时 | 架构上区分 null、未知与真实 0。无记录的候选不计为未召回，遥测丢失不能推断搜索量为 0 |
| 老环境资料不齐 | 一些早期条目缺系统/Python/CPU 或构建指纹。阶段五清单保存 Windows 11、Python 3.12.12、16 逻辑 CPU、g++ 13.2.0 和二进制 SHA-256。系统、处理器型号相同也不足以证明物理设备或后台负载一致 |
| 历史报告内的冻结回归与规则测试 | 阶段一报告中的 5 配置 × 3 种子冻结基准一致性、1,000 条规则预言机测试有报告或测试实现支撑。本次未定位到这些断言独立的逐试次留档，归为历史验收证据。279 条 TCP 观测有逐条文件 |
| 单手 TCP 探针常由验证方 `RESIGN` 结束 | 明确标记探针。比赛分母、耗时分布和可复盘列表均按实验类型单独过滤。终局识别还应处理正常满盘和棋和确实发生的裁判超时 |

## 5. 棋谱关联与 P4

| 来源 | P4 连接方式 | 边界 |
| --- | --- | --- |
| 正式已展开档案 | [挂载逻辑](../gomoku/service.py#L250)读取带同级 `summary.json` 的赛事目录，恢复赛程，再按 `game_id` 读取逐局文件。结构匹配为早期 120 + 阶段四 64 + 阶段五 68 = 252 | 阶段五 68 含 8 个浏览器验证棋局。隐藏赛事、读取校验与运行环境会影响 API 实际可读性。本次未启动服务、未逐局访问 HTTP |
| 本机赛事和人机对战 | `data/tournaments` 与 `data/games` 可按 `tournament_id`、`game_id` 识别。通过 `black/white.algo_tag` 核出一局人机棋谱 | 默认从实验统计排除，档案页面也应按实验范围筛选 |
| 阶段二、三和未挂载试跑／探针 | 按 ZIP 成员路径或解压副本定位棋谱。通过现有 P4 本地导入前应验证棋谱，服务端深链需先确认相应 ID 可读 | ZIP 归档、`data/stage*` 解压副本不会仅凭文件存在自动成为 P4 深链。可展示证据位置 |
| 离线题与性能数据 | 若保存真实 `game_id` 和锚定手数，则关联原始局面。纯构造战术题或纯微基准保留题目详情页 | 题目 ID、原始棋谱 ID 和派生局面 ID 互不替代 |
| 历史第 23 局 | [原档](experiments/2026-12-12-200645-four-engine-round-robin/games/f1a4620f44b94a8dba58e42302847a6c.json)，4 个预置子，旧编号 28/36 分别落在正式 24/32 手。P4 用 `/replay?game=f1a4620f44b94a8dba58e42302847a6c&step=24` 和 `step=32` | 分析输入取相应行动前的棋盘。进入分析的 `step` 选择该行动，展示行动前纯棋盘时可使用上一手。历史案例的重分析结果单独注明来源 |

P4 传入正式手数为 `moves` 数组索引加 1，保存的 `move.turn` 作为原编号。归档的实战搜索遥测、同局面离线重分析与教学推演保留各自来源。P5 档案跳转只使用实战记录的棋局身份。

### 5.1 原始结构示例

以下字段取自 [阶段五 M8–E 真实棋谱](experiments/stage5/final/M8-E/games/62266e3221f24a9b98718d516c81eff0.json)，按字段节选。`moves` 只列首条正式落子，`result` 保留部分字段。

```json
{
  "schema_version": 1,
  "game_id": "62266e3221f24a9b98718d516c81eff0",
  "tournament_id": "758a542eb8ff45be838926739b889073",
  "sequence": 1,
  "opening_id": "league5",
  "rule": "freestyle",
  "timeout_ms": 2000,
  "seeds": {
    "659053d9244f43f889e0b5b2284e0c5f": 593531,
    "b602ca94f5e84249acae733255c20be9": 593532
  },
  "moves": [{"turn": 7, "x": 7, "y": 6, "color": 1, "elapsed_ms": 1811}],
  "result": {"outcome": "BLACK_WIN", "reason": "FIVE"}
}
```

第一条正式落子带原编号 7，此档 6 个预置子在 `initial_moves`。同一文件的 `black/white.config` 保存实际参赛参数，选手身份与配置各自读取。

以下为 [阶段五战术首轮](experiments/stage5/tactical-results.json)首条观测的字段节选。用 `fixture_sha256` 与 `fixture` 对接 [冻结题集](experiments/stage5/tactical-fixtures.json)。

```json
{
  "fixture": "immediate_five-1",
  "kind": "win",
  "group": "G0",
  "scored": true,
  "move": [8, 6],
  "correct": true,
  "ms": 0.6677,
  "candidate_plan_recall": null,
  "recorded_recall": null
}
```

## 6. 统一数据适配建议

P5 可使用一个独立、只读的档案适配入口。各阶段解析器复用共同的棋谱规范和指标定义，输出小型索引及规范化明细。阶段二、三压缩包可在索引生成时按成员读取，浏览器启动时按实验加载明细。

| 实体 | 关联键与主要字段 | 校验重点 |
| --- | --- | --- |
| `SourceRef` | 仓库相对路径、ZIP 成员、JSON 指针或 JSONL 行号、文件 SHA-256、证据层级 | 同一事实保留主证据与副本位置。区分逐条原始记录、可重算结果、已有汇总、仅报告证据 |
| `Run` | 归档目录 + 批次标识。算法阶段、实验类型、规则、预算种类、时限、工作量、开局、种子计划、环境、代码/二进制指纹 | 类型明确区分竞技赛、换先、离线消融、战术、稳定性、试跑、浏览器验收、终局研究。字段缺失记录为未知 |
| `EngineConfig` | 实际算法、引擎版本、可执行实现、已登记有效参数和配置指纹。保留批次内简称 | GP、E 等简称只承担显示职责。历史未记录配置维持未知，也不从当前默认值回填 |
| `Game` / `Move` / `Pair` | `game_id`、`tournament_id`、配对所属批次、双方配置和种子、开局、结果。每手以 `game_id + formalStep` 标识，附存档编号、坐标、实际耗时与可选遥测 | 棋局主键去重并保留文件哈希和来源。若同 ID 内容冲突，排除聚合并显示异常。实际交换黑白、开局、预算、种子一致性作为配对前提 |
| `FixtureSet` / `Fixture` / `Observation` | 题集指纹 + 题 ID，关联配置、种子、重复、遥测级别和批次。可选 `sourceGameId`、`formalStep`、`originalTurn` | 题目集合、答题批次、重复计量分别计数。局面源需要真实棋谱键及可核对的棋盘或走子 |
| `Metric` / `Cohort` | 指标字典、数值或空、单位、分子、分母、采样边界、时钟、统计法、来源和筛选条件 | 相同实验类型、预算、棋规和目标子集才能合并。强度对照还需配对开局和种子。精度不一、遥测缺失、环境未知和超时策略须直接可见 |

建议默认先由原始棋谱复算比赛指标，再对照 `audit.json` 或 `summary.json`。对于离线 JSONL 和逐请求探针，先保留原始测量粒度，再做分位与分组。汇总与报告可以随档案展示，均不计入逐条样本。记录序号和来源可由索引统一提供，复盘仍使用现有 P4 棋谱读取方式。

## 7. P5 页面实现条件

| 页面 | 就绪度 | 首版可展示的证据 | 需要补充或限制 |
| --- | --- | --- | --- |
| 研究总览 | 可实现 | 五阶段研究路线、每阶段主要实验、棋谱与论文结论的可追溯入口 | 测试、实战和历史报告分栏。无需全库总胜率 |
| 算法对比 | 可实现 | 阶段五决赛的实际比分、胜和负、黑白成绩及配对矩阵，筛选、选型和固定工作量可分开选择 | 定义统计口径与配对支持数。早期赛事作为可选择批次，避免跨预算合榜 |
| 优化与消融 | 可实现，部分批次需补元数据 | 阶段二 Greedy、阶段三 MCTS、阶段四防守和 VCF 的已保存对照，早期增量评估、TT 与 PVS 从逐次记录取值 | 按对照组标出真正改变的开关及同时变化项，多变量的比较标为整套配置 |
| 战术评测 | 可实现 | 32 道历史困难题、22 道冻结独立题、漏杀/漏防、候选召回和可定位的历史案例 | 将计分、合法性、未检查和搜索不确定分开。展示样本量与题族，禁止合成单一正确率 |
| 性能分析 | 可实现，跨版本完备度不一 | 阶段四 TCP 分段和早期配对耗时、阶段五实战裁判耗时，节点与模拟按可记录性切换 | 区分固定时限/工作量、计时边界、并行度和遥测模式。全阶段同机同负载性能曲线缺少共同基准 |
| 实验档案列表与详情 | 优先可实现 | 配置、开局、环境、源指纹、实验摘要、原始证据位置、可用的 P4 深链与缺项状态 | 先做只读索引。压缩包成员、仅报告证据、普通用户棋谱和不可挂载档案使用不同入口状态 |

### 7.1 必要的数据补充

| 优先级 | 建议 | 可用资料与边界 |
| --- | --- | --- |
| 首版必需 | 建立阶段、批次、角色、正式/试跑、预算、时钟、证据路径的元数据映射 | 可从现有清单、脚本与报告提取。映射记录来源，保存于 P5 的独立索引 |
| 首版必需 | 给可定位的正式棋局、换先对和历史战术题增加稳定关联；同步 P4 的可读/隐藏状态 | 先用已记录 ID、实际开局、参赛身份和种子匹配。缺源 ID 的题保留独立档案 |
| 优先补记 | 确认早期零散归档的编译器、二进制、运行环境和具体计时实现 | 只使用当时可靠记录。无法追溯的字段持续显示未知 |
| 后续另行授权 | 如需稳定 Elo 或跨预算结论，未来增加预先冻结的多开局、多种子、成对换先样本，记录负载和完整环境 | 当前数据支持批次内部的描述性比较。本次无重跑、无新增实验数据 |

本次交付止于 P5.0 数据审计。P5 页面、统计适配代码及服务端接口留待确认后实施。
