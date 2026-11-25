# 架构总览

《即使独自漫步你也很少看天》Web 版的总体架构。上手与打包见 [README](../README.md)；技术选型依据见 [ADR-0001](adr-0001-web-build.md)；最近一轮渲染修复的详细记录见 [progress-2026-11-24](progress-2026-11-24.md)。

## 一句话

玩家在一个 0.8 km 的正交网格街区里以 1.2–2.0 m/s 散步，永远抬头 22.55°–60°——游戏的全部内容就是"从肩头往上看"的这条视觉带。世界由种子在浏览器里确定性生成，没有后端。

## 三层结构

```
src/core/    纯 TS 世界层：种子 → 街网 → 地块 → 街具/树/存档。不依赖 three.js 与 DOM。
src/render/  three.js 表现层：把 core 的规划变成网格、贴图、光照与天空管线。
src/game/    玩法壳：输入（键鼠/触屏/陀螺仪）、画质档、主循环。
```

依赖方向固定为 `game → render → core`。`core` 里的每个 Rust 模块都有一份 vitest，断言关系型而非数值型（两端 RNG 不同：Rust ChaCha12 / Web sfc32）。

### core 模块地图

| 模块 | 职责 | 关键导出 |
| --- | --- | --- |
| `pathNetwork.ts` | 世界生成主管线：干道十字、格点扰动、街坊单元边 → `LayoutGraph` | `generateWorld(seed)`、`spawnPoint` |
| `placement.ts` | 在 `LayoutGraph` 的地块上摆建筑（按 BlockType 参数）与树 | `planBuildings`、`planTrees`、`PlacedBuilding` |
| `band.ts` | 外圈 scenery band：沿围合路一排铺面 + 巷树 + 角落树丛 | `planBand`、`BandBuilding`（带 wear/variant） |
| `layoutGraph.ts` | 路网图：节点/边/度数，地块从图的空隙里长出来 | `LayoutGraph` |
| `collision.ts` | 建筑多边形的推出碰撞（玩家是运动学行走） | `CollisionIndex` |
| `facade.ts` | 立面参数：4 种风格的 bay/floor 尺寸、窗规格、位置变体 | `facadeDims`、`facadeVariant` |
| `props.ts` | 街具槽位：灯杆、灯臂、电线跨距 | `planStreetFurniture` |
| `treeShape.ts` | 程序树骨架：树枝锥管 + 叶簇（每 species×variant 一个骨架） | `growTree` |
| `season.ts` | 四季参数：叶密度、叶色、剪影基色 | `seasonParams` |
| `player.ts` | 行走运动学：速度档、转身、抬头带 clamp | `PlayerBody`、`EYE_HEIGHT` |
| `explored.ts` / `save.ts` | 探索位图（50 m chunk）与 localStorage 存档（不跨端） | `ExploredBitmap`、`captureSave` |
| `constants.ts` | 世界尺度：50 m 格 × 16×16 = 0.8 km，街宽 6–10 m，与 Rust 同值 | — |

## 一帧的数据流

1. **启动**：`generateWorld(seed)` 生成路网 → `planBuildings`/`planTrees`/`planBand`/`planStreetFurniture` 一次性规划全城 → `buildCity` 合并几何（每 style×wear 变体一个 mesh，逐楼 vertex color 染色）、`TreeField` 烘焙 12 种 (species, variant) 骨架后 instanced。
2. **每帧**：`PlayerBody.step`（输入 → 速度 → 碰撞推出）→ 相机放到 body 上 → `StreetProps.update`（灯头距离淡出）→ `SkyRenderer.render(scene, camera, dt)` 走五段离屏管线 → blit 到画布。

## 渲染管线（`src/render/sky.ts`）

五段离屏链，最后一段才进画布：

```
scene  ──► sceneRT (HalfFloat + 4x MSAA + 深度纹理)
           │
           ├─► cloudRT   云 march，0.42/0.5 分辨率，粗细两级步进 + 六次光锥采样
           │             密度 = 周期噪声体(Perlin-Worley base 2048m / detail 512m)
           │             × 天气图(16km 周期 coverage/dome) × 高度梯度
           │             sceneDepthDilated(uSceneTexel) 把深度裁剪越出剪影一个纹素
           │
           ├─► resolveRT 合成：天空 LUT + aerial perspective(haze) + 云的 radiance/transmittance
           │             → 曝光 → ACES
           │
           ├─► historyRT 时域重投影（prevViewProj），3×3 clamp，
           │             重投影距离平方加权（防走动拖影）
           │
           └─► blit      线性 radiance → sRGB，唯一一次编码进画布
```

天空本身来自两张 LUT：512×256 大气单散射（+ 一阶多次散射填蓝调）与 64×1 太阳透射率；天空再经 PMREM 烘成环境贴图点亮街道（`environmentIntensity 1.0`——美术红线是"剪影暗楼"，别抬这个值）。

### 建筑的画法

- `facadeTexture.ts` 在运行时 canvas 烘贴图：每 style 3 档 wear（墙变暗/积垢/亮灯率递减），albedo + emissive 两张（emissive 黑底只画亮窗）；1 张 = 4 开间 × 4 层，窗户物理尺寸恒定。
- `city.ts` 把同 style×wear 的楼合并成一个 BufferGeometry；每栋楼的亮度/冷暖用顶点色染（hash 于位置）；女儿墙并入楼体，大屋顶的空调/水箱箱体并入 roofs 网格。
- 树是骨架烘焙的 instanced 卡片（alphaTest 剪影），街具（灯杆/灯臂/灯头）是 instanced mesh，灯头按距离 smoothstep 淡出，电线是 LineSegments。

## 画质档（`src/game/quality.ts`）

| 档 | march 步数 | 光采样 | march 分辨率 | pixelRatio | 树卡片 |
| --- | --- | --- | --- | --- | --- |
| low | 20 | 4 | 0.34 | 1.0 | 2 |
| medium | 32 | 5 | 0.42 | 1.25 | 4 |
| high | 56 | 6 | 0.5 | 1.5 | 6 |

高档位 56 步是一条美术下限：再低，`detailWeight(dt)` 的阻尼会吃掉屋顶线上方的薄云，雾白墙体薄片会在天上读成硬直线拼缝。

## 与 Bevy 版的关系

同一份设计 ADR，玩法逻辑各写一份；世界尺度常量同值，但 RNG 不同导致世界**不逐位一致**；存档不跨端。Web 端已知缺口：两级路网的子地块建筑未排、跨街棚架未做、无云影。

## 当前状态与待办

渲染四症状（天空拼缝/剪影亮边/纸板感/反光）已于 2026-11-23–24 定位并修复（提交 `9d79777`、`518edb9`），细节与验证手法见 [progress-2026-11-24](progress-2026-11-24.md)。剩余 backlog：切季节分帧重建、电线闪烁、天空 IBL 不含云。
