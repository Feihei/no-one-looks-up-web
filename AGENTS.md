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

## 怎么验证改动

```bash
npx tsc --noEmit     # 类型
npx vitest run       # src/core 的 62 个测试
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

## 当前待办（2026-11-24）

剩余 backlog 按影响排序：①切季节主线程同步重建树叶几何（卡帧）；②电线 1px LineSegments 走动闪烁（需换条带/管几何）；③天空 IBL 烘焙不含云（做动态天气前要重烘或按 cover 调制）。详见 progress 文档。
