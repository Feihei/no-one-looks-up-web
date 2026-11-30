# AGENTS.md — 在本仓库工作的代理必读

《即使独自漫步你也很少看天》的 Web 版：Three.js + TypeScript 的第一人称黄昏散步。Steam 版是 Rust + Bevy 的 `no-one-looks-up`，两端共用设计 ADR、玩法逻辑各写一份。上手/打包/安卓见 [README.md](README.md)，系统架构见 [docs/architecture.md](docs/architecture.md)。

## 硬性约束（改代码前先读这条）

1. **`src/core` 是纯 TS**：不 import three.js、不碰 DOM/window。它是 Bevy 侧 `src/world` 的移植层，每一份都有 vitest。
2. **世界由种子确定性生成**。Web 的 RNG（sfc32）与 Rust（ChaCha12）不同，所以测试断言一律是**关系型**的（"这条边两端度数≥1"），不是数值型的。新测试照这个规矩写。
3. **街道是负形**：地块是实心体块，街道是它们之间剩下的空隙。不要往街道走廊里加几何体（灯杆、棚架等按 `planStreetFurniture` 的槽位放）。
4. **立面平铺节奏**：1 张贴图 = 4 开间 × 4 层（`BAYS_PER_TILE`/`FLOORS_PER_TILE`），窗户物理尺寸恒定；`uScale = width/(bay*4)`。改贴图别破坏这个节奏。
5. **黄昏美术目标**：剪影暗楼 + 自发光亮窗 + 体积云。别把 `environmentIntensity` 调回去抬亮墙面；亮窗走 emissiveMap（黑底画亮窗），不走 albedo 提亮。
6. **视角带固定**：pitch 22.55°–60°、yaw ±10°（`src/core/player.ts`），美术与玩法都按这个带子调的。
7. 世界尺度常量在 `src/core/constants.ts`（50 m 格、16×16 = 0.8 km），与 Rust 端同值——不要单方面改。
8. **剪影在满分辨率合成**：场景通道清成透明黑，alpha 通道就是几何覆盖率（材质写 alpha=1，MSAA 解析后精确）；云在半分辨率 march，按**保守**深度裁剪（`sceneDepthConservative`）。改 resolve 合成或改云的裁剪方式前，先看 progress 文档的《剪影亮边，第三轮根治》——用二值深度或"把裁剪推出剪影"的膨胀都会在每个天际线上镶一条亮边。
9. **细长物体不要用 GL 线**：`LineSegments` 在 WebGL 里恒定 1 设备像素、亚像素覆盖率只有一半，走动时会在像素行之间跳（实测亮度抖动 85.7%）。电线已换成朝向相机的条带（`props.ts`），且必须保留**屏幕空间最小宽度**（`WIRE_MIN_PIXELS`）——窄于约 1.2 px 会从 4x MSAA 的采样点之间漏过去，断成珠链。
10. **环境图重烘要交回新纹理**：`PMREMGenerator.fromEquirectangular()` 每次返回**新的** render target，`scene.environment` 不会自动跟随。`sky.setCover()` 走 `onEnvironment` 回调交新纹理并 `dispose()` 旧的；漏了这步，重烘会静默无效（表现为"改了没反应"）。
11. **墙面绕序必须与法向一致**：`MeshBuilder.quad` 按声明法向推导三角绕序（法向是唯一事实来源），所以只要法向朝外，面一定画得出来。反过来，**法向写错 = 整张面从外面被剔掉**（背面剔除按绕序走，不看法向）——症状是楼体没有侧墙、像一片薄片墙。改城市/树的网格后先跑 `src/render/city.test.ts` 与 `src/render/trees.test.ts` 的关系型断言。
12. **屋顶按风格分形态，别再统一平顶**：老城=双坡（**封闭壳体**：两坡 + 山墙端盖到檐 + 檐底 soffit，缺一面就是从檐下能看见天的洞）、厂房=锯齿（沿临街面 6 m 一齿，谷底要封）、公寓/城中村=0.25 m 薄墙女儿墙环（平台要露出来）。profile 在 `src/core/roof.ts`，几何在 `src/render/city.ts`；屋顶 tint 必须**暗于自己的墙**，否则楼顶和墙糊成一体。壳体闭合性由 `src/render/city.test.ts` 的"每条有向边都有反向伙伴"断言盯着。
13. **墙面挂件用街道坐标系 = 镜像**：雨棚/阳台/外挂楼梯挂在**临街那面墙**（Web 的 `out` 轴指向街区内部，所以临街面在 `across = -depth/2`）。街道坐标系是楼体坐标系的镜像，镜像翻转绕序——`FixtureMesh.mirrored` 让绕序和法向一起翻，否则挂件被背面剔除、在外面直接看不见。挂件规划在 `src/core/buildingProps.ts`（按建筑位置播种，不吃生成流），网格在 `src/render/buildingProps.ts`。

## 怎么验证改动

```bash
npx tsc --noEmit     # 类型
npx vitest run       # src/core 87 个 + src/render 26 个，共 113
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

## 当前待办（2026-11-27）

2026-11-25 已清掉原先的前三项：切季改为分帧预算重烘（同步 27 ms → 0.1 ms）、电线换成面向相机的条带（亮度抖动 85.7% → 0%）、环境图按 cover 调制并新增 `sky.setCover()`。详见 progress 文档《第四轮》。

2026-11-27 第六轮补上了**模型层**（progress 文档《第六轮》）：屋顶按风格分形态（老城双坡 / 厂房锯齿 / 公寓与城中村的薄墙女儿墙环，profile 在 `src/core/roof.ts`）、电线杆横担（挂高 6.6 m，顶线落在横担上）、路灯灯具造型（灯罩 + 下垂透镜 + 固定 1.4 m 短臂）与悬挑灯臂。

剩余按影响排序：①**跨街层没移植**（跨街电线、防护棚——Rust `overhead.rs`，相机从底下穿过的唯一一层几何）；②全阴（cover=1）时云底有一条硬直边界，已确认来自云 march 的密度剖面而非 IBL，属云的形态问题；③`setCover()` 还没接进游戏（cover 仍固定 0.5），做动态天气需要一个天气驱动 + 重烘节流；④立面 512px 贴图极近景仍有 1-2 纹素过渡（mip 正常行为）；⑤小项 `uTime` 精度、wear 的 emissive 亮度。
