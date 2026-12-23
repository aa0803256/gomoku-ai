# 五子棋前端迁移记录

## 设计与范围

以 7de7bbf 为仓库 HEAD，基线包含当时未提交的算法和旧页面修改。工作区至仓库的适用目录中未找到 AGENTS.md。设计包原件和完整解压文件位于同级的 gomoku-frontend-brief，审计时查看九张参考图。首页以书法版 HTML 为准，后续工作页分别按图 02–09 与实际业务校对。技术约束见 [TECH_STACK.md](../TECH_STACK.md)。

P0 核对当前入口、工作流、协议、棋谱和测试。P1 交付独立 React 首页，43 手是设计包演示棋谱，通过同一份坐标生成棋步、最近落点和五连标记。示意算法图使用首页演示数据。

## P0 功能基线

| 功能 | 现状、代码与验证依据 |
| --- | --- |
| 原生页面与样式 | gomoku/static/index.html 加载 app.js 与 styles.css。live、archive、paused、选手和表单状态位于模块顶层。复盘独立加载 lab.mjs 与 lab.css，以 game、step、study 接收深链接。旧样式随各自页面加载，主要作用于页面 DOM 与通用标签，迁移时须维持独立作用域。 |
| Canvas 2D 与坐标 | board.mjs 的 drawBoard 以 600 逻辑单位绘制，步长由 boardInset 和 boardStep 决定。列 A–O 从左到右，行 1–15 从上到下，数组读取 board[y][x]。人机由 app.js 将指针从 CSS 尺寸换算到逻辑坐标，取最近交点并检查棋盘与轮次。复盘分别重放预置棋子及正式棋步。 |
| Web 入口和控制 | gomoku/web.py 的 create_app 服务 / 与 /static/{name}。GET /api/players、/api/openings、/api/tournaments、/api/tournaments/{id}、/api/games/{id} 用于查询。POST /api/tournaments 用于创建赛事，/api/tournaments/{id}/stop 用于本局后停止。DELETE /api/tournaments/{id} 隐藏历史。POST /api/human-games 和 /api/human-games/{game_id}/move 用于人机，/api/games/{id}/retry-save 用于重试保存。 |
| 观战和恢复 | /ws/live 推送 players、tournament、game、save_error 等状态。连接独立维护棋局 ID 与 offset，新局、重连从 0 开始。app.js 的 connectLive 实现重连，spectator.mjs 的 Spectator 管理有序棋步与播放游标。暂停、单步和倍速仅控制本地棋盘。Python 验证连接首帧及快照，Node 验证重复增量、新局和重连拼接。 |
| Python 裁判与 C++ | gomoku/__main__.py 用 asyncio 启动 TCP 主控和 aiohttp。Arena 负责合法性、判胜、回合时限、断线及人机裁判。protocol.py 的 read_frame 和 encode_frame 使用换行分隔 JSON。Python 客户端交换注册、就绪、回合、落子和可选 THINK 消息。CppEnhancedAlphaBeta 经标准输入输出调用常驻 C++17 引擎，采用 JSON Lines，仍由 Python 客户端连接 TCP 裁判。真实 TCP 与 C++ 用例已通过。 |
| 赛事、人机、计分与保存 | tests/test_service.py 覆盖换先、积分、停止、保存失败、重试和重启。test_arena.py 覆盖人机使用同裁判、不继承 AI 时钟、断线及落子时限。三名真实 TCP 选手完成六局双循环。旧页面以隔离目录运行一局人机，Chrome 点击 H8 触发黑棋落子，等待 AI 应手后认输，核对棋谱坐标、结果和一胜一负的积分记录。 |
| 持久化与实验档案 | service.py 的 RecordStore 管理 v1 JSON。data/tournaments 存赛事，games 存完成局，drafts 提供中断截面，stops 保留停止边界，preferences 管理历史隐藏。_restore_history 重建历史，mount_experiments 挂载可识别的只读实验批次。测试覆盖写失败重试、恢复、草稿、历史隐藏与实验读取。 |
| 双时间轴、书签和深链接 | lab.mjs 管理棋步与决策播放，地址栏保留参数，书签按 marks:<game_id> 保存到浏览器。replay.mjs、decision.mjs、analysis.mjs 从预置棋子、正式棋步及遥测还原画面。Node 核对正式档案逐手位置、回跳、决策时间线和战术案例。Chrome 打开旧版战术案例第 28 手，验证双时间轴互斥与书签刷新恢复。 |
| 算法解释与遥测 | MOVE 可携带最终 telemetry.analysis。接受正式落子后裁判将 THINK 摘要保存为 snapshots。旧棋谱字段可缺省。Greedy 有候选及攻防分，MCTS 有采样访问统计和回报，Alpha-Beta 根据记录展示窗口、剪枝、主变和可用 VCF 证明。算法图缺少统一的完整搜索树字段，C++ 档案沿现有字段解释。 |
| 实验分析缺口 | scripts/match_runner.py、benchmark_cpp.py、ablation.py 和 elo.py 提供离线跑批、基准、消融及 Elo。docs/experiments 存配置与结果。旧页面可切换历史批次、下钻棋谱，缺少参考图中的专题分析中心和图表联动。P0 执行隔离回归，未启动正式批量实验。 |

Python 3.12.12 的 `python -B -m unittest discover -s tests -v` 通过 109 项，包含三个独立 TCP 选手的六局集成测试。超时与磁盘错误堆栈来自故障注入用例。Node 24.14.0 的 `node --test tests/test_replay.mjs` 通过 15 项。

## P1 工程与启动

- frontend/src/main.tsx 使用 React Router 注册首页和可返回首页的缺页提示。Zustand 处理页头与棋盘共享的播放状态。
- frontend/src/home 提供首页、键盘可操作的算法 Tab 和隔离样式。主题在 src/theme.css，本地字体与 OFL 授权在 public/fonts。
- frontend/src/scene 将棋谱数据、GSAP 时间线、Pointer Events、Three.js 和 Canvas 分开。单局动画约 18.7 秒。结束后停止绘制，视角变化时再绘制。页面隐藏时暂停画面推进。触屏允许从棋盘纵向滑动页面，长按后横向拖动可转动棋盘。
- frontend/vite.config.ts 默认监听 5173，将 /api/、/ws/ 与 /static/ 转给原 aiohttp。后端地址可用 GOMOKU_BACKEND 覆盖，旧复盘深链接仍走原服务。

从仓库根目录启动旧版，访问 http://127.0.0.1:8080/。若已有主控在运行，可复用。

```powershell
python -m pip install -r requirements.txt
python -B -m gomoku --with-bots
```

另一个终端启动新版，访问 http://127.0.0.1:5173/。

```powershell
cd frontend
npm ci --registry=https://registry.npmjs.org
npm run dev
```

隔离验证可让旧版监听 `--web-port 18080 --tcp-port 18765 --data .test-data-frontend/legacy`。在启动 Vite 前运行 `$env:GOMOKU_BACKEND='http://127.0.0.1:18080'`。

## 验收命令与回退

浏览器回归在仓库的 .test-data-frontend 保存 PNG 与测量 JSON。默认使用系统 Chrome 和 SwiftShader。GOMOKU_CHROME 可指定已安装的 Chrome 或 Chromium，GOMOKU_GPU=default 可使用 Chrome 默认图形适配器。

```powershell
cd frontend
npm test
npm run build
npm run test:browser
```

重跑原型对照时，从解压的 gomoku-brief 目录运行 `python -B -m http.server 4174 --bind 127.0.0.1`，将完整原型网页地址设为 GOMOKU_PROTOTYPE_URL。旧服务与 Vite 均在运行时，设置 GOMOKU_VERIFY_PROXY=1 可一并验证代理。

本轮在受限执行环境内设置了 GOMOKU_CHROME_NO_SANDBOX=1，使用临时 Chrome 用户目录，访问本地原型与应用。正常环境使用默认启动参数。旧版单独复验可设置 GOMOKU_LEGACY_URL 后运行 `npm run test:browser -- --legacy`。在使用独立数据目录的服务上可再设置 GOMOKU_LEGACY_WRITE_TEST=1 复验真实人机落子和保存。只测生产预览帧间隔可将 GOMOKU_TEST_URL 指向 4173，再运行 `npm run test:browser -- --benchmark`。

### 实测结果

- 通过 6 项 Vitest、TypeScript strict 检查、生产构建，以及 109 项 Python 和 15 项旧前端 Node 回归。Three.js 场景作为异步块加载，压缩前构建块 535 kB，gzip 后约 133 kB。构建保留 Vite 的 500 kB 体积提示。
- 在 Chrome 159 对照书法版原型和生产预览的 1440×900、1366×768、390×844。同一视口均检查开场、中段与 43 手终局。在三种尺寸下确认棋盘完整、标题两行且无横向溢出。PBR 木纹和镜面光泽与原型有细微差异，保持了相同布局、色系、构图与落子节奏。
- 通过完成后停止绘制、暂停、继续、单击重播、Enter 重播、长按旋转和达到第 43 手后不回退。Vitest 覆盖 299/300 ms、7 px 和移出再返回。浏览器覆盖长按静止、拖离后返回、丢失捕获、触摸取消、双指、竖向滚动、触摸横向旋转和算法标签的键盘切换。先后验证禁用 WebGL 后的 Canvas 回放与旋转、WebGL 上下文丢失恢复、路由退出后释放 GPU 和再进入。
- 新旧服务并行时，Chrome 和 HTTP/WS 检查验证旧主控与新构建产物同时可用，/api/players 返回三名在线选手，/ws/live 取得快照，旧复盘深链接及棋谱 JSON 可读。
- 在 AMD Ryzen 7 8845HS 与 Radeon 780M 上，以 1440×900 的 Chrome 159 headless 生产页测量回放中连续 90 个 rAF 间隔。Radeon 硬件 WebGL 约 120 FPS，P95 帧间隔 8.5 ms。SwiftShader 软件 WebGL 约 53 FPS，P95 25.1 ms。关闭 WebGL、启用减少动态效果后的 Canvas 约 120 FPS，P95 8.5 ms。这是本机指定回放片段的帧回调频率。
- 本轮视觉结果基于同一台 Windows 机器上的 Chrome，移动端以触屏模拟验证。没有采集长期堆内存曲线，也没有在实体手机上测试。

可从 .test-data-frontend 读取 `browser-results.json`、`legacy-browser-results.json`、`performance-default.json`，以及 `visual-desktop.jpg`、`visual-layouts.jpg`、`visual-interactions.jpg` 三张对照图。

停止 Vite 并使用原来 8080 的入口即可回到旧版。旧复盘地址仍由 aiohttp 提供，停用新版无需处理存档。

## 后续迁移顺序

P2a 完成实时只读竞技场，P2b 打磨竞技场视觉和动画。P3 在隔离数据上验证赛事和人机操作。P4a 迁移双时间轴、书签与深链接，P4b 接入决策分析与真实遥测。P5 分页接入档案、竞技统计、开局、性能、消融和总览。P6 验证答辩演示和默认入口切换条件。

## P2a 实时竞技场

新版入口为 /arena。首页增加「竞技场」导航。竞技场使用独立路由分块，WebGL 棋盘仍由首页自身按需加载。比赛棋盘直接导入原来的 gomoku/static/board.mjs 与 replay.mjs，共用棋格、坐标、星位、标记和棋谱还原逻辑。新版 Canvas 组件负责 ResizeObserver、DPR 监听、绘制时机和约 150 ms 的落点反馈。积压多手、实时追赶或启用减少动态效果时省略反馈。复盘工作台沿旧入口使用。

### 文件和同步模型

| 文件 | 职责 |
| --- | --- |
| frontend/src/arena/protocol.ts | 定义 Zod 运行时校验和相应 TypeScript 类型。只读请求五个 GET 接口。可选遥测缺失或格式异常时留空。 |
| frontend/src/arena/connection.ts | /ws/live 的连接生命周期、每连接 revision 去重、有序接收、退避重连、卸载取消。React StrictMode 的首次同步卸载会取消尚未打开的连接。 |
| frontend/src/arena/arenaStore.ts | Zustand 保存裁判快照、赛事、档案选择、棋步队列及本地播控。跨局重连时先通过 GET /api/games/{id} 补齐错过的已保存场次。切换档案时取消旧请求。 |
| frontend/src/arena/playback.ts | 按 game_id 维护棋步。合并 offset 和重叠增量，用服务端棋盘校验还原结果。遇到缺步或冲突触发重新同步。观看游标在本局终局显示完后交接下一局。暂停仅冻结显示游标，保存、转场和新消息继续接收。 |
| frontend/src/arena/Arena.tsx、Arena.module.css、CanvasBoard.tsx | 响应式布局、紧凑播控、实时裁判状态、观看手数、搜索遥测、赛程与存档终盘。 |
| frontend/tests/e2e/arena.spec.ts、playwright.config.ts、tests/run-arena-e2e.mjs | 使用系统 Chrome。测试入口启动并回收真裁判、三个 AI 选手和独立 Vite 生产预览，自动生成隔离数据目录。既有 tests/chrome.mjs 继续用于首页、兼容路径和性能测量。 |

### 新旧功能对应

| 旧版功能 | 新版 P2a |
| --- | --- |
| 观战 Canvas 2D | 同一绘制模块，保留 A–O、1–15、星位、预置开局、手数开关、最近落点和五连。 |
| 观战暂停、续播、单步、倍速 | 保留 0.5×、1×、2×、4×、普通 750 ms 间隔，本地定时逐手播放。提供实时追赶、待播数量和一键追赶。 |
| 棋手、回合和已用时 | 同步实际执子方、服务端剩余时限、观看手数和本手决策耗时。停在旧场次时显示「实况执子」提示。 |
| 搜索遥测 | 显示当前所看落子的已有字段及服务端当前思考进度。未知显示「未记录」。 |
| 赛事进度、历史与棋谱 | 可看当前或历史赛程、各局结果和已存棋谱终盘。旧版仍提供改赛程、成绩细表及回放工作台。 |
| 写操作 | 旧版继续负责创建、停止、重试保存、人机落子和管理历史。新版竞技场只读。 |

### 启动与复验

从项目根目录启动原服务 `python -B -m gomoku --with-bots`。在 frontend 目录运行下列命令，随后打开 http://127.0.0.1:5173/arena。

```powershell
npm ci --registry=https://registry.npmjs.org
npm run dev
```

另一个终端从 frontend 执行下列命令。Playwright 使用本机 Chrome，测试入口默认使用 4175、18083、18768 三个本机端口，并在启动前检查占用。可用 GOMOKU_E2E_FRONTEND_PORT、GOMOKU_E2E_BACKEND_PORT、GOMOKU_E2E_TCP_PORT 分别指定。测试入口在隔离目录写入退出信号，触发现有主控的清理流程，释放选手、Socket 和测试预览。

```powershell
npm test
npm run build
npm run test:e2e
```

回退时直接继续使用 aiohttp 原页面和旧复盘链接。原协议、算法和历史数据无需迁移。

### P2a 验收记录

- 类型检查、生产构建、13 项 Vitest、109 项 Python 和 15 项既有 Node 回归通过。Playwright 1.66.0 使用本机 Chrome 159，未另外安装浏览器。新增竞技场异步块约 116 kB，gzip 后约 35 kB。既有 Three.js 异步块仍产生 Vite 的 500 kB 体积提示。
- Playwright 建立隔离赛事 400473f7f44f4f88b1c8ae11d7a2a605。由 Greedy、MCTS、Alpha-Beta 三个真实 TCP 选手进程使用既有基线配置参加，赛事选择「中心对峙」、450 ms 单步时限和种子 41。六局换先结果依次为黑胜、黑胜、黑胜、黑胜、白胜、黑胜，共 207 手正式落子，另有每场 4 手预置开局。六局均五连终止。逐局读取保存棋谱，从预置和正式落子重建 225 个格点，再核对服务端终盘和新版 Canvas 的输入、手数与结果。
- 验收断言完成后曾出现 Windows 测试服务未退出。修复测试服务回收后重新完成一届独立六局赛事，共 203 手正式落子。命令以 0 退出，复查前端预览、HTTP 和 TCP 测试端口均已释放。复跑记录位于 .test-data-frontend/p2a-evidence/arena-retest.json。
- 真实断线跨过场次后自动补齐，重连保留暂停时的棋局与游标。暂停测试窗口内待播手数增长，Canvas 重绘次数为 0。验证了单步、切换 0.5×、追赶最新、实时、显示手数，以及切换至另一届已存赛事再回到实况。
- 观看真赛事时测量连续 90 个浏览器 rAF 间隔，Windows 上的系统 Chrome 约 120 次回调/秒，P95 间隔 8.5 ms。检查三次首页与竞技场往返，每次首页创建的 WebGL 上下文在退出时都调用了释放方法，共 3 次。首次和三次重入共建立 4 条竞技场连接，同一页面观测到的最大连接数为 1。浏览器运行期间未出现页面脚本异常。
- 实际查看 1920×1080、1440×900、1366×768、390×844 截图。1366×768 首轮发现控制栏下沿超出视口，调整棋盘高度上限后重新验证。截图与原始数据核验结果存于 .test-data-frontend/p2a-evidence/。移动端使用桌面 Chrome 的窄视口，Safari、实体手机、长时间堆内存曲线和生产外网部署暂未验证。
- 在生产预览额外复测 P1 暂停、继续、43 手终局、长按旋转、短按重播和 MCTS 切换，并重新加载隔离赛事数据验证存档可读。

P2a 交付到此为止。

## P2b 竞技场视觉与状态交互

设计以新包 P2b.md、01-live.png、02-paused.png、03-finished.png 为准，同级 gomoku-frontend-brief/p2b 保留原文件。竞技场为对阵行和三列布局，中央为正交 Canvas 2D 棋盘，左侧为先后手决策，右侧为本局和赛程。桌面以边线、边缘山影和竹叶组织空间，窄屏优先显示对阵、棋盘和操作，决策与赛程可折叠。竞技场标题使用独立的马善政字形子集，沿用仓库内的 SIL OFL 许可。 [Google Fonts 字体源文件](https://github.com/google/fonts/tree/main/ofl/mashanzheng)

棋盘沿用旧版 15×15 坐标常量与棋谱还原逻辑，P2b 独立绘制木框、网格、棋子和标记，保留手数与 DPI 自适应。逐手播放落定约 150 ms，五连仅在裁判记录为 FIVE 且观看抵达终局时沿真实连子绘制约 400 ms。切局、切页和减少动态效果时清理动画。复盘链接沿用旧实验室，实况、暂停和终局保持同一个棋盘位置。

左侧从观看游标之前分别读取双方最后一次正式落子。Greedy 使用旧实验室的评分口径，MCTS 显示已记录根候选访问次数，Alpha-Beta 显示记录的深度、节点与截断样例。缺失数据时保留已有信息并省略图。暂停期间待播数仍会更新，棋盘、双方决策和高亮场次保持在本地视图，赛程避免提前揭示结果，连接状态独立显示。

从仓库根目录运行 `python -B -m gomoku --with-bots`，另在 frontend 启动 `npm run dev`，打开 http://127.0.0.1:5173/arena。复验命令沿用 `npm test`、`npm run build`、`npm run test:e2e`。

Playwright 的视觉夹具只在测试中适配 WebSocket。第 18 手为白 L6，暂停再收至第 24 手时待播 6 手。第 42 手白 G4、第 43 手黑 J6 后绘制 F6–J6，终局棋盘位置保持。另行用真实三名选手的六局双循环校验断线、跨场重连、追赶、终盘和旧复盘地址。对照首轮截图后居中棋盘，降低木纹和边缘山影对比度，并为 1366×768 调整棋盘高度，使播放条与终局入口同屏。

最终复验通过生产构建、16 项 Vitest、2 项 Playwright（视觉夹具和真实赛事）、109 项 Python 与 15 项旧版 Node 回归。隔离赛事 76f91861a1534db4b797268b12db9766 完成六局，共 162 手正式落子。暂停测量窗口内 Canvas 重绘为 0。桌面 Chrome 一段 90 帧的实况采样约为 120 次 rAF 回调/秒，P95 8.4 ms。测试覆盖全屏进出、减少动态效果和非成五无连线。窄屏以桌面 Chrome 模拟，Safari、实体手机和长时内存未复验。

独立原图在 .test-data-frontend/p2b-evidence/01-live.png、02-paused.png、03-finished.png。以 1440×900 视口、2 倍设备像素比捕获，均为 2880×1800。夹具没有算法遥测，截图保留空缺约束；同目录的 real-running-1440.png 和 real-paused-1440.png 展示真实 Greedy 与 MCTS 遥测。赛事逐局核对结果在 real-arena-verification.json。

P2b 为本轮交付边界，P3 待人工验收后启动。

## P2b.1 竞技场精修

保留竞技场三栏布局与首页入口。顶部按实际可用宽度测量双方名称，取两侧共用字号，保持棋子、名称及 VS 在同一行。空盘区域显示真实在线选手和已确定的下一场对阵，决策区随首个可见棋局出现。播放栏保留原键盘语义，统一倍速、实时、手数、全屏的选中与焦点反馈。

Greedy 将候选总分拆分为进攻与加权防守贡献。MCTS 展示模拟次数、根节点候选访问和已记录的平均回报。Alpha-Beta 展示记录深度、访问节点、截断统计和主变。图表只采用当前观看游标可见的双方决策。已记录的战术命中或裁判确认的直接成五可附决策原因。山影由远山、近景墨纹和薄雾三层绘制，竹叶降低对比度。

落子和回弹只重绘 Canvas，五连绘线在观看抵达终局后触发。实况执子、遥测更新、结果入场和切局过渡使用轻量样式，交互中保留原来的网络、队列和快进策略。减少动态效果时省略动效或保留静态状态提示。

### 真实遥测核查

使用 P2b 隔离赛事 76f91861a1534db4b797268b12db9766 的原始棋谱，逐手重建相应决策前的局面并用现有候选逻辑和裁判五连规则核对。没有更改选手引擎、参数、协议或棋谱。

| 用户观察 | 原始记录与核查 |
| --- | --- |
| MCTS 模拟 0 次 | 第 5 场 8cad7c41034a4e0392ad17f28178e4e3，第 25 手黑 L10。原始遥测为 0，根候选重建仅有 L10，落下即 H6–L10 成五。MCTS 的单候选或直接成五分支在模拟循环前返回，所以这一手无需搜索树。 |
| MCTS 两支各 23,078 次 | 第 6 场 bfed71d2002c47eb821bee77ed1d6792，第 12 手白 H5，405 ms、46,156 次。两条原始根记录为 H5、H10，各 23,078 次，平均回报均为 −1。局面上白棋只能堵住其中一端，黑棋可在另一端立即成五。UCT 在相同回报下偏向较少访问的分支，偶数次采样在本局恰好均分。显示使用原始访问量，未取整或补齐。 |
| Alpha-Beta 只有 2 节点 | 同场第 13 手黑 H10。记录为深度 3、访问 2 节点、截断 0 次、主变 H10，毫秒整数计时为 0。重建只有 H10 一个成五候选。Negamax 在进入根节点和该终局子节点时计数，子节点先判断五连并返回，配置的三层深度无需全部展开。 |

实现依据为 gomoku/bots/mcts.py 的 select_child 和 choose_move、gomoku/bots/candidates.py 的 build_candidates、gomoku/bots/alphabeta.py 的 negamax。相同的零模拟数在其他棋步可能来自不同路径，界面只在记录或裁判结果支持时标注具体战术原因。

### P2b.1 浏览器验收与复验

生产构建、16 项 Vitest、2 项 Playwright、109 项 Python 和 15 项旧版 Node 回归通过。Playwright 使用本机 Chrome。实赛使用独立数据目录，赛事 cc6a1451c9bb478496fe7c00a595404d 共 6 局、198 手正式落子，逐局核对棋子位置、手数和结果。断线前已有 1 局归档，后端在断线期间继续比赛。重连后保留暂停位置，手动追赶恢复实况。暂停观察窗内 Canvas 重绘 0 次。3 次首页与竞技场切换中 WebSocket 同时最多 1 条，检测到的 3 个 WebGL 上下文均已释放。浏览器实况采样的 90 个 rAF 间隔平均约 120 次回调/秒，P95 为 8.4 ms，页面错误 0 条。

终盘在 1920×1080、1440×900、1366×768 检查对阵单行、棋盘、播放栏、复盘入口及页面高度。在 390×844 检查单行对阵、横向溢出与折叠面板。首轮 1366×768 存档终盘溢出 13 像素，调整低高度布局后复测页面总高 768 像素，复盘按钮底边约 749 像素。键盘空格验证实时和手数开关。移动端由桌面 Chrome 模拟，Safari、实体移动设备和长时内存采样仍待验证。

验收原图保存在 `.test-data-frontend/p2b1-evidence/`，`01-waiting.png`、`02-live.png`、`03-paused.png`、`04-offline.png`、`05-finished.png` 分别来自真实测试现场，均为 2880×1800。`archive-1366.png` 展示已核查的 H5、H10 档案，`arena-layout.json` 和 `arena-verification.json` 保存实测数据。`arena-interaction.mp4` 为 1440×900、18 秒的 Chrome 实际画面，剪去断线和赛事结束前的长等待。执行 `npm run test:e2e` 可复跑。录屏时在 PowerShell 中设置 `$env:GOMOKU_ARENA_VIDEO='1'`，并确保 `ffmpeg` 可用。

## P2c 竞技场赛事操作补全

### 改动文件

| 文件 | 职责 |
| --- | --- |
| `frontend/src/arena/Schedule.tsx`、`tournamentModel.ts` | 同栏切换赛程与成绩、定位当前场次、按后端已保存棋谱计分、确认隐藏单个本地存档。赛前、未开赛和未保存棋谱不计入胜率。后端提供胜和负，前端按胜场除以胜和负合计，同胜率按原选手顺序排列。 |
| `frontend/src/arena/CreateTournament.tsx`、`ArenaDialog.tsx`、`ArenaDialog.module.css` | 读取真实在线棋手和八种开局，显示 15×15 微型棋盘、换先预览、数值约束和键盘可操作的弹窗。默认时限 2000 ms，种子 1。 |
| `frontend/src/arena/createRequest.ts`、`arenaStore.ts`、`protocol.ts` | 校验提交、处理重复点击与 HTTP/WS 到达顺序。创建响应不确定时按提交前后赛事 ID、选手、开局、时限及种子回查。若无法唯一确认，保留配置并提供再次核对。每次提交只发送一次创建 POST。 |
| `frontend/src/arena/LiveOperations.tsx`、`Arena.tsx`、`Arena.module.css` | 在 `/arena` 接入局后停止与重试保存，保持观战队列独立。确认前重新核对当前赛事和棋局。已确认请求的生效边界由裁判决定。 |
| `frontend/src/arena/tournamentModel.test.ts`、`frontend/tests/e2e/arena-p2c.spec.ts`、`frontend/tests/e2e/arena.spec.ts`、`frontend/playwright.config.ts` | 胜率与双循环单元测试，真实写入、故障回查、浏览器检查与证据导出。 |

隐藏历史走 `DELETE /api/tournaments/{id}`。后端记录隐藏偏好并保留磁盘原件，公开棋谱接口随后返回 HTTP 404，复盘链接无法继续读取该赛事。实验来源档案只能查看。停赛接口接受赛事 ID，客户端确认时同时检查当前棋局。若请求到达裁判时同一赛事已进入下一局，生效场次以服务端为准。服务端没有创建幂等键，回查无法唯一识别时由用户查看当前赛事和历史后再次核对。

### 复验结果

- 生产构建与 TypeScript 检查通过。18 项 Vitest、4 项系统 Chrome 浏览器测试、109 项 Python、15 项旧版 Node 回归通过。实赛 `acfe1ef356c24cb2a6c65e19bf042ede` 完成六局、262 手正式落子，逐局核对终盘、结果与棋谱。暂停采样窗口内 Canvas 重绘 0 次。页面往返时最多 1 条 WebSocket，3 个首页 WebGL 上下文均释放。
- 创建预览校验 2、6、12 局，核对创建 12 局时的服务端顺序和换先。隔离赛事 `91460192e70d4a3783d784c96ade23ee` 验证后端拒绝非法时限后保留表单、双击只发一次请求、丢弃成功响应后回查到同一赛事。隔离目录模拟首局磁盘保存失败，成绩维持 0 场，补存后续赛并仅计入两场有效成绩。隐藏后列表移除、棋谱 API 返回 404，磁盘 JSON 字节内容一致。
- 隔离赛事 `0c3d103f91e54b29b733bc654de863a2` 验证取消确认后未设置停止标记，确认后保存当前局（满盘和棋），剩余 11 局保持待开始。另用实际临时 TCP 选手验证创建时离线提示、拦截提交和移除离线选手；用两个真实存档延迟返回其一，验证后选档案仍处于选中状态。恢复历史中的第 `0c9995eb94504277a57ee9efdc65c501` 局为 225 子满盘和棋，三名选手的胜和负与后端一致。
- 分别对照三张设计图检查 1440×900、1366×768、390×844。桌面保留三栏，1366×768 下对阵、棋盘、控制栏同屏。窄屏创建表单采用内部滚动，开局改为两列，提交按钮可滚动到达。移动端使用桌面 Chrome 模拟。Safari、实体移动设备和长时间内存曲线尚未验证。

独立截图、18 秒创建到观战录屏与真实赛事核对 JSON 存在 `.test-data-frontend/p2c-evidence/`。从仓库根目录运行 `python -B -m gomoku --with-bots`，从 `frontend` 运行 `npm run dev`，访问 `http://127.0.0.1:5173/arena`。复验从 `frontend` 运行 `npm test`、`npm run build`、`npm run test:e2e`。设置 `$env:GOMOKU_P2C_VIDEO='1'` 和本地 `ffmpeg` 可为创建场景补录。

### P2c 弹窗精修与动效验收

- 开局缩略棋子直径放大约 17%，提亮木底和黑棋高光，降低网格对比度。新增玉青选中底色、轻柔边光及悬停抬升。八张微型棋盘继续由 `/api/openings` 的坐标和顺序绘制。选中时棋子按先黑后白依次落下，最多约 250 ms。空盘只显示勾选反馈。
- 打开创建弹窗 280 ms，悬停反馈 180 ms，参赛选手切换 150 ms，场次数滚动 300 ms。新增赛程行错峰淡入，移除行在 250 ms 内收起。列表限高并可用键盘滚动，场次数及开始按钮留在列表外。时限、种子输入保留直接输入及键盘操作，加减按钮分别按 100 ms 和 1 调整。
- 创建确认后，弹窗先淡出 160 ms。真实棋局就绪后，双方棋手与棋盘入场，其中棋盘过渡 440 ms。WebSocket 及观战数据在动画期间照常处理。减少动态效果时跳过入场、滚动数字和缩略棋盘动画。
- Chrome 核对了全部八种开局的实际落子坐标、颜色和次序，观察到中心对峙按第 1 至第 4 手启动动画。1366×768 实测三人八开局显示 48 场，列表可滚至第 48 场，滚动时按钮底边保持一致。另在 390×844 验证滚动后能到达提交按钮。48 场验收采用预览，创建转场使用实际两局赛事 `597c11f6a16d46f188f362026bae8aba`。未运行整组 48 局实赛。
- 类型检查、生产构建、18 项 Vitest 及 4 项系统 Chrome 端到端回归通过。截图、18 秒录屏、浏览器实测数据和回归日志位于 `.test-data-frontend/p2c-polish/`。交付止于 P2c。

## P3 人机对战

新增 `/play`，在首页和竞技场导航可达。保留原 Canvas 2D 木棋盘、交点坐标、实时订阅、旧版棋谱深链接和裁判。选择器读取真实在线选手，支持执黑、执白和随机。后端接收明确的黑白颜色，因此随机在每次实际提交时抽一次，并在再次对局时重新抽取。玩家无时限，现有裁判设置 AI 单步 2000 ms。

| 文件 | 职责 |
| --- | --- |
| `frontend/src/play/humanSession.ts`、`humanModel.ts` | Zustand 对局状态、裁判局号和棋步确认、创建响应回查、重连、真实行棋和认输、补存、输入坐标与结果视角。GET 棋谱只用于已保存局面，活跃局从 `/ws/live` 恢复。 |
| `frontend/src/play/Play.tsx`、`PlayBoard.tsx`、`OpponentDialog.tsx`、`Play.module.css` | 对手弹窗、回合反馈、最近四手、键盘和触屏落子、默认静音、已确认落子反馈、终局和再来一局。真实 THINK 字段与上一手摘要分开。 |
| `frontend/src/arena/CanvasBoard.tsx`、`boardPaint.ts`、`protocol.ts`、`ArenaDialog.tsx`、`ArenaTopBar.tsx` | 复用竞技场渲染和弹窗。人机交点预览、金色末手反馈、360 ms 成五走线，保留观战的原入口和原动效。增加人机请求和身份字段校验。 |
| `frontend/src/play/humanModel.test.ts`、`frontend/tests/e2e/play.spec.ts`、`frontend/tests/fixtures/play-p3.json` | 坐标、随机、回合、真实裁判写入、断线、超时恢复、补存、参考棋谱和视觉验收。设计夹具只用于测试。 |

视觉验收对照 01、02、03 三张原图。弹窗底层是空棋盘。对局保持三栏，窄屏将回合放在棋盘上方，把选手和最近棋步移到下方。小桌面将左栏名称字号随栏宽缩放。标题使用沿项目字体许可生成的马善政子集。终局最近四手来自真实棋谱，成五之外的结果省略胜线。设计夹具的第二局在第 13 手显示 H6–H10，最近四手为 J9、H6、H5、H10。另验证交换执子后文字改为玩家视角，以及横线、斜线与和棋的渲染。 [马善政字体源文件](https://github.com/google/fonts/tree/main/ofl/mashanzheng)

### P3 实测

- 生产构建和 TypeScript 检查、21 项 Vitest、7 项浏览器全回归、19 项相关 Python 后端测试、15 项旧版 Node 回归通过。浏览器覆盖真实执黑 H8、显式执白与随机两色、键盘和模拟触屏、占位点与边框拒绝、全屏、断线与丢失 HTTP 响应复核、补存、旧链接及再来一局失败保留棋盘。补存权限错误由测试在隔离目录注入。
- 额外用真实裁判跑出 68 手对局 `84875f37030b4fec91c6e2235629f99c`，Greedy 执白沿 B7–B11 成五。旧复盘深链接以 `step=68` 打开。浏览器另复核无在线选手、离线选手不可选和裁判忙碌。音频探针确认默认静音，启用后每个新确认棋步播放一次，重复帧和重连补步静音。三种尺寸截图、真实棋谱和 18 秒执白录屏在 `.test-data-frontend/p3-evidence/`。
- 全量 Python 109 项中，已有 `test_stage4.GuardTests.test_defense` 在两次整套运行中失败，单独执行通过。该用例属于冻结算法回归，本阶段只改前端。运行记录另存。移动端为系统 Chrome 模拟触屏，Safari 与实体手机未验收。

启动时从仓库根目录运行 `python -B -m gomoku --with-bots`，从 `frontend` 运行 `npm run dev`，访问 `http://127.0.0.1:5173/play`。复验执行 `npm run build`、`npm test`、`npm run test:e2e`，单跑人机用 `npm run test:e2e -- play.spec.ts`。启用 `$env:GOMOKU_P3_VIDEO='1'` 且本机有 `ffmpeg` 时会生成录屏。P3 为交付边界。

## P4 复盘实验室

新版入口为 `/replay`。用 `/replay?game=<game_id>&step=<n>` 分享一局和一个正式手数。第 0 手是开局，预置子照常呈现。旧版的 `/static/lab.html` 仍可运行，其手数包括预置子。竞技场和人机终局的「复盘本局」已连接新版。新界面提供全部棋谱和关键手筛选两种视图。

| 模块 | 实现 |
| --- | --- |
| 路由和棋谱来源 | `Replay.tsx`、`replayImport.ts` 读取真实赛事、终局及中断记录，支持 JSON 单文件、多文件、目录、数组及 JSON Lines。逐局验证棋子、顺序、占位、胜线和保存的终盘。导入保留在本次前端会话。刷新本地导入链接后提示重新导入。 |
| 双时间轴与棋盘 | `ReplayDesk.tsx`、`PlaybackControls.tsx`、`replaySession.ts` 共享棋局、正式手数、分析模式、两种倍速和预览。播放互斥。提供快捷键、手数跳转、首末手、全屏、Canvas 棋盘及 SVG 预览层。 |
| 实战遥测 | `analysisModel.ts`、`AnalysisPane.tsx`、`SearchTree.tsx` 读取 Greedy 候选、攻防分及已知档位的综合分，MCTS 裁判快照、累计值、访问与已记录的应手，Alpha-Beta 根返回值、截断样例与主变。MCTS 平均回报单列，胜局占比需要原记录同时提供胜局及访问计数。 |
| 离线重分析 | `useOffline.ts`、`gomoku/replay_analysis.py` 通过 `POST /api/replay-analysis` 把该手之前的合法棋步交给独立低优先级进程。使用现有三个 Python 基线引擎，固定种子 83，MCTS 上限 128 次，Alpha-Beta 深度上限 3。三个引擎单步预算为 150、450、450 ms，独立进程通信上限 4 秒。服务端一次处理一个局面，最多缓存 24 个局面。浏览器切换时取消请求并丢弃过期结果。 |
| 教学与战术 | `teaching.ts` 在 Web Worker 处理固定例题、真实局面的三层三候选剪枝演示、同树 Minimax、逆序对照及两层 64 轮 MCTS 教学。战术包括成五、防守、四形和可核验的双胜点路线。客户端以局面副本计算。 |
| 历史第 23 局 | `caseStudy.ts` 校验棋局 ID、序号、四枚预置子和落子前 225 格摘要。旧版第 28、36 手对应正式第 24、32 手。两个局面均核验白方 E7 → F7 → F8 → H10 → H6，双胜点 J4、E9。 |

「实战记录」读取原档案，分析帧可能是裁判快照、引擎累计采样、根候选摘要或实际落子。「离线重分析」重新运行正式引擎，结果附本次用时和限制。「教学推演」显示受限模型和固定例题，Minimax 节点差只描述同一教学树。历史只有局部遥测时，树仅呈现已记录的部分。战术面板的通用连续四核验搜索至多两次连续冲四，第 23 局使用单独的已核验路径。不同算法的分数各自呈现。

### 运行与复验

仓库根目录启动后端，另开终端进入 `frontend` 启动 Vite。

```powershell
python -X utf8 -B -m gomoku --with-bots
```

```powershell
Set-Location frontend
npm run dev
```

新版访问 `http://127.0.0.1:5173/replay`，旧版访问 `http://127.0.0.1:8080/static/lab.html`。本次预览使用 `4183`，后端用独立的 `.test-data-frontend/p4-preview` 和 `18092`，正式数据目录仅作读取和复盘核对。

```powershell
# 仓库根目录
python -X utf8 -B -m unittest discover -s tests
node --test tests/test_replay.mjs

# frontend 目录
$env:GOMOKU_P4_SAMPLES = 'D:/18781/download/Gomoku-Arena-P4-Final/P4/samples'
$env:GOMOKU_P4_ARCHIVES = (Resolve-Path ../data/games).Path
$env:GOMOKU_P4_CASE = (Resolve-Path ../docs/experiments/2026-12-12-200645-four-engine-round-robin/games/f1a4620f44b94a8dba58e42302847a6c.json).Path
npm test
npm run build
npm run test:e2e
```

参考原型在 Chrome 中运行并点击五个快捷案例，原包 `test.cjs` 和 `verify.cjs` 均通过。新版逐手核对原包 13 局、423 手，以及本机 25 局、1,123 手。109 项 Python、15 项旧版 Node、29 项 Vitest、10 项 Playwright 通过。端到端测试从真实竞技场和人机终局点击复盘，验证对应棋局和结果。旧版 CDP 脚本未取得调试端口，另用 Playwright 控制本机 Chrome 补测。P1 的 43 手、五连、暂停恢复、长按松开、单击重播和算法标签切换均执行验证。旧版深链接、双播放器互斥和新版全屏也已补测。

截图在 `.test-data-frontend/p4-evidence/`，有 13 张独立 PNG 和两轮与原型的检查记录。第二轮缩减桌面纵向占用并把比较结果移至分析区前部，解决了终局控制栏超出首屏和树视口定位偏移。1920×1080、1440×900、1366×768 的棋盘与播放栏同屏；390×844 无横向溢出。浏览器采集 24 次拖动到下一绘制帧，P50 17.2 ms、P95 21.0 ms。同一个样本点击三算法对比到卡片显示，进程重启后首次为 857 ms，缓存命中为 61 ms。独立的另一局面接口冷请求为 699 ms。复盘路由脚本 51.99 kB，gzip 19.02 kB，独立教学 Worker 4.44 kB。Vite 仍提示首页 Three.js 产物为 535.15 kB。尺寸与运行数值见同目录 `browser-results.json` 和 `compatibility.json`。Safari、实体手机及长时间内存曲线待单独测量。

### 答辩操作

1. 从竞技场或人机终盘点「复盘本局」，拖动棋局时间轴并打开关键手筛选，说明开局预置子与正式手数。
2. 导入参考目录，选择第 6 局的第 6 手。打开 MCTS 搜索采样，切换到最终根节点统计，再点根候选和应手查看棋盘预览。
3. 同局回到第 5 手，查看截断样例，切换教学推演并点「下一次剪枝」。调整排序，对照节点数和相同根值。
4. 点「同局面三算法对比」，展示三个现有引擎重新计算的推荐落点，再进入对应算法的详细记录。
5. 打开真实第 23 局旧版第 28 或 36 手，播放 E7 强制路线，展示 J4 和 E9 双胜点。

P4 是本次交付边界。


## P4 最终验收

本轮只精简现有三栏复盘。赛事读取、导入、棋局播放和复盘入口继续使用原有流程。P1–P3、比赛数据和引擎保持原样。

| 区域 | 调整 |
| --- | --- |
| 实战决策 | 默认显示实际落点、耗时和已有搜索统计。保留真实快照及引擎留存的摘要步骤；单帧无播放器。Greedy 的档案若没有时间序列，直接显示实际候选。 |
| 辅助分析 | 右栏保留战术入口。三算法对比和教学位于「更多分析」，对比卡片直接切换同局面算法详情。「分析参数」折叠配置、预算、评分口径和原始遥测。 |
| 棋盘与棋谱 | 左栏紧凑单行显示落子。棋盘正式手数从 1 起，预置子以圆点标识。切换棋步清理候选和热力图。第 23 局第 24、32 手对应原档第 28、36 手，第 38 手对应原档第 42 手。旧版链接保留原档口径。 |
| 热力图和局部树 | 候选表先显示五项，可展开。小圆环区分候选与棋子手数，Greedy 分数条使用对数映射。SVG 按容器宽高适配，保留局部展开与分页，弹窗提供缩放和还原。 |
| 战术 | 优先显示查到的成五点、防守点或四形，未查到结果的项目收纳至「完整战术检查」。保留原有有界路线及历史 E7 核验。第 23 局正式第 38 手报告对手两个成五点 I13 / N8。 |

### 决策适配与数据范围

`analysisModel.ts` 统一校验档案中的可选字段。已知算法标签仅作算法归类，未知标签结合实有字段呈现。裁判快照只取同回合且不晚于该步结束的样本，样本中的缺项继续为空；最终统计单独展示。人机记录无搜索遥测时保留落点和已有耗时。

- **Greedy** 的常见旧档案保存候选位置、攻与防。候选增强配置还保存综合分。只有配置明确表明旧评分语义时，才用已知公式从攻防字段换算综合分。
- **MCTS** 根据各局提供的数据展示模拟次数、访问次数、平均回报、已保存的应手、裁判快照、引擎采样及可选战术原因。胜局占比需要有效的访问次数和独立胜局计数。0 次模拟照常显示。实际落点可独立核验成五。
- **Alpha-Beta** 的基础或增强档案可有深度、节点、根返回、主变和截断样例。C++ 增强样本提供深度、节点、耗时及部分缓存命中信息，现有样本未提供可绘树的逐节点数据。缓存命中等原字段可在折叠的遥测中查看。
- **离线与教学** 继续使用现有正式基线重跑及有界简化教学。正式档案、离线结果和推演棋子继续各自标识，局部树的范围由记录决定。

### 复验与预览

本轮预览为 `http://127.0.0.1:4183/replay`，使用独立预览数据目录及 18092 后端。验证参考包 13 局 423 手、本地 25 局 1,123 手，并盘点实验归档中的 baseline、correctness、tactical、增强版与 C++ 增强版字段。生产构建、30 项 Vitest、109 项 Python、15 项旧版 Node 测试和 10 项 Playwright 全回归通过。

在本机 Chrome 检查 1920×1080、1440×900、1366×768 和 390×844。桌面棋盘、棋局播放器和决策摘要同屏。390×844 无横向溢出，分析区随页面纵向滚动。检查了较少和较多节点的树、洞察帧缺失、人机直接成五 0 次模拟、切换棋步，以及第 23 局的战术与原档编号。独立截图和视口记录见 `.test-data-frontend/p4-final/`。Safari 和实体移动设备未在本轮测试。Vite 仍报告 P1 的 Three.js 包大小警告。

P4 收尾完成，交付范围止于 P4。

## P5 实验分析与实验档案

本机预览使用独立数据目录。仓库根目录启动裁判，另一个 PowerShell 窗口在 `frontend` 启动 Vite。若预览已在运行，可直接打开 [研究总览](http://127.0.0.1:4185/analysis) 或 [实验档案](http://127.0.0.1:4185/experiments)。

```powershell
E:/miniconda/python.exe -X utf8 -B -m gomoku --with-bots --web-port 18095 --tcp-port 18795 --data .test-data-frontend/p5-preview
```

```powershell
$env:GOMOKU_BACKEND = 'http://127.0.0.1:18095'
npm.cmd run dev -- --port 4185
```

### 来源和口径

| 页面 | 实际数据与操作 |
| --- | --- |
| 研究总览 | 六引擎决赛按胜 1、和 0.5、负 0 计算。30 局为单开局的 15 对换先，共 1,898 手。排行仅适用于该批。 |
| 算法对比 | 按批次查看成绩、对阵胜率及换先结果。胜率只计胜局，得分率含和棋的半分。 |
| 优化消融 | 单独比较战术候选、MCTS、根防守核验与 Alpha-Beta 搜索优化。各组使用本组的原始条件。 |
| 战术评测 | 20 道计分题与 2 道观察题分开。独立集首轮和重编译验证共用题库，分开显示。历史困难集独立展示。第 23 局原档第 28、36 手对应正式第 24、32 手，预览落子前局面。 |
| 性能分析 | 曲线和分位数按本局裁判耗时计算。搜索效率只计有引擎耗时且大于零、有工作量的样本。实战超时可排除受影响整对。TCP 探针按单批读取。 |
| 实验档案 | 29 批中有 15 批对战、4 批消融、3 批战术、7 批性能。244 局对战 ID 唯一，另有 8 局可读档案未计入对战统计。仅展示原批次提供的历史 Elo。 |

`gomoku/experiments.py` 按来源适配 JSON 和 ZIP 内的文件。`GET /api/experiments` 提供目录和可复盘 ID，具体棋谱复用原读取接口。新增同类批次在后端登记，重启后端并刷新页面。当前目录精选可核验的批次，原始附件范围见 [P5 数据审计](p5-data-audit.md)。

`frontend/src/research/` 包含类型校验、统计、共享状态、按需注册的 ECharts 图表和页面。P5 路由延迟加载。棋盘复用现有 Canvas 2D，跳转复盘使用棋局 ID 和正式手数。

### 验收记录

在 `frontend` 运行 `npm.cmd run build`，另按前文设置 P4 样本环境变量后执行 `npm.cmd test`。浏览器测试需将 `$env:GOMOKU_PYTHON` 设为已安装 aiohttp 的 Python 路径，本机为 `E:/miniconda/python.exe`。运行 `npm.cmd run test:e2e` 或仅运行 `npm.cmd run test:e2e -- research.spec.ts`。

- 类型检查、生产构建通过。Vitest 33 项、Python 109 项、旧版 Node 15 项、Playwright 13 项通过。另核对首页暂停、继续、43 手终局、长按和重播。
- 本机 Chrome 检查 1920×1080、1440×900、1366×768 与 390×844，截图位于 `.test-data-frontend/p5/`。移动端为视口模拟。已验证档案筛选、逐局复盘、点击曲线选择棋步、历史案例及剔除超时配对。
- 在 1440×900 开发预览中连续触发 30 次滑块跳步，在动画帧中检查棋盘的正式手数标记，输入到首次观察到一致的 P50 为 14.1 ms，P95 为 17.8 ms。这项测量包含帧等待，未测量 GPU 呈现完成时间。
- 生产构建中 P5 模块约 609 kB，gzip 后约 206 kB，与原有 Three.js 模块均触发 Vite 体积提示。

## P6 全系统交互与视觉精修

本轮只调整 P1–P5 展示与导航，保留页面结构、数据来源、协议和冻结算法。没有新增框架或切换默认前端。验收材料保存在本机 `.test-data-frontend/p6/`，可打开 `index.html` 切换页面和视口。录屏 `P6-review.mp4` 为 Chrome 实际页面采集，1440×900，22.17 秒，无音轨。

### 审计与修正

| 范围 | 发现与处理 |
| --- | --- |
| 全局 | 首页和工作页原有两套品牌与导航，实验页还有独立高度。共用 Navigation、色彩变量、控件焦点与滚动条。页面在原位淡入 360 ms，普通反馈多为 140–220 ms。保留首页独立镜头。减少动态效果时关闭过渡并保留操作。 |
| P1 | 调整三维棋子的反射、接触阴影与落地回弹，开场镜头 2.85 秒，长按后的旋转跟随更紧。继续使用 43 手演示棋谱和 300 ms 手势门限。 |
| P2、P3 | 共用棋子细节和按实际像素比例绘制的阴影。落子后再描线，回合与结果用不同颜色。保留棋手登场和暂停追赶，调整 AI 思考反馈、空点预览、断线文案与弹窗焦点。 |
| P4 | 对阵名称和附加标识分层，棋谱标识与旧版链接移到左栏，单步前进有落子反馈。真实记录、推演和离线分析仍沿用原有来源标记。 |
| P5 | 改正手机上批次选择器与标签重叠。档案保留检索条件、开局和返回位置，案例保留正式手数。缺档、空筛选与请求异常分别提示。图表避免重复 resize，切换选中棋步时复用实例，仅首次展示播放曲线生长动画。 |
| 验收中修复 | 原转场让棋盘纵坐标短暂移动约 1 px，改为仅改变不透明度。统一动画名通过全局变量引用，避免样式模块改名后失效。录屏逐帧检查发现拖动时折线重复从头生长，修正后复测 30 次且复查了第二次录屏。 |

### 验收范围与实测

- Chrome 采集 11 个页面或详情视图，每项检查 1920×1080、1440×900、1366×768、390×844，共 88 张前后原图。对照页已逐一解码并核对宽度。另有观战、断线、重连、AI 思考、终局、加载和异常状态。移动端为模拟视口，未实测 Safari、Firefox 或实体手机。
- 第 23 局正式第 26 手的复盘页面高度在三个桌面视口分别从 1151、959、823 px 降到 1080、900、768 px。棋盘边长保持 714、534、402 px。长列表、复杂搜索详情和移动端保留纵向滚动。
- 生产预览 Playwright 18 项通过，包含 5 项 P6 新测试。真实裁判创建、观战、暂停与单步、终局复盘通过。人机使用真实对局认输、保存、复盘，另用确定性测试局面核对五连。实验分析经档案进复盘再返回、历史第 23 局正式第 32 手与手前第 31 手局面切换通过。异常测试主动模拟断网、空目录、读写失败并核对恢复。
- 严格类型检查、生产构建、Vitest 33 项、Python 109 项、旧版 Node 15 项通过。构建仍提示 Three.js 约 535 kB、研究模块约 611 kB，gzip 后分别约 133、206 kB，均为延迟加载。
- 1440×900 桌面 Chrome 开发预览，AMD Radeon 硬件 WebGL。首页 120 个连续 requestAnimationFrame 间隔约 119 次回调/秒，仅代表本次短采样。性能页 30 次滑块跳转从输入至动画帧首次观测棋盘手数匹配，P50 为 13.6 ms，P95 为 18.7 ms，最大 23.4 ms。未测 GPU 最终呈现延迟。
- 12 轮首页 → 竞技场 → 实验分析 → 性能分析，进入竞技场 1 条实况连接，退出 0 条。每轮回到性能页有 3 个画布、213 个事件监听器。请求垃圾回收后 JS 堆从 15,247 KiB 变到 17,920 KiB。短测不能排除长期增长，详见 `lifecycle.json`。
- 控制范围为本次实际可用档案。浏览器返回时保留最近 60 个历史项的滚动位置，刷新后仍可从 URL 恢复棋局、手数及有链接参数的筛选条件。未持久化私人导入文件。

### 本机复验

预览为 [首页](http://127.0.0.1:4185/)、[复盘案例](http://127.0.0.1:4185/analysis/tactics?tab=case&step=32) 和 [性能分析](http://127.0.0.1:4185/analysis/performance)。沿用 P5 两个启动命令，后端 --data 改用 `.test-data-frontend/p6-preview`。前端使用前文 P4 样本和 P5 Python 变量，依次执行 `npm.cmd run build`、`npm.cmd test`、`npm.cmd run test:e2e`。项目根目录执行 `E:/miniconda/python.exe -X utf8 -B -m unittest discover -s tests` 和 `node --test tests/test_replay.mjs`。

P6 到此停止，等待人工验收。
