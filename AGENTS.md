# AGENTS.md — 在本仓库工作的代理必读

《即使独自漫步你也很少看天》的 Web 版：Three.js + TypeScript 的第一人称黄昏散步。Steam 版是 Rust + Bevy 的 `no-one-looks-up`，两端共用设计 ADR、玩法逻辑各写一份。上手/打包/安卓见 [README.md](README.md)，系统架构见 [docs/architecture.md](docs/architecture.md)。

## 硬性约束（改代码前先读这条）

1. **`src/core` 是纯 TS**：不 import three.js、不碰 DOM/window。它是 Bevy 侧 `src/world` 的移植层，每一份都有 vitest。
2. **世界由种子确定性生成**。Web 的 RNG（sfc32）与 Rust（ChaCha12）不同，所以测试断言一律是**关系型**的（"这条边两端度数≥1"），不是数值型的。新测试照这个规矩写。
3. **街道是负形**：地块是实心体块，街道是它们之间剩下的空隙。不要往街道走廊里加几何体（灯杆、棚架等按 `planStreetFurniture` 的槽位放）。
4. **立面平铺节奏**：1 张贴图 = 4 开间 × 4 层（`BAYS_PER_TILE`/`FLOORS_PER_TILE`），窗户物理尺寸恒定；`uScale = width/(bay*4)`。改贴图别破坏这个节奏。
5. **黄昏美术目标**：剪影暗楼 + 自发光亮窗 + 体积云。别把 `environmentIntensity` 调回去抬亮墙面；亮窗走 emissiveMap（黑底画亮窗），不走 albedo 提亮。**墙是黄昏档反照率**（`src/core/facade.ts` 的 `WALL_TINT`，线性反射率约 0.05，不是白天的 0.1），**太阳只有 0.6**（`src/game/app.ts`）——2.6° 的太阳是掠射光，只给立面一道暖边，别当主光抬；曝光 1.5。改墙色/灯光后用 `tools/wall-probe.mjs` 量：受光立面 ≈ 天空的 13%、只靠环境光的暗面 ≈ 天空的 4%、亮窗比天空还亮。挂件色板同源（`src/render/buildingProps.ts`），别让空调外机比墙亮太多。
   **天空的颜色来自物理，不是调色**：`atmosphere.glsl` 里加了臭氧层（Chappuis 带），它把黄绿光吃掉，紫-橙渐变是算出来的。`src/render/sky.ts` 的 `TWILIGHT_*` 四个颜色和 `AMBER_COLOR` 是一层**默认关闭**的艺术修正（`grade: 0`），别拿它当天空的来源。**别去动 `atmosphere.glsl` 的 Rayleigh 系数**：那会连墙的补光一起改。

6. **视角带固定**：pitch 22.55°–60°、yaw ±10°（`src/core/player.ts`），美术与玩法都按这个带子调的。
7. 世界尺度常量在 `src/core/constants.ts`（50 m 格、16×16 = 0.8 km），与 Rust 端同值——不要单方面改。
8. **剪影在满分辨率合成**：场景通道清成透明黑，alpha 通道就是几何覆盖率（材质写 alpha=1，MSAA 解析后精确）；云在半分辨率 march，按**保守**深度裁剪（`sceneDepthConservative`）。改 resolve 合成或改云的裁剪方式前，先看 progress 文档的《剪影亮边，第三轮根治》——用二值深度或"把裁剪推出剪影"的膨胀都会在每个天际线上镶一条亮边。
9. **细长物体不要用 GL 线**：`LineSegments` 在 WebGL 里恒定 1 设备像素、亚像素覆盖率只有一半，走动时会在像素行之间跳（实测亮度抖动 85.7%）。电线已换成朝向相机的条带（`props.ts`），且必须保留**屏幕空间最小宽度**（`WIRE_MIN_PIXELS`）——窄于约 1.2 px 会从 4x MSAA 的采样点之间漏过去，断成珠链。
10. **环境图重烘要交回新纹理**：`PMREMGenerator.fromEquirectangular()` 每次返回**新的** render target，`scene.environment` 不会自动跟随。`sky.setCover()` 走 `onEnvironment` 回调交新纹理并 `dispose()` 旧的；漏了这步，重烘会静默无效（表现为"改了没反应"）。
11. **墙面绕序必须与法向一致**：`MeshBuilder.quad` 按声明法向推导三角绕序（法向是唯一事实来源），所以只要法向朝外，面一定画得出来。反过来，**法向写错 = 整张面从外面被剔掉**（背面剔除按绕序走，不看法向）——症状是楼体没有侧墙、像一片薄片墙。改城市/树的网格后先跑 `src/render/city.test.ts` 与 `src/render/trees.test.ts` 的关系型断言。
12. **屋顶按风格分形态**：老城=双坡（**封闭壳体**：两坡 + 山墙端盖到檐 + 檐底 soffit，缺一面就是从檐下能看见天的洞）、**厂房=平顶 + 屋顶设备**（**Web 端独立设计**，与 Rust 的锯齿屋面分叉：24 m 大跨上再挂 2.2 m 锯齿，从街上看读成城垛而不是厂房；不要再把锯齿接回来）、公寓/城中村=0.25 m 薄墙女儿墙环（平台要露出来）。profile 在 `src/core/roof.ts`，几何在 `src/render/city.ts`，屋顶设备在 `src/core/buildingProps.ts` / `src/render/buildingProps.ts`——设备必须**贴着女儿墙内侧站**，因为走的人永远在屋面以下，屋中央的设备会被自己的前墙挡住。屋顶 tint 必须**暗于自己的墙**，否则楼顶和墙糊成一体。壳体闭合性由 `src/render/city.test.ts` 的"每条有向边都有反向伙伴"断言盯着。
13. **墙面挂件用街道坐标系 = 镜像**：雨棚/阳台/外挂楼梯挂在**临街那面墙**（Web 的 `out` 轴指向街区内部，所以临街面在 `across = -depth/2`）。街道坐标系是楼体坐标系的镜像，镜像翻转绕序——`FixtureMesh.mirrored` 让绕序和法向一起翻，否则挂件被背面剔除、在外面直接看不见。挂件规划在 `src/core/buildingProps.ts`（按建筑位置播种，不吃生成流），网格在 `src/render/buildingProps.ts`。
14. **云的密度里不留硬开关**：march 的步长 `dt` 随射线仰角增大（`dt = 层厚/(rd.y·步数)`），所以任何以 `dt`/仰角为条件的**硬分支**都会在天空上画出一道等仰角的环——实测侵蚀项写 `if (detail > 0.0)` 时环落在 `asin(2400/(128·步数))`（中画质 32 步 → 35.9°、高画质 56 步 → 19.6°、低画质 20 步 → 69.6°，三档都与公式吻合）。要让它连续就把那个连续变化的权重乘上去（现在是 `uErosion * wispy * detail`）。查这类问题用 `tools/sky-seam.mjs`。注意 `detail` 淡入淡出**本身**（`hf = mix(0.5, rawHf, detail)`）会在同一仰角留下一条连续但偏陡的梯度带（实测行梯度峰值在 35.9°，关云后 sky-seam 即干净）——那是噪声统计，不是可见接缝，别当成回归。
15. **色调映射要保色相**：逐通道 ACES 会把肩部花在红通道上，绿通道还有余量，暖色整体滑向黄——(1.26, 0.48, 0.11)（色相 23°）出来是 (0.88, 0.70, 0.15)（色相 46°）。那等于把刚调好的黄昏调色在最后一公里整个抹掉。`resolve.frag.glsl` 的 `tonemap()` 改成**峰值通道带色相**（`ratio = x / peak`，色相不变）**再缩放回逐通道该有的 luma**（亮度不变），于是只换色相不动曝光：墙/天比值 0.134 不动，亮窗仍比天空亮。纯峰值版（不做 luma 对齐）会把天空亮橙压暗 30%、暗墙相对提亮，比值漂到 0.147/0.119——**别用那个版本**。量色相用 `tools/sky-hue.mjs`（它复刻了 tonemap 和曝光，shader 改了要一起改）。
16. **大气要按层积分，别沿射线取样**：黄昏的视线要横穿几百公里，二十来个等距样本会把低空整个跳过（步长几十公里，10 km 以内一个点都没有），天空会淡得没有暖带、臭氧层也只被采到一两个点。`atmosphere.glsl` 用 20 层高度带（低空密、10–40 km 覆盖臭氧层），每层用自己的密度乘射线在该层内的长度。**臭氧是紫色的物理来源**：2.6° 的阳光横穿臭氧层几百公里，绿光掉一半，剩下低空红、中空品红、天顶蓝紫——没有这一项模型只会给黄绿→青→蓝。
17. **两级路网（ADR-0008）已移植，别把它拆回单层**：`src/core/subdivision.ts` 在 tier-0 之后切街区内巷道（城中村 13 m 间距 / 2.4–3.2 m 巷，老城 24 m / 3.5–5.0 m 巷；公寓/厂房/广场/林地不细分），巷子贯穿地块全深、两端落在 tier-0 街上形成 T 形巷口。**细分走自己的 RNG 流**（`subdivisionRng` 单独播种），动它不能打乱 tier-0 的随机流；`generateWorld(seed, { lanes: false })` 是退回旧行为的开关（测试靠它证明"只增不改"）。子地块上的建筑按"一个开放面一排、墙挨墙"排（`placement.ts` 的 `placePlotBuildings`），**每栋楼都必须让开所有走廊**（街和巷都是负形，巷子口的房子不许伸进横街）；碰撞按子地块生成凸棱柱（`geometry.ts` 的 `convexDecompose` 耳切三角化），否则巷子走不进去。
   **相向的两排房各用一半进深，在地块中线相接**：同一地块的两个开放面（比如巷子两侧、或巷子与街道）对着长，谁都不许压过谁。Rust 端让两排都长满、允许墙体互相穿模，所以它的"地块覆盖率"（城中村 86% / 老城 81%）里含重复计算的面积；Web 端有"同地块两栋楼不许重叠"的不变量，早先两排相撞时**后放的那排被整排丢掉**，每条巷子中间都留了一条裸地（像素量：城中村建成面积占 12.5%，Rust 是 61.3%）。改成各占一半、中线相接后，Web 是 54.6% / 老城 45.2%（Rust 老城 46.0%）。**别把"覆盖率"当成两端的硬指标**：要看建成面积占比（地图像素）或者实机截图。
18. **跨街层已移植（Rust `overhead.rs`）**：规划在 `src/core/overhead.ts`，渲染在 `src/render/overhead.ts`。它挂在**相向的两条路边**上，所以 Web 端得先把"面对面"这件事找出来——两个块共用同一条 50 m 格边（格点扰动 ≤ 4 m ≪ 25 m 半格，按 `round(pos/50)` 建 key 就能精确配对，**别用几何距离去猜**），而且两条边的走向相反，所以杆是**按沿街位置排名配对**的，不是按下标 zip（否则电线会变成 25 m 的大斜线）。杆位只有一个来源：`props.ts` 的 `blockCurb()`，`planStreetFurniture` 和跨街层都读它。**净空是硬规则**：任何挂在路面上方的东西最低点必须 ≥ 3.5 m（`overheadLowest()`），吊线的垂度随跨距缩放，所以长跨距的线会被规划器直接丢掉而不是挂到脸上。棚架立柱只站在**自己那块地的退让带**里（离自己的路边 0.15–1.0 m），所以它天然在可行走街道之外；跨街层走自己的 RNG 流（salt 13100），动它不能动杆位。

## 怎么验证改动

```bash
npx tsc --noEmit     # 类型
npx vitest run       # src/core + src/render + 细分 + 跨街层，共 153 个（18 个文件）
npm run dev          # http://localhost:5173
```

美术/渲染改动用截图回归（CDP 驱动常驻 Edge，会自己拉起）：

```bash
node tools/game-shot.mjs .tmp/game.png 8000 7          # 游戏页，种子 7
node tools/cdp-shot.mjs                                 # 天空实验室
```

- 位姿注入：`EVAL='var g=window.game; g.body.position={x:51,z:332}; g.body.yaw=0.35; g.body.pitch=22.5*Math.PI/180;'`
- 画质强制：`GAME_URL=http://localhost:5173/?debug=1&quality=high`
- 云场逐层排查：`g.sky.cloudMat.uniforms.uDebug.value = 1..8`（密度/profile/composite/coverage/dome/shape/detail/lf）
- repro 机位（历史上拼缝问题的复现点）：`{x:51,z:332}, yaw 0.35, pitch 22.5°`

剪影类问题（亮边/漏光/锯齿）用像素剖面查，别只靠眼睛：

```bash
CONFIGS='[{"name":"base"}]' SHOT_CLIP=600,200,240,360 PROBE_ROWS=250 PROBE_X=250:123:137 \
  node tools/rim-probe.mjs
```

`CONFIGS` 每项可带 `eval`（改管线参数做对照）、`wait`、`after`；输出是 1x/4x 裁剪图 + 沿剪影的逐像素 RGB。

墙面亮度用区域统计查（受光立面 / 暗面 / 亮窗 / 天空各一块，给出与天空的比值）：

```bash
node tools/wall-probe.mjs            # 默认 repro 机位 + 默认四块取样区
node tools/props-shot.mjs .tmp/props.png   # 自动找一栋带雨棚/空调外机的楼，从街上取景
```

`CONFIGS_FILE` / `REGIONS_FILE` 可以换成自己的配置文件；每项 `eval` 用来做参数对照（例如把太阳改成 0，看这块墙面到底靠什么光）。

天空里的**等仰角环**（接缝）用这个查——它把每一列的最强竖直台阶换算成世界仰角，环就是一堆列落在同一个仰角上：

```bash
node tools/sky-seam.mjs                                   # 默认 repro 机位 + 中画质
GAME_URL='http://localhost:5173/?debug=1&quality=high' PITCH=30 node tools/sky-seam.mjs
EVAL='...' node tools/sky-seam.mjs                         # 运行时改管线参数做对照
```

天空的**色相**（调色时看这个，别靠眼睛）用这个查——它把天空 LUT 按仰角逐行读出来，复刻 tonemap 之后给出显示色相：

```bash
node tools/sky-hue.mjs                                   # 太阳侧 / 侧向 / 反日侧三列
EVAL='...' node tools/sky-hue.mjs                         # 运行时改管线参数做对照
```

色相柱是判断依据：低空要一路旋到暖橙、天顶 292° 附近的紫不能断、任何两度之间突然跳十几度就是硬边。

## 已知的坑

- **Windows/PowerShell**：`npm.ps1` 默认被拦，用 `npm.cmd` 或放开执行策略（README 有写）。路径分隔符是 `\`，别用 `\"` 转义。
- **读 GPU 数据**：HalfFloat RT 传 `Float32Array` 给 `readRenderTargetPixels` 会静默全零——要用 `Uint16Array` + 手写 half 解码；3D 噪声体要先 `setRenderTarget(rt, z)` 再 `gl.readPixels`。
- **headless 画质档**：`detectQualityTier` 按 CPU 核数判断，headless Edge 常落 medium（marchScale 0.42）；截图坐标换算前先探一下 RT 宽高。
- **截图↔画布坐标**：截图是视口尺寸，drawing buffer 可能不同（pixelRatio/quality），别拿截图像素直接当画布像素。
- `preserveDrawingBuffer` 已移除（省 ~2.4x 帧时）；CDP 截图走合成器不受影响，别为截图工具把它加回来。

## 文档地图

| 文档 | 内容 |
| --- | --- |
| [README.md](README.md) | 上手、脚本、调试参数、打包、安卓、已知差异 |
| [docs/architecture.md](docs/architecture.md) | 总体架构：层职责、世界生成管线、渲染五段管线、数据流 |
| [docs/adr-0001-web-build.md](docs/adr-0001-web-build.md) | Web 版技术选型 ADR（天空管线、与 Bevy 端的分工） |
| [docs/progress-2026-11-24.md](docs/progress-2026-11-24.md) | 最近一轮渲染问题诊断与修复的交接记录 + 剩余 backlog |

## 当前待办（2026-12-11）

2026-11-25 已清掉原先的前三项：切季改为分帧预算重烘（同步 27 ms → 0.1 ms）、电线换成面向相机的条带（亮度抖动 85.7% → 0%）、环境图按 cover 调制并新增 `sky.setCover()`。详见 progress 文档《第四轮》。

2026-11-27 第六轮补上了**模型层**（progress 文档《第六轮》）：屋顶按风格分形态（老城双坡 / 厂房锯齿 / 公寓与城中村的薄墙女儿墙环，profile 在 `src/core/roof.ts`）、电线杆横担（挂高 6.6 m，顶线落在横担上）、路灯灯具造型（灯罩 + 下垂透镜 + 固定 1.4 m 短臂）与悬挑灯臂。

2026-12-02 第九轮压暗了**墙面**：墙反照率降到黄昏档、太阳 2.6 → 1.2、挂件色板同步（progress 文档《第九轮》）。受光立面从天空的 25% 降到 13%，天际线重新读成剪影。

2026-12-06 第十轮改了**天空本身**：加了一条按仰角成带的黄昏带（紫橙调，四个 `TWILIGHT_*` 旋钮），并修掉了云侵蚀项里的硬开关——那会在天上画一道等仰角的环（progress 文档《第十轮》）。

2026-12-06 第十一轮按反馈把天空调得更紫更橙：紫往红里推（天顶显示色相 292°）、琥珀压到 15°（低空 40°→20° 连续旋上去）。**光改旋钮不够**——逐通道 ACES 会把亮橙推成黄，所以同时把 tonemap 换成保色相版（硬约束第 15 条）。顺带查清：第十轮修掉的硬开关确实归零，但 `detail` 淡入淡出在 `asin(2400/(128·步数))` 还会留一条连续但不可见的梯度带，不是回归。

2026-12-07 **第十二轮推翻第十一轮重来**：用户指出"单独偏色相不真实，真实天空应该是紫-橙渐变，云的暗面应该偏冷"。于是把第十一轮那层人为染色整个降级成**默认关闭**的艺术修正（`grade: 0`），改在物理层面解决——`atmosphere.glsl` 加了**臭氧层**（Chappuis 带，吃黄绿光）并把大气积分改成**按 20 层高度带**做（原来沿射线等距取样，低空整个被跳过）。紫-橙渐变现在是算出来的：低空橙 39° → 中空品红 357° → 天顶蓝紫 266°，三个方位形态一致。天空变强之后太阳从 1.2 降到 0.6、曝光 1.0 → 1.5（硬约束第 5 条），红线重新配平：受光立面/天空 0.134、纯环境光暗面 0.039、亮窗仍远亮于天空。

2026-12-08 **第十三轮补上了两级路网**（ADR-0008，Rust `subdivision.rs` 移植）：`src/core/subdivision.ts` 在 tier-0 之后切街区内巷道——城中村 13 m 间距 / 2.4–3.2 m 巷、老城 24 m / 3.5–5.0 m 巷，巷子贯穿地块全深、两端落在 tier-0 街上形成 T 形巷口（`NodeKind.LaneMouth`），并把地块切成子地块（`SubBlock`）。**独立 RNG 流**（`subdivisionRng` 单独播种），tier-0 逐位不变；`generateWorld(seed, { lanes: false })` 可以退回旧行为（测试靠它证明"只增不改"）。放置层改成按子地块排房（沿街面/巷面各排一排，墙挨墙，长度吸附到立面开间；**相向的两排各用一半进深、在地块中线相接**，见硬约束第 17 条），碰撞改成按子地块生成凸棱柱（耳切三角化，`geometry.ts` 的 `convexDecompose`），巷子才走得进去。

对照原版（seed 1）：巷道 0 → 100 条，巷口 0 → 200 个，T 形路口占比 40% → 74%（原版 73%），街道节点间距 10–24 m 的段数 0 → 153（原版 279），建筑 1612 → 9073（原版 12447）。城中村/老城**地块覆盖率** 42%/52% → 71%/72%（原版 86%/81%，但原版那两排房互相穿模、覆盖率里重复算了面积，不能直接比）。**真正可比的是建成面积占比**（同规格 100 m @ 12 px/m 地图像素）：城中村 Web 54.6% / Rust 61.3%，老城 Web 45.2% / Rust 46.0%。**公寓/厂房/广场/林地仍然不细分**（R3.20 起公寓区就保持内部整块），所以那片蓝色空心区和原版一致。街区内部不再空心——从街上望过去是"一排房—巷子—一排房"。

2026-12-09 **第十四轮补上了跨街层**（Rust `overhead.rs` 移植，相机从底下穿过的唯一一层几何）：`src/core/overhead.ts` 规划**跨街电线**（两侧杆顶之间的落线，城中村 0.85 / 普通街 0.4 的成对概率，挂高 6.0/6.5 m）和**防护棚**（路面上的施工棚：两根立柱 + 横梁 + 顶板，低位横梁底 3.9 m），`src/render/overhead.ts` 画出来（电线复用沿街电线那套相机朝向条带，棚架用实例化圆柱 + 单位立方体）。**Web 端要先找"面对面"**：Rust 是按合并后的图边（left block / right block），Web 的图边是 50 m 格边、杆线又是按块周边规划的，所以改用**共享格边的 key** 配对（`round(pos/50)`，扰动 ≤ 4 m ≪ 半格），且两侧边的走向相反，杆要**按沿街排名**配对而不是按下标——否则电线会变成 25 m 的大斜线。杆位只有一个来源（`props.ts` 的 `blockCurb()`，两侧共用），跨街层走自己的 RNG 流（salt 13100）。seed 1：相向街道 102 条、跨街电线 212 根（106 对）、防护棚 9 座；最低的跨街电线 5.25 m（净空 3.5 m），最长的跨距 16.2 m。

2026-12-09 **第十五轮修掉了两处模型错误**（用户截图指出）：**①树干段之间的裂缝**——`src/render/trees.ts` 原来**每段分支各自建一根管**，截面坐标系用每段**自己的**轴线建（参考向量在 `dir.y` 跨 0.99 时从 `(0,1,0)` 翻到 `(1,0,0)`，整框转 ~90°–174°），相邻两段的五边形环错开，接缝处裂开 24 cm，能透出天空。改成**每条链（`branch.limb`）建一根连续管**：截面坐标系用 `setFromUnitVectors` 做**最小旋转携带**（`carriedFrame`），接缝处两个分支**共享同一批顶点**，几何上水密。裂缝主要在 level 1/2 的分枝上（主干本身只有 0.89 mm），最坏实测 500 mm。**②路灯灯泡不在灯座上**——`src/render/props.ts` 的 `update()` 用**单位四元数**重建灯头实例矩阵，而灯头几何是烘焙在**灯臂局部坐标系**里（x 偏移到 `LAMP_ARM_LENGTH-0.21`），于是灯头转向世界 +X，灯泡飞离灯座。改成把灯臂自己的 yaw 存下来（`lampYaws`/`longLampYaws`），`update()` 时带上。两处都加了**关系型**回归测试（树：一条链的管子每个接缝环顶点属于 6 个三角形、两端只属于 3 个、边只用 1–2 次且只有两端开；灯：灯头实例的转向必须等于灯臂的转向，灯泡必须落在灯臂连线上且不越过灯臂末端），并确认**装回旧行为时测试会红**（树 90 vs 50 顶点；灯四元数点积 0.707 = 差 90°）。实机核对：近处短灯/长灯的灯泡与灯臂末端距离 0 m、方向偏差 0°。

2026-12-09 **第十六轮让外环不再是四条直边**：不再往街上放墙，而是**直接从图里删掉外环的若干段**。`ring.ts` 的 `planRingCuts` 只删「两个出口之间」的整段——出口 = 环线上有边离开环线的节点（路口或巷口）。每边选一对相邻出口删掉形成 U 型凹进，另选一个角把到两侧最近出口的两臂都删掉（角点孤立）形成 L 型转折；整段内不许再有出口，否则里面的横街会撞进 band 变成尽端路。删的是「整段临街边」——外环线被巷口切得比 50 m 更碎，所以 `applyRingCuts` 按几何删（两端都落在这条环线上、且沿线范围整段落在切口内），而不是按边下标。`band.ts` 接收 `cuts`：`planBand(seed, cuts)` 在这些范围把整排建筑**前移**（`CUT_REACH = 9.6` m，前沿推到 55.6 m 越过外侧街区路缘），`bandSolidRects` 把这段从 `BAND_INNER` 封到 `BAND_INNER + CUT_REACH`，于是行走边界凹进、环路真的断了，行人只能在出口拐进内街绕行。切口内的路灯/杆件在 `planStreetFurniture` 里剔除（断线处重置线序），行道树与 band 树按 `cutCovers` 留出 3 m 余量。`spawnPoint` 只收度数 ≥ 2 的 Junction，避免出生在被删空的角点；`ring.test.ts` 断言删后**没有度数为 1 的节点**（不尽端路）。地图工具把切口画成橙红块。

2026-12-11 **第十七轮把厂房改成平顶**（用户反馈，**与 Bevy 版分叉**）：原先厂房沿 50 m 临街面按 6 m 一齿铺 2.2 m 锯齿，但厂房体量是 24 m 高的 50×50 m 大跨（`placement.ts` 的 `height: [24, 24]`），从街上看是「高层建筑顶了一排城垛」，读不出厂房；用户要求改成平顶 + 屋顶设备。`src/core/roof.ts` 的 `factory` 改为 `parapet`（0.5 m 低女儿墙，`RoofKind` 去掉 `sawtooth`，删掉 `SAWTOOTH_PITCH`/`roofTeeth`/`skylightTint`），`src/render/city.ts` 删掉 `pushSawtooth` 与 `metal`/`glass` 屋面。屋顶设备挂在 `buildingProps`：**冷却塔**（`cooling_tower`，三段锥台拼出收腰轮廓）、**架子**（`roof_frame`，四柱 + 上下两道横梁 + 横撑 + 顶上的管）、**烟囱**（保留）、**通风口**。关键约束：设备**贴着女儿墙内侧约 1 m 站**（`edgeSpot`）——走的人永远在屋面以下，放在 50×50 m 屋顶中央的设备会被自己的前墙完全挡住；两段长边都放，前后街都能读到。seed 1：18 栋厂房、29 座冷却塔、14 座架子、11 根烟囱、45 个通风口。测试改为关系型：厂房 `parapet` + 屋面高度 = profile rise + 每件设备在墙顶且落在女儿墙内 + 设备互不穿插（`buildingProps.test.ts` / `city.test.ts` / `roof.test.ts`）。

剩余按影响排序：①全阴（cover=1）时云底有一条硬直边界，已确认来自云 march 的密度剖面而非 IBL，属云的形态问题；②`setCover()` 还没接进游戏（cover 仍固定 0.5），做动态天气需要一个天气驱动 + 重烘节流；③立面 512px 贴图极近景仍有 1-2 纹素过渡（mip 正常行为）；④小项 `uTime` 精度、wear 的 emissive 亮度；⑤**二阶散射还是各向同性的近似**，天顶的蓝其实缺三阶散射（progress 文档《第十二轮》有量化）；⑥云的 ambient 是常数颜色，云底没有"近地平线暖、天顶冷"的分布。

**看地图的办法**：`node tools/world-map.mjs .tmp/world-map.png 1` 出整张俯视图（默认深色配色 + 图例）；`MAP_PALETTE=rust MAP_CROP=village node tools/world-map.mjs .tmp/v.png 1 12` 出和 Rust `cargo run --example world_map` 同色同规格的近景，两边可以直接并排比。
