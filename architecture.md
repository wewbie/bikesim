# 架构与代码地图

> **适用范围**：找文件、加模块、改加载顺序、改配置/预设/UI/渲染入口。
> 行为语义见 [`simulation-model.md`](simulation-model.md)；
> 验证与度量见 [`testing-and-metrics.md`](testing-and-metrics.md)；
> 性能方案见 [`algorithm-optimization.md`](algorithm-optimization.md)。

## 运行形态

- 浏览器直接打开 `index.html`（`file://` 即可）。**无构建、无依赖、无测试框架。**
- `index.html` 只放面板 markup、CSS 链接、按依赖顺序排列的 `<script>`；
  **脚本顺序就是模块加载顺序**，`js/main.js` 必须最后。
- `index_3_8.html` 是重构前的单文件版本，只作为行为等价检查的参照，**日常不要改**。
- 自动验证只有 `tools/equiv/`（见 `testing-and-metrics.md`）。

## 文件地图

| 层 | 文件 | 内容 |
|---|---|---|
| 入口 | `index.html` | 左侧控制面板（所有 `id` 都被 JS 直接引用）、canvas、模块标签。面板最上面依次是：预设、速度滑条（`#simSpeed`）、运行 / 图层按钮；「Simulation」小节只剩地图缩放 |
| | `css/app.css` | 深色面板、监控图表样式；竖屏（`orientation: portrait` 且宽 ≤520px）时改为地图在上、面板在下滚动，统计行吸底；两半之间有拖拽条 `#splitBar`（`zoomPan.js`，改 CSS 变量 `--split`，占窗口高度 20–70%，双击复位 40%），横屏布局不变（导览模式 `html.tourOn` 不套用竖屏布局） |
| | `js/main.js` | 启动 + 主循环 `frame` |
| core | `js/core/util.js` | `TAU` `rand` `clamp` `len` `lerp` `normAngle` `rightOf` |
| | `js/core/config.js` | `cfg`（可调参数单一真源）、`cam`、`view`、`updateBikeGeom` |
| | `js/core/constants.js` | `ACCEL` `BRAKE` `WHEELBASE` `latAccAt()` `cornerSpeed()` 等物理常量 |
| | `js/core/state.js` | 跨模块可变状态：`sim`、`ui` |
| geometry | `js/geometry/approaches.js` | `inLat/outLat/armQ`、`sampleLat`、`laneLat`、`sampleExitGate`、`rebuildApproaches`/`APPS` |
| routing | `js/routing/route.js` | `buildRoute`：臂到臂路径（圆弧 fillet / 贝塞尔兜底） |
| | `js/routing/slipLane.js` | 渠化岛：`slipPts` `chaikin` `makeLane` `buildSlipRoute` `laneBlockedByRoad` |
| | `js/routing/turns.js` | `makeDefaultRow` `pickExit`（转向比例采样） |
| | `js/routing/routeChoice.js` | `laneFreeTime` `mainRouteCost` `laneCost` `chooseLane` |
| agents | `js/agents/Bike.js` | `class Bike`，`update()` 是核心（详见 `simulation-model.md`） |
| | `js/agents/Ped.js` | `class Ped` 与行人生成 |
| sim | `js/sim/spawner.js` | `demandState` `effRate` `initSpawners` `runSpawners` |
| | `js/sim/heat.js` | 冲突热力图（`heat` / `addHeat` / `rebuildHeatGrid`） |
| | `js/sim/grid.js` | 空间网格 `rebuildGrids` / `bikesNear` / `pedsNear` / `gridSyncBike` / `gridSyncPed`；放在 `state.js` 之后、所有使用者之前 |
| | `js/sim/conflicts.js` | 冲突协商 `negotiate` / `pathsCross` |
| | `js/sim/engine.js` | `reset` `geometryChanged` `step(dt)`：单步主流程 |
| signals | `js/signals/light.js` | `light`：green → yellow → allred → 下一相位 |
| render | `js/render/canvas.js` | canvas 尺寸、`dpr`、世界↔屏幕变换、点选 |
| | `js/render/scene.js` | `draw()`：道路、标线、热力图、路径、行人、车、灯 |
| ui | `js/ui/helpers.js` | `bindNum`（数字输入绑定，预设刷新用；可选第 4 参数 `{enc, dec, label}` 把它变成带换算的滑条，速度滑条用对数刻度） |
| | `js/ui/roads.js` `/` `turns.js` `/` `demand.js` `/` `slipLanes.js` | 各动态行编辑器 |
| | `js/ui/controls.js` `/` `zoomPan.js` | 复选框/相位/切换按钮、缩放平移与快捷键、触屏单指平移 / 双指缩放（`touch` 事件）、竖屏地图/面板拖拽分界 |
| app | `js/app/builtinPresets.js` | `BS.BUILTIN_PRESETS`：随站点发布的内置预设（数组 `{name, roads, cfg}`，格式同 Save 输出，可直接粘贴）。加内置预设只改这个文件
| | `js/app/presets.js` | `snapshotCfg` / `applySnapshot`，localStorage key `bikeSimPresets_v1`；下拉框分 "Built-in" / "My scenarios" 两组，内置的不可覆盖、不可删除 |
| | `js/app/monitor.js` | `makeTimeChart`、`clearedSeries`、`rateSeries`、`drawMonitors` |
| tour | `tour.html` + `js/tour/tour.js` | 60 秒功能导览：`tour.html` 跳转到 `index.html?tour=1`；`js/tour/tour.js` 仅当 URL 带 `?tour` 时激活——从预设 `6-55-3-real-3` 出发按 8 个场景播放，一直循环。普通 `index.html` 完全不受影响。冒烟检查：`node tools/tour/smoke.mjs` |
| | └ 导视结构（2026-12-09，见 `tour.js` 头注释） | ① **面板焦点**：每个 `h2` 小节被包进 `.tourSec`（导览启动时一次性包裹，行编辑器仍在盒内重建）；面板 3D 转向观众，非主题小节压暗，主题小节抬升为带编号的卡片（`spot()`）。② **引线**：全窗口 SVG `#tourLink`，从字幕编号连到卡片（`leader()`）。③ **地图标注**：`#tourMarks` 与地图同平面、单独立起；每个场景的 `marks()` 返回 `{x, y, t, c}`（世界坐标），可用 `follow()` 让相机跟随（`drawMarks()`）。④ **地图舞台**：地图绕 X 轴后仰成桌面，每个场景开始时摆动一次（`loop()` 里的 `tilt` / `--tourTilt`）。场景 3 会把 `sim.time` 拨到激增前 8 秒（循环每轮重置场景，否则永远看不到 144 辆/分的激增）。 |
| tools | `tools/equiv/` | 行为等价检查（`prelude.js` / `driver.js` / `run.mjs`） |
| | `tools/watch/` | 直接观察拥堵：无头 Edge 跑真实页面，输出带标记的拼图 PNG（`run.mjs` / `driver.js`） |
| | `tools/diag/stops.mjs` | 按"谁在压着它"给停车分类的统计；辅助排查，不作验收 |
| | `tools/bench/run.mjs` | 无头基准：计时 / `--compare` 逐位对比 / `--verify` 网格审计 |
| | `tools/migrate.mjs` | 一次性拆分脚本。**不要重跑**，会覆盖 `js/` 与 `index.html` |

## 模块约定

- 每个模块是 `(function (BS) { "use strict"; ... })(window.BikeSim = window.BikeSim || {});`。
- 开头从 `BS` 解构依赖，结尾把对外的名字挂回 `BS`；模块间不共享私有 `let`。
- 多个模块都要重新赋值的状态必须放在 `sim` / `ui` / `heat` / `cfg` / `view` 的字段上
  （模块不能重绑定别人的绑定）。例如 `bikes` → `sim.bikes`，`simTime` → `sim.time`。
- 加新模块：在 `index.html` 里按依赖顺序加 `<script>`，`js/main.js` 永远最后。
- 加载顺序只由 `<script>` 决定，**不要用** `window` 上的临时全局变量绕过依赖。

## 状态容器

| 容器 | 内容 |
|---|---|
| `sim` | `bikes`、`peds`、`cleared`、`time`、`clearedHist`、`nextId`、`wwCrossings/wwContacts/wwWhy`、`spawners`、`pedAcc` |
| `ui` | 选中车、画线状态、`laneDraw` |
| `heat` | `cells`、`peak` |
| `cfg` | 所有可调参数（含 `cfg.wheelbase`、`cfg.spawnDist` 等派生值） |
| `view` | `pxRatio`、`wpx`、`hpx`、`scale` |
| `cam` | `zoom`、`x`、`y` |

## 配置与预设

- `cfg` 是所有可调参数的单一真源；模块**运行时读取**它，改动立即生效。
- `cfg.wheelbase` 由 `updateBikeGeom()` 从 `cfg.bikeLen` 派生，不要手改。
- 预设：`snapshotCfg()` 与 `applySnapshot()`（`js/app/presets.js`）必须同步。
  **加新参数时两处都要改**，否则预设不会保存它；旧字段兼容（`roadHalfWidths`、`strictRoutes`）
  写在 `applySnapshot()` 里。
- `cfg.lightsOn` / `cfg.actuated` 默认 `true`，HTML 复选框初始未勾选，靠启动时的 `syncLightsBtn()` 同步。

## 主循环与启动

- 启动顺序（`js/main.js`）：`rebuildApproaches` → 生成默认转向行 → 各 UI 行 → `validateSlipLanes`
  → `initSpawners` → `resize` → `syncLightsBtn` → `loadPreset(DEFAULT_PRESET)`（页面默认场景，
  在 `builtinPresets.js` 里改名；`?tour=1` 时跳过）→ `requestAnimationFrame(frame)`。
  所以「默认场景」不再是 `cfg` 里的 4 路路口；`tools/equiv` 的 `default` 场景会因此在起步就与
  `index_3_8.html` 分歧。
- `frame(now)`：真实 dt 截断到 ≤0.05 s，乘 `cfg.simSpeed`，切成 ≤0.033 s 的子步逐个 `step`；
  然后 `draw()`、按需 `drawMonitors()`，最后刷新面板统计文本。

## 常见改动入口

| 想改什么 | 从这里入手 |
|---|---|
| 邻居/近邻查询 | `js/sim/grid.js`；规则见 `algorithm-optimization.md` §11.3（移动后必须同步） |
| 性能对比、逐位回归 | `node tools/bench/run.mjs`，用法见 `testing-and-metrics.md` |
| 道路角度/宽度 | `cfg.roadAngles/roadInW/roadOutW` + `rebuildApproaches()` + `js/ui/roads.js` |
| 路径形状 | `js/routing/route.js` |
| 渠化岛 | `js/routing/slipLane.js` + `js/ui/slipLanes.js` |
| 信号相位/配时 | `js/signals/light.js` + `js/ui/controls.js` |
| 需求/生成 | `js/sim/spawner.js` + `js/ui/demand.js` |
| 骑行者行为 | `js/agents/Bike.js`（先读 `simulation-model.md`） |
| 新增可调参数 | `cfg` + `index.html` 输入 + `bindNum` + `snapshotCfg`/`applySnapshot` |
| 新增模块 | `index.html` 里按依赖顺序加标签，IIFE 包装，挂回 `BS` |

## 已知的绕行写法

`js/ui/roads.js` 里的 `function rebuildPhaseRows(...args) { return BS.rebuildPhaseRows(...args); }`
是迁移工具为解决模块循环依赖（roads ↔ controls）生成的"晚绑定"包装，调用时走 `BS` 查最新函数。
不要模仿这种写法，新代码应通过加载顺序解决依赖。
