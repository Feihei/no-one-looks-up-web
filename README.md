# No One Looks Up Even Alone — Web 版

《即使独自漫步你也很少看天》的浏览器 / 安卓版。Three.js + TypeScript 写的第一人称无尽散步：正交网格街区、负形街道、黄昏固定天空、体积云、四季、探索计数。

Steam（PC）版仍然是 `no-one-looks-up`（Rust + Bevy 0.20），两边共用同一份设计 ADR，玩法逻辑各写一份（见 [`docs/adr-0001-web-build.md`](docs/adr-0001-web-build.md)）。

## 跑起来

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

操作：桌面 `W/S` 前后走、`A/D` 转身、鼠标抬头（22.55°–60°）、`E/Q` 调速、`M` 小地图、`1–4` 换季；手机左半屏摇杆走/转、右半屏拖拽抬头、右下角按钮调速、地图与开陀螺仪。

触屏界面按**主指针**判定（`(pointer: coarse)`）：带触摸屏的笔记本仍算桌面，不显示摇杆；手机与平板才显示。

### 美术回归截图

改完云/天空参数后截图对比：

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

## 文档

| 文档 | 内容 |
|------|------|
| [`AGENTS.md`](AGENTS.md) | 代理工作守则：硬性约束、验证手法、已知的坑 |
| [`docs/architecture.md`](docs/architecture.md) | 总体架构：层职责、世界生成管线、渲染五段管线 |
| [`docs/adr-0001-web-build.md`](docs/adr-0001-web-build.md) | Web 版技术选型 ADR |
| [`docs/progress-2026-11-24.md`](docs/progress-2026-11-24.md) | 最近一轮渲染修复交接 + 剩余 backlog |

## 目录

```
src/core/     纯 TS，无 three.js：RNG、布局图、放置、碰撞、季节、存档、玩家、树形
src/render/   three.js：立面贴图、街区几何、instanced 树与街具、天空/云/时域管线
src/game/     玩法：菜单、行走、触屏、陀螺仪、画质档
src/lab/      天空实验室（美术工具，独立入口）
tools/        CDP 截图脚本（游戏页 / 实验室页）+ 常驻 Edge 的启动与连接
```

`src/core` 里每个 Rust 模块都有一份 vitest，断言从 Rust 侧原样搬过来；因为两端的 RNG 不同（Rust 是 ChaCha12，Web 是 sfc32），断言一律是关系型的而不是数值型的。

## 已知差异（相对 Bevy 版）

- 同一 seed 在两端生成的世界**不逐位一致**（RNG 不同 + 街道净空判据的两条修正规则，见 ADR）；
- 存档不跨端；
- 跨街层（`overhead.rs`）已移植，但**配对方式不同**：Rust 按合并后的图边（left/right block），Web 的图边是 50 m 格边，改用共享格边的 key 配对；两侧杆位按沿街排名配对（下标 zip 在反向走向下会配出 25 m 大斜线）；防护棚立柱相对各自的 inset 计算退让带；跨街线多一条"沿街偏斜 ≤ 12 m"的规则；
- 没有云影（Bevy 端也没有）。
