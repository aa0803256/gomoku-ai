# 五子棋前端技术规范

本文件覆盖设计包 START.md 中冲突的技术选型。书法版 HTML 是首页的视觉和交互基准。新版使用真实 React 组件、Three.js 场景与 GSAP 时间线实现。

## P1 基础

- 用 React、React Router、TypeScript strict、Vite 和 npm，跟踪依赖锁文件。只注册已实现页面。组件样式用 CSS Modules，配色、字体、间距、布局宽度和交互时长用 CSS 自定义属性共享。
- 用 Zustand 管理 React 组件间共享的播放状态。逐帧位置、相机和动画时钟由场景单独维护。Arena、Tournament、Replay、Analytics 和 Preferences 随对应页面落地，共享通信层集中管理 HTTP 和 WebSocket。
- 用 Three.js 渲染 15×15 木棋盘、黑曜石和白瓷棋子。使用程序化纹理、PBR 材质、环境光、方向光和柔和接触阴影。独立渲染器接受镜头和棋谱状态，提供 Canvas 透视回退。P1 采用 Three.js 直接集成。React Three Fiber、Drei 由后续实际需求决定。
- 用 GSAP Timeline 组织开场、标题错峰入场、镜头、落子与回弹、算法图反馈。CSS Transition 处理交互反馈。常用节奏为微交互 120–200 ms、切换 200–350 ms、转场 350–600 ms、开场镜头 1.5–3 s。以原型为首页节奏依据，根据减少动态效果偏好降级，切页时释放渲染和动画资源。ScrollTrigger 和 Lucide React 按实际需要采用。
- P1 使用 Vitest 验证棋谱、时间线和手势，使用 Chrome DevTools Protocol 完成浏览器验证。P2a 起用 Playwright 和现有系统 Chrome 进行端到端与视觉回归，保留 Chrome DevTools Protocol 性能脚本。记录实测帧间隔及环境，桌面目标 60 FPS。浏览器和动效的时钟与裁判计时各自独立。

## P2–P4 工作页

使用类型化接口和运行时校验，集中管理 WebSocket 连接、增量、重连与清理。业务状态、绘制、播控分别维护。实际竞技场和复盘继续复用旧 Canvas 2D 坐标逻辑。后续随页面补充路由和状态、页面转场、棋手登场与详细搜索过程。搜索树可按复杂度用 SVG、Canvas 或 ECharts。

## P5 实验分析

使用 Apache ECharts，按需加载图表并统一主题。使用真实数据实现胜率矩阵、胜和负堆叠图、Elo、开局分组、决策耗时、搜索效率、消融比较和筛选联动。可信区间只在计算方法、样本和来源可说明时显示，缺失指标保持缺失。

## P6 展示与性能

完成演示模式、跨页资源释放与全局性能测试。P2–P6 的阶段范围和验收依据见 START.md 与仓库迁移记录。

## 现有系统边界

保留 Python 3.12+、C++17、aiohttp、asyncio、TCP Socket、WebSocket、JSON 与 JSON Lines、Canvas 2D、AI 多进程、已验收算法和参数。新旧入口可同时启动，默认入口及部署切换需另行确认。
