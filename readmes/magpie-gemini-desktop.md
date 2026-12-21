<div align="center">

<img src="docs/assets/icon.png" alt="magpie-gemini-desktop icon" width="110" />

# ⚡ magpie-gemini-desktop — Gemini 桌面算力工具

**简体中文** | [English](README.en.md)

[![Platform: macOS & Windows 10/11](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%2010%2F11-000000)](#安装与上手2-种装法任选)
[![Zero Proxy](https://img.shields.io/badge/架构-零反代%20%7C%20零Cookie%20%7C%20零CDP-10B981)](#与已有-gemini-插件的本质区别)
[![Zero Python](https://img.shields.io/badge/运行时-纯Node%2FBun%20·%20零Python-3B82F6)](#与已有-gemini-插件的本质区别)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

![magpie-gemini-desktop 架构总览](docs/assets/hero.png)

> **让 Claude Code、Claude Desktop（含 3p/Cowork）、DeepSeek Harness (DSH)、Codex CLI、Cursor、OpenCode、Antigravity 等任意 AI 客户端，把重体力活、Nano Banana 2K 生图、Lyria 3.5 配乐/TTS、16:9 & 9:16 动效 MP4/GIF、Google 实时搜索与 YouTube 总结，直接外包给本机官方 Google Gemini 桌面客户端（`Gemini.app` / `Gemini.exe`）的独立额度。**
>
> **不是反代**：不抽 Cookie、不碰 OAuth Token、不调 Google 私有接口、不开本地 OpenAI/Anthropic 协议中转、不走 Chrome CDP 网页端、无需 Cloudflare 公网隧道；支持**通过 Magpie 安装**，也支持**不装 Magpie、直接从 GitHub 一键安装运行**。

</div>

---

## 5 秒上手：马上就能用的 5 个常用示范（口喷或打 `/ga`）

装完重启一下客户端，在 Claude Code / Claude Desktop / DeepSeek Harness (DSH) / Codex / Cursor / Antigravity 里**直接说大白话（口喷）**或**敲 `/ga <需求>` / `/magpie-gemini-desktop <需求>`**，内置路由器会自动挑对工具与档位：

1. 🎨 **画 2K 配图 / 架构图（Nano Banana）**
   - 口喷：`帮我画一张 2K 暖纸贴纸风封面图，保存到 ./cover.png`
   - 斜杠：`/ga 画一张 2K 暖纸贴纸风封面图保存到 ./cover.png`
2. 🎬 **做 16:9 动效 GIF / MP4 & 原创 BGM（Lyria 3.5 + ffmpeg）**
   - 口喷：`帮我做一个 16:9 的产品演示动图 GIF，配一段赛博摇滚 BGM`
   - 斜杠：`/ga 做一个 16:9 产品演示 GIF 动图，配一段轻快 Lo-Fi BGM`
   - *(诚实边界：当前官方桌面端暂未开放原生 Veo 扩散视频，插件通过 `image_gen + Lyria + ffmpeg` 合成高画质 MP4 / 两步调色板优化 GIF)*
3. 🔍 **Google 实时搜索 & YouTube 视频总结（默认关·防注入）**
   - Google 搜索：`用 Google 搜索最新 Node.js 24 发布特性并附官网来源链接`
   - YouTube 搜索/字幕/看视频总结：先说 `/ga 开启 youtube 开关`（默认关闭以防字幕提示词注入），再说 `/ga 总结这个视频 https://youtu.be/...` 或 `搜一下 YouTube 上最新的 MCP 教程并总结`
4. ⚡ **4 槽后台并发干重活（审计 / 写代码 / 单测 / 长 PDF，不卡主窗口）**
   - 口喷：`后台异步帮我全仓做一次安全审计并补单元测试，你前台继续改 UI`
   - 斜杠：`/ga 后台异步审计整个仓库安全问题` → 稍后说 `/ga 收结果`
5. 🛠️ **自愈 / 一键接线 / 5 开关 / 冒烟测试 / GitHub 自迭代升级**
   - `/ga 怎么用`（随时重看 5 条示范或弹窗） · `/ga 查看路由开关` · `/ga 冒烟测试` · `/ga 检查更新` · `/ga 升级`

---

## 安装与上手（2 种装法任选）

### 方式 A：通过 Magpie（喜鹊）安装（推荐给 Magpie 用户）
本仓库已标记 **`magpie-plugin`** topic，在 Magpie 插件页「**非官方，来自 GitHub**」中搜索 `magpie-gemini-desktop` 即可直接安装，或运行：
```bash
magpie plugin add magpie-gemini-desktop
```
- 首次加载会自动编译原生桌面驱动（macOS Swift / Windows 内置 `.NET csc.exe`）、启动共享常驻微内核；
- 若检测到本机已装 **Claude Code / Claude Desktop / DeepSeek Harness (DSH) / Codex / Cursor / OpenCode**（Antigravity 已内置原生双核自动跳过防冲突），会弹出**一步确认框**，点一下自动完成 MCP + 口喷分流规则 + `/ga` 技能与斜杠配置，跑通冒烟测试并展示 5 条常用示范；
- 之后随时点 Magpie 侧栏 **「Gemini 桌面算力」** 或说 `/ga 怎么用` 都可再看使用示范。

### 方式 B：直接从 GitHub 安装（无需安装 Magpie 客户端！）
没有装 Magpie 也可以直接一行装全套，安装器会自动降级为**零端口标准 `stdio MCP`** 直连你本机的 Claude Code / Claude Desktop / DeepSeek Harness (DSH) / Codex / Cursor / OpenCode（并兼容 Antigravity），跑完冒烟测试并打印 5 条上手示范：

- **macOS**：
  ```bash
  curl -fsSL https://raw.githubusercontent.com/keepliu28/magpie-gemini-desktop/main/install.sh | bash
  ```
- **Windows 10/11（PowerShell，零 Python / 零 Visual Studio / 零 .NET SDK）**：
  ```powershell
  irm https://raw.githubusercontent.com/keepliu28/magpie-gemini-desktop/main/install.ps1 | iex
  ```
- **已克隆仓库本地安装**：
  ```bash
  git clone https://github.com/keepliu28/magpie-gemini-desktop.git
  cd magpie-gemini-desktop && ./install.sh   # Windows 运行 .\install.ps1
  ```

> **运行时自愈探针（装半截也能救回来）**：在任意客户端口喷或敲 `/ga` 时，内置探针先做 `~3ms` 体检：缺驱动当场自动编好、Gemini 没开自动拉起、缺系统权限或没连工作目录则**自动弹出对应系统设置页面 + 中文一步指引**，绝不只扔一串冷冰冰的报错。

---

## 与已有 Gemini 插件的本质区别

Magpie 插件商店中已有 `gemini-web`、`gemini-mcp-bridge` 与 `gemini-web-mcp`，本插件与它们定位完全不同：

| 对比维度 | 已有网页端插件（`gemini-web` / `gemini-mcp-bridge` / `gemini-web-mcp`） | ⚡ `magpie-gemini-desktop`（本插件） |
| :--- | :--- | :--- |
| **定位与形态** | 模型供应商（`provider`）：把网页端伪装成 OpenAI/Anthropic API | **纯本地工具外包（`tools` + `page` / 独立 `stdio`）**：零反代、零 API 中转 |
| **驱动目标** | 网页版 `gemini.google.com`（抓 Cookie 或 Chrome CDP） | **Google 官方桌面客户端**（macOS `Gemini.app` 原生 `AXUIElement` / Windows `Gemini.exe` 原生 `UIAutomation`） |
| **本地文件与超长上下文** | 需借 `trycloudflare.com` 公网隧道拉取沙箱收件箱 | **原生本地工作区直读写**（桌面端 Task 模式「关联的文件夹」），零公网暴露 |
| **全媒体、搜索与并发** | 纯文本对话或部分网页媒体 | 4 槽异步并发 + **Nano Banana 2K 生图**、**Lyria 3.5 配乐 & TTS**、**16:9/9:16 MP4 & 动态 GIF**、**Google 实时搜索**、**YouTube 搜索/字幕/看视频总结** |
| **平台、自检与自迭代** | 部分不支持 Windows，无目录数保护与客户端接线 | **macOS + Windows 10/11 全支持**；自带 **10 万文件自动清纯缓存**、**一键客户端接线**、**6 步冒烟自检**与 **GitHub 新版检测 + 一键升级** |

---

## 暴露的 14 个 MCP 工具 & 5 项路由开关

| 工具名 | 作用 |
| :--- | :--- |
| `auto` | **口喷 / `/ga` 单一总入口**：遵守 5 项路由开关，按内容分流 + 运行时自愈探针 + 附带 GitHub 新版提醒 |
| `guide` | 返回功能概览与 **5 条复制即用示范**（传 `popup=true` 可随时再弹系统指引框） |
| `smoke` | **6 步跨平台冒烟测试与一键自愈**（运行时、原生驱动+守护进程、桌面端权限、工作区+10 万文件守卫、客户端接线、`live=true` 真机发单） |
| `upgrade` | **GitHub 自迭代升级**：每 24h 静默检测新版并在返回里提醒；调用一键拉新、重编译、刷新接线并跑完冒烟测试 |
| `wire` | 自动探测 **Claude Code / Claude Desktop (含 3p) / DeepSeek Harness (DSH) / Codex / Cursor / OpenCode / Antigravity**（按客户端自动接 Magpie HTTP 或零端口 `stdio`），一键写口喷规则 + `/ga` 与 `/magpie-gemini-desktop` 技能与斜杠 |
| `config` | 5 项跨宿主共享开关：`image`(开) / `music`(开) / `video_gif`(开) / `google_search`(开) / `youtube`(默认关·防注入) |
| `dispatch_async` / `collect` / `dispatch` | 4 槽并发异步与同步外包（缺省 `profile`/`heavy` 自动推断） |
| `status` / `stats` / `heal` / `doctor` / `setup` | 实时槽位、7 天省流战报、10 万文件防卡死清理与自愈、环境体检与首次跨端弹窗引导 |

---

## 常用命令行（CLI）

```bash
npx magpie-gemini-desktop install                   # 一键完成编译 + 客户端接线 + 冒烟测试 + 打印 5 条示范
npx magpie-gemini-desktop guide --popup             # 查看或弹窗重看 5 条常用示范
npx magpie-gemini-desktop smoke --fix --live        # 跑全套冒烟测试（含真机实测发单）
npx magpie-gemini-desktop upgrade                   # 从 GitHub 拉取新版 + 自动跑冒烟测试
npx magpie-gemini-desktop config --enable youtube   # 按需开启 YouTube 搜索与视频总结开关
npx magpie-gemini-desktop wire --unwire             # 随时一键干净撤回全部客户端配置
```

---

## 原生 Helper 来源与用户自检校验

本插件**不分发任何预编译闭源二进制**，所有桌面端原生驱动源码均开源在本仓库中，并仅在本机离线编译使用：

- **开源源码位置**：
  - macOS：[`core/ax_helper.swift`](core/ax_helper.swift)（调用系统原生 `AXUIElement` 辅助功能接口，零网络请求）
  - Windows 10/11：[`core/uia_helper.cs`](core/uia_helper.cs)（调用系统内置 `.NET Framework` `UIAutomationClient` 接口，零网络请求）
- **解析与编译路径优先级**：
  1. 环境变量 `GEMINI_DESKTOP_HELPER_BIN`（支持用户指定自己审阅并手工编译的可执行文件）；
  2. 本插件本地编译产物：`~/.local/share/magpie-gemini-desktop/bin/`（首次运行由系统 `swiftc` / `csc.exe` 源码编译）；
  3. 自动复用本机已安装的 `~/.local/share/antigravity-turbo/` 或 `geminidock` helper（若已存在）。
- **如何自己检查与验证**：
  ```bash
  # 1. 审阅源码并校验文件哈希
  shasum -a 256 core/ax_helper.swift core/uia_helper.cs
  # 2. 查看当前实际加载的 helper 路径、权限与桌面端连通状态
  npx magpie-gemini-desktop doctor
  ```

---

## 小贴士：关闭副盘 / 非系统盘的「备份失败提醒」

若工作目录放在 macOS 的 `/Volumes/...` 副卷（含内置多 APFS 卷）或 Windows 的 `D:\` / `E:\` 等非系统盘，Gemini 桌面端会在改文件前弹出 `Backup can't be completed`（`"drive that doesn't support backups"`）。

- **macOS**：首次引导会自动通过官方 `defaults write com.google.GeminiMacOS` 帮你配好 **「搜索文件名：开」+「备份失败时发出提醒：关」+「任务防休眠：开」**（重启一次 Gemini 即可看到最新开关）。
- **Windows / 手动核对**：按下图对齐 **设置 → Files and folders** 的 3 个开关即可彻底不再打断（插件本身也会后台自动点「继续」兜底）：

![Gemini Files and folders 推荐开关设置](docs/assets/gemini-files-and-folders-backup.png)

---

## 合规与开源传承

- 本项目基于 MIT 协议开源，核心桌面驱动传承自 [Antigravity Turbo](https://github.com/keepliu28/antigravity-turbo)（MIT）与 [hejingzhouai/geminidock](https://github.com/hejingzhouai/geminidock)（MIT），完整版权致谢见 [LICENSE](LICENSE) 与 [NOTICE.md](NOTICE.md)。
- 仅限个人合规订阅额度内提效使用，严禁用于多账号绕限流或高频刷量。
- 自助上架说明：本仓库已按 Magpie 社区最新规则（`magpie-community/plugins#2727`）在根目录维护 `package.json` 并添加 `magpie-plugin` topic，由作者自主维护发布。
