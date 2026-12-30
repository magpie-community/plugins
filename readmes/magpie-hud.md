# 鹊楼 (magpie-hud)

本机 AI coding agent 的桌面 HUD，一个插件两半：给人看的面板 + 给 agent 用的十个 MCP 工具。数据引擎（会话扫描 / journal / 额度读取）在本插件自己的 lib 里，两半共用；引擎加载失败（通常是 fzstd 依赖损坏）只降级面板（API 返回 requires），工具半照常返回。

<p align="center">
  <a href="https://github.com/hongmaple0820/magpie-plugin-pack/stargazers">
    <img src="https://img.shields.io/github/stars/hongmaple0820/magpie-plugin-pack?style=for-the-badge&labelColor=9a4a12&color=d99a2b&logo=github&logoColor=white" alt="GitHub Stars"/>
  </a>
  <a href="https://github.com/hongmaple0820/magpie-plugin-pack/stargazers">
    <img src="https://img.shields.io/badge/%E2%AD%90_Star-us_on_GitHub-f59e0b?style=for-the-badge&logo=github&logoColor=white" alt="Star us on GitHub"/>
  </a>
</p>

> **⭐ 觉得鹊楼好用？欢迎去仓库点个 Star —— 每个 Star 都会让更多开发者看到它，也是作者持续更新的最大动力：[⭐ Star magpie-plugin-pack on GitHub →](https://github.com/hongmaple0820/magpie-plugin-pack/stargazers)**
>
> **为什么值得 Star：** ① **让更多开发者搜到它** —— GitHub 搜索与推荐看 Star 数，一次点击会让下一个需要它的人更容易发现；② **告诉作者值得继续做** —— Star 是最直接的「有用」信号，新功能围绕真实需求迭代（[路线图](../../ROADMAP.md) 公开）；③ **免费且不解锁任何功能** —— 点 Star 不花钱，也不解锁任何东西。
>
> **Star 之后顺手三件事：** 在仓库点 **Watch → Custom → Releases only** 订阅新版本（或收藏 [CHANGELOG.md](../../CHANGELOG.md)）· 到 [Issues](https://github.com/hongmaple0820/magpie-plugin-pack/issues?q=is%3Aissue+label%3A%22good+first+issue%22) 挑 `good first issue` 或[开一条 Issue](https://github.com/hongmaple0820/magpie-plugin-pack/issues/new) 说需求 · 把[在线文档](https://hongmaple0820.github.io/magpie-plugin-pack/)转给同事或群友。

## 安装

```powershell
# 已发布 npm，推荐直接按包名安装（magpie 插件页搜索 magpie 也能找到）
magpie plugin add magpie-hud

# 或从本地仓库安装（开发调试）
magpie plugin add "<你的路径>/magpie-plugin-pack/plugins/magpie-hud"
```

<p align="center">
  <img src="../../docs/magpie-hud-showcase.jpg" alt="鹊楼 (magpie-hud) 桌面悬浮 HUD、桌宠「小鹊」与总览面板（含 24h 用量趋势与 3D 热敏算力小票）" width="100%"/>
  <br/>
  <sub>鹊楼（magpie-hud）效果预览：顶部无边框悬浮 HUD 胶囊、桌面小宠「小鹊」、总览面板与 3D 柔性热敏算力小票</sub>
</p>

### 界面实拍

| 顶部常驻 HUD（bar / notch 横条） | 侧边竖条 dock（贴边缘自动切换） |
| --- | --- |
| ![顶部 HUD 胶囊](../../docs/assets/hud-bar.png) | ![侧边竖条 dock](../../docs/assets/hud-dock-vertical.png) |

| 完整指挥台 · 会话视图 | 额度视图（高危预警 + 429 记录） |
| --- | --- |
| ![指挥台会话视图](../../docs/assets/hud-panel-sessions.png) | ![额度视图](../../docs/assets/view-quotas.jpg) |

| 用量与性能（双口径透明对照） | 情报雷达（多源交叉核验） |
| --- | --- |
| ![用量与性能视图](../../docs/assets/view-usage.png) | ![情报雷达视图](../../docs/assets/view-intel-radar.png) |

| 设置 · 桌宠皮肤与情绪预览 | 3D 热敏算力小票 |
| --- | --- |
| ![设置 · 桌宠皮肤](../../docs/assets/settings-pet-skins.jpg) | ![3D 热敏算力小票](../../docs/assets/receipt-thermal.jpg) |

| Magpie「插件 → 供应商」渠道列表 | HUD 与宿主 Magpie 同屏 |
| --- | --- |
| ![Magpie 渠道页](../../docs/assets/magpie-channels.jpg) | ![HUD 与 Magpie 同屏](../../docs/assets/hud-in-chat.jpg) |

## 工具半（给 agent）

十个 MCP 工具经 magpie 的插件工具 MCP 服务器（internal/gateway/tools_mcp.go，/mcp/magpie/tools）对所有能接 MCP 的 agent 可用：`list_sessions` / `send_message` / `start_session` / `get_message` / `list_quotas` / `get_usage_summary` / `update_hud_settings` / `get_reset_radar` / `get_ai_briefing` / `get_free_token_deals`。共享服务器上带 `magpie-hud_` 前缀，插件专属服务器上是裸名。

## 面板半（给人看）

界面按参考产品 Agent HUD 的设计语言重做（方案见 `docs/magpie-hud-design.md`）：深色优先、半透明卡片、
12/10/7 圆角、13px 正文、tabular-nums 数字；宿主注入 `--magpie-*` 时跟随 magpie 主题。

- **额度**：每客户端一张卡 = 同心环（最满窗口的百分比在环心）+ 账户与套餐徽标 + 每窗口一条
  （名字 / 百分比 / 重置倒计时 / 进度条，按 70%·90% 分级着色）+ 24h 走势 sparkline + 烧录率与满额倒计时。
  读不到的客户端给一句人话（未登录 / API key 无套餐 / 失败原因），不吞。
- **用量**：24h / 7d / 30d 三档，柱状图（输入 / 输出分色）+ 合计、缓存读、**花费**、各客户端小计、按模型明细（带金额）。
  数据优先级：**magpie 的请求账簿**（`~/.config/magpie/usage.jsonl`，纯 JSONL 秒读、上游回报的真 token、带真实
  provider/model）→ 没有账簿才回落到转录扫描（DSH 驼峰 `inputTokens` / Claude 蛇形 `input_tokens` /
  Codex `token_count`；155 个 DSH 转录 124MB，zstd 单文件解压 1–34 秒，所以只处理窗口内文件、单文件超 2MB
  跳过并报 `skipped`、解析结果按 (mtime,size) 落盘缓存、文件间让出事件循环）。
  花费 = 账簿里每行的 `in/out/cache_read` × `~/.cache/magpie/models.json`（models.dev 目录，8988 个模型）
  的每百万 token 单价；**对不上价的请求单列 `unpriced` 并从金额里排除**，不假装完整。转录来源没有
  provider/model，cost 直接为 `null`——不编造。
- **会话**：客户端色标与字标、标题、项目目录、状态 pill（在跑 / 空闲 / 闲置）、Claude+Codex 行的「发消息」。
- **消息**：`from → to`、状态 pill、相对时间、指纹短码。
- **提醒**：消息到终态时右下角弹卡片（done 带答案摘要），15 秒自动收；首轮只建基线不轰炸历史。

### 两种显示上下文

- **页面**（侧栏「鹊楼」）：frame 填满窗口，`page/index.html` 经桥拿 `magpie.service` 后导航到本地服务。
- **面板**（magpie 的 Agents / Usage 页内嵌）：frame 初始只有 48px，服务页检测到被嵌入后
  经 `ResizeObserver` 主动 `postMessage` 高度撑开（magpie 的 `pluginpages.js` 只校验
  `ev.source === frame.contentWindow`，不校验 origin；上限 `PANEL_MAX = 2400`）。
  两个槽各有自己的入口页（`page/panel-agents.html` / `page/panel-usage.html`），loader 用
  `#focus=agents|usage` 告诉服务页先排哪段：agents 槽按 会话 → 额度 → 用量 → 消息，
  usage 槽按 额度 → 用量 → 会话 → 消息。面板内内容限高 620px 内滚，不长成 3000px。

### 接口

| 接口 | 用途 | 缓存 |
| --- | --- | --- |
| `GET /api/hud-snapshot` | 桌面 HUD / 桌宠单请求合并内存快照（<15ms 零阻塞） | 10s–60s 后台刷新 |
| `GET /api/events` | SSE 实时事件流（settings / channel / lifecycle） | 实时推送 |
| `GET /api/state` | 会话 + journal | 10s TTL + 启动预热 |
| `GET /api/quotas` | 厂商额度与仲裁状态 | 60s |
| `GET /api/tokens` | 24h/7d/30d 用量与花费（支持 `scope=all\|gateway`） | 读落盘 |
| `GET /api/intel` | 多源重置公告交叉对比、AI 日报、热点榜与免费算力羊毛 | 5m 缓存 + 容灾 |
| `POST /api/send` / `/api/asks/answer` | 面板发消息与跨客户端批准/拒绝/回答提问 | — |
| `GET/POST /api/lifecycle*` | 版本检查、安全更新、宿主自动更新、配置导入导出与安全卸载 | 按周期缓存 |

前端零依赖、零构建：`app.js` / `hud.js` / `pet/` 为原生 ES Module，提醒与渲染均有独立单测。

## 桌面 HUD 桥（系统级）

magpie 的插件只有「页面」和「面板」两个呈现位，都**不能常驻桌面**（`internal/gui/panelside.go` 只管快捷面板
往哪边开，`trayusage*` 是 magpie 自己的托盘能力，插件伸不进去）。所以真正的系统级 HUD 是一个独立原生窗口：

- **`desktop-rust/`（默认，三平台）**：基于 `tao` + `wry`，用系统自带 WebView（Windows: WebView2 + `WebView2Loader.dll` / macOS: WKWebView / Linux: WebKitGTK），无边框置顶透明窗口直接加载插件服务的 `/hud.html` 与 `/pet.html`，复用面板同一套 Obsidian / Ceramic 设计 token。
- **`desktop-native/`（仅 Windows 兜底）**：纯 Go + Win32 GDI 手绘兜底（无 WebView2 依赖）。两者都不存在或 `MAGPIE_HUD_DESKTOP=0` 时静默跳过，页面与 MCP 工具不受影响。
- **装插件即自动拉起，卸载即自动退出**：插件装载后拉起 `--port <端口>`；当插件被卸载、禁用或宿主关闭导致 `/api/settings` 连续失联约 16 秒时，桌面桥优雅退出（退出码 0），彻底避免 Windows 文件锁。
- **四形态与零延迟四边磁吸**：支持 **灵动药丸（bar）/ 刘海双翼（notch）/ 圆形星环（orb）/ 侧边竖条（dock）**；拖拽靠近或超出上下左右四边松手即刻贴边吸附，贴左右缘自动切换为 1:1 全功能 `dock` 竖条，拖回中央自动恢复横条（边界阈值与允许方向均可在设置中配置）。
- **多显示器与全屏退让**：自动枚举显示器供设置选择，全屏演示/游戏时自动隐藏（Windows 用 `SHQueryUserNotificationState`），退出后恢复；支持 `Esc` 隐藏、系统托盘切换点击穿透（Linux 无统一穿透开关，恒为可点击）。
- **编译**：见 [`desktop-rust/BUILD.md`](./desktop-rust/BUILD.md)（`cd desktop-rust && cargo build --release`）。Windows / macOS / Linux 的正式产物由 GitHub Actions 云端编译，见下方平台矩阵。

## 设置（插件页面里改，即时生效）

页面顶部「桌面 HUD 设置」一节，写 `<home>/.magpie-agents/hud-settings.json`（原子整写，坏值一律回默认）：

| 设置 | 取值 | 谁消费 |
| --- | --- | --- |
| 吸附位置 | top-center / top-left / top-right / left / right / custom | 桌面桥定窗口坐标 |
| 透明度 | 40%–100% | 页面 CSS（`--hud-alpha`） |
| 尺寸 | 小 300×180 / 中 360×220 / 大 440×280 | 桌面桥 SetSize |
| 刘海模式 | 开/关 | 桥贴顶 + 页面圆角 |
| 总在最前 | 开/关 | 桥 SetAlwaysOnTop |
| 显示分区 | 额度/用量/会话/消息 | 页面隐藏对应 section |

一份设置两个消费者（桥读窗口几何、页面读外观），避免「窗口在左边、页面以为在顶部」的错位。

## agent 支持面（105+ 宿主全量对齐 + 动态同步 + 27 类会话扫描）

- `lib/agents.mjs` 与宿主 `magpie` 全量对齐：静态覆盖 **105 个主流与扩展 coding agent**（Claude Code / Codex / DeepSeek Harness / Antigravity / Gemini CLI / OpenCode / MiMo Code / Kilo Code / Qwen Code / CodeBuddy / WorkBuddy / WorkBuddy AI / ZCode / Grok / OpenClaw / Cline / Roo Code / Qoder / Qoder CN / TRAE / Pi / omp / Goose / Hermes / Droid / Copilot / Cursor / Devin / AstrBot / T3 Code / Cherry Studio / VS Code / Zed 等），并**自动同步** `~/.config/magpie/{applied.json,wsl.json}`（含 `claude@wsl:*`、`hermes@wsl:*`、`claude#mem` 及未来新版宿主新增的任意 agent）。
- **已安装 = 数据目录存在或宿主已登记；活跃 = 目录内有 7 天内文件或近 7 天宿主写入**。
- **会话扫描已扩展至 27 类客户端**（`lib/sessions.mjs` + `lib/scanners/extra.mjs`）：
  - **事件真值 / 在线签到（3 类）**：DeepSeek Harness（事件/tap 真值 + 实时审批/对话通道）、Codex（事件真值 + 队列发消息/起会话）、Claude Code（20s 插件签到在线 + 队列发消息/起会话）。
  - **转录文件 / 本地 SQLite 只读监控（24 类，严格 `source.kind="mtime"` + `phase="unknown"` 诚实口径）**：Antigravity、Gemini CLI、OpenCode、MiMo Code、Kilo Code、Qwen Code、CodeBuddy、WorkBuddy、WorkBuddy AI、Cline (v3/v4)、Roo Code、Qoder、Qoder CN、ZCode、Kimi Code、OpenClaw、Pi、omp、Goose、Hermes Agent、Factory Droid、Copilot CLI、Cursor、Devin。
  - **其余已装宿主 Agent**：支持安装/活跃检测、宿主全渠道账簿用量（`usage.jsonl`）与全渠道额度监控（`quotas.json`）。

## 桌面 HUD：Rust + 系统 WebView（主实现）

`desktop-rust/` 是当前主实现：tao 开无边框透明置顶窗口，wry 把插件页面服务的 `/hud.html` 装进去，
**界面与主面板共用同一套设计 token**。每个平台用系统自带 WebView（Windows: WebView2 / macOS: WKWebView / Linux: WebKitGTK），
不需要用户额外装浏览器引擎。

`desktop-native/` 是**仅 Windows** 的兜底：纯 Go + Win32 GDI 手绘，`CGO_ENABLED=0`、零第三方依赖。
它不依赖 WebView2，但**不支持审批 / 展开列表**，也不跟页面同源；macOS 与 Linux 没有这个兜底。
插件按 `desktop-rust → desktop-native` 顺序选二进制；都缺就静默跳过，页面功能不受影响。

**旧实现**：`desktop/`（Go + wails/WebView2）保留但**不再自动拉起**——它在旧 WebView2 运行时上会
`CreateCoreWebView2Controller` 失败（0x8000FFFF），正是用户要求里不允许的依赖。

## 平台支持矩阵

桌面 HUD 是 **Rust + tao + wry**，每个平台用系统自带 WebView（Windows: WebView2 / macOS: WKWebView / Linux: WebKitGTK），**不需要用户额外装浏览器运行时**（Windows 附带的 `WebView2Loader.dll` 会随 Release 一起分发）。

| 平台 | 桌面 HUD | 页面 / 10 个 MCP 工具 | 说明 |
| --- | --- | --- | --- |
| **Windows 10/11 x64** | ✅ 全功能 | ✅ | 含托盘、点击穿透、松手瞬时磁吸（`GetAsyncKeyState`）、单实例前置窗口、任务栏隐藏 |
| **macOS 12+（Apple Silicon / Intel）** | ✅ 可用 | ✅ | 无边框透明窗口、四形态、桌宠、托盘、点击穿透（`setIgnoresMouseEvents:`）、单实例锁（`flock`）；菜单栏高度已计入工作区 |
| **Linux x64** | ✅ 可用 | ✅ | 无边框透明窗口、四形态、桌宠；需要系统已装 `libwebkit2gtk-4.1` 与 GTK3 |

各平台二进制由 GitHub Actions 云端编译（[`.github/workflows/hud-native.yml`](../../.github/workflows/hud-native.yml)），Release 里按平台分发：

| 平台 | 产物 |
| --- | --- |
| Windows x64 | `magpie-hud-native.exe` + `WebView2Loader.dll` |
| macOS Apple Silicon | `magpie-hud-native-darwin-arm64` |
| macOS Intel | `magpie-hud-native-darwin-x64` |
| Linux x64 | `magpie-hud-native-linux-x64` |

`lib/desktop.mjs` 的 `desktopAssetSpec()` 按 `process.platform` / `process.arch` 选择对应文件，下载后校验 SHA-256 并 `chmod 755`（非 Windows），落到 `~/.magpie-agents/bin/v<ver>/`。

### 各平台的行为差异（诚实说明）

| 能力 | Windows | macOS | Linux |
| --- | --- | --- | --- |
| 无边框透明 + 置顶 | ✅ | ✅ | ✅ |
| 四形态（bar / notch / orb / dock）+ 桌宠 | ✅ | ✅ | ✅ |
| 点击穿透 | ✅ | ✅（`setIgnoresMouseEvents:`） | ❌ 无统一开关，恒为可点击 |
| 托盘图标 | ✅ | ✅（`NSStatusItem`） | ❌ 未启用（避免引入 GTK 托盘依赖）；「隐藏」退化为「退出」 |
| 松手瞬时磁吸 | ✅ `GetAsyncKeyState` | ⏳ 退回 220ms 轮询结算 | ⏳ 同上 |
| 第二实例把已有窗口提到前面 | ✅ `FindWindowW` | ❌ 第二实例直接退出（不抢占） | ❌ 同上 |
| 工作区（扣掉菜单栏 / 任务栏） | ✅ `GetMonitorInfoW` | ✅ 扣除约 25pt 菜单栏 | ⏳ 回退整屏 |

> 说明：上表「❌ / ⏳」项都**不影响 HUD 正常显示与使用**，只是个别细节的平台差异。桌面 HUD 起不来时插件会静默跳过，页面与 MCP 工具完全不受影响。

### macOS 首次运行（Gatekeeper）

Release 里的 darwin 二进制**没有经过 Apple 公证（notarization）**，首次运行可能被 Gatekeeper 拦下（提示「无法验证开发者」）。任选一种处理：

```sh
# 1) 去掉隔离属性（推荐，一次性；版本升级后新文件需要再做一次）
xattr -dr com.apple.quarantine ~/.magpie-agents/bin/v<ver>/magpie-hud-native-darwin-arm64

# 2) 或在「系统设置 → 隐私与安全性」底部点「仍要打开」
```

npm 在线装法由 `lib/desktop.mjs` 自动下载到 `~/.magpie-agents/bin/v<ver>/` 并 `chmod 755`；离线整包里的二进制已在包内，同样适用上面的命令。

Linux 侧需要系统已装 WebKitGTK：

```sh
# Debian / Ubuntu
sudo apt-get install -y libwebkit2gtk-4.1-0
# Arch
sudo pacman -S webkit2gtk-4.1
```

## 失败安全（用户安装不允许有依赖问题）

- 桌面桥若因环境起不来（如 WebView2 版本过旧），**第一次失败即落标记 `.desktop-failed`**，之后启动直接跳过、不刷屏；
  删掉该文件（或 `MAGPIE_HUD_DESKTOP_RETRY=1`）可重试。
- 产品的**页面部分完全不依赖 WebView2**：`magpie plugin add` 之后不装桥也能用全部功能。

## 桌面 HUD 的实现：窗口外壳 + 真页面

| 实现 | 目录 | 状态 | 说明 |
| --- | --- | --- | --- |
| **Rust + WebView2**（tao 0.37 + wry 0.57） | `desktop-rust/` | 可用（v2，2026-11-16 重做） | 窗口外壳只负责摆位/拖动/改高；界面是 `webapp/hud.html`，跟面板同一套 token |
| Go（Win32 GDI） | `desktop-native/` | 可用（v1 兜底） | Windows 兜底，手绘；不支持审批、也不跟页面同源 |
| Go + wails/WebView2 | `desktop/` | 停用 | 旧运行时上会 `0x8000FFFF` 崩溃 |

插件按 `desktop-rust → desktop-native` 顺序选二进制；都缺就静默跳过，页面功能不受影响。

**为什么换掉手绘 canvas**：canvas 的 CJK 字形天生发虚，而且审批、展开列表、点会话跳转这些
交互在手绘里要一件件重写。现在 HUD 直接加载插件自己的页面，清晰度由系统文字栈保证，
交互和面板共用 `/api/*`。

### HUD 形态与交互（2026-11-16 实测）

| 能力 | 实现 | 证据 |
| --- | --- | --- |
| 一条 52px 状态栏 | 在跑数 · 客户端简称（DSH 50）· 待批数 · 24h token · 24h 成本 · 最满额度环 · 展开 | 真机 `window 576x62 / client 560x54`，文字锐利（`corpus/hud-webview.png`） |
| 展开面板 | 双击状态栏或点 `⌄`：在跑会话（点一行跳面板定位）、待批审批的「批准/拒绝」、汇总、打开完整面板 | 点击后页面报 180px → 窗口 `576x189`（`corpus/hud-expanded-webview.png`） |
| 窗口高度跟内容 | 页面量自己的高度发 `{cmd:"resize"}`，外壳 clamp 40–900 后改窗；设置里的 `height` 只是初始值 | 展开/收起各一次实测 |
| 拖动 | 按住状态栏（按钮除外）→ 外壳 `drag_window()`；停稳 600ms 后把落点写回 `/api/settings`（`position=custom`） | 拖 −120/+80 → 设置变 `x=280 y=380` |
| 位置设置 | 设置页改位置/显示器/刘海 → 外壳每 2 秒跟 `/api/settings`，变更即重新摆位 | `POST x=400 y=300` → 2 秒内窗口落到 `400,300` |
| 刘海 / 多屏 | 摆位按显示器逻辑矩形 + 工作区算（125%/150% 缩放有单测）；刘海=贴物理顶 | `cargo test` 的 placement 组 |
| 点击穿透 | 托盘菜单「点击穿透（开 / 关）」切 `WS_EX_TRANSPARENT`，再点一次恢复 | `--selftest-clickthrough` → `正常点击=true 穿透=true 恢复=true` |
| 全屏/演示自动收起 | `SHQueryUserNotificationState` 判定，退出后自动回来 | 沿用旧外壳逻辑（未在本轮重测） |
| 托盘 | 显示/隐藏、打开面板、点击穿透、退出 | `tray-icon 0.19` |
| 单实例 | 命名互斥；第二个实例把已有窗口叫到前面后退出 | 沿用旧外壳逻辑 |

**没做/没验的**：HUD 上的芯片拖动排序随 canvas 一起删除了（顺序改回设置页）；
审批按钮因为当场没有待批项，真机上还没点过；125%/150% 与多屏只有单测覆盖，本机是 100% 单屏。

### P1 页面重做（2026-11-13，面板本身）

| 项 | 做法 |
| --- | --- |
| 布局 | ≥1100px **两栏**（左：额度/用量/按 provider；右：会话/消息），窄屏自动单列；实测左右栏 x=18 / x=613 |
| 总览瓦片 | 4 块：最紧额度 / 24h 花费 / 在跑 / 等你；点它滚到对应分区 |
| 字号 | 收成三档 token（13/11/10），此前 4~5 档混用是「乱」的主因 |
| 首屏 | 骨架占位，不再是「一片空白」 |
| 缓存 | 静态文件 `Cache-Control: no-store`：插件更新立刻生效（否则用户看到旧界面，极难自查） |

### 稳健性（2026-11-13 顺带修的真缺陷）

- **单分区失败不再拖垮整页**：每个 render 包 `safe()`，失败只降级那一段并打日志（此前一个字段缺失就整页空白）
- **`tokens.buckets` / `tokens.totals` 加守卫**：引擎在扫描未完成时会缺这些字段，原来会直接抛错
- **深链放 `finally`**：任一接口 500 也不影响「从 HUD 跳过来」
- **2026-11-16 又修两处**：`refresh()` 的 `finally` 引用了 catch 块变量（`ReferenceError`，页面直接停摆）；
  额度环的 `%` 与数字叠字（改成同一 `<text>` 的 `tspan`）

### Rust 版设计取舍

- **透明 + 圆角**：WebView2 支持逐像素 alpha，窗口本身就是半透明磨砂面板（`backdrop-filter`），
  不需要像 GDI 版那样退回方角。
- **文字**：页面用系统 CJK 字体栈（PingFang SC / Microsoft YaHei / Noto Sans SC），不内嵌字体，
  也不再自带字形光栅器。
- **HTTP 手写**（`src/http.rs`，TcpStream + 切 body），只访问本机服务，不引 TLS/异步栈。
- **拖动**用 `window.drag_window()`，跨平台；穿透用 `WS_EX_TRANSPARENT`（tao 0.37 没有
  `set_cursor_hittest`）。
- **页面不能打开任意地址**：`open` 指令只放行 `http://127.0.0.1:<本端口>/`，其它一律退回落完整面板。

### 构建（Windows）

```
cd plugins/magpie-hud/desktop-rust
build.cmd          # 内部已设 RUSTUP_HOME/CARGO_HOME/TMP 与 self-contained PATH
```

前置：rustup + `stable-x86_64-pc-windows-gnu`（**不需要 MSVC**）、WebView2 运行时、
工具链 `self-contained/` 里的 `as.exe`（`dlltool` 要用它，缺了会报 `dlltool could not create import library`）。
细节见 `desktop-rust/BUILD.md`。产物是 `magpie-hud-native.exe` **加** `WebView2Loader.dll`，两个一起放
`desktop-rust/`。crate 源用 rsproxy 镜像。

## 拖拽、形状与过滤

- **拖拽**：按住状态栏任意处（按钮除外）就能拖。外壳在拖动开始后看坐标，停稳 600ms 才写回
  `position: "custom"` —— 冷却与阈值是为了修掉「HUD 自己乱跳」。
- **形状跟着吸附边走**：贴顶 → 560×200 宽扁；贴左右 → 300×520 窄高；刘海 → 560×200 贴物理顶。
  `autoShape` 默认开启（桥按吸附边算尺寸），也可关掉用手填的宽高。内容放不下时卡片内部可滚。
- **无白边**：窗口背景全透明 + 页面 html/body 透明 + 卡片铺满窗口 + **方角**
  （圆角会在拐角露出 wails 磨砂层，Windows 上 wails 又不支持窗口圆角，故取方角保透明）。
- **系统托盘**：右下角托盘图标（代码生成的 32×32 图标），左键显示/隐藏，右键菜单有
  显示/隐藏、打开完整面板、退出；HUD 里按 **Esc** 收进托盘。
- **显示哪些 agent**：设置里按客户端勾选；另有「只看活跃」（在跑 / 等你 / 最近 2 小时有动静）。
- **等你**：识别转录里「有 ask_user_question / exit_plan_mode 的 tool/call 却无对应 tool/result」的会话，
  标成「等你」并排到最前，HUD 芯片显示「N 等你」。
- **能替你答了（需要一次安装）**：审批与提问是 agent 客户端进程内存里的事，magpie 的插件 tool 钩子
  （ctx 只有 agent/abort/directory）碰不到。所以插件里带了一小段 **装进 DSH 的通道插件**
  （`dsh/magpie-hud.mjs`），它在 DSH 进程里把 approval/request 与 user-questions/request 抢过来，
  同时等「DSH 自己的 UI」和「鹊楼面板」两边哪边先答；面板赢了就 abort DSH 那边的等待并把答案交回去。
  设置页「回话通道」一行点「装到 DSH」，重启 DSH 即生效（写 `$DSH_HOME/cordis.patch.yml` 的托管段 +
  拷一个文件，卸载就是删这两样）。协议是纯文件轮询，零依赖，见 `docs/magpie-hud-v5-plan.md`。

## HUD 一眼摘要

HUD 底部一行把「现在该关心什么」说完：`50 个会话 · 5 个在跑 · 额度 6 紧/1 中/10 松 · 91 次未定价`。
额度环按 **provider 去重**（同一家多账号只取最紧的那个）取前 3——看的是「哪几家最吃紧」，不是同一家的三个账号。

## 总览（总量统计）

页面顶部四块瓦片：最紧额度（带 provider 与窗口，≥70% 橙 ≥90% 红）、24h 花费、在跑、等你。
provider 数 / 账号数 / 窗口数在「额度」分区标题右侧一行说完——同一批数字不占两排。

## 按 provider 的用量

账簿里每条请求都带真实 provider，所以能按 provider 分栏：请求数、token、金额与占比条。
**magpie 自己发起的内部调用（压缩、masking 等走自家网关）单独计数并从用户统计里剔除**——
本机实测 24h 内 23 次，混进来会把「你的用量」算高。

## 额度历史走势与掉速

读 magpie 的 `~/.config/magpie/quota-history.json`（形状 `{"<provider>|<user>": {"<窗口名>": [{at,left}]}}`）：

- 每个能算百分比或余额的额度窗口下方画一条迷你走势（剩余量随时间）；
- 算「最近掉的速率」（`dropPerHour`），额度卡上显示 `▼2.36/h`——掉得越快烧得越快；
- 本机实测 39 条曲线，最快 teleagent 的积分礼 14.42/h。

## 会话详情

点任一会话行打开：客户端与项目、状态、**该会话自己的 token 时序**、与它的消息线程（→ 发出 / ← 收到，
带状态与相对时间），并能直接再发一条。键盘可达（Tab 聚焦 + Enter/空格）。

> token 时序复用令牌缓存里「按文件聚合」的结果（一个转录文件就是一个会话），不再解一遍 zstd；
> 会话对象来自 `/api/state` 的 60s 缓存——真实数据上全量扫描要 83 秒，绝不能放在一次点击的路径上
> （实测点击到打开 133ms）。

## 额度区：按 provider 分组

21 个账号平铺太吵，所以**一家一张卡**：卡头是该 provider 最吃紧的那个窗口画的环，
卡内按账号分段（多账号的加一行账号名），每个窗口带进度/余额/重置/走势/掉速。
实测从 21 张卡收敛到 15 张，一眼看的是「哪一家」，需要时再看账号。

## 额度越线告警

任何窗口**跨过 90%** 时右下角弹一张红色边条的告警卡（`provider · 窗口 已到 96%`），20 秒自动收。

- **首次加载只播种不报警**：打开面板时已经超线的窗口不弹卡（既然你正看着，它就不是"提醒"而是骚扰）
- **回落会清账**：额度重置降到阈值以下，下次再烧上去会重新提醒一次
- 判定是纯函数 `webapp/notify.mjs` 的 `quotaAlerts`，6 个单测钉住播种、重复、回落、多窗口、坏输入

## 额度：读 magpie 采集的全量 provider

插件自己去 spawn `claude`/`codex` 只能覆盖两家，而且要求 CLI 在 PATH 里（本机就没有）。所以额度以
**magpie 自己采集的 `~/.config/magpie/quotas.json`** 为主源：本机实测 **15 个 provider / 21 个账号 / 36 个窗口**，
窗口字段 `{name, used, amount, limit, unit, balance, display, resetsAt, runsOut, runsOutAt}` 归一化后：

- `amount/limit` 都在 → 算百分比并画条与环；否则 `balance` 显示余额；再否则用现成的 `display` 文案
- `runsOut/runsOutAt`（magpie 已算好的耗尽时间）原样透传
- 自家 CLI 读取的两家（claude/codex）作为兜底：magpie 的 `quotas.json` 为空时才走它

## 磁盘协议（历史名 magpie-agents）

通道文件夹 `<home>/.magpie-agents/`、消息 ID 前缀 `magpie-agents:`、Claude Code 侧配套插件名 magpie-agents——这些是 2026-11-12 合并前鹊桥插件留下的在线协议名，磁盘上已有数据按它落盘，不改名（改了会孤儿化既有 journal 与签到）。

## 安全形状（照 magpie 自己的 pageservice.go 与 page-chat 先例）

- 只听 `127.0.0.1`；Host 必须是本机本端口（防 DNS rebinding），Origin 只许缺失或 `null`（magpie 的沙箱帧），其余 403。
- 一律 `Access-Control-Allow-Origin: *`（沙箱帧是不透明 origin，没有 CORS 头 fetch 会被浏览器拦掉），不设任何 cookie。
- HTML 自带 `sandbox allow-scripts` 的 CSP 并把源显式命名为 127.0.0.1 与 localhost 两种拼法（WebKit 对不透明 origin 的 `'self'` 匹配不了，magpie 自己的 #4198 先例）；不写 frame-ancestors——桌面窗口的父帧是 wails 源，`'self'` 会挡住，magpie web 的代理会补它自己的。

## 入口约定

入口只导出一个插件函数（host 把每个导出函数都当插件跑，见 test/entry.test.mjs 的守卫）。

## 测试

`npm test`（node --test）：插件形状与 5 工具、端口解析、CSP/CORS/Host/Origin 安全、/api 形状与缓存、发送与预检、时序与烧录率、提醒判定纯函数、引擎不可用的 requires 状态、自带引擎的集成（临时 HOME 里的真实扫描）、Claude/Codex 投递与额度协议。

## 许可

MIT（见 LICENSE）。
