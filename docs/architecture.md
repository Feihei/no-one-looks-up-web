# 架构总览

《即使独自漫步你也很少看天》Web 版的总体架构。上手与打包见 [README](../README.md)；技术选型依据见 [ADR-0001](adr-0001-web-build.md)；最近一轮渲染修复的详细记录见 [progress-2026-11-24](progress-2026-11-24.md)。

## 一句话

玩家在一个 0.8 km 的正交网格街区里以 2.0–5.0 m/s 散步，永远抬头 22.55°–60°——游戏的全部内容就是"从肩头往上看"的这条视觉带。世界由种子在浏览器里确定性生成，没有后端。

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
| `pathNetwork.ts` | 世界生成主管线：类型场（站点加权）+ 每个主干象限递归二分到步行尺度街区 + 格点扰动 → `LayoutGraph` | `generateWorld(seed)`、`spawnPoint` |
| `subdivision.ts` | 两级路网（ADR-0008）：在 tier-0 之后切街区内巷道 + 巷口 T 形节点 + 子地块 | `subdivideBlocks`、`subdivisionParamsOf` |
| `placement.ts` | 在 `LayoutGraph` 的地块上摆建筑（按 BlockType 参数）与树；细分地块按"一个开放面一排"排，相向的两排各占一半进深、在地块中线相接（不许互相穿模） | `planBuildings`、`planTrees`、`PlacedBuilding` |
| `band.ts` | 外圈 scenery band：沿围合路一排铺面 + 巷树 + 角落树丛；每边 2–4 段口袋广场后退 10–18 m，碰撞按段生成；被 `ring.ts` 删掉的环路段（U 型凹进 / 角部 L 型转折）由整排建筑前移填满 | `planBand`、`planBandSquares`、`bandSolidRects`、`cutCovers`、`BandBuilding`（带 wear/variant） |
| `ring.ts` | 外环切口：在两出口（路口/巷口）之间删段（U 型）、角部删到两侧最近出口（L 型），按几何从图里删段 | `planRingCuts`、`applyRingCuts`、`RingCut` |
| `layoutGraph.ts` | 路网图：节点/边/度数，地块从图的空隙里长出来 | `LayoutGraph` |
| `collision.ts` | 建筑多边形的推出碰撞（玩家是运动学行走） | `CollisionIndex` |
| `facade.ts` | 立面参数：4 种风格的 bay/floor 尺寸、窗规格、位置变体 | `facadeDims`、`facadeVariant` |
| `props.ts` | 街具槽位：灯杆、灯臂、电线跨距；一条边的"路缘线"（`blockCurb`）是杆位的唯一来源 | `planStreetFurniture`、`blockCurb` |
| `overhead.ts` | 跨街层（Rust `overhead.rs`）：相向两侧之间的跨街电线 + 路面上的防护棚；净空 3.5 m 是硬规则 | `planOverhead`、`overheadLowest` |
| `treeShape.ts` | 程序树骨架：树枝锥管 + 叶簇（每 species×variant 一个骨架） | `growTree` |
| `season.ts` | 四季参数：叶密度、叶色、剪影基色 | `seasonParams` |
| `player.ts` | 行走运动学：速度档、转身、抬头带 clamp | `PlayerBody`、`EYE_HEIGHT` |
| `explored.ts` / `save.ts` | 探索位图（50 m chunk）与 localStorage 存档（不跨端） | `ExploredBitmap`、`captureSave` |
| `minimap.ts` | 小地图几何：按探索 chunk 切街道、玩家箭头、地图像素换算（Rust `plugins/minimap.rs` 的移植） | `exploredSegments`、`playerArrow`、`worldToMap` |
| `constants.ts` | 世界尺度：50 m 格 × 16×16 = 0.8 km，街宽 6–10 m，与 Rust 同值 | — |

## 一帧的数据流

1. **启动**：`generateWorld(seed)` 生成路网（tier-0 骨架 + 两级路网的巷道/子地块）→ `planBuildings`/`planTrees`/`planBand`/`planStreetFurniture`/`planOverhead` 一次性规划全城 → `buildCity` 合并几何（每 style×wear 变体一个 mesh，逐楼 vertex color 染色）、`TreeField` 烘焙 12 种 (species, variant) 骨架后 instanced。
2. **每帧**：`PlayerBody.step`（输入 → 速度 → 碰撞推出）→ 相机放到 body 上 → `StreetProps.update`（灯头距离淡出）→ `SkyRenderer.render(scene, camera, dt)` 走五段离屏管线 → blit 到画布。

## 渲染管线（`src/render/sky.ts`）

五段离屏链，最后一段才进画布：

```
scene  ──► sceneRT (HalfFloat + 4x MSAA + 深度纹理，清成透明黑)
           │            alpha 通道 = 几何覆盖率（MSAA 解析后的覆盖比例）
           ├─► cloudRT   云 march，0.42/0.5 分辨率，粗细两级步进 + 六次光锥采样
           │             密度 = 周期噪声体(Perlin-Worley base 2048m / detail 512m)
           │             × 天气图(16km 周期 coverage/dome) × 高度梯度
           │             sceneDepthConservative：按 march 像素四角的**最远**深度裁剪，
           │             云一直填到剪影前，不被剪影掏空
           │
           ├─► resolveRT 合成：几何×覆盖率 + (天空 LUT + 云)×(1-覆盖率)
           │             + aerial perspective(haze) → 曝光 → ACES
           │
           ├─► historyRT 时域重投影（prevViewProj），3×3 clamp（只取同一距离的邻居）
           │             重投影距离平方加权（防走动拖影）
           │
           └─► blit      线性 radiance → sRGB，唯一一次编码进画布
```

天空本身来自两张 LUT：512×256 大气单散射（+ 一阶多次散射填蓝调）与 64×1 太阳透射率；天空再经 PMREM 烘成环境贴图点亮街道（`environmentIntensity 1.0`——美术红线是"剪影暗楼"，别抬这个值）。

环境图在烘焙前按**云量**调制（`render/environment.ts`：透射衰减 + 向灰靠拢减蓝 + 云底自发光），否则全阴时街道仍按晴天受光。`sky.setCover()` 会重算覆盖阈值并重烘环境图；注意 `PMREMGenerator` 每次返回新 RT，必须经 `onEnvironment` 回调交回给 `scene.environment`。

**剪影为什么必须是满分辨率的**：云在半分辨率下 march，剪影在满分辨率下。两者边界对不齐时，线性上采样会把"没有云"的空洞摊成一条 1–2 px 的裸天空亮边（黄昏的裸天空比云亮得多，于是读成"剪影在发光"）。所以：云 march 按**保守**深度裁剪（只在整个 march 像素都被几何盖住时才剪），几何与背景的合成则交给**满分辨率覆盖率**——场景通道清成透明黑，材质写 alpha=1，MSAA 解析后的 alpha 就是精确覆盖率。

### 建筑的画法

- `facadeTexture.ts` 在运行时 canvas 烘贴图：每 style 3 档 wear（墙变暗/积垢/亮灯率递减），albedo + emissive 两张（emissive 黑底只画亮窗）；1 张 = 4 开间 × 4 层，窗户物理尺寸恒定。
- `city.ts` 把同 style×wear 的楼合并成一个 BufferGeometry；每栋楼的亮度/冷暖用顶点色染（hash 于位置）；屋顶按风格分成双坡 / 女儿墙 + 平屋面，合成一个带材质分组的 `roofs` 网格；立面和屋顶挂件（雨棚、空调、水箱、冷却塔、钢架）合成一个 `fixtures` 网格。
- 树是骨架烘焙的 instanced 卡片（alphaTest 剪影）。切季节只换色调 uniform，叶几何按 3 ms/帧的预算分帧重烘，并按 (species, variant, density) 缓存——初建 27 ms 的同步卡顿已消除。
- 街具（灯杆/灯臂/灯头）是 instanced mesh，灯头按距离 smoothstep 淡出。电线是**朝向相机的条带**（一个 draw call 覆盖全城），不是 `LineSegments`：GL 线恒定 1 px，走动会在像素行间跳；条带带屏幕空间最小宽度（1.6 px），否则会从 4x MSAA 采样点之间漏成珠链。跨街电线与防护棚在 `src/render/overhead.ts`：落线复用同一套条带机制（更粗），棚架是实例化圆柱（立柱）+ 实例化立方体（横梁/顶板）。

## HUD 与小地图（`src/game/minimap.ts`）

左上角的状态文字下面压着一张 240×240 的小地图，和 Rust 端的 `plugins/minimap.rs` 同一套规则：

- **只画走过的街**：每条边按 25 m（半个 chunk）采样，探针中点落在**已探索 chunk** 里的那一段才画——所以地图是一条街一条街长出来的，走一半的街只显示走过的那一半。
- **三级线宽/配色**：街道 1.5 px 灰、主干道 2.5 px 亮灰、巷道 0.75 px 暗灰（ADR-0008/0009 的层级）。
- **玩家箭头**：三笔的箭头，随身体朝向（`body.yaw`，不是相机朝向）旋转。
- **没有面板底**：线直接画在天上，和原版一样不挡住要看的天空。

几何在 `src/core/minimap.ts`（纯 TS，可测），绘制在 `src/game/minimap.ts`（一块 2D canvas 叠在视图上）。`M` 切换显隐（默认显示，与原版一致），手机上多一个「地图」按钮。

## 画质档（`src/game/quality.ts`）

| 档 | march 步数 | 光采样 | march 分辨率 | pixelRatio | 树卡片 |
| --- | --- | --- | --- | --- | --- |
| low | 20 | 4 | 0.34 | 1.0 | 2 |
| medium | 32 | 5 | 0.42 | 1.25 | 4 |
| high | 56 | 6 | 0.5 | 1.5 | 6 |

高档位 56 步是一条美术下限：再低，`detailWeight(dt)` 的阻尼会吃掉屋顶线上方的薄云，雾白墙体薄片会在天上读成硬直线拼缝。

## 与 Bevy 版的关系

同一份设计 ADR，玩法逻辑各写一份；世界尺度常量同值，但 RNG 不同导致世界**不逐位一致**；存档不跨端。Web 端已知缺口：无云影。

## 当前状态与待办

渲染四症状（天空拼缝/剪影亮边/纸板感/反光）已于 2026-11-23–24 定位并修复（提交 `ae37ca4`、`ecae971`）；2026-11-25 清掉 backlog 前三项（切季分帧重烘、电线条带、IBL 按云量调制）。细节与验证手法见 [progress-2026-11-24](progress-2026-11-24.md) 的第四轮。剩余：全阴时云底硬边、`setCover()` 尚未接入游戏、立面近景 mip、`uTime` 精度。
