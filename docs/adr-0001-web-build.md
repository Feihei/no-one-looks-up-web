# ADR-0001：Web 版技术选型与天空管线

状态：接受

日期：2026-11-23

## 上下文

`no-one-looks-up`（Bevy 0.20 / Rust）是 Steam 版本的实现，已经完成 R0–R4、R3.13、R3.18、R6（287 个单测）。逻辑本身不复杂：正交网格布局、负形街道碰撞、四季参数、程序化树与立面、体积云。

但它有两个分发上的硬伤：

- **移动端分发**：Rust + Bevy 的产物是原生可执行文件，国内安卓渠道（TapTap）与 itch.io 网页版都要另做一套包；
- **Web 平台**：没有任何"浏览器直接玩"的路径，而"抬头看天"这个核心体验必须在手机上能立刻试到。

同时要避免重复维护两套玩法逻辑。结论是**渲染与输入分层移植**：与引擎无关的世界生成逻辑（布局、放置、碰撞、季节、存档）从 Rust 翻成一份纯 TypeScript 的核心库，两端共用同一份设计文档与断言；Bevy 端继续用 Rust 实现，Web 端用 Three.js 实现。

## 决策

### 平台与引擎

| 平台 | 实现 | 分发 |
|------|------|------|
| PC（Steam） | **不动**：Bevy 0.20.1 + 自研云 | Steam |
| 浏览器 | Three.js r0.187 + TypeScript + WebGL2 | itch.io 网页版 / 直接开链接 |
| 安卓 | Capacitor 外壳包同一份 Web 构建 | TapTap / 国内渠道 |

- 不用 Babylon.js：只需要一个透视相机、一组 instanced mesh、一套自定义 GLSL，Babylon 的引擎抽象在这个规模上全是负债；
- 不用 WebGPU：WebGL2 在 iOS 15+ / 主流安卓上覆盖率足够，而体积云的瓶颈是采样率不是 API 特性；
- 渲染后端自研：天空与云是 RawShaderMaterial + GLSL3 的多趟 pass（LUT / 体积 / 半分辨率 march / 合成），这部分本来就无法用引擎内置材质表达。

### 目录分层

```
src/core/     纯 TS，无 three.js：RNG、布局图、放置、碰撞、季节、存档格式
src/render/   three.js：网格构建、材质、天空 LUT、体积云、合成
src/game/     玩法：玩家控制、交互、UI、存档读写
src/lab/      天空实验室（美术验证用，独立入口）
```

`src/core` 的每个 Rust 模块都带一份 vitest，断言从 Rust 侧原样搬过来（几何验证 OVERLAPS=0、seed 确定性、存档 round-trip 等）。

### 天空管线（实验室已验证）

实验室（`src/lab`）已跑通黄昏 + 体积云的完整链路，WebGL2 下 Intel UHD 630 45–60 fps：

1. **大气**：球面行星上的 Rayleigh/Mie 单次散射 → 512×256 等距柱状 LUT + 64×1 太阳透射率 LUT；再跑一遍二次散射（MS）通道补黄昏的蓝调；
2. **云**：自研体积云，移植 Bevy 端 `src/plugins/clouds/` 的积云模型——Perlin-Worley 形状、Worley fBm 倍频、cumulus 包络/高度梯度、值侵蚀、云侧侵蚀、六采样光锥（黄金角）、Hillaire 三段多重散射、双瓣 HG（0.7 g=0.8 / 0.3 g=-0.5）、Beer-Powder；256³ / 2048 m 基础体积 + 64³ / 512 m 细节体积 + 256² / 16 km 天气图（直方图阈值保证云量精确）；
3. **合成**：半分辨率 march → 全分辨率合成（天空 + 空气透视 + 云的预乘辐亮度/透射率）→ 曝光 → ACES → sRGB。

### 与 Bevy 端云模型的一处偏离（重要）

Bevy 端 `common.wesl` 把**整条剖面**（包络 × 高度梯度 × 覆盖率 × 对流胞间隙）乘进值侵蚀的阈值里：

```wgsl
let d = envelope * heightGradient * r * gaps;
density = value_erosion(noise_composite(...), d) * cumulus_base(f);
```

这个 `d` 几乎处处远小于 1（典型 0.2–0.4），于是噪声必须接近最大值才能存活，**存活的只有噪声的最高频**——渲染出来是一整片"爆米花"，没有积云的团块结构。这是实测结论，不是猜测：实验室用同一份噪声、同一个天气图，只改阈值位置，形态立刻从噪点变成成片积云。

Web 端采用 Nubis Evolved 的原始形式：

```glsl
// 阈值只用覆盖率，剖面乘在结果上
density = value_erosion(composite, coverage) * (envelope * heightGradient * gaps);
```

低频噪声负责刻画形状，高频只负责把边缘撕毛。同样的噪声、同样的天气图，成片积云立刻成立。

**待办**：这条偏离应当回灌到 Bevy 端（`?bevy=1` 可切回旧模型对照），需要 Feihei 确认是否改 Rust 版。

### 已知缺口

| 缺口 | 影响 | 计划 |
|------|------|------|
| 无时域 resolve | 走两步云会抖；静态图看不出 | 移植 `resolve.wesl` 的 history + 3×3 clamp + 0.5 新旧混合（Three.js 里是两张 RT + 重投影矩阵） |
| 无云影 | 街上没有云的影子 | 天气图低分辨率近似 |
| 移动端画质档 | 目前只有桌面档 | 步数 24/32/48/64、march 分辨率 1/2 或 1/3、细节体积按档丢弃 |
| 地面/立面/树的网格 | 实验室用的是占位方块 | 移植 Rust 端的程序化网格（`tree_mesh.rs` / `facade.rs` / `roof.rs`）或改为预制 glTF |

## 被否选项

- **Capacitor 之外再做一个 Rust/WASM 客户端**：体积与维护成本翻倍，且 Bevy 的渲染栈要在 wasm 上重做，收益为零；
- **直接在 Bevy 里加 Web 导出**：Bevy 没有 Web 后端，等于自己写一个 wasm 渲染后端；
- **用 Babylon.js**：抽象层比需求还厚，且自定义 GLSL 多趟 pass 在它的材质系统里绕；
- **WebGPU 先行**：覆盖率不足，且体积云的瓶颈是采样率。

## 后果

- 两份实现并行维护，世界生成的**设计**（ADR-0002/0004/0008 的布局与碰撞模型）成为唯一事实来源，数值实现各写一份；
- 存档不跨端兼容：Web 端用 JSON，Rust 端用 serde 二进制；种子相同则世界相同（RNG 实现保持一致），但存档文件本身不通用；
- Web 端可以自由偏离渲染实现（时域、画质档、云影），Rust 端保持既有性能预算；
- 实验室（`src/lab`）保留为美术回归工具：改云参数后用 `tools/cdp-shot.mjs` 截图对比。
