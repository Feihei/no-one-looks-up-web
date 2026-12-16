# 即使独自漫步你也很少看天 — Web 版

<a id="zh" name="zh"></a>

[English version ↓](#english) · *No One Looks Up Even Alone*（简称 **No One**）· Three.js + TypeScript

## 序

> 向晚意不适，驱车登古原。夕阳无限好，只是近黄昏。 ————李商隐《乐游原》

我小时候晚饭后喜欢四处散步，看黄昏的天空被各种景物裁剪出来的形状，直到天色暗下。

多年后，这看似日常的喜好却变得难以实现————日常的傍晚变成了下班后在城市的喧嚣中的行色匆匆，还要不时低头看信息，即使假日的傍晚有幸散散步，却难逃阴雨和雾霾。

我希望有一个永不结束的黄昏，在里面可以无尽随意的散步，这便是这个游戏的由来。

黄昏，一条没有名字的街。你唯一被要求做的事，是抬头。

这是同一款游戏的浏览器 / 安卓版本。Steam（PC）版是 Rust + Bevy 写的 [`no-one-looks-up`](https://github.com/Feihei/no-one-looks-up)，两边共用同一份设计文档，玩法逻辑各写一份（见 [`docs/adr-0001-web-build.md`](docs/adr-0001-web-build.md)）。

## 关于

这是一个第一人称散步游戏。地图 0.8 km × 0.8 km，随机生成，时间锁在日落前的黄金时刻。没有任务、没有敌人、没有失败，也没有终点——走完一圈，你可以继续走，或者换一个 seed 重新开始。

真正定义它的是视角。仰角只能在 22.55°–60° 之间（横向还能偏 ±10°），所以你看到的城市只有上半截：檐口、女儿墙、屋顶水塔、电线横担、被枝叶剪碎的树冠，以及它们背后那片一直在变的天空。地面不在画面里，所以街道不是用来「通过」的，它只是让你慢慢走过去。

天空是物理散射算出来的，不是一张 HDRI：球面行星上的 Rayleigh / Mie 单次散射烘成一张 512×256 的等距柱状 LUT，再叠一层臭氧（Chappuis 带）——2.6° 的阳光横穿臭氧层几百公里，绿光掉一半，剩下低空红、中空品红、天顶蓝紫。太阳落在离地平线 2.6° 的位置，是掠射光，只在立面上留一道暖边；墙是黄昏档反照率，所以楼体读成剪影，亮的是自发光窗。天空下压着一层自研体积云（Perlin-Worley 形状 + Worley fBm 倍频 + Hillaire 三段多重散射），半分辨率 march、全分辨率合成。

世界由 seed 决定：同一个 seed，同一座城，逐位一致（bit-exact）——在这份构建内部。两端的 RNG 不同（Rust 是 ChaCha12，Web 是 sfc32），所以同一个 seed 在两端是两座不同的城；跨端共享的是设计，不是数据。

四季、探索计数（走过 50 m 一格，走满 256 格算走完）、小地图，这些 Steam 版也有，两边是同一套设计。这一版多的是触屏摇杆与陀螺仪抬头（手机上一秒进入）、安卓包，以及行走中用 `1`–`4` 直接换季（Steam 端的季节开局定死，途中不许改）。少的是星星、月亮、远山、卷云——那些还在 Bevy 端，Web 端没做。云量目前固定 0.5，动态天气还没接进游戏。

## 操作

桌面：

| 键 | 作用 |
|---|---|
| `W` / `S` | 前进 / 后退 |
| `A` / `D` | 左转 / 右转（60°/s） |
| 鼠标 | 只控制俯仰（22.55°–60°），不改变朝向 |
| `E` / `Q` | 加速 / 减速（2.0–5.0 m/s，步进 0.1） |
| `M` | 小地图开关 |
| `1`–`4` | 换季（开发快捷键，游戏中直接生效） |

手机（按**主指针**判定 `(pointer: coarse)`，带触摸屏的笔记本仍算桌面）：

| 手势 | 作用 |
|---|---|
| 左半屏摇杆 | 上下走 / 左右转（没有平移） |
| 右半屏拖拽 | 抬头（0.12°/px） |
| 右下角按钮 | 加速 / 减速、陀螺仪抬头、小地图 |

主菜单：填种子 → 开始行走（新开局用默认的夏；行走中按 `1`–`4` 换季）。存档自动写进 localStorage，关掉页面也还在。

## 它怎么运转

**世界。** 开局由 seed 一次性生成：地图被剖成 16 × 16 个 50 m 格，每格分配一种用途（老城 / 城中村 / 公寓 / 厂房 / 广场 / 树林），街道因此成为「负形」——不是画出来的路，而是街区之间剩下的缝。内部格点做 ±4 m 的确定性扰动（边界与环路中线钉死），街区边界随之错位。街区内部再切一级巷道（ADR-0008）：城中村 13 m 间距 / 2.4–3.2 m 宽，老城 24 m / 3.5–5.0 m；巷子贯穿地块全深、两端落在街上形成 T 形巷口，然后按「一个开放面一排、墙挨墙」在子地块上排房——相向的两排各占一半进深，在地块中线相接，谁也不许压过谁。

**碰撞。** 没有物理引擎。街区（细分后是子地块）就是一个不可见的凸棱柱，玩家是运动学的圆（半径 0.35 m），行走时对凸多边形做包含测试并沿最浅穿透轴推出。子地块的凸棱柱由耳切三角化得到，否则巷子走不进去。

**树。** 骨架是确定性的分枝生长结果（纯数据，可 headless 断言）：树枝烘成锥形管，叶簇烘成 alpha 卡片（2 × 2 图集，每张 46 片叶 + 实心核心），每个叶簇交叉 6 张卡片（画质档降到 4 / 2 张）——交叉是为了从下往上也能看见，因为这个游戏的视角就是抬头看树冠。三个物种（塔形杨、行道树、宽叶）× 4 个变体，一共 12 次烘焙，其余全是实例化。季节改两样东西：叶密度（几何塌缩，冬季是 0，枝干独自撑起树）和叶色。表里第三个数是摆动强度——Rust 端有树的摆动 shader，Web 端还没接线。换季时叶几何按 3 ms/帧的预算分帧重烘并缓存，颜色立刻变、树冠在后面几帧里慢慢稀下去。

**建筑。** 四种风格各有自己的开间与层高（老城 / 城中村 2.0 m 开间 / 3.0 m 层高，公寓 3.3 m，厂房 6.0 m）。立面贴图在运行时用 canvas 烘（512 px，1 张 = 4 开间 × 4 层），配三档 wear（墙变暗、积垢、亮灯率递减）；albedo 与 emissive 分开烘，emissive 是黑底只画亮窗，所以墙保持黄昏的暗、窗自己发光。屋顶按风格分形态：老城双坡，公寓、城中村与厂房都是 0.25 m 薄墙女儿墙围出的平顶（厂房在这版 Web 上刻意不跟 Bevy 的锯齿走，改成平顶 + 贴着女儿墙站的冷却塔 / 钢架 / 烟囱 / 通风口）；屋顶的 tint 永远暗于自己的墙，否则楼顶和墙糊成一体。

**天空与云。** 五段离屏管线：大气 LUT（512×256 单次散射 + 64×1 太阳透射率）→ 体积云（半分辨率 march，密度 = 周期噪声体 × 天气图 × 高度梯度，六采样光锥 + Hillaire 三段多重散射）→ 合成（几何按**满分辨率覆盖率**与天空 / 云相加，剪影边缘因此是干净的）→ 时域 resolve（上一帧 view-projection 重投影 + 3×3 clamp + 0.5 混合）→ 一次 sRGB 编码进画布。色调映射是保色相版 ACES：峰值通道带色相、亮度按逐通道 luma 对齐，所以暖橙不会在最后一公里滑成黄。天空 LUT 同时被 PMREM 预滤成环境贴图点亮街道——街道因此由黄昏天空本身照亮。

**街上的东西。** 电线杆带横担（挂高 6.6 m）、短灯臂与伸到路心的长灯臂（灯头离地 7.5 / 7.1 m），沿街电线是朝向相机的条带而不是 GL 线（恒定 1 设备像素的线在走动时会跳）。跨街层挂在相向的两条路边上：跨街落线 + 防护棚，任何挂在路面上方的东西最低点 ≥ 3.5 m，这是硬规则。

## 技术

| 项 | 值 |
|---|---|
| 引擎 | Three.js r0.187 + WebGL2 + Vite |
| 语言 | TypeScript（strict 全开） |
| 地图 | 0.8 km × 0.8 km，16 × 16 格，格边 50 m；生成一次，全城合批 |
| 视高 | 1.65 m；无跳跃、无奔跑、无 FOV 变化 |
| 步速 | 2.0–5.0 m/s（默认 3.0），加速 8 m/s²，60°/s 转身 |
| 视角 | 仰角 22.55°–60°，横向 ±10° |
| 后期 | 保色相 ACES、曝光 1.5、时域 resolve、aerial perspective |
| 画质档 | low / medium / high（march 20 / 32 / 56 步，march 分辨率 0.34 / 0.42 / 0.5，像素比 1 / 1.25 / 1.5） |
| 平台 | 桌面浏览器 + Android（Capacitor 外壳，同一份 `dist/`） |
| 测试 | 155 个 vitest，19 个文件 |

确定性是硬约束：世界生成走独立的 sfc32 流，两级路网、跨街层各走自己的流，动一处不会打乱另一处。因为两端 RNG 不同，断言一律是**关系型**的（"这条边两端度数 ≥ 1"），不是数值型的。

## 构建与运行

```bash
npm install
npm run dev        # http://localhost:5173
```

> **Windows（PowerShell）**：`npm` 在默认执行策略下被拦（"无法加载文件 npm.ps1，因为在此系统上禁止运行脚本"）。
> 改用 `npm.cmd install` / `npm.cmd run dev`，或者给当前用户放开脚本执行：
> `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`。

其他脚本：

| 命令 | 作用 |
|------|------|
| `npm run dev` | 开发服务器（HMR） |
| `npm run build` | 类型检查 + 打包到 `dist/` |
| `npm run preview` | 预览打包结果 |
| `npm run test` | vitest（`src/core` 每个模块一份，断言从 Rust 侧搬过来） |

### 调试参数

游戏页读 URL 参数，方便截图与排查：

| 参数 | 含义 |
|------|------|
| `?seed=123` | 世界种子（菜单里也能填） |
| `?pitch=45` | 初始仰角（度） |
| `?yaw=180` | 初始朝向（度） |
| `?at=160.7,88` | 初始坐标（跳过出生点） |
| `?quality=low\|medium\|high` | 强制画质档（默认按设备自动判断） |
| `?debug=1` | 挂 `window.game` 给截图脚本用 |
| `?lab=1` | 天空实验室（美术回归用，独立入口） |

### 美术回归截图

改完云 / 天空参数后截图对比：

```bash
node tools/cdp-shot.mjs                       # 实验室页 -> .tmp/shot.png
node tools/game-shot.mjs .tmp/game.png 8000 7  # 游戏页（种子 7）-> .tmp/game.png
```

两个脚本都用 DevTools 协议驱动一个常驻的 Edge（`tools/edge-cdp.mjs`），需要时自己起、用完复用，不用再手动先开浏览器。它们默认连 `http://localhost:5173/`，端口不同就改 `LAB_URL` / `GAME_URL`。

常用环境变量：

| 变量 | 作用 |
|------|------|
| `GAME_URL` / `LAB_URL` | 页面地址（默认 `http://localhost:5173/`） |
| `SHOT_OUT` | 实验室页的输出路径 |
| `SHOT_WAIT` | 实验室页的等待毫秒数（默认 6000） |
| `SHOT_PROBE` | 截图前在页面里求值的表达式（实验室页） |
| `EVAL` / `EVAL_WAIT` | 游戏页截图前在页面里求值的表达式 |
| `SHOT_CLIP` | 裁剪区 `x,y,w,h`（游戏页） |
| `TOUCH=1` | 打开触摸模拟，顺带验证摇杆路径 |

另有几个量化工具，用法见 [`AGENTS.md`](AGENTS.md)：`rim-probe`（剪影亮边）、`wall-probe`（墙面亮度比值）、`sky-seam`（天空等仰角环）、`sky-hue`（天空色相柱）、`props-shot`（挂件取景）、`world-map`（俯视图）。

## 打包与发布

```bash
npm run build          # -> dist/
```

`dist/` 是纯静态目录，直接丢到任何静态托管上就能玩（itch.io 网页版、GitHub Pages、自己的 Nginx）。没有后端：世界由种子在浏览器里生成，存档在 localStorage 里，**不跨端**（Rust 端的存档是 serde 二进制）。

## 安卓（Capacitor）

安卓包是同一份 `dist/` 的外壳，代码完全一样。需要本机装好：

- JDK 17（`java -version` 能看到）
- Android SDK + `ANDROID_HOME` 环境变量（`%LOCALAPPDATA%\Android\Sdk`）

```bash
npm run android:sync   # build + cap sync android（把 dist/ 拷进原生工程）
npm run android:open   # 用 Android Studio 打开原生工程
npm run android:run    # build + 同步 + 装到已连接的设备上跑
```

`android/` 目录已经在仓库里，Gradle 依赖会在第一次同步时下载。第一次出包要在 Android Studio 里 Build → Generate Signed Bundle / APK（TapTap 要的是 AAB）。

应用 id `com.noone.looksup`，竖屏锁定（抬头看天的画面在竖屏里更满）。

## 项目结构

```
src/core/     纯 TS，无 three.js：RNG、布局图、细分、放置、碰撞、季节、存档、玩家、树形、街具、跨街层
src/render/   three.js：立面贴图、街区几何、instanced 树与街具、天空 / 云 / 时域管线
src/game/     玩法：菜单、行走、触屏、陀螺仪、画质档、HUD 与小地图
src/lab/      天空实验室（美术工具，独立入口）
tools/        CDP 截图脚本（游戏页 / 实验室页）+ 常驻 Edge 的启动与连接
android/      Capacitor 原生工程
```

`src/core` 里每个 Rust 模块都有一份 vitest，断言从 Rust 侧原样搬过来；因为两端的 RNG 不同（Rust 是 ChaCha12，Web 是 sfc32），断言一律是关系型的而不是数值型的。

## 设计文档

| 文档 | 内容 |
|------|------|
| [`AGENTS.md`](AGENTS.md) | 代理工作守则：硬性约束、验证手法、已知的坑 |
| [`docs/architecture.md`](docs/architecture.md) | 总体架构：层职责、世界生成管线、渲染五段管线 |
| [`docs/adr-0001-web-build.md`](docs/adr-0001-web-build.md) | Web 版技术选型 ADR |
| [`docs/progress-2026-11-24.md`](docs/progress-2026-11-24.md) | 最近一轮渲染修复交接 + 剩余 backlog |

## 状态

| 部分 | 内容 | 状态 |
|------|------|------|
| 世界 | 两级路网（巷道 + 子地块排房）、负形街道、碰撞 | 完成 |
| 城市模型 | 四种立面风格、按风格的屋顶形态、墙面挂件、跨街层 | 完成 |
| 天空 | 大气 LUT + 臭氧层、体积云、时域 resolve、保色相 ACES | 完成 |
| 玩法 | 行走、速度档、四季、探索计数、小地图、自动存档 | 完成 |
| 平台 | 浏览器、触屏 / 陀螺仪、安卓（Capacitor） | 完成 |
| 美术工具 | 天空实验室、CDP 截图与量化脚本 | 完成 |
| 声音 | 脚步 / 风 / 鸟鸣 / 配乐 | 未开始 |
| 动态天气 | 云量驱动 + 环境图重烘节流 | 未开始（cover 仍固定 0.5） |
| 星月与远山 | 星星、月亮、远山、卷云 | 未移植（Bevy 端已有） |

## 已知差异（相对 Bevy 版）

- 同一 seed 在两端生成的世界**不逐位一致**（RNG 不同 + 街道净空判据的两条修正规则，见 ADR）；
- 存档不跨端；
- 跨街层（`overhead.rs`）已移植，但**配对方式不同**：Rust 按合并后的图边（left/right block），Web 的图边是 50 m 格边，改用共享格边的 key 配对；两侧杆位按沿街排名配对（下标 zip 在反向走向下会配出 25 m 大斜线）；防护棚立柱相对各自的 inset 计算退让带；跨街线多一条"沿街偏斜 ≤ 12 m"的规则；
- Web 端全城一次生成、合并成几个大 mesh，没有 Rust 端的 chunk 流式加载；
- 没有云影（Bevy 端也没有）；
- 没有暂停菜单（`Esc` 未接线）、没有主菜单外的存档槽位选择。

---

<a id="english" name="english"></a>

# No One Looks Up Even Alone — Web

[中文版（Chinese） ↑](#zh)

*No One* · Three.js + TypeScript.

> Pitch is clamped to 22.55°–60°. The bottom edge of the frame just grazes the horizon, so the ground never enters the view.

## Preface

> Toward evening, ill at ease, I drove up onto the old plain.<br>
> The setting sun is beautiful without limit —<br>
> only that it is so near to dusk.<br>
> — Li Shangyin, *Leyou Plain*

As a child I liked to wander after dinner, watching the dusk sky get cut into shapes by whatever stood between it and me, until the light went.

Years later that ordinary-seeming pleasure became hard to reach. The evening turned into a hurried walk home through the noise of the city, head down every few minutes to check a screen; and on the rare holiday evening with time to walk, there was rain, or smog, or both.

I wanted a dusk that never ends, and a street to walk in for as long as I liked. That is where this game comes from.

Dusk, an unnamed street, and the only thing you are asked to do is look up.

This is the browser / Android build of that same game. The Steam (PC) build is [`no-one-looks-up`](https://github.com/Feihei/no-one-looks-up), written in Rust on Bevy; the two share the same design documents and write the gameplay logic separately (see [`docs/adr-0001-web-build.md`](docs/adr-0001-web-build.md)).

## About

A first-person walking game. The map is 0.8 km × 0.8 km, procedurally generated, and the clock is frozen at golden hour. No objectives, no enemies, no failure, no finish line — when you have walked the whole thing you can keep walking, or start over with a different seed.

What actually defines it is the camera. Pitch only exists between 22.55° and 60° (with ±10° of sideways glance), so you see the upper half of the city and nothing else: eaves, parapets, rooftop water tanks, crossarms and overhead wires, tree crowns cut into lace by their own leaves, and the sky changing behind all of it. The ground is never in frame, so the street is not something you "get through" — it is just what you walk along.

The sky is physically scattered, not an HDRI. Rayleigh / Mie single scattering on a spherical planet is baked into a 512 × 256 equirectangular LUT, with an ozone layer (Chappuis band) on top: sunlight at 2.6° crossing a few hundred kilometres of ozone loses half its green, leaving orange low down, magenta through the middle and blue-violet at the zenith. The sun sits 2.6° above the horizon, a grazing light that puts a warm rim on the facades and nothing else; the walls are dusk-dark, so the buildings read as silhouettes and the lit windows are what glow. Under the sky lies a self-made volumetric cloud deck (Perlin-Worley shape, Worley fBm octaves, Hillaire three-band multiple scattering), marched at half resolution and composited at full resolution.

The world is a seed. Same seed, same city, bit-exact — within this build. The two builds use different RNGs (ChaCha12 in Rust, sfc32 on the web), so one seed is two different cities; what crosses between them is the design, not the data.

This build has a few things the Steam build does not: a thumb stick plus gyroscope look for phones (so the game is playable a second after the page opens), an Android build, and the `1`–`4` season switch that works mid-walk (on Steam the season is fixed when the run starts and cannot change). Seasons, the exploration counter (one 50 m cell at a time; 256 cells makes a finished walk) and the minimap exist on both sides — the same design, twice. It is also missing a few: stars, the moon, distant hills and cirrus are still only on the Bevy side. Cloud cover is fixed at 0.5 for now — dynamic weather is not wired into the game yet.

## Controls

Desktop:

| Key | Action |
|---|---|
| `W` / `S` | Walk forward / back |
| `A` / `D` | Turn left / right (60°/s) |
| Mouse | Pitch only (22.55°–60°); does not steer |
| `E` / `Q` | Faster / slower (2.0–5.0 m/s, steps of 0.1) |
| `M` | Toggle the minimap |
| `1`–`4` | Switch season (developer shortcut; takes effect mid-walk) |

Phone (detected by the **primary pointer** `(pointer: coarse)`; a laptop with a touchscreen still counts as desktop):

| Gesture | Action |
|---|---|
| Left-half thumb stick | Walk / turn (there is no strafing) |
| Right-half drag | Look up (0.12°/px) |
| Bottom-right buttons | Faster / slower, gyroscope look, minimap |

Main menu: type a seed → start walking (a fresh walk uses the default summer; `1`–`4` swaps the season mid-walk). The save is written to localStorage automatically and survives closing the page.

## How it works

**The world.** One seed builds it all at startup: the map is partitioned into 16 × 16 cells of 50 m, each assigned a use (old town / urban village / apartments / factory / plaza / grove), which makes the streets *negative space* — not drawn roads, but what is left between blocks. Interior grid points are displaced by a deterministic ±4 m (the border and the ring road's centreline stay pinned), so block edges fall out of alignment. Blocks are then cut a second time (ADR-0008): the urban village gets lanes every 13 m at 2.4–3.2 m wide, the old town every 24 m at 3.5–5.0 m; a lane runs the full depth of its block and lands on a street at both ends, making a T-junction. Houses are placed on the sub-plots by "one open face, one row, walls touching": two rows facing each other each take half the depth and meet on the block's centre line — neither may push past it.

**Collision.** There is no physics engine. A block (a sub-plot, once subdivided) *is* an invisible convex prism; the player is a kinematic circle of 0.35 m radius, and walking means a point-in-convex-polygon test followed by a push along the shallowest penetration axis. The sub-plot prisms come from an ear-clipping triangulation, otherwise the lanes would not be walkable.

**Trees.** The skeleton is a deterministic branching result (pure data, assertable headless): branches bake into tapered tubes, leaf clusters into alpha cards (a 2 × 2 atlas of sprigs, 46 leaves plus a solid core each), and every cluster is drawn with six crossed cards — the crossing keeps the leaves visible from below, because the view of this game is looking up into the crown (the quality tiers drop that to four and two cards). Three species (columnar aspen, street tree, broadleaf) × four variants = twelve bakes; everything else is instancing. A season changes two things: leaf density (a geometry collapse — winter is 0, and the branch skeleton carries the tree) and foliage tint. The third number in the table is the sway strength; the Rust build has a tree-sway shader, the web build has not wired it up yet. Swapping seasons re-bakes the leaf geometry on a 3 ms/frame budget and caches it, so the colour lands at once and the crowns thin out over the next few frames.

**Buildings.** Each style has its own bay and floor height (old town / urban village: 2.0 m bays, 3.0 m floors; apartments: 3.3 m; factory: 6.0 m). The facade texture is baked on a canvas at runtime (512 px; one tile = four bays × four floors) with three wear levels (wall darker, grime deeper, fewer lit panes). Albedo and emissive are baked separately — the emissive map is black with only the lit windows painted, so the walls stay dusk-dark and the windows glow on their own. Roofs follow the style: a gable for the old town, and a 0.25 m thin-wall parapet ring around a flat deck for apartments, the urban village and the factory. The factory is flat on purpose here — a deliberate divergence from the Bevy build's sawtooth — and its skyline is made by the plant standing just inside the curb: cooling towers, a steel rack, a stack and vents. A roof's tint is always darker than its own wall, or roof and wall merge into one shape.

**Sky and clouds.** Five offscreen passes: the atmosphere LUT (512 × 256 single scattering + a 64 × 1 sun transmittance strip) → the volumetric clouds (a half-resolution march, density = periodic noise volume × weather map × height gradient, six light-cone samples and Hillaire three-band multiple scattering) → the composite (geometry added to sky / cloud through **full-resolution coverage**, which is what keeps the silhouette edges clean) → the temporal resolve (last frame's view-projection reprojection, 3×3 clamp, 0.5 blend) → a single sRGB encode into the canvas. The tonemap is a hue-preserving ACES: the peak channel carries the hue and the brightness is aligned to the per-channel luma, so the warm orange does not slide to yellow at the last mile. The same sky LUT is prefiltered into an environment map, so the street is lit by the dusk sky itself.

**What is on the street.** Utility poles carry crossarms (at 6.6 m), a short lamp bracket and a long one reaching over the roadway (lamp heads at 7.5 / 7.1 m). The wires along the street are camera-facing ribbons rather than GL lines, which sit at a fixed one device pixel and jump between pixel rows while you walk. The cross-street layer hangs between two facing streets: drop cables and construction gantries, and anything above the roadway must clear 3.5 m — a hard rule.

## Tech

| Item | Value |
|---|---|
| **Engine** | Three.js r0.187 + WebGL2 + Vite |
| **Language** | TypeScript, all strict flags on |
| **Map** | 0.8 km × 0.8 km, 16 × 16 cells of 50 m; generated once, whole city merged |
| **Eye height** | 1.65 m; no jump, no sprint, no FOV change |
| **Walk speed** | 2.0–5.0 m/s (3.0 default), 8 m/s² acceleration, 60°/s turn |
| **View** | Pitch 22.55°–60°, ±10° sideways |
| **Post** | Hue-preserving ACES, exposure 1.5, temporal resolve, aerial perspective |
| **Quality tiers** | low / medium / high (march 20 / 32 / 56 steps, march resolution 0.34 / 0.42 / 0.5, pixel ratio 1 / 1.25 / 1.5) |
| **Platforms** | Desktop browsers + Android (a Capacitor shell around the same `dist/`) |
| **Tests** | 155 vitest cases across 19 files |

Determinism is a hard constraint: world generation runs on its own sfc32 stream, and the lane pass and the overhead layer each have theirs, so moving one never disturbs another. Because the two builds use different RNGs, assertions are *relational* ("both ends of this edge have degree ≥ 1"), never numeric.

## Build and run

```bash
npm install
npm run dev        # http://localhost:5173
```

> **Windows (PowerShell)**: `npm` is blocked by the default execution policy ("npm.ps1 cannot be loaded because running scripts is disabled on this system").
> Use `npm.cmd install` / `npm.cmd run dev` instead, or open scripts up for the current user:
> `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

Other scripts:

| Command | What it does |
|---|---|
| `npm run dev` | Dev server (HMR) |
| `npm run build` | Type-check + bundle to `dist/` |
| `npm run preview` | Preview the bundle |
| `npm run test` | vitest (one file per `src/core` module, assertions carried over from the Rust side) |

### Debug parameters

The game page reads URL parameters, which makes screenshots and triage easy:

| Parameter | Meaning |
|---|---|
| `?seed=123` | World seed (also settable in the menu) |
| `?pitch=45` | Initial pitch (degrees) |
| `?yaw=180` | Initial facing (degrees) |
| `?at=160.7,88` | Initial position (skips the spawn point) |
| `?quality=low\|medium\|high` | Force a quality tier (auto-detected by default) |
| `?debug=1` | Expose `window.game` for the screenshot scripts |
| `?lab=1` | The sky lab (an art-regression tool on its own entry point) |

### Art regression screenshots

After changing a cloud or sky parameter, compare screenshots:

```bash
node tools/cdp-shot.mjs                       # lab page -> .tmp/shot.png
node tools/game-shot.mjs .tmp/game.png 8000 7  # game page (seed 7) -> .tmp/game.png
```

Both scripts drive a resident Edge over the DevTools protocol (`tools/edge-cdp.mjs`): they start it when needed and reuse it afterwards, so there is no browser to open by hand first. They default to `http://localhost:5173/`; change `LAB_URL` / `GAME_URL` for another port.

Common environment variables:

| Variable | Effect |
|---|---|
| `GAME_URL` / `LAB_URL` | Page address (default `http://localhost:5173/`) |
| `SHOT_OUT` | Output path for the lab page |
| `SHOT_WAIT` | Wait before the lab-page shot (default 6000 ms) |
| `SHOT_PROBE` | Expression evaluated on the page before the lab-page shot |
| `EVAL` / `EVAL_WAIT` | Expression evaluated on the page before the game-page shot |
| `SHOT_CLIP` | Clip rectangle `x,y,w,h` (game page) |
| `TOUCH=1` | Turn on touch emulation, which also exercises the stick path |

A few measurement tools live alongside them; see [`AGENTS.md`](AGENTS.md) for usage: `rim-probe` (bright rims on a silhouette), `wall-probe` (wall brightness ratios), `sky-seam` (equal-elevation rings in the sky), `sky-hue` (sky hue columns), `props-shot` (framing for facade props) and `world-map` (top-down map).

## Build and publish

```bash
npm run build          # -> dist/
```

`dist/` is a plain static directory: drop it on any static host and it runs (itch.io's web build, GitHub Pages, your own Nginx). There is no backend — the world is generated in the browser from a seed, and the save lives in localStorage, so it does **not** cross platforms (the Rust build's save is serde binary).

## Android (Capacitor)

The Android package is a shell around the same `dist/`; the code is identical. You need:

- JDK 17 (`java -version` should show it)
- The Android SDK and an `ANDROID_HOME` environment variable (`%LOCALAPPDATA%\Android\Sdk`)

```bash
npm run android:sync   # build + cap sync android (copies dist/ into the native project)
npm run android:open   # open the native project in Android Studio
npm run android:run    # build + sync + install on a connected device
```

The `android/` directory is already in the repository; the Gradle dependencies download on the first sync. The first release has to be built in Android Studio under Build → Generate Signed Bundle / APK (TapTap wants an AAB).

The application id is `com.noone.looksup`, locked to portrait (a frame full of sky suits portrait better).

## Layout

```
src/core/     pure TS, no three.js: RNG, layout graph, subdivision, placement, collision, seasons, saves, player, tree shapes, street furniture, the overhead layer
src/render/   three.js: facade textures, block geometry, instanced trees and street furniture, the sky / cloud / temporal pipeline
src/game/     gameplay: menu, walking, touch, gyroscope, quality tiers, HUD and minimap
src/lab/      the sky lab (an art tool, on its own entry point)
tools/        CDP screenshot scripts (game page / lab page) + the resident Edge launcher
android/      the Capacitor native project
```

Every Rust module in `src/core` has a vitest file, with the assertions carried over from the Rust side; because the two builds use different RNGs (ChaCha12 in Rust, sfc32 on the web), the assertions are relational rather than numeric.

## Design docs

| Doc | Contents |
|---|---|
| [`AGENTS.md`](AGENTS.md) | Working rules for agents: hard constraints, how to verify, known traps |
| [`docs/architecture.md`](docs/architecture.md) | Overall architecture: layer responsibilities, world generation pipeline, the five-stage render pipeline |
| [`docs/adr-0001-web-build.md`](docs/adr-0001-web-build.md) | The web build's technology ADR |
| [`docs/progress-2026-11-24.md`](docs/progress-2026-11-24.md) | Handover from the last round of render fixes + the remaining backlog |

## Status

| Part | Scope | State |
|---|---|---|
| World | Two-tier street network (lanes + sub-plot housing), negative-space streets, collision | Done |
| City model | Four facade styles, per-style roof shapes, wall props, the overhead layer | Done |
| Sky | Atmosphere LUT + ozone, volumetric clouds, temporal resolve, hue-preserving ACES | Done |
| Gameplay | Walking, speed steps, four seasons, exploration counter, minimap, autosave | Done |
| Platforms | Browser, touch / gyroscope, Android (Capacitor) | Done |
| Art tools | The sky lab, CDP screenshots and the measurement scripts | Done |
| Sound | Footsteps / wind / birds / score | Not started |
| Dynamic weather | Cover-driven sky + throttled environment rebake | Not started (cover is still fixed at 0.5) |
| Stars, moon, hills | Stars, the moon, distant hills, cirrus | Not ported (they exist on the Bevy side) |

## Known differences (vs the Bevy build)

- The same seed yields a **different** world on the two sides (different RNGs, plus the two corrections to the street-clearance test — see the ADR);
- Saves do not cross platforms;
- The overhead layer (`overhead.rs`) is ported, but **the pairing is not the same**: Rust pairs by the merged graph edge (left/right block), while the web build's graph edges are 50 m cell edges, so it pairs by the shared cell-edge key instead. The poles on the two sides are matched by their rank along the street (zipping by index would draw 25 m diagonal cables, since the two edges run in opposite directions); a gantry's posts are set back relative to each side's own inset; and cross-street cables carry one extra rule — an along-street skew of at most 12 m;
- The web build generates the whole city once and merges it into a few large meshes; there is no chunk streaming like the Rust build has;
- There are no cloud shadows (the Bevy build has none either);
- There is no pause menu (`Esc` is not wired up) and no save-slot picker outside the main menu.
