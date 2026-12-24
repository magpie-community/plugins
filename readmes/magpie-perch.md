<div align="center">
  <img src="docs/icon.svg" width="88" height="88" alt="Magpie Perch icon" />

  <h1>Magpie Perch · 栖木</h1>

  <p><b>原生额度悬浮窗插件，为 <a href="https://usemagpie.ai">Magpie</a> 本地 AI 网关而生</b></p>
  <p>把每个订阅、Coding Plan 与余额 Key 的剩余额度常驻桌面：不抢焦点、零 WebView。支持 Windows、macOS 与 Linux（X11 / XWayland）。</p>

  <p>
    <b>简体中文</b> | <a href="README.en.md">English</a>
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
</div>

---

## 效果预览

| 玻璃样式（Glass） | 极简数值（Numbers） | Magpie 未运行（Offline） |
| :---: | :---: | :---: |
| ![玻璃样式](docs/screenshots/glass.png) | ![极简数值](docs/screenshots/numbers.png) | ![Magpie 未运行](docs/screenshots/offline.png) |

另有紧凑圆环与「单账号卡」：顶部账号 Tab，一次只展开一张更舒展的账号卡。

> 截图来自脱敏样本 `fixtures/quotas.sample.json`，深浅色主题跟随 Windows 系统设置自动切换。

## 10 秒了解

- **常驻桌面、不抢焦点**：`WS_EX_NOACTIVATE` 窗口，点击、拖动、右键菜单全程不打断当前输入；点击不进任务栏，位置自动记忆并在多屏拔插时夹回可见区域。
- **多样式、可调透明度**：Win11 系统级 Acrylic 毛玻璃 + 进度条 + 重置倒计时（玻璃）、紧凑圆环、超紧凑百分比列表（极简数值），或类似 CodexBar 的顶部 Tab 单账号卡；透明度滑杆只调背景着色层，保留系统实时模糊不降级。
- **只读缓存，不打扰厂商**：后台轮询 **只请求** `GET /v1/magpie/quotas?kept=1`；只有手动点「立即刷新」才对每个不同提供方调用 Magpie 的卡片刷新接口 `POST /v1/magpie/quotas/refresh?provider=...`（包括 agy-cli / agy-tui 等仅在用户要求时读取的卡片），完成后读取最新缓存。
- **诚实展示边界状态**：错误显示「无法读取额度 / 未知」，不伪造 0%；旧数据标注「旧」药丸；`$0.00` 用中性色；`text` / `balance` / `unlimited` / `credits` 窗口如实呈现。

## 功能特性

| 能力 | 说明 |
| --- | --- |
| 多样式 | **玻璃**：毛玻璃卡片、每窗口进度条、重置倒计时；**圆环**：紧凑横向圆环卡；**极简数值**：单行「账号 + 剩余百分比」，18 个账号也只需一列；**单账号卡**：顶部账号 Tab，一次只看一张舒展卡片。 |
| 边缘 Notch | 把悬浮窗拖到屏幕边缘（或托盘菜单）即收成贴边胶囊：每个账号一圈额度，悬停展开详情卡；`Alt`+拖动胶囊或拖动远端圆点可在四边间换边，并按边与显示器分别记忆位置。 |
| 周期日历 | 托盘或右键菜单打开月历，只展示当前周期与下一次重置：周期覆盖日、重置日、节奏配色，以及复用现有节奏机制的简单预测（预计耗尽日 / 预计重置时剩余）；不保存历史。 |
| 实时透明 | 窗口级保持 `Opacity = 1.0`，由背景着色层响应透明度（30%–100%），避免 Win11 把 Acrylic 降级为普通半透明。 |
| 系统托盘 | 托盘图标悬停动态显示当前最紧张的额度窗口；菜单支持显示/隐藏、立即刷新、切换样式、悬浮窗四角定位、账号显隐与排序子菜单、重启、退出。 |
| 原生右键菜单 | 立即刷新、切换样式、透明度预设（100% / 85% / 65% / 45%）、账号显隐与排序（卡片右键可直接隐藏该账号或上移/下移）、锁定位置、隐藏到托盘、重启、退出。 |
| 设置页 | Magpie 沙箱内的「栖木 · 额度悬浮窗」：常规 / 外观 / 账户 / 高级四组，顶部支持中英文与同义词搜索；每项标出默认值并带单项恢复，危险操作沉底并二次确认，修改自动保存、热生效；界面文案跟随 Magpie 界面语言自动切换中英文。 |
| 服务商图标 | 复用 Magpie 各 provider 的官方图标（`providers:list` 读取并缓存），每张账号卡/数值行以「图标 + 文字」显示；图标模式可选 图标（默认）/ 字母徽标 / 彩色圆点 / 关闭，缺失或不可用时自动回退为字母徽标。 |
| 个性化显示 | 可切换「剩余 / 已用」百分比与进度条口径，隐藏标题栏、重置倒计时或套餐徽章；极简数值也可只留账号与数字。 |
| 窗口与提醒 | 置顶可关；贴边位置可拖动记忆，托盘右键提供重新居中；用量首次越过警戒阈值或耗尽时弹出 Windows 系统通知，同一窗口不重复打扰。 |
| 账号排序 | 设置页用 ↑ ↓ 调整账号展示顺序，与显隐开关一起热生效；悬浮窗卡片 / 托盘右键可快捷显隐与排序。 |
| 离线重连 | Magpie 未运行时显示「Magpie 未运行」卡片并温和退避重连；Magpie 恢复后自动回到数据视图。 |
| 多屏安全 | 拖动位置持久化；显示器拔插、分辨率或 DPI 变化时自动把窗口夹回当前工作区。 |
| 跟随 Magpie 偏好 | 自动读取 Magpie `settings.json`：百分比口径跟随「剩余优先」开关（可单独覆盖），轮询间隔可跟随托盘用量刷新间隔（`trayUsageEvery`），额度提醒可交给 Magpie 自己的 `usageAlert` 通知处理（悬浮窗不再重复弹），账号显隐与顺序可跟随托盘面板隐藏列表与 Usage 页排序（`panelUsageHidden` / `usageOrder`）；HUD 语言、主题（`system / light / dark`）与强调色（边框和状态点）同样跟随 Magpie；浅色对比度已单独调校。 |
| 生命周期干净 | 插件停用 / 卸载 / Magpie 退出时 helper 监听 `stdin EOF` 并在几十毫秒内优雅退出，零孤儿进程；按状态目录命名互斥锁防多开。 |

## 安装方法

### 方式一：从 npm 安装（推荐）

在能访问 Magpie 的终端执行：

```powershell
magpie plugin add magpie-perch
```

包页面：[npmjs.com/package/magpie-perch](https://www.npmjs.com/package/magpie-perch)。插件市场（Plugins → Discover）也会按包名或关键词找到它。

### 方式二：从 GitHub 安装

```powershell
magpie plugin add github:Shirolin/magpie-perch
```

也可以在 Magpie 的 **Plugins → Discover → Unofficial, on GitHub** 中找到（仓库带 `magpie-plugin` topic）。

### 方式三：本地文件夹安装（开发 / 试用）

```powershell
git clone https://github.com/Shirolin/magpie-perch.git
magpie plugin add ./magpie-perch
```

### 方式四：使用独立 `HOME` 沙盒测试（不触碰真实 Magpie 配置）

```powershell
$sandbox = "D:\tmp\magpie-sandbox"
New-Item -ItemType Directory -Force "$sandbox\.config" | Out-Null
$env:HOME = $sandbox
$env:USERPROFILE = $sandbox
$env:XDG_CONFIG_HOME = "$sandbox\.config"
$env:LOCALAPPDATA = "$sandbox\AppData\Local"

magpie plugin add D:\Project\magpie-perch
magpie plugin list
```

### 首次运行

1. 启用插件后，Magpie 侧边栏 **Plugins** 分组会出现设置页 **「栖木 · 额度悬浮窗」**。
2. 桌面自动弹出悬浮窗，托盘区出现栖木图标；拖动到顺手的位置即可，位置会自动保存。
3. 打开设置页按需调整样式、透明度、轮询间隔与账号显隐，修改后热生效，无需重启。

更新插件：`magpie plugin update`。

## 使用悬浮窗

| 操作 | 效果 |
| --- | --- |
| 左键拖动 | 移动窗口并自动记忆坐标（锁定后禁用拖动）；拖到工作区边缘会收起为 Notch |
| 悬停 Notch 圆环 | 展开该账号的详情卡；点击圆环只刷新该服务商 |
| `Alt`+拖动胶囊 / 拖动圆点 | 沿屏幕四边移动 Notch，松开后记住当前边与位置 |
| 右键窗口空白或卡片 | 打开原生右键菜单；右键卡片还可直接隐藏该账号或上移/下移 |
| 悬停托盘图标 | ToolTip 显示当前最紧张的额度窗口（如 `栖木 · ChatGPT 5h 剩 12% (↻ 2h15m)`） |

**右键菜单**

| 菜单项 | 说明 |
| --- | --- |
| 立即刷新 | 对每个不同提供方并发调用 Magpie 卡片刷新接口 `POST /v1/magpie/quotas/refresh?provider=...`（含 agy-tui 等仅在要求时读取的卡片）后读取最新缓存（带并发锁；刷新中显示「正在刷新…」并禁用） |
| 外观样式 ▸ | 在玻璃 / 圆环 / 极简数值 / 单账号卡之间临时覆写，与设置页选项独立保存 |
| 边缘吸附 ▸ | 收起为贴边 Notch / 恢复自由卡片、显示方式（始终 / 悬停 / 隐藏）、贴边位置与重新居中 |
| 透明度 ▸ | `100%（深沉）` / `85%（推荐）` / `65%（通透）` / `45%（极透）` |
| 账号显隐与排序 ▸ | 「跟随 Magpie 托盘面板」开关、各账号显示复选、显示全部账号、重置账号顺序 |
| 锁定位置 | 勾选后禁止拖动，防误触 |
| 隐藏到托盘 | 隐藏悬浮窗；托盘菜单「显示悬浮窗」恢复 |
| 重启 | 优雅结束当前 helper 并由插件重新拉起；独立运行时自行再启动一份 |
| 退出 | 结束本次 helper 进程（下次启用插件会重新拉起） |

**托盘菜单**：显示/隐藏悬浮窗、立即刷新、切换样式（玻璃 / 圆环 / 数值 / 单账号卡）、账号显隐与排序子菜单、重启、退出。

> 在悬浮窗或托盘中手动显隐/排序时，若当前处于「跟随 Magpie」状态，会先按当前展示结果生成手动快照并自动关闭跟随，再应用本次修改；不会丢失你正在看的账号集合。关闭「跟随 Magpie 托盘面板」时同样会先快照，再允许手动调整。

## 设置页选项

设置页分为 **常规 / 外观 / 账户 / 高级** 四组，顶部提供支持中英文与同义词的搜索框；每项都标出默认值并带单项恢复按钮，所有修改自动保存、热生效。

| 分组 / 选项 | 范围 / 默认 | 说明 |
| --- | --- | --- |
| **常规** | | |
| 显示表面 | 自由 HUD（默认）/ 贴边 Notch / 任务栏 | 决定栖木显示在哪里 |
| 任务栏空档位置 | 左侧（默认）/ 右侧 | 仅在选择任务栏时出现 |
| 悬浮窗置顶显示 | 开（默认）/ 关 | 关闭后窗口不再始终浮于其他窗口之上 |
| 百分比显示口径 | 跟随 Magpie（默认）/ 剩余 / 已用 | 「跟随 Magpie」实时同步 Magpie 设置里的「剩余优先」（`quotaLeft`） |
| 接近上限警戒阈值 | 50%–95%（步进 5%），默认 80% | 用量达到阈值转琥珀色，100% 转红色 |
| 额度提醒通知 | 跟随 Magpie（默认）/ 关闭 / 达阈值 / 用尽时 | 跟随 Magpie 时完全由 Magpie 按 `usageAlert` 提醒，悬浮窗不重复弹通知 |
| **外观** | | |
| 明暗主题 | 跟随 Magpie（默认）/ 浅色 / 深色 | 默认同步 Magpie 的主题设置；选择浅色或深色可让组件主题独立于 Magpie |
| 外观样式 | 玻璃（默认）/ 圆环 / 极简数值 / 单账号卡 | 带实时缩略预览的单选卡片 |
| 服务商图标 | 图标（默认）/ 字母 / 圆点 / 关闭 | 复用 Magpie 各服务商的官方图标（自动缓存给悬浮窗） |
| 进度条配色 | 统一柔翠（默认）/ 品牌色 | 正常水位统一色或按服务商品牌色区分 |
| 背景不透明度 | 30%–100%，默认 85% | 实时作用于悬浮窗背景着色层 |
| **账户** | | |
| 跟随 Magpie 托盘面板 | 关（默认）/ 开 | 使用 Magpie 的 `panelUsageHidden` 与 `usageOrder`；手动显隐/排序会先快照再自动关闭跟随 |
| 账号显隐与排序 | 勾选显示 + ↑ ↓ | 支持全部显示；「全部隐藏」需二次确认，批量操作位于列表底部 |
| **高级（默认折叠）** | | |
| 显示顶部标题栏 | 开（默认）/ 关 | 关闭后隐藏「栖木」标题与刷新时刻 |
| 显示额度重置倒计时 | 开（默认）/ 关 | 仅玻璃样式生效 |
| 显示套餐徽章 | 开（默认）/ 关 | 仅玻璃样式生效 |
| 步调刻度与流速提示 | 开（默认）/ 关 | 均匀消耗刻度、超支缺口带与预计耗尽时间 |
| 圆环卡片步调曲线 | 开（默认）/ 关 | 仅圆环样式生效 |
| Notch 尺寸 | 50%–125%，默认 100% | 统一缩放贴边 Notch 的圆环、图标与卡片 |
| 周额度环 | 外侧（默认）/ 内侧 / 关闭 | 在 Notch 圆环内/外侧显示周额度 |
| Notch 边框厚度 | 0–3px，默认 2.5px | 0 为隐藏边框 |
| Notch 边框不透明度 | 0%–100%，默认 15% | 厚度为 0 时自动禁用 |
| Notch 圆环账号 | 默认全部勾选 | 选择哪些账号以圆环显示；全部勾选等于显示全部 |
| 缓存轮询间隔 | 跟随 Magpie（默认）/ 15 / 30 / 45 / 60 / 120 秒 | 仅请求 `?kept=1` 缓存接口；跟随 Magpie 时采用 `trayUsageEvery` |
| Magpie 网关端口 | 留空 / 0 = 自动（默认） | 自动读取 `gateway.json`、`settings.json`，最后回落到 3425；非法输入会就地提示 |
| 恢复默认设置 | 两步确认 | 页脚隔离；恢复外观、布局、通知、账户显隐与高级选项，保留已缓存的品牌图标 |

> Magpie 的 `magpie.options.set()` 每秒只允许一次，设置页内置 1.1 秒节流合并队列，拖动滑杆时会自动合并保存。

## 数据来源与隐私安全

- **仅本机回环**：只访问 `127.0.0.1` 上的 Magpie 本地网关，不发起任何外部网络请求，无遥测、无账号上传。
- **不碰 Magpie 配置**：对 `~/.config/magpie/settings.json` 只读取 `lang` / `theme` / `accent` / `quotaLeft` / `port` / `trayUsageEvery` / `usageOrder` / `panelUsageHidden`，对 `gateway.json` 只读取 `addr`，从不改写。
- **缓存与实时严格分离**：后台自动轮询 100% 走 `GET /v1/magpie/quotas?kept=1`；仅手动「立即刷新」对每个不同提供方调用 `POST /v1/magpie/quotas/refresh?provider=...` 单卡刷新后再读取缓存。每次请求都写入状态目录的 `requests.jsonl`，可随时审计。
- **零凭据**：不读取、不保存任何邮箱、API Key 或登录令牌；同步给设置页的 `accounts-index.json` / `knownAccounts` 只包含展示用账号摘要。
- **本地状态目录**：默认 `%LOCALAPPDATA%\magpie-perch`（可用环境变量 `MAGPIE_PERCH_STATE_DIR` 覆盖）：
  - `config.json` — 插件壳写入的声明式偏好（热更新给 helper）；其中 `providerLogos` 为从 Magpie `providers:list` 缓存的图标 data URL（单图与总量均 ≤256 KiB、最多 32 个，仅接受 svg/png/jpeg/gif/ico）
  - `state.json` — 窗口位置、锁定、隐藏与右键菜单临时覆写
  - `accounts-index.json` — 脱敏账号摘要，供设置页账号显隐列表
  - `requests.jsonl` — 轮询 / 手动刷新请求日志
- **包内零安装脚本**：`package.json` 无 `postinstall` 等脚本，预编译 exe 直接随包分发。

## 架构

双层职责分离：

1. **插件壳 + 沙箱设置页（Bun / TypeScript + 纯 HTML/CSS/JS）**
   - 入口 [index.ts](index.ts) 运行在 Magpie Bun plugin host：按 SHA-256 把预编译单 exe 拷贝到状态目录（避免锁定插件包影响更新/卸载）、按指数退避守护 helper、把 `plugins.json` 选项热同步到 `config.json`，并在停用/卸载/宿主退出时确保 helper 优雅退出。
   - 设置页 [page/index.html](page/index.html) 运行在 Magpie 沙箱 iframe 中（`sandbox="allow-scripts"` + 严格 CSP，无内联脚本、无 `fetch`），仅通过 `_magpie/bridge.js` 的 `magpie.options.get()/set()` 读写配置、`magpie.read("providers:list")` 读取图标缓存，并使用 `--magpie-*` 主题变量跟随窗口主题。helper 的快捷操作以 stdout JSON 行 `options-patch` 上报，由插件壳作为 `plugins.json` 单一写入者落盘并同步 `config.json`。
2. **Windows 原生 Helper（Go + [MyGo](https://github.com/egoist/mygo)）**
   - 源码位于 [helper/](helper/)，构建产物为单个无外部依赖 `.exe`（[bin/magpie-perch-win32-x64.exe](bin/magpie-perch-win32-x64.exe)，约 `14.4 MB`，`CGO_ENABLED=0`、`-tags "mygo_nowebview,mygo_noinspector"`、`-ldflags="-s -w -H=windowsgui"`）。
   - helper 独立轮询 Magpie 本地网关，通过 Windows 命名互斥锁按状态目录单实例运行，监听 `stdin EOF` 杜绝孤儿进程。

## 技术选型结论：`MyGo` vs `nsh`

**结论：采用 `MyGo`（`github.com/egoist/mygo v1.0.0-beta.14`，纯原生 UI，无 WebView）。**

| 维度 | `MyGo`（选定） | `nsh`（`longbridge/nsh`） |
| :--- | :--- | :--- |
| **构建与单 exe 分发** | `CGO_ENABLED=0` 纯 Go 经 `syscall` 调用 Direct3D 11 + DirectComposition，直接产出单个 `.exe`（14.4 MB），零 DLL、零 WebView2、无需 MSVC，天然适配随 npm 包预编译分发 | 产物为目录形态（`<name>.exe` + `.zip` JS bundle），依赖 MSVC，塞进 npm 包不够干净 |
| **无边框 / 透明 / 圆角** | 原生 `Frameless` + `Transparent` + `CornerRadius`（Win11 `DWMWCP_ROUND`，8px 系统圆角） | 支持 `transparent`（Rust 创建期选项），配置链路更重 |
| **置顶 & 不进任务栏** | 原生 `Panel` + `AlwaysOnTop` + `SkipTaskbar`（`WS_EX_TOPMOST` + `WS_EX_TOOLWINDOW`） | 支持 `level: "floating"` + `skip_taskbar` |
| **不抢焦点（HUD 核心）** | 原生 `DisableFocus`（`WS_EX_NOACTIVATE`），显示、点击、拖动全程不抢前景焦点；提供 `NativeHandle()`（`HWND`）出口 | 顶层窗口无现成 `DisableFocus` 开关，需自改 Win32 扩展样式 |
| **毛玻璃材质** | `Vibrancy: mygo.VibrancyHUD` 直接映射 Win11 系统 Acrylic（`DWMWA_SYSTEMBACKDROP_TYPE = DWMSBT_TRANSIENTWINDOW`），配合轻量 `WM_NCACTIVATE` 子类化保持非激活态激活框 | 支持单 View `CreateHostBackdropBrush`，但开启后强制整帧重绘 |
| **托盘 & 右键菜单** | 原生 `mygo.NewTray`（Explorer 重启自动恢复、动态 ToolTip）与 Win11 原生深色圆角菜单 | 支持 `Tray.set` 与 `TrackPopupMenuEx` |
| **同类参考** | `jae-jae/magpie-pulse` 即基于 MyGo，模式可对照 | 无已知 Magpie HUD 实践 |

### Windows 11 实测关键细节

1. **避免对 Acrylic 窗口设窗口级 `Opacity < 1.0`**：`SetOpacity(< 1.0)` 会附加 `WS_EX_LAYERED`，导致 DWM 把 Acrylic 降级为普通半透明。本插件保持窗口 `Opacity = 1.0`，由背景着色层 Alpha 响应透明度。
2. **圆角对齐**：内层容器圆角对齐 Win11 的 8px 系统圆角，消除四角双线。
3. **非激活态 Acrylic 保活**：`DisableFocus` 窗口从未激活，helper 通过 `comctl32` `SetWindowSubclass` 在 `WM_NCACTIVATE` 保持 DWM 激活框而不抢键盘焦点。

## 构建与测试

环境要求：`Go >= 1.27`（纯 Go，无需 CGO / MSVC）、`Bun >= 1.2`。

```powershell
# 1. 构建当前平台 helper（可用 --os windows|darwin|linux 与 --arch amd64|arm64）
bun run build:helper

# 2. 运行全部单元测试（Bun 插件契约测试 + Go helper 核心逻辑测试）
bun run test

# 3. 离线使用脱敏真实样本直接调试悬浮窗 UI
.\bin\magpie-perch-win32-x64.exe --fixture .\fixtures\quotas.sample.json --style glass

# 4. 预览 npm 打包文件清单
npm pack --dry-run
```

helper 还支持 `--config`、`--style`、`--port`、`--state-dir`、`--capture-out`（离屏截图，不抢焦点）与 `--auto-exit` 等调试参数。

## 发布

1. 更新 `package.json` 版本号与 `CHANGELOG.md`，运行 `bun run build:helper` 重建 `bin/` 并提交。
2. 推送与 `package.json` 一致的版本 tag：

```powershell
git tag v0.2.1
git push origin v0.2.1
```

`.github/workflows/release.yml` 会先在 Windows runner 上校验版本并运行测试，再分别在 Windows / macOS / Linux runner 上构建各平台 helper，把 Windows exe 打进 npm 包，并把全部平台二进制与 `SHA256SUMS` 上传到 GitHub Release。npm Trusted Publishing 需在 npm 包设置中绑定本仓库与 `release.yml`。

## 目录结构

```text
magpie-perch/
├── index.ts                          # Magpie 插件入口（仅默认导出插件对象）
├── src/
│   ├── paths.ts                      # 路径解析与沙盒 HOME 隔离
│   ├── config-sync.ts                # plugins.json 启停检测与选项/账号索引同步
│   └── supervisor.ts                 # exe 哈希拷贝防锁、退避守护与生命周期管理
├── page/                             # 沙箱设置页（纯 HTML/CSS/JS + bridge.js）
├── helper/                           # Windows 原生 Go + MyGo helper 源码与单测
├── bin/magpie-perch-win32-x64.exe    # 预编译 Windows 单 exe（随包分发）
├── scripts/build-helper.mjs          # Helper 构建脚本
├── fixtures/quotas.sample.json       # 脱敏真实 /v1/magpie/quotas?kept=1 样本
├── test/plugin.test.ts               # Bun 插件契约与守护测试
└── docs/
    ├── icon.svg                      # 插件图标
    └── screenshots/                  # 玻璃 / 极简数值 / 未运行三态截图
```

## 已知限制

- **平台范围**：Windows 继续随 npm 包附带 `win32/x64` exe。macOS（arm64 / x64）与 Linux（x64 / arm64）helper 发布在对应 GitHub Release；首次启动若本地 `bin/` 没有当前平台二进制，会下载并校验 `SHA256SUMS`。
- **Linux**：需要 GTK 4（有 GPU 时自动使用 Vulkan，无 GPU 时自动回退到 Cairo/CPU 渲染）。正式支持 X11 / XWayland；插件在未设置 `GDK_BACKEND` 时默认 `GDK_BACKEND=x11`。原生 Wayland 下全局鼠标坐标、置顶与贴边不可靠（GNOME 无 layer-shell），视为不支持。Linux 没有系统毛玻璃，悬浮窗回退为高不透明度卡片。
- **macOS**：helper 以 accessory 应用运行（无 Dock 图标）。CI 做 ad-hoc 签名；若下载文件带有隔离属性，Gatekeeper 可能拦截，需自行允许或等待后续公证。
- **Windows 10 与远程桌面（RDP）**：Windows 10 不支持 Win11 `DWMWA_SYSTEMBACKDROP_TYPE`，Windows 11 在 RDP 会话或关闭系统透明效果时也会按系统策略禁用 Acrylic；上述环境下悬浮窗会优雅回退为半透明 / 半哑光圆角深浅色卡片。
- **设置页账号清单同步时机**：沙箱设置页无法直连网关，首次启用时由 helper 拉取后将脱敏账号清单同步回插件选项；如打开设置页时列表为空，等待 1–2 秒重新打开即可。
- **写限流节流**：受 `magpie.options.set()` 每秒 1 次限制，拖动透明度或阈值滑杆时以 `1.1s` 节流合并保存。
- **仅展示 Magpie 已持有的额度**：插件只读取 Magpie 网关的缓存/实时额度，不直接登录任何厂商；额度新鲜度取决于 Magpie 自身的厂商轮询。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 设置页账号列表显示「正在等待悬浮窗同步账号清单…」 | 等待 1–2 秒重新打开设置页，或确认插件已启用且 Magpie 正在运行 |
| 悬浮窗显示「Magpie 未运行」 | 启动 Magpie；若改过端口，在设置页「Magpie 网关端口」手动填写或留空自动读取 |
| 悬浮窗不见了 | 托盘图标右键 →「显示悬浮窗」；若窗口跑到屏幕外，删除状态目录 `state.json` 后重新启用插件 |
| 拖动透明度后稍等才保存 | 正常现象，受 `magpie.options.set()` 限流，设置页以 1.1 秒合并写入 |
| Windows 10 / RDP 下没有毛玻璃 | 系统不支持 Win11 Acrylic 时的预期回退，不影响额度显示与交互 |
| 停用插件后仍有进程 | 正常情况下 `stdin EOF` 会让 helper 在几十毫秒内退出；若异常可在任务管理器结束 `magpie-perch-*.exe` |

## 致谢

- [Magpie](https://usemagpie.ai) — 本地 AI 网关、额度 API 与插件宿主。
- [egoist/mygo](https://github.com/egoist/mygo) — 纯 Go Windows 原生 UI 框架（Direct3D 11 / DirectComposition）。
- [jae-jae/magpie-pulse](https://github.com/jae-jae/magpie-pulse) — MyGo 风格的 Magpie 额度悬浮窗参考。
- [biedongbin/magpie-quota-hud](https://github.com/biedongbin/magpie-quota-hud) — 高完成度 Magpie 额度 HUD，文档与交互参考。
- [hongmaple0820/magpie-plugin-pack](https://github.com/hongmaple0820/magpie-plugin-pack) — Magpie 插件壳与桌面 HUD 实践参考。

## 赞助与支持

如果栖木让你的日常额度查看更顺手，欢迎支持开发者的持续维护：

- ❤️ **爱发电 (Afdian)**：[https://ifdian.net/a/shirolin](https://ifdian.net/a/shirolin)
- ☕ **Ko-fi**：[https://ko-fi.com/shirolin](https://ko-fi.com/shirolin)

## 许可证

[MIT](LICENSE) © Magpie Perch Contributors
