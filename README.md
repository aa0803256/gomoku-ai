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

## 页面操作

- **循环赛**。选择在线选手、开局和单步时限，再点击“开始赛事”。三个选手使用一种开局时共打 6 局。棋盘显示当前回合倒计时，赛程显示当前场次和已保存局数。
- **停止赛事**。点击“本局结束后停止”。裁判继续裁决当前局，保存后停止后续场次。保存失败时，点击“重试保存”。已经保存的棋谱可在赛程中查看。
- **人机对战**。选择算法对手和黑白，点击“开始人机对战”。轮到你时，点击棋盘上的空白交点。玩家思考不限时，AI 每步限时 2 秒。可以点击“认输”结束对局并保存棋谱。人机对战与循环赛共用裁判，同一时刻只能运行一种模式。人机棋谱也可以从赛事历史中找回。
- **棋谱回放**。点击对应场次的“回放”。可以播放、暂停和切换速度，也可以拖动进度条或按方向键 `←`、`→` 逐步查看。点击“终局”可直接跳到结果。棋盘右上角可切换**显示手数**，棋盘下方会展示当前一手记录的搜索深度、节点数、置换表命中、模拟次数与 VCF 算杀命中标记。切换棋谱或返回实况会结束当前播放。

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
- `--vcf`：在 `enhanced` 或 `cpp_enhanced` 中开启限时 VCF 连续冲四算杀（最多 5 个攻击着、不超过 100 ms 且不超过剩余时间 10%）。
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
