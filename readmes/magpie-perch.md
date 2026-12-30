<div align="center">
  <img src="docs/icon.svg" width="88" height="88" alt="Magpie Perch icon" />

  <h1>Magpie Perch · 栖木</h1>

  <p><b>为 <a href="https://usemagpie.ai">Magpie</a> 打造的原生桌面额度悬浮窗</b></p>
  <p>将每个订阅、Coding Plan 与余额 Key 的剩余额度常驻视线边缘——不抢焦点、零 WebView，支持自由悬浮窗、贴边 Notch、Windows 任务栏条与周期日历。跨 Windows、macOS 与 Linux（X11 / XWayland）。</p>

  <p>
    <b>简体中文</b> | <a href="README.zh-TW.md">繁體中文</a> | <a href="README.en.md">English</a> | <a href="README.ja.md">日本語</a> | <a href="README.ko.md">한국어</a>
  </p>

  <p>
    <a href="https://www.npmjs.com/package/magpie-perch"><img src="https://img.shields.io/npm/v/magpie-perch?style=flat-square&label=version&color=blue" alt="npm version" /></a>
    <a href="https://www.npmjs.com/package/magpie-perch"><img src="https://img.shields.io/npm/dm/magpie-perch?style=flat-square&label=downloads%2Fmonth" alt="npm downloads" /></a>
    <img src="https://img.shields.io/badge/Magpie-plugin-8b5cf6?style=flat-square" alt="Magpie plugin" />
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-0078d7?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/Go-1.27-00add8?style=flat-square&logo=go&logoColor=white" alt="Go" />
    <img src="https://img.shields.io/badge/UI-MyGo%20(no%20WebView)-34e094?style=flat-square" alt="MyGo" />
    <img src="https://img.shields.io/badge/License-MIT-yellow?style=flat-square" alt="License" />
  </p>

  <p>
    <a href="https://shirolin.github.io/magpie-perch/"><img src="docs/promo/og-image.jpg" width="960" alt="栖木 · Magpie Perch — 静栖枝头，毫厘尽揽" /></a>
  </p>
</div>

---

## 效果预览

| 玻璃卡片（Glass） | 极简微仪表（Numbers） | 紧凑圆环（Rings） |
| :---: | :---: | :---: |
| ![玻璃卡片](docs/screenshots/glass.png) | ![极简微仪表](docs/screenshots/numbers.png) | ![紧凑圆环](docs/screenshots/rings.png) |

| 单账号卡（Tabs） | 周期日历（Calendar） | Magpie 未运行（Offline） |
| :---: | :---: | :---: |
| ![单账号卡](docs/screenshots/tabs.png) | ![周期日历](docs/screenshots/calendar.png) | ![Magpie 未运行](docs/screenshots/offline.png) |

> 截图基于脱敏样本 `fixtures/quotas.sample.json` 生成。明暗主题默认跟随 Magpie 设置，也可在设置页独立指定浅色或深色。

## 为什么用栖木

- **始终可见，绝不打断输入**：原生非激活窗口，点击、拖动与打开右键菜单都不会抢走当前输入焦点；不占任务栏图标，位置自动记忆，多屏拔插或分辨率变化时自动归位。
- **三种形态，四种样式**：可在**自由 HUD**（玻璃卡片 / 紧凑圆环 / 极简微仪表 / 单账号卡）、**贴边 Notch** 与 **Windows 任务栏条**之间随时切换，还有独立的**周期日历**查看当月重置节奏。
- **只读缓存，不惊动服务商**：后台自动轮询只读取 Magpie 本地缓存（`GET /v1/magpie/quotas?kept=1`）；仅在手动点「立即刷新」时，才按服务商触发 Magpie 的卡片刷新接口。
- **如实呈现边界状态**：读取失败时显示「无法读取额度 / 未知」，绝不伪造 0%；过期缓存标注「旧数据」；`$0.00` 以中性色呈现；`text` / `balance` / `unlimited` / `credits` 窗口按原意展示。

## 功能特性

| 能力 | 说明 |
| --- | --- |
| 四种 HUD 样式 | **玻璃卡片**：毛玻璃卡片、步调进度条、重置倒计时与点击展开详情；**紧凑圆环**：Magpie 风格横向圆环卡，内置步调结论与消耗曲线；**极简微仪表**：超紧凑单行列表，自带微周期标与 2px 步调底线；**单账号卡**：类似 CodexBar 的顶部账号 Tab，一次专注看一张舒展卡片。 |
| 贴边 Notch | 把悬浮窗拖到屏幕边缘（或在托盘菜单切换）即可收起为贴边圆环胶囊：每账号一圈额度，悬停展开详情卡、点击单刷该服务商；`Alt`+拖动胶囊或拖动远端圆点可在四边间自由换边，并按边与显示器分别记住位置。 |
| 任务栏模式（Windows） | 将原生额度圆环条停靠在 Windows 任务栏按钮左侧或右侧的空档中；启用期间自动隐藏自由 HUD 与贴边 Notch，悬停看详情、点击刷新。 |
| 周期日历 | 从托盘或右键菜单打开月历，集中查看各订阅当前周期的覆盖日期、重置时刻、步调配色与简单预测（预计耗尽日 / 预计重置时剩余）；仅基于当前状态计算，不保存历史数据。 |
| 实时毛玻璃透明 | Windows 11 保持窗口级 `Opacity = 1.0`，仅通过背景着色层响应 30%–100% 不透明度，避免系统将 Acrylic 降级为普通半透明。 |
| 系统托盘与原生菜单 | 托盘悬停动态提示当前最紧张的额度窗口（如 `栖木 · ChatGPT 5h 剩 12% (↻ 2h15m)`）；托盘与窗口右键菜单均支持立即刷新、打开周期日历、切换显示位置与样式、透明度预设、账号快捷显隐/排序、锁定位置、打开设置页、重启与退出。 |
| 沙箱设置页 | 内嵌于 Magpie 侧边栏的「栖木 · 额度悬浮窗」：分**常规 / 外观 / 账户 / 高级**四组，顶部支持中英文与同义词搜索；每项标明默认值并可一键恢复，破坏性操作沉底并二次确认，修改自动保存、实时生效。 |
| 服务商图标与配色 | 自动复用并缓存 Magpie 各服务商的官方图标（`providers:list`），支持图标 / 字母 / 圆点 / 关闭四种模式（缺失时自动回退为首字母徽标）；进度条支持统一青色或服务商品牌色。 |
| 深度跟随 Magpie 偏好 | 自动读取 Magpie `settings.json`：界面语言、明暗主题（`system / light / dark`）、强调色、字体、百分比口径（`quotaLeft`）、轮询间隔（`trayUsageEvery`）、额度提醒（`usageAlert`）以及托盘账号显隐与排序（`panelUsageHidden` / `usageOrder`）均可无缝跟随或按需覆盖。 |
| 离线重连与多屏安全 | Magpie 未运行时显示离线卡片并温和退避重连，恢复后自动回到数据视图；显示器拔插、分辨率或 DPI 变化时自动把窗口夹回当前工作区。 |
| 干净的生命周期 | 插件停用、卸载或 Magpie 退出时，helper 监听 `stdin EOF` 并在几十毫秒内优雅退出，不留孤儿进程；按状态目录命名互斥锁防止重复启动。 |

## 安装方法

### 方式一：从 npm 安装（推荐）

在能访问 `magpie` 命令的终端中执行：

```powershell
magpie plugin add magpie-perch
```

包页面：[npmjs.com/package/magpie-perch](https://www.npmjs.com/package/magpie-perch)。也可在 Magpie 的 **Plugins → Discover** 中按名称或关键词搜索安装。

### 方式二：从 GitHub 安装

```powershell
magpie plugin add github:Shirolin/magpie-perch
```

同样可在 **Plugins → Discover → Unofficial, on GitHub** 中找到（仓库带有 `magpie-plugin` topic）。

### 方式三：本地目录安装（开发 / 试用）

```powershell
git clone https://github.com/Shirolin/magpie-perch.git
magpie plugin add ./magpie-perch
```

### 方式四：使用独立 `HOME` 沙盒测试（不影响真实 Magpie 配置）

```powershell
$sandbox = Join-Path $env:TEMP "magpie-sandbox"
New-Item -ItemType Directory -Force "$sandbox\.config" | Out-Null
$env:HOME = $sandbox
$env:USERPROFILE = $sandbox
$env:XDG_CONFIG_HOME = "$sandbox\.config"
$env:LOCALAPPDATA = "$sandbox\AppData\Local"

magpie plugin add ./magpie-perch
magpie plugin list
```

### 首次使用

1. 启用插件后，Magpie 侧边栏的 **Plugins** 分组会出现 **「栖木 · 额度悬浮窗」** 设置页。
2. 悬浮窗会自动出现在桌面，系统托盘同步出现栖木图标；直接拖动到顺手位置即可自动记忆。
3. 打开设置页按需调整显示位置、外观样式、不透明度、刷新间隔与账号显隐，所有改动即时生效，无需重启。

更新插件：`magpie plugin update`。

## 日常交互

| 操作 | 效果 |
| --- | --- |
| 左键拖动悬浮窗 | 移动窗口并记住位置（锁定位置后禁用）；拖到工作区边缘自动吸附为贴边 Notch |
| 点击玻璃/圆环卡片 | 展开或收起该账号的窗口详情与步调明细 |
| 悬停 Notch / 任务栏圆环 | 展开该账号的详情卡；点击圆环只刷新该服务商 |
| `Alt`+拖动胶囊 / 拖动圆点 | 沿屏幕四边移动 Notch，松开后记住当前边与位置 |
| 右键窗口空白或卡片 | 打开原生右键菜单；在卡片上右键还可直接展开/收起详情、隐藏该账号或上移/下移 |
| 悬停托盘图标 | 显示当前最紧张的额度窗口（如 `栖木 · ChatGPT 5h 剩 12% (↻ 2h15m)`） |

**窗口右键菜单**

| 菜单项 | 说明 |
| --- | --- |
| 立即刷新 | 对每个不同服务商并发调用 Magpie 卡片刷新接口（`POST /v1/magpie/quotas/refresh?provider=...`，含按需读取的卡片）后再读取最新缓存；刷新期间显示「正在刷新…」并防重入 |
| 周期日历… | 打开或关闭当前周期重置月历 |
| 显示位置 ▸ | 在自由 HUD / 贴边 Notch / 任务栏左侧 / 任务栏右侧之间切换 |
| 悬浮窗样式 ▸ | 切换玻璃卡片 / 紧凑圆环 / 极简微仪表 / 单账号卡 |
| 进度条配色 ▸ | 切换统一青色或服务商品牌色 |
| 透明度 ▸ | `100%（深沉）` / `85%（推荐）` / `65%（通透）` / `45%（极透）` |
| 按额度紧张程度排序 | 勾选后将最紧张的账号置前 |
| 重置时间显示为具体时刻 | 在相对倒计时与具体时钟时刻之间切换 |
| 切换为已用/剩余比例 | 快速切换百分比显示口径 |
| 账号显隐与排序 ▸ | 「账号显隐与排序跟随 Magpie」开关、各账号显隐勾选、显示全部账号、重置账号顺序 |
| 锁定位置 | 勾选后禁止拖动，避免误触 |
| 设置… | 打开设置页 |
| 隐藏到托盘 | 隐藏窗口，可通过托盘菜单「显示悬浮窗」恢复 |
| 重启 / 退出 | 优雅重启或结束当前 helper 进程 |

**托盘菜单**：显示/隐藏悬浮窗、立即刷新、周期日历…、设置…、取消贴边（仅贴边态）、显示位置、悬浮窗样式、按额度紧张程度排序、贴边 Notch 选项（显示方式 / 贴边位置 / 重新居中）、悬浮窗位置、账号显隐与排序、重启、退出。

> 在悬浮窗或托盘中手动调整账号显隐或排序时，若当前开启了「账号显隐与排序跟随 Magpie」，会先按当前展示结果生成快照并自动关闭跟随，再应用本次修改，不会丢失你正在关注的账号集合。

## 设置页选项

设置页分为 **常规 / 外观 / 账户 / 高级** 四组，顶部提供支持中英文与同义词的搜索框；每项均标注默认值并带单项恢复按钮，所有修改自动保存并热生效。

| 分组 / 选项 | 范围 / 默认 | 说明 |
| --- | --- | --- |
| **常规** | | |
| 显示位置 | 自由 HUD（默认）/ 边缘吸附 Notch / 任务栏 | 决定栖木的常驻形态（任务栏选项仅在 Windows 显示） |
| 任务栏条位置 | 左（默认）/ 右 | 仅在显示位置选择「任务栏」时出现 |
| 悬浮窗置顶显示 | 开启（默认）/ 关闭 | 关闭后悬浮窗不再始终浮于其他窗口之上 |
| 百分比显示 | 跟随 Magpie 设置（默认）/ 剩余 / 已用 | 「跟随 Magpie 设置」实时同步 Magpie 的「剩余优先」（`quotaLeft`） |
| 用量警戒阈值 | 50%–95%（步进 5%），默认 80% | 用量达到阈值转琥珀色，耗尽转红色 |
| 额度提醒通知 | 跟随 Magpie 设置（默认）/ 关闭 / 达到警戒阈值 / 耗尽时 | 跟随 Magpie 时由 Magpie 按 `usageAlert` 提醒，悬浮窗不重复弹通知 |
| **外观** | | |
| 明暗主题 | 跟随 Magpie 设置（默认）/ 浅色 / 深色 | 默认同步 Magpie 主题，也可独立指定组件深浅色 |
| 悬浮窗样式 | 玻璃卡片（默认）/ 紧凑圆环 / 极简微仪表 / 单账号卡 | 带实时缩略预览的单选卡片（仅自由 HUD 生效） |
| 服务商图标 | 图标（默认）/ 字母 / 圆点 / 关闭 | 优先使用 Magpie 缓存的官方图标，缺失时自动回退 |
| 进度条配色 | 统一青色（默认）/ 服务商品牌色 | 正常水位统一用青色，或按服务商区分品牌色 |
| 背景不透明度 | 30%–100%，默认 85% | 实时调节磨砂背景着色层深浅 |
| **账户** | | |
| 账号显隐与排序跟随 Magpie | 关闭（默认）/ 开启 | 沿用 Magpie 的 `panelUsageHidden` 与 `usageOrder`；手动改动会自动快照并关闭跟随 |
| 账号显隐与排序 | 勾选显示 + ↑ ↓ | 支持一键「全部显示」；「全部隐藏」需二次确认，置于列表底部 |
| **高级（默认折叠）** | | |
| 显示顶部标题栏 | 开启（默认）/ 关闭 | 控制是否显示「栖木」标题与刷新时间 |
| 显示重置倒计时 | 开启（默认）/ 关闭 | 仅玻璃卡片生效；关闭后进度条更宽 |
| 显示套餐徽章 | 开启（默认）/ 关闭 | 仅玻璃卡片生效（如 Plus、Pro） |
| 步调刻度与消耗提示 | 开启（默认）/ 关闭 | 匀速刻度、超支缺口与预计耗尽时间 |
| 圆环卡片消耗曲线 | 开启（默认）/ 关闭 | 仅紧凑圆环生效（展开详情时始终可见） |
| Notch 尺寸 | 50%–125%（步进 5%），默认 100% | 统一缩放 Notch 胶囊、圆环、图标与展开卡片 |
| 周额度环 | 外侧（默认）/ 内侧 / 关闭 | 在 Notch 周期环内/外侧以副环展示周额度 |
| 边框厚度 | 0–3px，默认 2.5px | 设为 0 时隐藏边框 |
| 边框不透明度 | 0%–100%，默认 15% | 边框厚度为 0 时自动禁用 |
| Notch 圆环账号 | 默认全部勾选 | 指定贴边 Notch 中显示的圆环账号 |
| 后台刷新间隔 | 跟随 Magpie 设置（默认）/ 15 / 30 / 45 / 60 / 120s | 仅轮询 `?kept=1` 缓存接口；跟随 Magpie 时采用 `trayUsageEvery` |
| Magpie 端口 | 留空 / 0 = 自动（默认 3425） | 依次读取 `gateway.json`、`settings.json`，最后回落至 3425；非法输入就地提示 |
| 恢复默认设置 | 二次确认 | 独立置于页脚；恢复外观、布局、通知、账号显隐与高级选项，保留已缓存的品牌图标 |

> Magpie 的 `magpie.options.set()` 限流为每秒 1 次，设置页内置 1.1 秒节流合并队列，拖动滑杆会自动合并保存。

## 数据来源与隐私安全

- **运行时仅走本机回环**：额度轮询与刷新只访问 `127.0.0.1` 上的 Magpie 本地网关，无遥测、无数据上报。Windows 预编译二进制随 npm 包分发，全程零外网请求；macOS / Linux 首次启动若本地缺少对应平台 helper，仅从本仓库的 GitHub Releases 下载并校验 `SHA256SUMS`。
- **只读 Magpie 配置**：仅从 `~/.config/magpie/settings.json` 读取 `lang` / `theme` / `accent` / `quotaLeft` / `port` / `trayUsageEvery` / `usageOrder` / `panelUsageHidden`，从 `gateway.json` 读取 `addr`，从不改写。
- **缓存与实时严格分离**：后台轮询 100% 请求 `GET /v1/magpie/quotas?kept=1`；只有手动点击「立即刷新」才调用 `POST /v1/magpie/quotas/refresh?provider=...` 并重新读取缓存。每次请求都会记录在状态目录的 `requests.jsonl` 中，随时可审计。
- **零凭据留存**：不读取、不存储任何邮箱、API Key 或登录令牌；同步给设置页的 `accounts-index.json` / `knownAccounts` 仅包含脱敏后的展示摘要。
- **本地状态目录**：默认位于 `%LOCALAPPDATA%\magpie-perch`（macOS / Linux 对应各自的用户数据目录，均可通过 `MAGPIE_PERCH_STATE_DIR` 覆盖）：
  - `config.json` — 插件壳写入的声明式配置（热同步给 helper）；其中 `providerLogos` 为 `providers:list` 图标 data URL 缓存（单图与总量均 ≤ 256 KiB、最多 32 个，仅接受 svg/png/jpeg/gif/ico）
  - `state.json` — 窗口坐标、锁定状态、隐藏标记与快捷菜单覆写
  - `accounts-index.json` — 脱敏账号摘要，供设置页渲染账号列表
  - `requests.jsonl` — 轮询与手动刷新请求日志
- **零安装脚本**：`package.json` 不含 `postinstall` 等生命周期脚本。

## 架构

采用双层职责分离设计：

1. **插件壳 + 沙箱设置页（Bun / TypeScript + 纯 HTML/CSS/JS）**
   - [index.ts](index.ts) 运行在 Magpie Bun 插件宿主中：按平台解析或下载 helper，按 SHA-256 拷贝到状态目录（避免文件锁阻塞更新/卸载），以指数退避守护进程、将 `plugins.json` 选项热同步至 `config.json`，并在停用/卸载/宿主退出时确保 helper 优雅退出。
   - [page/index.html](page/index.html) 运行在 Magpie 沙箱 iframe 中（`sandbox="allow-scripts"` + 严格 CSP，无内联脚本、无 `fetch`），仅通过 `_magpie/bridge.js` 的 `magpie.options.get()/set()` 与 `magpie.read("providers:list")` 交互，并使用 `--magpie-*` 变量跟随宿主主题。helper 的快捷操作以 stdout JSON 行 `options-patch` 上报，由插件壳作为 `plugins.json` 唯一写入者落盘并同步 `config.json`。
2. **跨平台原生 Helper（Go + [MyGo](https://github.com/egoist/mygo)）**
   - 源码位于 [helper/](helper/)，构建为单个无外部运行库依赖的原生可执行文件（Windows 产物 [bin/magpie-perch-win32-x64.exe](bin/magpie-perch-win32-x64.exe) 约 `14.5 MB`，`CGO_ENABLED=0`、`-tags "mygo_nowebview,mygo_noinspector"`、`-ldflags="-s -w -H=windowsgui"`）。
   - helper 独立轮询 Magpie 本地网关，按状态目录单实例互斥运行，并通过监听 `stdin EOF` 杜绝孤儿进程。

## 技术选型：`MyGo` vs `nsh`

**结论：采用 `MyGo`（`github.com/egoist/mygo v1.0.0-beta.14`，纯原生 UI，零 WebView）。**

| 维度 | `MyGo`（选定） | `nsh`（`longbridge/nsh`） |
| :--- | :--- | :--- |
| **构建与单文件分发** | Windows 下 `CGO_ENABLED=0` 纯 Go 经 `syscall` 调用 Direct3D 11 + DirectComposition，直接产出单个 `.exe`（约 14.5 MB），零 DLL、零 WebView2、无需 MSVC，非常适合随 npm 包分发 | 产物为目录形态（`<name>.exe` + `.zip` JS bundle），依赖 MSVC，不利于随 npm 包分发 |
| **无边框 / 透明 / 圆角** | 原生 `Frameless` + `Transparent` + `CornerRadius`（Win11 `DWMWCP_ROUND`，8px 系统圆角） | 支持 `transparent`（Rust 创建期选项），配置链路更重 |
| **置顶与隐藏任务栏** | 原生 `Panel` + `AlwaysOnTop` + `SkipTaskbar`（`WS_EX_TOPMOST` + `WS_EX_TOOLWINDOW`） | 支持 `level: "floating"` + `skip_taskbar` |
| **不抢焦点（HUD 核心）** | 原生 `DisableFocus`（`WS_EX_NOACTIVATE`），显示、点击、拖动全程不抢前景焦点；提供 `NativeHandle()`（`HWND`）出口 | 顶层窗口无现成 `DisableFocus` 开关，需自行修改 Win32 扩展样式 |
| **毛玻璃材质** | `Vibrancy: mygo.VibrancyHUD` 直接映射 Win11 系统 Acrylic（`DWMWA_SYSTEMBACKDROP_TYPE = DWMSBT_TRANSIENTWINDOW`），配合轻量 `WM_NCACTIVATE` 子类化保持非激活态材质 | 支持单 View `CreateHostBackdropBrush`，但开启后强制整帧重绘 |
| **托盘与右键菜单** | 原生 `mygo.NewTray`（Explorer 重启自动恢复、动态 ToolTip）与 Win11 原生深色圆角菜单 | 支持 `Tray.set` 与 `TrackPopupMenuEx` |
| **同类参考** | `jae-jae/magpie-pulse` 即基于 MyGo，模式成熟可对照 | 无已知 Magpie HUD 实践 |

### Windows 11 实测关键细节

1. **避免对 Acrylic 窗口设窗口级 `Opacity < 1.0`**：`SetOpacity(< 1.0)` 会附加 `WS_EX_LAYERED`，导致 DWM 将 Acrylic 降级为普通半透明。栖木始终保持窗口 `Opacity = 1.0`，仅调节背景着色层 Alpha。
2. **圆角对齐**：内层容器与 Win11 的 8px 系统圆角精确对齐，消除四角双线。
3. **非激活态 Acrylic 保活**：`DisableFocus` 窗口从未获得激活态，helper 通过 `comctl32` `SetWindowSubclass` 在 `WM_NCACTIVATE` 中维持 DWM 激活框，同时不抢占键盘焦点。

## 构建与测试

环境要求：`Go >= 1.27`（Windows 纯 Go 构建无需 CGO / MSVC）、`Bun >= 1.2`。

```powershell
# 1. 构建当前平台 helper（可用 --os windows|darwin|linux 与 --arch amd64|arm64）
bun run build:helper

# 2. 运行类型检查与全部单元测试（Bun 插件契约测试 + Go helper 逻辑测试）
bun run typecheck
bun run test

# 3. 使用脱敏样本离线调试悬浮窗 UI
.\bin\magpie-perch-win32-x64.exe --fixture .\fixtures\quotas.sample.json --style glass

# 4. 预览 npm 打包清单
npm pack --dry-run
```

helper 还支持 `--config`、`--style`、`--theme`、`--port`、`--state-dir`、`--calendar-open`、`--capture-out`（离屏截图，不抢焦点）、`--probe-out` 与 `--auto-exit` 等调试参数。

## 发布流程

1. 更新 `package.json` 版本号与 `CHANGELOG.md`，运行 `bun run build:helper` 重建 `bin/` 并提交。
2. 推送与 `package.json` 一致的版本 tag（例如 `v0.4.3`）：

```powershell
git tag v0.4.3
git push origin v0.4.3
```

`.github/workflows/release.yml` 会先在 Windows runner 上校验版本号并执行测试，再分别于 Windows / macOS / Linux runner 上构建各平台 helper，将 Windows exe 打入 npm 包（通过 npm Trusted Publishing 发布），并将全部平台二进制与 `SHA256SUMS` 上传到 GitHub Release。

## 目录结构

```text
magpie-perch/
├── index.ts                          # Magpie 插件入口（仅默认导出插件对象）
├── src/
│   ├── paths.ts                      # 路径解析与沙盒 HOME 隔离
│   ├── config-sync.ts                # plugins.json 启停检测与选项/账号索引同步
│   ├── helper-fetch.ts               # 非 Windows 平台 helper 按版本下载与 SHA-256 校验
│   └── supervisor.ts                 # exe 哈希拷贝防锁、退避守护与生命周期管理
├── page/                             # 沙箱设置页（纯 HTML/CSS/JS + bridge.js）
├── helper/                           # 跨平台原生 Go + MyGo helper 源码与单测
├── bin/magpie-perch-win32-x64.exe    # 预编译 Windows 单 exe（随包分发）
├── scripts/build-helper.mjs          # Helper 构建脚本
├── fixtures/quotas.sample.json       # 脱敏真实 /v1/magpie/quotas?kept=1 样本
├── test/plugin.test.ts               # Bun 插件契约与守护测试
└── docs/
    ├── icon.svg                      # 插件图标
    └── screenshots/                  # 玻璃 / 数值 / 圆环 / 单账号卡 / 周期日历 / 离线截图
```

## 已知限制

- **平台分发方式**：npm 包内置 Windows（`win32/x64`）exe；macOS（`arm64` / `x64`）与 Linux（`x64` / `arm64`）helper 发布在对应版本的 GitHub Release，首次启动若本地 `bin/` 缺失，会自动下载、校验 `SHA256SUMS` 并按版本缓存。
- **Linux**：需安装 GTK 4（有 GPU 时优先 Vulkan，无 GPU 时自动回退 Cairo/CPU 渲染）。正式支持 X11 / XWayland；未设置 `GDK_BACKEND` 时插件默认设为 `x11`。原生 Wayland 无法可靠提供全局鼠标坐标、置顶与贴边（GNOME 无 layer-shell），暂不支持。Linux 无系统毛玻璃，悬浮窗自动回退为高不透明度卡片。
- **macOS**：helper 以 accessory 应用运行（不显示 Dock 图标）。CI 产物为 ad-hoc 签名；若下载文件带有隔离属性，Gatekeeper 可能拦截，需手动放行（`xattr -dr com.apple.quarantine`）或等待后续公证。
- **Windows 10 与远程桌面（RDP）**：Windows 10 不支持 Win11 `DWMWA_SYSTEMBACKDROP_TYPE`，Windows 11 在 RDP 会话或关闭系统透明效果时也会按策略禁用 Acrylic；上述环境下会自动回退为半透明 / 半哑光圆角卡片。
- **设置页账号清单同步时机**：沙箱设置页无法直连网关，首次启用后由 helper 拉取并同步脱敏账号清单；若刚打开时列表为空，等待 1–2 秒重新打开即可。
- **写限流节流**：受 `magpie.options.set()` 每秒 1 次限制，拖动透明度或阈值滑杆时以 `1.1s` 节流合并保存。
- **仅展示 Magpie 已有额度**：插件只读取 Magpie 本地网关的缓存与刷新接口，不直接登录任何厂商；数据新鲜度取决于 Magpie 自身的轮询策略。

## 故障排查

| 现象 | 处理方法 |
| --- | --- |
| 设置页一直显示「正在等待悬浮窗同步账号清单…」 | 等待 1–2 秒重新打开设置页，或确认插件已启用且 Magpie 正在运行 |
| 悬浮窗显示「Magpie 未运行」 | 启动 Magpie；若自定义了端口，在设置页「Magpie 端口」中填写，或留空自动读取 |
| 悬浮窗找不到了 | 右键托盘图标 →「显示悬浮窗」；若窗口跑到屏幕外，删除状态目录的 `state.json` 后重新启用插件 |
| 拖动不透明度后稍等才保存 | 正常现象，受 `magpie.options.set()` 限流影响，设置页会以 1.1 秒合并写入 |
| Windows 10 / RDP / Linux 下没有毛玻璃 | 宿主不支持系统级 Acrylic 时的正常回退，不影响额度查看与交互 |
| 停用插件后仍有残留进程 | 正常情况下 `stdin EOF` 会令 helper 在几十毫秒内退出；若遇异常可手动结束 `magpie-perch-*` 进程 |

## 致谢

- [Magpie](https://usemagpie.ai) — 本地 AI 网关、额度 API 与插件宿主。
- [egoist/mygo](https://github.com/egoist/mygo) — 跨平台纯 Go 原生 UI 框架（Windows D3D11 / macOS / Linux GTK 4）。
- [jae-jae/magpie-pulse](https://github.com/jae-jae/magpie-pulse) — MyGo 风格的 Magpie 额度悬浮窗参考。
- [biedongbin/magpie-quota-hud](https://github.com/biedongbin/magpie-quota-hud) — 高完成度 Magpie 额度 HUD，文档与交互参考。
- [hongmaple0820/magpie-plugin-pack](https://github.com/hongmaple0820/magpie-plugin-pack) — Magpie 插件壳与桌面 HUD 实践参考。

## 赞助与支持

如果栖木让日常查看额度更顺手，欢迎支持开发者的持续维护：

- ❤️ **爱发电 (Afdian)**：[https://ifdian.net/a/shirolin](https://ifdian.net/a/shirolin)
- ☕ **Ko-fi**：[https://ko-fi.com/shirolin](https://ko-fi.com/shirolin)

## 参与贡献

欢迎提交 issue 与 PR。开始前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与[行为准则](CODE_OF_CONDUCT.md)；如发现安全问题，请按 [SECURITY.md](SECURITY.md) 私下报告，切勿公开提交 issue。

## 许可证

[MIT](LICENSE) © Magpie Perch Contributors
