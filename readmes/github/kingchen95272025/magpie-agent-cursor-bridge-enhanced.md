# Grok Build（Cursor）· Magpie Bridge（增强版）

**无需 Grok Build（Cursor）订阅也能用**：本插件把 **Magpie** 中配置的模型与路由组接入 Grok Build 的模型菜单，默认隐藏 Grok Build Auto 入口，保留 Grok Build 原有登录与 Tab 补全；也可开启「显示 Grok Build 官方模型」，让官方模型与 Magpie 模型同时可选。

- **当前版本**：`0.3.23`（本地增强版；引擎 `0.2.63`）
- **适配范围**：Grok Build（Cursor）3.28.x ～ 3.36.4（已适配 3.34.23 / 3.35.4 / 3.36.4）；控制台会读取本机实际版本，超出范围时标记「未验证」并建议先运行自检
- **平台支持**：macOS（Apple Silicon / Intel x64）、Windows x64、Linux x64 / arm64；守护方式、证书信任、自启动与平台差异见 [docs/install.md](docs/install.md)
- **与上游的关系**：基于 [nodlles/magpie-agent-cursor-bridge](https://github.com/nodlles/magpie-agent-cursor-bridge) `v0.2.2` 与本机 fork 增补；底层引擎直接使用 [kingchen95272025/cursor-byok-enhanced](https://github.com/kingchen95272025/cursor-byok-enhanced)（其本身基于 [leookun/cursor-byok v1.0.1](https://github.com/leookun/cursor-byok/tree/v1.0.1) 归档版的独立分支），构建时固定克隆其对应引擎标签（当前 `engine-0.2.63`），不再对上游打补丁；Linux 适配参考 [Ice0828/magpie-agent-cursor-bridge-linux](https://github.com/Ice0828/magpie-agent-cursor-bridge-linux)
- **本仓库定位**：公开增强版，GitHub topic 已标记 `magpie-plugin`；可从 Magpie 插件页安装 `github:kingchen95272025/magpie-agent-cursor-bridge-enhanced#v0.3.23`，也支持本机源码安装
- **变更记录**：[CHANGELOG.md](CHANGELOG.md)
- **文档入口**：[图文教程](docs/plugin-usage.md) · [安装与平台](docs/install.md) · [控制台](docs/console.md) · [客户端接入](docs/integrations.md) · [原理详解](docs/architecture.md) · [常见问题](docs/faq.md) · [能力清单](docs/capabilities.md) · [升级原理](docs/upgrade-from-upstream.md) · [开发指南](docs/development.md) · [文档中心](docs/README.md)

---

## 目录

1. [介绍](#一介绍)
2. [工作原理](#二工作原理)
3. [快速上手](#三快速上手)
4. [如何开发](#四如何开发)
5. [与原版的升级点](#五与原版的升级点)
6. [致谢与免责声明](#六致谢与免责声明)
7. [文档导航](#文档导航)
8. [变更记录](CHANGELOG.md)

---

## 一、介绍

### 1.1 它解决什么问题

Grok Build 的 Agent / Composer 默认只认自家订阅与官方后端。通过 Magpie 已经可以接入多家模型提供商，但 Grok Build 客户端并不会直接读 Magpie 的模型目录。

本桥接在两者之间加了一层**本地协议转译**：

- Grok Build 以为自己在和官方后端对话；
- 实际请求被本机代理截获，转成 Magpie 网关的 OpenAI 兼容请求；
- 模型的返回再被翻译回 Grok Build 的流式协议，渲染成正常的回复、工具调用与思考过程。

最终效果：在 Grok Build 里直接选择 `Opus`、`Sonnet`、`Fable` 或任意 Magpie 模型，计费与路由全部走 Magpie。同样的模型也可以在 Cursor CLI（`cursor-agent`）与 Grok CLI（`grok`）中使用，见 [3.9 扩展接入](#39-扩展接入)。

### 1.2 它不是什么

- 不修改 Grok Build 安装包，不注入代码，不绕过登录；
- 不复制任何模型提供商的密钥，只使用 Magpie 的 Agent 网关密钥；
- 不替代 Grok Build 的 Tab 补全（补全仍走 Grok Build 原路径）；
- 不保证跨版本永久兼容——Grok Build 的私有协议变化时需要配套更新（见 [第五节](#五与原版的升级点)）。

### 1.3 核心能力

- Agent / Composer 对话（含流式文本、思考过程）与工具调用循环（读写文件、执行命令、MCP）。
- Magpie 模型目录（每 15 秒同步）、路由组，以及模型（显示名、顺序、菜单显示、请求格式与默认 Context / Effort / Fast 预设）控制。
- 官方模型与 Magpie 模型共存（控制台开关，默认关闭；Magpie 模型带 `MAGPIE` 角标）。
- 多代理与上下文：Multitask 后台子代理、Task 子代理继承推理强度 / Fast / 上下文档位、MCP 目录精简与默认 Context 跟随模型声明窗口。
- 控制台：启停与强制重置、分层自检、日志归类与脱敏诊断包、数据库清理与自动保留、Grok Build 存储浏览与清理、版本更新。
- 运行模式：默认 / 轻量（SQLite 不落盘）。
- 平台与客户端接入：Cursor CLI、Grok CLI、Orca、Agents Window、Remote-SSH（含独立窗口反向隧道）、Windows 证书安装与启动入口。

逐项能力、引入版本与验证状态见 [docs/capabilities.md](docs/capabilities.md)。

---

## 二、工作原理

### 2.1 总体架构

![总体架构](docs/images/architecture.svg)

```text
┌─────────────────────────────────────────────────────────────┐
│ Magpie                                                      │
│  Agents 页面 ──写入──▶ ~/.config/magpie-cursor-bridge/       │
│                          connection.json                    │
│  Gateway 127.0.0.1:3425/v1（OpenAI 兼容）                    │
└──────────────────────────┬──────────────────────────────────┘
                           │ 模型目录 / 对话请求
┌──────────────────────────▼──────────────────────────────────┐
│ 后台监视器（bridge.js supervise，随登录启动）                  │
│  ├─ 每 15 秒同步 Magpie 模型目录 → effective.json            │
│  ├─ 启停原生桥接（cursor-magpie-bridge）                     │
│  └─ 备份 / 还原 Grok Build 代理设置（settings-journal.json）  │
└──────────────────────────┬──────────────────────────────────┘
                           │ spawn
┌──────────────────────────▼──────────────────────────────────┐
│ 原生桥接（Rust，hudsucker）                                  │
│  ├─ 本地 TLS 代理 127.0.0.1:58160（MITM，独立 CA）           │
│  ├─ Cursor Connect/protobuf 协议解析与转译                   │
│  ├─ Agent 循环与工具调用编排                                  │
│  └─ 独立数据库 data/bridge.db（会话、调用、检查点）            │
└──────────────────────────┬──────────────────────────────────┘
                           │ HTTPS（经代理）
┌──────────────────────────▼──────────────────────────────────┐
│ Grok Build（Electron）                                       │
│  settings.json: http.proxy = http://127.0.0.1:58160          │
└─────────────────────────────────────────────────────────────┘
```

### 2.2 请求链路

1. **接管**：后台监视器把 `http.proxy` 写入 Grok Build 的 `settings.json`，并在 `settings-journal.json` 记录原始值。
2. **MITM**：Grok Build 的 HTTPS 请求经 `127.0.0.1:58160` 到达桥接；桥接用本机生成的 CA（`Cursor BYOK Local CA`）终止 TLS。
3. **路由判定**：按请求路径区分处理方式：
   - 模型目录、Statsig 配置、Composer 专属 RPC → **本地生成**；
   - `BidiAppend` / `RunSSE` → **本地 Agent 引擎**；
   - 其他非 AI 请求（用量、插件市场等）→ **原样转发 Grok Build 官方**。
4. **转译**：本地 Agent 引擎把 Grok Build 的 `AgentRunRequest` 编译成 OpenAI Chat Completions 请求，发往 Magpie 网关。
5. **回流**：Magpie 的流式响应被翻译成 `AgentServerMessage`（文本增量、思考增量、工具调用），沿 `RunSSE` 流回 Grok Build。
6. **恢复**：断开或退出时，监视器按 journal 还原代理设置；用户在期间对 `settings.json` 的其他修改会被保留。

### 2.3 Agent 循环：为什么是两个请求

Grok Build 的经典 Agent 循环不是一条长连接，而是**一上一下两条流**：

![Agent 循环：一上一下两条流](docs/images/agent-loop.svg)

```text
Grok Build ──POST /aiserver.v1.BidiService/BidiAppend──▶ 桥接
         （上行：AgentClientMessage，含用户消息、上下文、工具结果）
                        │
                        ▼
              Agent 引擎（会话、检查点、工具编排）
                        │
                        ▼
Grok Build ◀──POST /agent.v1.AgentService/RunSSE────── 桥接
         （下行：AgentServerMessage 流，含文本/思考/工具调用）
```

- `BidiAppend` 是**无状态追加**，带 `append_seqno` 保证顺序；
- `RunSSE` 是**服务端流式响应**，客户端持续读取直到 `turn_ended`；
- 工具调用的执行方仍然是 Grok Build：桥接发出 `ExecServerMessage`，Grok Build 执行后通过下一条 `BidiAppend` 回传结果。

### 2.4 更多原理

协议字段细节、模型目录与显示名规则、数据目录与安全说明见 [docs/architecture.md](docs/architecture.md)。

---

## 三、快速上手

> 使用前请先在 Magpie 中添加供应商、测试 API Key，并在 Agents 中为 Grok Build（Cursor）· Magpie Bridge 分配模型或路由组；供应商 Key 由 Magpie 保存，本插件只使用 Magpie 的本地网关与 Agent Key。

### 3.1 前置条件

- 支持 macOS（Apple Silicon 或 Intel x64）、Windows 10/11 x64 与 Linux x64/arm64；Linux 随包产物以 glibc 2.34 为基线（Debian 12 / Ubuntu 22.04 及以上），需 systemd 用户实例（无 systemd 时回退为分离进程）。
- macOS 要求 Magpie 与 Grok Build 均安装在 `/Applications`；Windows 使用默认安装位置（Magpie 在 `%LOCALAPPDATA%\Programs\magpie`，Grok Build 在 `%LOCALAPPDATA%\Programs\cursor`）；Linux 安装位置与更多依赖说明见 [docs/install.md](docs/install.md)。
- Magpie 中已配置至少一个可用模型。
- 无需安装 Cursor BYOK 或 Rust，各平台运行时都直接复用 Magpie 自带的 Bun；Linux 可选安装 `nss-tools`（Debian/Ubuntu 为 `libnss3-tools`）以获得用户 NSS 证书库导入。

完整前置条件、初始化流程与平台差异见 [docs/install.md](docs/install.md)。

### 3.2 安装

从 Magpie 插件页安装（推荐）：在 **Magpie → Plugins** 添加固定版本地址：

```text
github:kingchen95272025/magpie-agent-cursor-bridge-enhanced#v0.3.23
```

本机源码安装：

```sh
cd <项目目录>
bash setup.command
```

安装或升级后，插件宿主会在首次安装或版本变化时**自动执行初始化并启动后台服务**，无需先手动点「启动」；未配置供应商模型时引擎以「等待模型」就绪运行，之后在 Magpie 添加供应商并连接模型会自动热同步。自动初始化失败时控制台会显示原因并可点「启动」重试。

完成后在 **Magpie → Agents** 选择 **Grok Build（Cursor）· Magpie Bridge** 和一个模型，再重启 Grok Build；也可以直接在控制台「连接模型」卡片从 Magpie 模型目录选择并连接（引擎已在运行，无需重启）。

完整初始化步骤、Windows / Linux 平台差异、手动初始化命令与上游插件冲突处理见 [docs/install.md](docs/install.md)。

### 3.3 连接与断开

```sh
magpie cursor-bridge group/opus     # 连接并选择模型
magpie cursor-bridge default        # 断开，Grok Build 恢复原代理
```

断开后 Grok Build 回到原来的模型来源；重新连接即可再次接管。连接状态可在 Magpie → Agents 或 `status.json` 查看。

### 3.4 切换模型

- 在 **Grok Build 模型菜单** 或 **Magpie Agents 页面**切换；
- Magpie 中当前选中的模型会排在列表首位；
- 新增模型后桥接会在 15 秒内同步，Grok Build 菜单可能需要重新打开才能看到；
- 已有聊天若仍显示 Auto，手动改选一次即可；
- 在控制台「显示 Grok Build 官方模型」开启后，菜单会同时列出 Grok Build 官方模型与带 `MAGPIE` 角标的 Magpie 模型：官方模型按 Grok Build 订阅计费，Magpie 模型按 Magpie 计费；关闭后恢复为只显示 Magpie 模型。切换开关会就地重启引擎（通常 3–4 秒，代理端口不变），当前对话可能中断一次；切换后若菜单未变化，重新打开模型选择器，仍不更新时重启一次 Grok Build。

### 3.5 控制台（Agent 行菜单）

Magpie 的代理卡片内部是内置 UI，插件无法把控件插进那张卡片。本插件通过 Magpie 的 **Agent 行菜单**提供入口（Magpie 0.1.3830 实测）：

- 在 **Grok Build（Cursor）· Magpie Bridge** 行的把手（或右键）选择「桥接控制台」；侧栏「插件」组也会出现同名页面。
- Agent 行与侧栏页使用 Grok Build（Cursor）官方图标（`ui/cursor.svg`，沿用原图标）。
- 打开后跳转到本机控制台 `127.0.0.1:3580`（首次进入的引导页可修改端口）。
- `magpie.actions` 的菜单项对全部 Agent 行生效；从其他 Agent 行打开时会提示该入口只服务于 Grok Build（Cursor）· Magpie Bridge。

控制台提供启动 / 停止 / 状态 / 重启、强制重置、运行模式、可编辑参数、模型（显示名、菜单显示、顺序、请求格式与默认 Context / Effort / Fast 预设）、快捷入口、日志与诊断、Grok Build 存储、最近调用、版本更新、分层自检与 Grok Build 版本检查；各卡片详细说明见 [docs/console.md](docs/console.md)。

控制服务只监听 `127.0.0.1:3580`（可在引导页修改，约 2 秒切换），每次启动生成随机口令，并校验 `Host` 与 `Origin`。它由 Magpie 插件宿主拉起，**后台桥接停止时仍能点「启动」**。`magpie web`（浏览器远程）下无法访问本机环回地址，控制台不可用。顶部「刷新页面」右侧的 GitHub 链接通过本机默认浏览器打开本项目仓库；地址取自 `package.json` 的 `homepage` / `repository`，未配置时自动隐藏。

> 从旧版本升级后，需要在 Magpie 插件页**关闭再开启**本插件（或重启 Magpie），宿主才会加载新的 `control/host.js`、页面与菜单清单。

### 3.6 状态与日志

```sh
bash setup.command status    # 输出 status.json 原文
```

典型的 `status.json`：

```json
{
  "version": "0.3.9",
  "state": "connected",
  "mode": "lite",
  "engineMode": "lite",
  "model": "group/opus",
  "models": 4,
  "proxy": "http://127.0.0.1:58160",
  "backend": "http://127.0.0.1:53902",
  "pid": 32668
}
```

`state` 取值：`connected` / `disconnected` / `paused` / `error` / `stopped`。`mode` 是控制台保存的运行模式，`engineMode` 是当前引擎实际使用的模式；两者短暂不一致表示切换尚未完成。

排障时优先查看：

- `~/.config/magpie-cursor-bridge/engine.log`（原生桥接诊断；0.2.7 起默认记录 `info` 级事件，可用 `RUST_LOG=cursor_server=debug` 提高详细度；轻量模式仅保留 error 级日志）
- `~/.config/magpie-cursor-bridge/supervisor-error.log`
- `~/Library/Application Support/Cursor/logs/<时间戳>/`（Grok Build 侧）

### 3.7 更新

```sh
cd <项目目录>
bash scripts/build-native.sh      # 重新编译原生桥接（首次冷编较慢，之后复用构建缓存）
bash setup.command                # stage 新版本并切换后台
```

只改 Agent / JS 文件不足以替换正在运行的后台，必须重跑 `setup.command`。若 Magpie 提示 agent 已断开，执行 `magpie cursor-bridge group/opus` 重连。

### 3.8 卸载

```sh
bash setup.command uninstall
```

会停止后台、还原 Grok Build 代理、从 Magpie 移除本地插件。**证书、`data/` 与恢复记录会保留**，便于日后重装。

### 3.9 扩展接入

除 IDE 本体外，桥接还支持以下客户端与场景；每项的配置步骤、限制与手动方案见 [docs/integrations.md](docs/integrations.md)：

| 场景 | 说明 |
|---|---|
| [Cursor CLI 与 Grok CLI 接管](docs/integrations.md#cursor-cli-与-grok-cli-接管) | `cursor-agent` 共用同一套桥接与模型目录；`grok` 写入 Magpie 自定义模型端点，两者独立接管 |
| [Agents Window（Molten）代理环境](docs/integrations.md#agents-windowmolten代理环境) | POSIX 通过 shell rc 注入、Windows 通过开始菜单启动入口注入代理与证书变量 |
| [Remote-SSH 本机路由](docs/integrations.md#remote-ssh-本机路由) | 通过 `cursorAgentHost.remoteInferenceRoute` 让 IDE 右侧 Agent 经本机代理推理，无需在服务器安装 |
| [独立 Agents Window 的 Remote-SSH 本机路由](docs/integrations.md#独立-agents-window-的-remote-ssh-本机路由) | 按主机启用 SSH 反向隧道并同步远端代理环境与 CA |

### 3.10 常见问题

按现象整理的排障手册见 [docs/faq.md](docs/faq.md)，涵盖协议、对话与续聊，模型、目录与计费，代理与网络，账号与官方功能，Auto-Review，控制台，升级、安装与引擎，Windows，Linux，CLI 接管与 Remote-SSH 等问题。

---

## 四、如何开发

- 测试：`node --test test/*.test.js`；CI 在 macOS、Ubuntu、Windows 三平台运行。
- 构建与发布：`scripts/build-native*.sh` 构建五平台引擎（Windows 主机可用 `bash scripts/engine-build-common.sh windows-host` 经 Docker 并行构建 win32-x64 + linux-x64 + linux-arm64），`scripts/upload-engine-assets.sh` 上传 Release 资产。
- 引擎源码位于 `cursor-byok-enhanced`，不要直接改编译产物或在仓库给上游打补丁；版本号变更需同步 `version.js`、`package.json`、`integrity.json`。

目录结构、构建流程、发布引擎资产、修改引擎、测试覆盖与调试方法见 [docs/development.md](docs/development.md)。

---

## 五、与原版的升级点

相对上游 0.2.2，增强版核心改动集中在一个载荷字段、一段显示名处理与一处诊断转储，分别对应 Grok Build 私有协议上的具体断点；并在运行模式、子代理接管与跨平台分发上做了增强。完整差异总览、0.2.3 / 0.2.4 / 0.2.7 原理详解、沿用上游原理与差异边界见 [docs/upgrade-from-upstream.md](docs/upgrade-from-upstream.md)。

| 项目 | 上游 0.2.2 | 当前增强版 |
|---|---|---|
| Grok Build 3.29+ | 30 秒后 “Connection stalled” | 正常对话（`data_binary` 优先，`data` 兜底） |
| 模型选择器显示名 | 三段长名 `Opus · routing group · group/opus` | 保留「模型名 · 供应商」标签（当前为 `Opus · routing group`）；控制台别名原样显示 |
| 运行模式 | 仅文件库 | 默认 / 轻量（SQLite 不落盘） |
| Multitask 后台子代理 | 完成后不接管，停在 Stopped | 完成即唤醒父代理并回写状态 |

---

## 六、致谢与免责声明

### 致谢

- 原生核心：[leookun/cursor-byok](https://github.com/leookun/cursor-byok) v1.0.1（MIT）
- 底层引擎（独立项目）：[kingchen95272025/cursor-byok-enhanced](https://github.com/kingchen95272025/cursor-byok-enhanced)（本插件固定标签并直接构建）
- 插件框架：[nodlles/magpie-agent-cursor-bridge](https://github.com/nodlles/magpie-agent-cursor-bridge) v0.2.2
- 第三方说明见 `THIRD_PARTY_NOTICES.md`

### 免责声明

本项目用于本机在 Magpie 与 Grok Build 之间做协议适配。Grok Build 的私有协议可能随版本变化，升级 Grok Build 前建议先确认桥接版本兼容性。使用本桥接产生的模型调用费用由 Magpie 侧的配置决定。

---

## 文档导航

| 想了解什么 | 文档 |
|---|---|
| 图文上手教程（Magpie 基础概念、供应商维护、控制台截图） | [docs/plugin-usage.md](docs/plugin-usage.md) |
| 安装步骤、初始化与 Windows / Linux 平台差异 | [docs/install.md](docs/install.md) |
| 控制台各卡片详细说明 | [docs/console.md](docs/console.md) |
| Cursor CLI / Grok CLI、Agents Window、Remote-SSH 接管 | [docs/integrations.md](docs/integrations.md) |
| 协议细节、模型目录与显示名、数据与安全 | [docs/architecture.md](docs/architecture.md) |
| 常见问题与排障（按类别分组） | [docs/faq.md](docs/faq.md) |
| 完整能力清单与版本对照 | [docs/capabilities.md](docs/capabilities.md) |
| 与原版的差异总览与原理详解 | [docs/upgrade-from-upstream.md](docs/upgrade-from-upstream.md) |
| 开发、构建、发布、测试与调试 | [docs/development.md](docs/development.md) |
| cursor-agent 接管调研与验证报告 | [docs/cursor-agent-takeover.md](docs/cursor-agent-takeover.md) |
| 复核报告（2026-12-03） | [docs/review-2026-12-03.md](docs/review-2026-12-03.md) |
| 全部文档索引（按目标查找） | [docs/README.md](docs/README.md) |
| 版本变更记录 | [CHANGELOG.md](CHANGELOG.md) |
| 推广短文 | [docs/promo-article.md](docs/promo-article.md) |
