# 五子棋 AI 算法综合优化与最终实验验收报告

第五阶段冻结发布候选。Greedy 采用 **GP**，MCTS 采用 **M8**，Alpha-Beta 保留固定深度 3 的 **A** 和 Python 增强深度上限 5 的 **E**。动态根核验作为可选功能，C 和 CO 保留用于研究。原有默认启动配置沿用。C++ 增强版通过新编译件回归，作为单独的实现保留。

在新开局的一组 2,000 ms 六引擎综合联赛中，M8 得 **9.5/10**，GP 与 E 各得 **5/10**。全部 30 局完成换先，无裁判超时。该批每个对阵只有一对，结果适用于这一开局、种子及环境。历史困难题与本轮新题分别统计。

## 一、算法演进

|阶段|改动与实际证据|保留条件|
|---|---|---|
|一|修复一步成五、唯一必防和限时回退，建立规则与可视化回归|correctness 可独立启用，保留 baseline|
|二|结构化棋型、候选保护、复合评分和单步应手检查。Greedy 历史困难题由 21/32 增至 30/32，漏杀由 9 降至 0，尚有 2 次漏防|候选保护与复合评分可独立使用，承担构造棋型和验算的开销|
|三|MCTS 根候选、启发式 Rollout、己方根 VCF。第 23 局两处 E7 的选择有实际线路和反杀检查支持|M8 只在根节点增强候选。实战优势受预算和对手影响|
|四|动态根核验修复两个历史漏防，增加限时对手 VCF、排序缓存和动态余量。困难题 32/32，排序缓存整手中位数改善约 1.6%|2,000 ms 小样本中 C 对 M8 两负。50 ms 最小余量 3 ms，早期 250 ms 筛选有 4/38 局超时|
|五|冻结候选，追加独立战术、60 局真实竞技、八条真实浏览器复盘和最后四空位证明实验|终局证明只进入离线研究。核心算法进入收口|

[阶段一实施报告](算法正确性与可视化兼容实施报告.md) · [阶段二报告](Greedy战术候选增强与消融报告.md) · [阶段三报告](MCTS战术增强与消融实验报告.md) · [阶段四报告](<MCTS 防守战术、搜索性能与稳定性优化报告.md>)

## 二、实际配置与选型

|代号|真实配置|结论|
|---|---|---|
|G0|Greedy baseline，连续型排序|联赛基线|
|G1|Greedy correctness|正确性基准|
|GP|Greedy correctness、jump、protected|发布候选。保留单步结构|
|GD|GP 加 dynamic guard|可选，适合复查漏防|
|GT|tactical 加 dynamic guard。jump、protected、复合评分和应手选项来自 tactical，动态核验接管该手的应手筛选|可选，适合复盘讲解|
|M1|MCTS correctness，连续型排序、随机 Rollout|联赛基线|
|M7|M1 加 jump、protected、仅根增强候选和己方根 VCF|消融对照|
|M8|M7 加 heuristic Rollout|发布候选。模拟上限留空即按时间搜索|
|D / C / CO|D 为 M8 加动态根核验。C 再加排序缓存、动态时间管理。CO 再加对手 VCF|已记录差异和风险。保持可选|
|A|Python 基础 Alpha-Beta，深度 3|固定深度、搜索开销较低|
|E|Python 增强 Alpha-Beta，深度上限 5，包含迭代加深和置换表。本轮 VCF 关闭|Python 增强发布候选|
|X|C++17 增强 Alpha-Beta，深度上限 12，默认连续型，本轮 VCF、PVS 关闭|单独编译与验证，独立战术测了深度 12。未进入 Python 联赛|

场上完整遥测与配对预算由脚本明确注册。推荐标签按实际注册参数匹配，修改模拟上限等参数后会显示实际信息，历史棋谱无配置时标为未记录。[所有 CLI 与有效注册字段](experiments/stage5/configs.json) · [冻结阵容及选型依据](experiments/stage5/release.json)

250 ms 快筛 7 对换先。M7 对 M1 两胜，C 对 M8 两胜，D 和 CO 对 M8 均一胜一负。GT 对 GP 一胜一和，GD 对 GP 两和。随后换用新开局和种子，在 2,000 ms 重新运行 5 对。M8 对 D、C、CO 分别一胜一负，三个 MCTS 对抗均由黑方获胜。GP 对 GD 和 GT 都是两和。冻结新题成绩也相同，Greedy 保留开关较少的 GP，MCTS 沿用 M8。短时限筛选的方向没有在主选型时限下重复出现。

## 三、战术验证

### 历史回归

阶段二的 Greedy 21/32 → 30/32 和阶段四动态核验 32/32 均来自参与过开发的困难题。两个历史漏防原局重放时，GP 原评分靠前的十个候选均可被反杀。GD 在真实 TCP 复测中排除这十个确定败点，并选中可接受防着。第三阶段 E7 案例仍在两个历史步点提供事后复测，其中一例同时有本轮真实 TCP 落点和证明线路。

![Greedy 历史困难题回归](experiments/stage5/figures/historical-tactics.svg)

### 独立题集

在任何第五阶段引擎答题前，冻结 22 道新构造局面、可接受首着、种子、250 ms 预算和统计规则，并保存 SHA-256。位棋盘五连窗口独立枚举成五、唯一必防和双胜点。连续冲四题使用独立的有界强制线枚举，逐步确认真实成五点、反杀和必须应手。计分题 20 道，覆盖成五、必防、双胜点攻守、连续冲四、跳型、复合威胁、反杀、边线和角落。两道安静局面仅检查合法性，给出的合法点集合不代表位置质量。每个题族的两个实例共享结构，统计保留这一限制。

![新题正确数](experiments/stage5/figures/independent-tactics.svg)

[冻结题目与可接受首着](experiments/stage5/tactical-fixtures.json) · [冻结指纹](experiments/stage5/tactical-fixtures.sha256) · [首轮结果与原始遥测](experiments/stage5/tactical-results.json)

|配置|开发历史回归，正确/32|新题，正确/20|离线候选召回|实录候选召回|新题单手 p50 / p95 / p99 ms|
|---|---:|---:|---:|---:|---:|
|G0|21/32|18/20|未记录|未记录|0.8 / 1.06 / 1.09|
|G1|21/32|18/20|未记录|未记录|0.54 / 0.99 / 1.16|
|GP|30/32|19/20|20/20|10/10|2.94 / 4.99 / 7.15|
|GD|32/32|19/20|20/20|10/10|3.33 / 7.56 / 10.17|
|GT|32/32|19/20|20/20|10/10|4.65 / 8.83 / 10.78|
|M1|26/32|17/20|未记录|10/10|234.54 / 248.81 / 249.81|
|M7|26/32|19/20|20/20|2/2|0.31 / 246.0 / 246.78|
|M8|30/32|20/20|20/20|2/2|0.29 / 246.93 / 247.2|
|D|32/32|20/20|20/20|2/2|0.28 / 246.87 / 247.27|
|C|32/32|20/20|20/20|2/2|0.28 / 246.04 / 247.04|
|CO|32/32|20/20|20/20|2/2|0.28 / 246.53 / 246.63|
|A|未测|18/20|未记录|未记录|27.08 / 50.27 / 51.22|
|E|未测|19/20|未记录|未记录|32.56 / 246.71 / 249.26|
|X|未测|19/20|未记录|未记录|0.74 / 250.47 / 251.59|

历史回归本轮用 96 次 MCTS 上限和 3 秒保护，复用了原 32 题。GP、M8 各漏防 2，GD、D 均修复这两题。独立新题中，GP、GD、GT、E、X 都错在 continued_four-2。M1 初测 17/20，使用同一题集的第二次运行得到 16/20，M8 两次均 20/20。两次结果共享题目，第二次用于新编译 C++ 的验证。两个 MCTS 版本的计时随系统时钟与调度变化。

离线召回用评分前候选方案，只有配置声明候选策略的引擎才记录。实录召回仅统计实际有候选表的手，可能受遥测行数上限影响。GP 离线候选含正确点 20/20，但最终答对 19/20，说明入选与下对是两个指标。己方根 VCF 在 M7、M8、D、C、CO 各记录 12 次实际探针，其中 8 次证明、4 次预算内未知。根部直接成五或必防的手无需 VCF，不进入分母。CO 另有 28 次对手 VCF 达攻击上限而未证明，20 项跳过，本题集无已证反杀。历史验证仍保留第四阶段逐着重放的 144 条对手证明记录。

[历史复跑原始记录](experiments/stage5/historical-regression.json) · [新编译 C++ 复测](experiments/stage5/tactical-compiled.json) · [按战术类型、VCF 和召回率汇总](experiments/stage5/audit.json)

## 四、真实综合竞技

赛题在选型前声明用途。各对使用同一开局，同一选手的实际种子不随执色交换。正式 30 局为 6 个引擎组成的 15 对双循环。各批使用不同预置开局和基数种子，完整遥测，Windows 11、Python 3.12.12、同一台 16 逻辑处理器主机，每批最多并行 3 个独立裁判。自由五子棋 15 × 15，五连或满盘结束，通过本机真实 TCP 协议判罚。正式与快筛的 MCTS 上限留空。固定工作量场的 MCTS 上限 96，A 深度 3，E 深度上限 5，2,000 ms 是超时保护。MCTS 次数与 Alpha-Beta 深度是各自预算，跨算法的计算量并不等价。

|批次|出场结构|全量局数|裁判超时|剔除整组超时配对后|
|---|---|---:|---:|---:|
|250 ms 快筛|7 对|14|0|14|
|2,000 ms 选型|5 对|10|0|10|
|2,000 ms 正式联赛|15 对|30|0|30|
|固定工作量|3 对|6|0|6|

全量对局中胜一分、和半分、负零分。辅助统计删除任一局裁判超时的整组换先配对。本轮四批都无超时，两套分数一致。第四阶段的 250 ms 超时与小余量仍属于部署风险。固定工作量场中 G0 对 GP 一胜一和，M8 对 M1 两胜，E 对 A 两胜。该批独立于正式胜率。

### 2,000 ms 联赛结果

![联赛逐对得分](experiments/stage5/figures/league-matrix.svg)

|引擎|总胜／和／负|黑胜／和／负|白胜／和／负|得分率|单手裁判耗时 p50 / p95 / p99 ms|深度 p50 / p95 / p99|
|---|---:|---:|---:|---:|---:|---:|
|M8|9 / 1 / 0|5 / 0 / 0|4 / 1 / 0|9.5/10 · 95%|1812 / 1813 / 1813|5 / 7 / 8|
|GP|3 / 4 / 3|2 / 3 / 0|1 / 1 / 3|5/10 · 50%|0 / 15 / 16|—|
|E|5 / 0 / 5|3 / 0 / 2|2 / 0 / 3|5/10 · 50%|312 / 829 / 1110|5 / 5 / 5|
|G0|2 / 3 / 5|2 / 2 / 1|0 / 1 / 4|3.5/10 · 35%|0 / 15 / 16|—|
|M1|3 / 1 / 6|2 / 0 / 3|1 / 1 / 3|3.5/10 · 35%|1812 / 1813 / 1827|4 / 5 / 6|
|A|3 / 1 / 6|1 / 0 / 4|2 / 1 / 2|3.5/10 · 35%|46 / 125 / 140|3 / 3 / 3|


M8 对 G0、M1、A、E 均双胜，对 GP 一胜一和。阶段四 C 只在不同的开局和种子条件下和 Alpha-Beta 对阵，两批数据不能合并推断 M8、C 的相对强度。正式批只有一套开局和每对一组有效对照，也包含满盘下的颜色对称结果，样本不足以给出稳健的 Elo 或 Bradley–Terry 排名。分析保留配对分与黑白分。逐盘审计核对开局、执色、种子、有效配置、终局棋盘和裁判结果。

[逐对得分 CSV](experiments/stage5/figures/league-matrix.csv) · [60 局配对审计及两种统计](experiments/stage5/audit.json) · [正式联赛原始棋谱](experiments/stage5/final/) · [固定工作量原始棋谱](experiments/stage5/work/)

## 五、有效搜索量与终局小实验

正式联赛中 M1 完成 745,432 次回传，M8 完成 711,441 次。M1 的树深 p95 为 5，M8 为 7。M1 的胜负终局访问共 236,285 次，M8 为 6,169 次。M8 另有 58,727 次 Rollout 战术提前结束和 171,671 次静态截断，各算法的和棋回报都可能含大量重复满盘节点。这些回报分类与执行搜索的代价不同，不能用返回次数推导实际落子数。

离线探针分别记录完整返回路径的节点访问数、不同扩展节点、不同终局节点、重复终局访问、实际进入 Rollout 的次数、完成 Rollout 的实际落子步数、战术证明、估值、未决与未完成。树路径若在下降中断，其未返回前缀不计入路径节点数。未结束 Rollout 的落子步数不计入完成步数。两个已知历史压力局面用 M4 复跑，每个局面仅四个不同终局节点，重复访问超过 22,000 次，实际进入 Rollout 都只有 6 次。

![晚盘重复终局访问](experiments/stage5/figures/terminal-revisits.svg)

实验方案的启用条件为剩余 1～4 个空位，另外设 12 ms 上限并受调用方截止约束。枚举实际全部合法着、沿胜负终局递推双方 WDL，胜方只需一个可证明分支，和棋和败局需要完整处理相关合法回复。确定值和概率统计独立；超时返回未知及原引擎结果；没有静态分当作证明，也没有把候选截断当作覆盖全局。规则、黑白视角、完整合法首着及棋盘恢复通过测试。证明手没有 MCTS 回传，数据中明确显示零模拟。

真实和棋的三个末盘切片中，M8 在 250 ms 分别完成 13,603、19,667、29,720 次回传，实际 Rollout 40、9、2 次。实验精确证和分别耗约 0.59、0.16、0.10 ms。三个切片来自同一盘棋。历史上中盘的重复终局压力处于启用范围外，没有实际收益证据，故本轮不把实验方案放入联赛和发布配置。[M8 离线探针](experiments/stage5/terminal-probe.json) · [中盘压力对照](experiments/stage5/terminal-stress.json)

## 六、工程与复盘验收

- **自动化**　109 项 Python、15 项 Node 测试通过。用新编译的 C++17 产物运行 Python 全套，覆盖 Python/C++ 分数对照、连续与跳型、PVS、VCF、子进程生命周期与 TCP。正式联赛的 A、E 为 Python，引擎差异单列。
- **真实浏览器**　竞技场读到三个实际 TCP 选手及注册参数。使用真实棋谱查看 Greedy 攻防评分、复合棋型与保护候选、两处动态防守、M8 实录快照与搜索树、UCT 访问表、第 23 局 E7、Alpha-Beta 主变化和剪枝、20 ms 请求的合法回退。使用决策时间轴切换实际扩展和剪枝帧。历史 E7 事后复测带独立标识。浏览器新增推荐标签只在完整参数相符时显示。
- **协议与旧档**　维持 JSON v1 和 8 KiB 限制。现有协议测试同时覆盖最小 v1 MOVE 与可选遥测，浏览器和 Node 检验旧档。120 局官方历史档案、5,080 手的既有精确断言保留；新四、五阶段棋谱另行遍历。第二阶段原始压缩包 265 个条目、第三阶段 495 个条目通过 CRC，第四阶段按记录逐文件校验 SHA-256。
- **边界**　浏览器的八个验收探针均由 TCP 真实引擎下了一手，记录来自短局验收脚本，未计入竞技胜率。20 ms 回退手属于引擎预算回退，裁判仍收到合法走子。

[浏览器验收记录](experiments/stage5/browser-acceptance.md) · [真实一手复盘原始数据](experiments/stage5/review/summary.json) · [Python 日志](experiments/stage5/python-log.txt) · [Node 日志](experiments/stage5/node-final.txt) · [编译日志](experiments/stage5/cpp-build.txt)

## 七、启动、复现与冻结

项目依赖 Python 3.12、`requirements.txt` 中的 Python 包。Node 用于前端测试，C++ 可选用支持 C++17 的 g++ 或 clang++。仓库根目录运行以下命令。

```powershell
python -m pip install -r requirements.txt
python -B -X utf8 -m gomoku --with-bots --no-open-browser
python -B -X utf8 scripts/build_cpp.py
python -B -X utf8 -m unittest discover -s tests -q
node --test tests/test_replay.mjs
python -B -X utf8 scripts/audit5.py
python -B -X utf8 scripts/charts5.py
```

本地页面默认端口 8080，选手 TCP 默认 8765。单独启动裁判后，可选择运行推荐 Greedy 或 MCTS。显示名称独立于实际参数。

```powershell
python -B -X utf8 -m gomoku.bots --algo greedy --name GP --profile correctness --ordering jump --candidate-policy protected --telemetry full
python -B -X utf8 -m gomoku.bots --algo mcts --name M8 --profile correctness --ordering jump --candidate-policy protected --candidate-scope root --vcf --rollout heuristic --telemetry full
```

复现实验时使用独立输出目录。每一批继续使用原来冻结的开局和种子，脚本不会覆写已存在的选手日志。首次原始结果存放于 `docs/experiments/stage5`。

```powershell
python -B -X utf8 scripts/stage5.py screen --output docs/experiments/stage5-repeat
python -B -X utf8 scripts/stage5.py choose --output docs/experiments/stage5-repeat
python -B -X utf8 scripts/stage5.py final --output docs/experiments/stage5-repeat
python -B -X utf8 scripts/stage5.py work --output docs/experiments/stage5-repeat
python -B -X utf8 scripts/tactical5.py evaluate --result tactical-repeat.json
```

HEAD 为 `7de7bbf940f929c2f64965789a947ca37fcf2ffe`，实验起于含前四阶段未提交成果的实际工作树。源码证据包包含完整当前代码、与 HEAD 的差异、输入配置和指纹。正式各批运行期间的引擎、协议、裁判与棋盘源码均已跟逐赛事记录 SHA-256 对照。源码包保留实验脚本，正式棋谱与日志独立保存。

[阶段五源码和指纹](experiments/stage5/source-evidence.zip) · [不含二进制的实验原始证据包](experiments/stage5/raw-evidence.zip) · [开工 Git 状态](experiments/stage5/start-status.txt)

核心算法到此冻结。尚待后续研究报告说明的条件包括更丰富开局下的棋力区间、并发和短预算下的超时风险、已证局面的去重与完整证明边界。课程与竞赛材料建议使用本报告的逐对矩阵、独立题集和原始棋谱。历史回归 32/32 和新题 M8 20/20 分别说明各自题集内的表现。
