# 五子棋机器博弈系统

三个算法进程通过 TCP 接入同一个裁判。主控生成双循环赛程、判定每步落子与终局，并保存棋谱。Web 页面用于发起赛事、实时观战和回放。

## 运行

进入项目目录，使用 Python 3.12 或更高版本。首次运行时安装依赖。

```powershell
python -m pip install -r requirements.txt
```

在 Windows 中双击 `start-gomoku.cmd`。脚本启动主控和三个独立选手，确认首页可访问且选手在线后，打开默认浏览器。运行期间保持启动窗口打开，按 `Ctrl+C` 停止服务。

依赖缺失时，按启动窗口中的命令安装。遇到端口冲突，可以改用空闲端口。

```powershell
.\start-gomoku.cmd --web-port 8081 --tcp-port 8766
```

也可以运行 `python -m gomoku --with-bots`，再手动打开[本机观战台](http://127.0.0.1:8080/)。启动检查直接访问本机地址。如果系统代理拦截浏览器页面，请在浏览器或代理工具中为 `127.0.0.1` 设置直连。

### React 前端

先启动裁判，然后在另一个终端使用 Node.js 22.12 或更高版本运行以下命令。

```powershell
Set-Location frontend
npm ci
npm run dev
```

打开 [新版首页](http://127.0.0.1:5173/) 进入竞技场、人机对战、复盘实验室、实验分析或实验档案。前端默认代理到本机 8080 端口。如果启动裁判时改了 Web 端口，在运行 Vite 前将 `GOMOKU_BACKEND` 设为对应地址。详细启动与验收记录见 [前端迁移记录](docs/frontend-migration.md)。

## 页面操作

- **循环赛**。选择在线选手、开局和单步时限，再点击“开始赛事”。三个选手使用一种开局时共打 6 局。棋盘显示当前回合倒计时，赛程显示当前场次和已保存局数。
- **停止赛事**。点击“本局结束后停止”。裁判继续裁决当前局，保存后停止后续场次。保存失败时，点击“重试保存”。已经保存的棋谱可在赛程中查看。
- **人机对战**。选择算法对手和黑白，点击“开始人机对战”。轮到你时，点击棋盘上的空白交点。玩家思考不限时，AI 每步限时 2 秒。可以点击“认输”结束对局并保存棋谱。人机对战与循环赛共用裁判，同一时刻只能运行一种模式。人机棋谱也可以从赛事历史中找回。
- **复盘实验室**。点击导航中的「复盘实验室」，或在赛程中选择「复盘」。实况棋盘上的「复盘本局」会另开标签页，定位到观战中看到的那一手。正在进行的棋局只读取打开时的截面，刷新可取最新局面。

## 双时间轴与战术案例

棋局时间轴支持播放、暂停、方向键、逐手棋谱、数字跳转、书签和变速。决策时间轴可以独立调速，开始播放时固定棋步，在落子前的棋盘展示候选和推演，最后回到实际落点。两条时间轴不会同时自动推进。地址栏保留棋局 ID 与手数，复制链接可直接定位。

- 「实录快照」按本手收到的 THINK 顺序呈现。时间标签取裁判收到消息时距回合开始的毫秒数，播放间隔由倍速控制。每手最多保留前 32 条，在落子被接受后写入该手的 `snapshots`，未落子的搜索不入谱。
- 「搜索过程」仅呈现 MCTS 在各采样点的领先落点及访问量。随机模拟有独立胜局计数时才展示模拟胜率，启发式截断和老记录只显示已知统计量。
- 「决策分析」按候选、评估、剪枝、主变化等可用信息组织讲解。只有基础指标时停用决策播放。
- 「事后复测」对照[第 28 手](http://127.0.0.1:8080/static/lab.html?game=f1a4620f44b94a8dba58e42302847a6c&step=28&study=1)和[第 36 手](http://127.0.0.1:8080/static/lab.html?game=f1a4620f44b94a8dba58e42302847a6c&step=36&study=1)。数据摘自 [VCF 证明](docs/experiments/2026-12-12-vcf-on-off/tactical-replay.json)和[跳棋型复测](docs/experiments/2026-12-13-jump-ordering/game23-replay.json)，由测试核对。两处原局白棋分别走 K8 和 F7，复测 E7 的五步路线可以单独播放。第 36 手中，排序改进让 E7 进入前 12 名，但搜索仍然选择了 F7。

## 历史赛事、观战和搜索数据

重启后，赛程与成绩默认显示最近一次本地赛事。每份项目副本分别使用自己的 `data/`。
在「赛程」的赛事历史下拉框中可选择其他赛事。带「实验」的条目来自
`docs/experiments/` 下同级含 `summary.json` 的赛事目录，按只读方式加载。
当前档案共 120 局、5,080 手正式落子，回放编号另计预置开局，空盘为第 0 手。
点击棋步或输入手数跳转，★ 书签按棋局保存在当前浏览器和端口，◆ 表示复测案例、VCF 命中或五连终着。

赛事配置和结果沿用 v1 JSON。每步异步更新 `data/drafts/`，只保留最新待写快照。
异常中断后可回放已写入的部分，未完成局不计分，也不会自动续弈。赛果落盘后按棋谱重新计分。
移除和重置需要确认，仅更新 `data/preferences/` 的隐藏列表。要恢复所有隐藏记录，
先停止服务，将该目录下全零文件名的 JSON 备份至目录外并移走，再重启。实验数据不受影响。

普通观战每手间隔 750 ms，慢速分析为 2.5 秒。实时模式按序尽快展示积压棋步。
暂停与单步只控制棋盘，赛程及裁判时钟继续运行，人机对战始终直接连接裁判。

一键启动默认启用 `--telemetry full`。单独启动选手默认 `basic`，可指定 `full` 查看详细数据，
或用 `--telemetry off` 关闭选手遥测。裁判仍记录实际落子耗时。
支持扩展的双方在注册时协商 progress，长搜索约每 250 ms 最多发送一条 THINK 摘要。
MOVE 中的可选 telemetry.analysis 保存最终摘要。WebSocket 每局以 offset 标明本次新增正式棋步的起点，
重连首帧从 0 开始。详细数据有采样上限，旧棋谱缺失的搜索过程不作推算。

- Greedy 展示决策优先级最高的一组候选，最多 12 个。直接成五优先，随后为必防，普通分为进攻加两倍防守。
- MCTS 展示根节点访问量、平均回报、按最终统计计算的 UCT、所选分支的应手和阶段领先点。平均回报包含未决模拟。
- Python Alpha-Beta 展示根窗口、返回值、截断样例与主变化。置换表直接命中时路径可能提前结束。
  新版 Python 增强选手在详细采集下保留 VCF 证明路线，旧记录可能只有首着。C++ 选手沿用基础指标。固定时间预算下采集成本可能影响完成的搜索量，正式对照实验应统一采集设置。

## 分开启动

在一个终端启动主控，再在独立终端启动所需选手。增强版与 C++17 常驻子进程增强版可作为独立选手加入；首次使用 `cpp_enhanced` 前需先执行一次编译脚本。

```powershell
python scripts/build_cpp.py
python -m gomoku
python -m gomoku.bots --algo greedy
python -m gomoku.bots --algo mcts --simulations 64
python -m gomoku.bots --algo mcts --rollout heuristic
python -m gomoku.bots --algo alphabeta --depth 3
python -m gomoku.bots --algo enhanced
python -m gomoku.bots --algo cpp_enhanced --pvs
```

可选算法开关均默认关闭以保持基线一致：
- `--ordering {contiguous,jump}`：候选排序模式（默认 `contiguous`，`jump` 可识别跳棋型）。
- `--rollout {random,heuristic}`：MCTS 模拟策略（默认 `random`，`heuristic` 使用增量威胁与估值截断）。
- `--vcf`：为增强 Alpha-Beta 或 `correctness/tactical` MCTS 开启根部连续冲四算杀。默认最多 5 个攻击着，不超过 100 ms 和该手剩余时间的 10%。MCTS 可用 `--vcf-attacks` 和 `--vcf-ms` 单独控制。
- `--candidate-scope root`：MCTS 仅根节点应用增强候选。旧配置继续使用 `tree`。`--expansion` 可选 `random`、`ranked`、`tactical` 和 `tactical-mixed`，默认 `random`。
- `--rollout-plies`、`--rollout-sample`、`--rollout-cutoff` 可独立调整模拟步数、启发式抽样和截断估值。`--root-proof` 可在战术候选保护已证明双胜点且无反杀时直接落子。
- `--pvs`：在 `cpp_enhanced` 中启用主变搜索（PVS）。需要同时接入多个同类选手时，用 `--name` 区分。

## 自动化实验与消融脚本

```powershell
python -B scripts/ablation.py --output docs/experiments/ablation-run
python -B scripts/benchmark_cpp.py --output docs/experiments/cpp-bench
python -B scripts/match_runner.py --mode round-robin --openings empty,balanced,diagonal --output docs/experiments/match-run --bot py:enhanced:depth=8 --bot cpp:cpp_enhanced:depth=14,pvs=1
```

默认选手 TCP 端口为 8765，Web 端口为 8080。主控可用 `--tcp-host`、`--tcp-port`、`--web-host` 和 `--web-port` 改监听地址。选手以 `--host` 和 `--port` 连接。`--data` 指定记录目录，默认保存到本项目的 `data/`。查看全部选项可运行 `python -m gomoku --help` 与 `python -m gomoku.bots --help`。

## 调试与验收

```powershell
python -B -m unittest discover -s tests -v
node --test tests/test_replay.mjs
```

Python 测试包含真实 TCP 客户端、Web API、棋谱持久化与三种算法的 6 局双循环。Node 检查棋谱回放。正式棋力实验建议保持规则、开局组和单步时限一致，按黑白分别汇总成绩。

[总体设计](../../五子棋机器博弈系统-总体设计.md) · [详细设计和协议](../../五子棋机器博弈系统-详细设计.md) · [课程报告](docs/课程报告-初稿.md)

## 第五阶段验收与配置复现

默认启动继续使用原有配置。第五阶段对比中的推荐配置为 Greedy GP、MCTS M8、基础 Alpha-Beta A 和 Python 增强 Alpha-Beta E。动态防守核验作为可选功能。完整参数、独立题集、换先结果、软硬件条件及批跑命令见[最终实验验收报告](<docs/五子棋 AI 算法综合优化与最终实验验收报告.md>)。
