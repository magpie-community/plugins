# Grok Build（Cursor）· Magpie Bridge（增强版）

> **官网 / 在线演示**：<https://kingchen95272025.github.io/magpie-agent-cursor-bridge-enhanced/> —— 不用安装即可在线体验手机远程控制（真实界面 + 虚构演示数据）；官网 [常见问题 FAQ](https://kingchen95272025.github.io/magpie-agent-cursor-bridge-enhanced/#faq)、AI 索引 [`llms.txt`](https://kingchen95272025.github.io/magpie-agent-cursor-bridge-enhanced/llms.txt) / [`llms-full.txt`](https://kingchen95272025.github.io/magpie-agent-cursor-bridge-enhanced/llms-full.txt)

> **English**：[README.en.md](README.en.md) · [English page](https://kingchen95272025.github.io/magpie-agent-cursor-bridge-enhanced/en.html)（Cursor free / custom models / BYOK / app / remote control）

> **别名 / 常见叫法**：`magpie-agent-cursor-bridge-enhanced`、`cursor-bridge`、Cursor Bridge 插件、Cursor 桥接插件、Grok Build（Cursor）桥接插件、Grok Build Bridge

> **常见搜索**：Cursor 免费 · Cursor 自定义模型 · Cursor BYOK · Cursor App · Cursor 远程控制 —— 对照说明见 [3.10 常见问题](#310-常见问题) 与 [官网 FAQ](https://kingchen95272025.github.io/magpie-agent-cursor-bridge-enhanced/#faq)

**无需 Grok Build（Cursor）账号或订阅，自由接入 Magpie 模型，还能用手机扫码远程控制会话。**

**它是什么**：「Grok Build（Cursor）· Magpie Bridge」是一个 Magpie 插件：把 **Magpie** 中配置的模型与路由组接进 **Grok Build（Cursor）** 的模型菜单，并在本机完成协议转译——Grok Build 以为自己在和官方后端对话，实际请求全部走 Magpie。同时附带内置控制台与**手机 / 浏览器远程控制（Beta）**。

**它解决什么问题**：Grok Build（Cursor）默认只认自家账号、订阅与官方后端。本插件让你无需 Grok Build（Cursor）账号或订阅即可直接使用：自由选择 Magpie 的任意模型（计费与路由走 Magpie），还能用手机扫码远程控制会话。

**为什么用它**

- **手机扫码远程控制（Beta）** —— 控制台一键配置连接密钥与局域网 / 公网访问；手机扫码即可查看执行流、继续输入、上传图片 / 文件与拍照、停止与回答提问；公网用 Cloudflare 快速隧道（免账号）或固定域名；每个连接密钥可选**动态密码**（Microsoft Authenticator 等标准 TOTP，免域名、离线校验）
- **引擎修复 0.3.98** —— 修复异步后台子任务（`subagent=async` 的 Task 子代理）完成后主对话偶发静默中断：子代理完成的唤醒改为注入当前生成中的对话并带上结果继续回答；此前会替换内部生成代并把完成通知误判过期，导致主对话停止且没有最终回复
- **Bot 模式（0.3.96）** —— 远程控制页之上的「常驻代理」：每个 Bot 有独立身份（SOUL）、长期记忆（MEMORY + 主题文件）、Home Chat 与专属工作目录（默认 `~/.cursor-bridge/bots/<名称>` 并初始化 Git）；支持定时 / 一次性 / 事件（Webhook HMAC、GitHub 轮询）自动化（自动触发默认只读）、待办聚合、4 类 Bot 通知（Web 与 App）、AI 协助（生成配置 / 整理记忆 / 每晚 tidy-up）与语音入口；开关默认关闭，关闭时页面与现有行为完全一致。详见 [Bot 模式介绍](docs/bot-mode/bot-mode-introduction.md) 与 [使用指南](docs/bot-mode/bot-mode-usage-guide.md)
- **远程控制页 0.3.95** —— 远程 HTML 预览：远程控制页「工作区 → 文件」长按 `.html` / `.htm` 文件弹出菜单「html远程预览」，点击后经独立 Cloudflare 固定域名隧道（控制台「远程控制 → ③ 远程 HTML 预览」配置隧道名 / 固定域名 / 端口 / Token）生成公网预览链接并在手机系统浏览器打开；以文件所在目录加载相对资源与内嵌 iframe，隐藏文件 / 目录穿越 / 工作区外文件一律 404，链接 24 小时无访问自动失效；控制台未配好隧道时长按无任何反应
- **远程控制页 0.3.94** —— 图片标注（发图前）支持文字：工具栏「T」工具点击图片位置输入文字（可换行、字号跟随粗细档位、自动反差描边、超宽自动折行并收进画面）；文字工具下点击已有文字可再次编辑（清空保存即删除）；撤销 / 清空 / 导出标注图自动包含文字
- **远程控制页 0.3.93** —— 设置 →「命令与技能」弹层点行即可预览命令 / 技能正文（Markdown 渲染，展开 / 收起）；修复命令作用域标签被拉伸变形与长工作区路径挤断标题；修复语音对话 502（自带 WebSocket 客户端经系统代理建立隧道，不再受 Node 运行时忽略代理选项影响）
- **远程控制页展示与交互（0.3.89）** —— 代码字号与正文分开缩放、Markdown 代码块语言识别与高亮、提醒词自动高亮、会话标签 / 颜色、对话大纲、回复重新生成、图片旋转 / 翻转、项目自定义名称、顶栏三点功能菜单；语音对话自动识别系统代理
- **远程控制页批次 D（0.3.92）** —— 全局搜索（跨项目搜会话标题与消息正文，匹配片段高亮，点击跳转会话并定位消息；顶栏搜索按钮 / ⌘K / 功能菜单入口）；选中文字引用发问（消息正文选中一段文字 → 浮动「引用」→ 引用条，发送时带上引用块）；文件查看器支持常见图片格式预览（PNG / JPEG / GIF / WebP / BMP / ICO / AVIF，图片文件名可直接点击预览）；功能菜单可配置显示（除「设置」「工作区」「历史会话」固定项外可逐项开关）；设置弹窗按外观 / 显示与字号 / 首页 / 功能菜单 / 输入与智能 / 消息与提醒 / 连接分组
- **远程控制页批次 C（0.3.92）** —— 文件历史版本、消息内链接预览卡片、回合回放、Mermaid 图表与数学公式渲染、`@` 会话引用、引导式新建会话、记忆卡、无痕会话、上下文来源清单、页内提醒（声音 / 震动 / 标题计数）与系统通知；沉淀 Rule / 命令可选当前项目或用户全局；导出会话长图 / Markdown 可直接保存到电脑目录（选择路径）
- **远程控制页效率与工作区（0.3.90）** —— 文件下载到手机、GitHub Issue 一键新建会话、自定义命令管理与只读技能列表、对话沉淀为 Cursor Rule / 命令、提示词微调（更简洁 / 更详细 / 翻译）、回合结束输入建议、会话复盘、项目使用指南、发图前标注、会话导出长图；顶栏三点菜单固定屏幕右上角（不随缩放漂移）
- **无需账号、无需订阅** —— 不需要自己的 Grok Build（Cursor）账号或订阅即可对话：虚拟账号免登录 / 真实账号一键切换；保留 Grok Build 原有 Tab 补全
- **自由接入模型** —— Magpie 里的模型与路由组（Opus、Sonnet、Fable 或任意已接入模型）全部进入模型菜单，计费与路由走 Magpie
- **内置控制台** —— 启停与自检、日志与脱敏诊断包、模型管理、数据库清理、版本更新
- **多任务子代理与虚拟账号** —— Multitask 后台子代理；虚拟账号免登录 / 真实账号一键切换
- **跨平台** —— macOS（Apple Silicon / Intel x64）、Windows x64、Linux x64 / arm64

> 当前版本 `0.3.98`（引擎 `0.2.77`）· 适配 Grok Build（Cursor）3.28.x ～ 3.36.4 · 变更记录见 [CHANGELOG.md](CHANGELOG.md)

## 快速开始

1. **安装插件** —— Magpie → Plugins，添加固定版本地址：
   ```text
   github:kingchen95272025/magpie-agent-cursor-bridge-enhanced#v0.3.98
   ```
2. **连接模型** —— 安装后自动初始化并启动后台；在 **Magpie → Agents** 选择 **Grok Build（Cursor）· Magpie Bridge** 并分配模型或路由组，重启 Grok Build 即可在模型菜单选择 Magpie 模型
3. **打开控制台** —— 在该 Agent 行菜单选择「桥接控制台」（本机 `127.0.0.1:3580`）；也可以在控制台「连接模型」卡片直接选择并连接模型，无需重启 Grok Build

> 前置条件、平台差异、源码安装与更新卸载见 [docs/install.md](docs/install.md) 与 [3. 快速上手](#三快速上手)。

## 手机远程控制（Beta）

> **在线体验**：[远程控制 · 在线演示](https://kingchen95272025.github.io/magpie-agent-cursor-bridge-enhanced/) —— 复用真实前端界面 + 虚构演示数据，无需安装即可体验运行中会话、AskQuestion、工具授权、消息队列、工作区源代码控制、历史会话、语音、登录遮罩等全部功能（移动端优先，桌面端双栏）。

**无需守在电脑前**：手机扫码就能查看实时执行流、继续发消息、回答 AskQuestion、批准工具授权、管理消息队列；还能打开工作区看源代码控制、翻历史会话、用语音对话。远程控制页是独立的本机服务（默认端口 `3590`），链接与二维码**不含连接密钥**，打开后在登录页输入连接密钥或动态密码即可登录。

**亮点**

- **实时执行流** —— 思考、正文、Read / Write / StrReplace / Delete / Shell / Grep / Glob / WebSearch / Task 子代理 / AskQuestion / TodoWrite / MySQL MCP 工具卡完整还原；文件 diff、全屏终端、全屏文件查看器一应俱全
- **随时接手会话** —— 发送消息由当前会话继续执行；运行中再发自动进入**消息队列**（编辑 / 立即发送 / 重排 / 删除）；停止可强制清理残留运行态
- **提问与工具授权** —— AskQuestion 单选 / 多选 / 补充说明；删除文件、执行命令等操作在手机上允许或拒绝后会话继续
- **工作区 · 源代码控制** —— 未提交 / 已暂存分区、diff、暂存 / 提交 / 推送、提交记录、分支切换、PR 与 CI 检查项、文件树与代码预览；桌面宽屏自动双栏
- **历史会话与子代理** —— 历史会话整页（分页 / 搜索）；子代理树与子代理会话、一键返回主代理；会话长按重命名、复制 / 分支、删除确认、项目组、钉住、拖拽排序、加载更多
- **语音** —— 语音输入（实时转写）与语音对话（29 种音色、Standard 8k / High 24k）、语音记录回看
- **登录与动态密码** —— 连接密钥 / 动态密码（TOTP，Microsoft Authenticator 等）/ 连接密钥 + 动态密码三种模式与一次性恢复码；链接与二维码不含密钥
- **移动端优先** —— 侧栏抽屉、底部输入岛、下拉刷新、返回手势栈、双指缩放、长按与左滑；支持安装为 PWA 网页应用

**四步开始**

![控制台远程控制卡片：连接密钥、公网访问与二维码](docs/images/remote-control/console-remote-card.png)

1. **配置连接密钥** —— 控制台「远程控制」卡片 →「① 连接密钥」→ 点「新增连接密钥」（自动生成 32 位随机密钥，可改名，如「我的手机」）
2. **启动执行服务** —— 「执行服务」点「启动服务」，出现本机 / 局域网链接与二维码（默认端口 `3590`）
3. **公网访问（可选）** —— 「② 公网访问」选择方式并「开启远程访问」：快速隧道免账号、重启换随机地址（可开启「地址变化邮件通知」把新地址发到邮箱）；固定域名（Token 或本地 `config.yml`）地址不变
4. **动态密码（可选）** —— 「① 连接密钥」管理面板为任意密钥点「绑定动态密码」：用手机 Microsoft Authenticator 等 App 扫描二维码（或手动输入密钥）→ 输入 App 中显示的 6 位代码确认；随后可为该密钥选择认证方式「仅连接密钥 / 仅动态密码 / 连接密钥 + 动态密码」

登录页顶部先选三种模式「连接密钥 / 动态密码 / 连接密钥 + 动态密码」：仅动态密码的设备选择「动态密码」直接输入 6 位动态码（或一次性恢复码）即可登录；重新绑定 / 解绑后旧会话立即失效。

| 手机端 · 运行中会话 | 手机端 · AskQuestion | 手机端 · 工具授权 | 桌面端 · 双栏执行流 |
|---|---|---|---|
| ![手机端运行中](docs/images/remote-control/execution-mobile-running.png) | ![手机端 AskQuestion](docs/images/remote-control/execution-mobile-ask.png) | ![手机端工具授权](docs/images/remote-control/execution-mobile-approval.png) | ![桌面端执行流](docs/images/remote-control/execution-desktop-running.png) |

| 手机端 · 消息队列 | 手机端 · 工作区源代码控制 | 手机端 · 历史会话 | 手机端 · 登录遮罩 |
|---|---|---|---|
| ![消息队列](docs/images/remote-control/execution-mobile-queue.png) | ![工作区源代码控制](docs/images/remote-control/execution-mobile-workspace-source.png) | ![历史会话](docs/images/remote-control/execution-mobile-history.png) | ![登录遮罩](docs/images/remote-control/execution-access-gate.png) |

更多截图见 [docs/images/remote-control/](docs/images/remote-control/)：子代理会话、图片消息、MySQL 报表、语音记录、文件树、桌面端工作区等。

完整步骤、密钥管理、三种隧道与排障见 [docs/remote-control.md](docs/remote-control.md)；原理见 [2.4 网页端远程控制会话原理](#24-网页端远程控制会话原理) 与 [2.5 远程隧道控制原理](#25-远程隧道控制原理)；在线演示源码见 [demo/](demo/)。

**Android App（Cursor Bridge）** —— 配套原生客户端（独立仓库 [cursor-bridge-app](https://github.com/kingchen95272025/cursor-bridge-app)，当前 [v0.2.8](https://github.com/kingchen95272025/cursor-bridge-app/releases/tag/v0.2.8)）：一个 App 管理并连接多台电脑，设备页全屏 WebView 复用本页的远程控制界面；支持多设备状态、设为默认设备、免二次登录、语音、图片/文件上传、Keystore 凭据、返回逐层处理（配合本插件 0.3.80+ 的 `?shell=1` 壳模式）、四类系统通知、实况通知与 Bot 模式 4 类通知（分别需要本插件 0.3.83+ / 0.3.85+ / 0.3.96+），以及历史更新记录与更新说明全屏阅读。下载、截图与完成情况见 [App 仓库](https://github.com/kingchen95272025/cursor-bridge-app) / [官网 App 介绍](https://kingchen95272025.github.io/magpie-agent-cursor-bridge-enhanced/#app)。

---

## 三个项目：桥接层 · 引擎层 · App 端

本生态由三个独立仓库/层次的 project 组成，各自独立发版、边界清晰；完整说明见 [docs/project-layers.md](docs/project-layers.md)。

| 层 | 仓库 | 产物 | 主要职责 |
|---|---|---|---|
| **桥接层** | 本仓库（`magpie-agent-cursor-bridge-enhanced`，`v0.3.98`） | Magpie 插件、本机控制台 `:3580`、远程控制执行服务 `:3590` + 远程控制网页、安装/监管/隧道 | 把 Magpie 模型接进 Grok Build（Cursor）；对外提供手机远程控制网页与 HTTPS 入口、鉴权、隧道；按 `integrity.json` 配对并托管引擎 |
| **引擎层** | [`cursor-byok-enhanced`](https://github.com/kingchen95272025/cursor-byok-enhanced)（引擎 `0.2.77`） | 原生二进制 `cursor-magpie-bridge`（Rust） | 本地协议转译（Grok Build/Cursor ↔ Magpie OpenAI 兼容网关）、Agent 循环与工具编排、会话/检查点/`bridge.db`、模型目录与网络代理；由桥接层下载、校验并拉起 |
| **App 端** | [`cursor-bridge-app`](https://github.com/kingchen95272025/cursor-bridge-app)（`v0.2.8`） | Android APK（Mygo Go 原生壳 + WebView） | 多设备管理/状态/凭据（Keystore）/默认设备/系统通知与实况通知；设备页 WebView 经 HTTPS 连接各电脑的远程控制执行服务，复用网页全部会话能力（不直接接触引擎层与 Magpie） |

```text
Grok Build（Cursor） ──▶ 桥接层（插件 + 控制台 + 执行服务 + 隧道）
                            │ 按 integrity.json 配对/校验/拉起        ▲
                            ▼                                        │ HTTPS（/api/execution/* + 网页 ?shell=1）
                  引擎层（cursor-magpie-bridge，Rust）                 │
                            │                                        │
                            ▼                                        │
                  Magpie Gateway ──▶ 模型提供商              App 端（Cursor Bridge，Android）
```

- **桥接层**：负责安装/升级、控制台、Magpie 目录同步、远程控制执行服务与网页（读 `bridge.db`、控制经本机 Cursor Agent Host）、隧道与鉴权，以及为 App 提供 `?shell=1` 壳模式（`window.__bridgeShellBack()` 返回助手；0.3.84 起侧栏「返回设备列表」入口与 `window.__bridgeShellOpenDeviceList()` 钩子）。
- **引擎层**：只跑在电脑本机，由桥接层监管器管理生命周期；源码与引擎标签在 `cursor-byok-enhanced` 维护，二进制作为桥接层 Release 资产按 `integrity.json` 摘要分发。
- **App 端**：通过 HTTPS 访问桥接层执行服务；凭据存 Android Keystore；旧版桥接（无 `?shell=1`）自动降级，不阻塞使用。

---

## 目录

1. [介绍](#一介绍)
2. [工作原理](#二工作原理)
3. [快速上手](#三快速上手)
4. [如何开发](#四如何开发)
5. [与原版的升级点](#五与原版的升级点)
6. [致谢与免责声明](#六致谢与免责声明)
7. [文档导航](#文档导航)

---

## 一、介绍

### 1.1 它解决什么问题

Grok Build（Cursor）的 Agent / Composer 默认只认自家订阅与官方后端；通过 Magpie 虽然可以接入多家模型提供商，但 Grok Build 客户端并不读 Magpie 的模型目录。

本桥接在两者之间加了一层**本地协议转译**：

- Grok Build 以为自己在和官方后端对话；
- 实际请求被本机代理截获，转成 Magpie 网关的 OpenAI 兼容请求；
- 模型的返回再被翻译回 Grok Build 的流式协议，渲染成正常的回复、工具调用与思考过程。

最终效果：在 Grok Build 里直接选择 `Opus`、`Sonnet`、`Fable` 或任意 Magpie 模型，计费与路由全部走 Magpie；同样的模型也可以用在 Cursor CLI（`cursor-agent`）与 Grok CLI（`grok`）中，见 [3.9 扩展接入](#39-扩展接入)。

### 1.2 它不是什么

- 不修改 Grok Build 安装包，不注入代码，不绕过登录；
- 不复制任何模型提供商的密钥，只使用 Magpie 的 Agent 网关密钥；
- 不替代 Grok Build 的 Tab 补全（补全仍走 Grok Build 原路径）；
- 不保证跨版本永久兼容——Grok Build 的私有协议变化时需要配套更新（见 [第五节](#五与原版的升级点)）。

### 1.3 核心能力

- **模型与菜单**：Magpie 模型目录（每 15 秒同步）、路由组；模型显示名、顺序、菜单显示、请求格式与默认 Context / Effort / Fast 预设；官方模型与 Magpie 模型共存（默认关闭，Magpie 模型带 `MAGPIE` 角标）。
- **对话与工具**：Agent / Composer 对话（流式文本、思考过程）与工具调用循环（读写文件、执行命令、MCP）；Multitask 后台子代理、Task 子代理继承推理强度 / Fast / 上下文档位、MCP 目录精简与默认 Context 跟随声明窗口。
- **远程控制（Beta）**：独立执行服务 + 连接密钥 + 局域网 / Cloudflare 公网隧道；手机端查看执行流、发消息、停止、回答提问、管理会话与工作区，偏好跨设备同步。
- **控制台**：启停与强制重置、分层自检、日志归类与脱敏诊断包、数据库清理与自动保留、Grok Build 存储浏览与清理、版本更新。
- **运行与平台**：默认 / 轻量（SQLite 不落盘）两种运行模式；macOS / Windows / Linux；Cursor CLI、Grok CLI、Orca、Agents Window、Remote-SSH 接入。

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

### 2.4 网页端远程控制会话原理

远程控制页是一个**独立的本机 HTTP 服务**（`control/execution-server.js`，默认 `0.0.0.0:3590`，由桥接监管器托管）。执行流数据来自原生桥接引擎写入的 `bridge.db`（只读），控制动作经**本机 Cursor Agent Host daemon** 下发——不经原生桥接引擎，也不写 Cursor 数据库。

```text
手机 / 另一台电脑（浏览器）
  │  https://<公网地址>/        或  http://<局域网IP>:3590/    （链接不含密钥，登录页输入）
  ▼
执行服务 control/execution-server.js（0.0.0.0:3590）
  ├─ 读：只读 SQLite 读取 data/bridge.db（会话 / 运行 / 工具轮次 / 调用）
  │       /api/execution/state 带 ETag，文件与交互未变化时返回 unchanged
  ├─ 控：Cursor 本机 Agent Host daemon（agent.v1.AgentHostService）
  │       新建会话 · 发消息 · InterruptTurn 停止 · AskQuestion 回答 · 消息队列
  └─ 鉴权：Host → Origin → 连接密钥 / 会话 Cookie → 页面令牌
```

- **读（只读数据库）**：执行服务以只读方式打开 `data/bridge.db`，把会话、运行、工具轮次与模型调用折叠成时间线；页面约每 1.2 秒带 ETag 轮询，`bridge.db`（含 WAL / SHM）和交互、队列都未变化时直接返回 `unchanged`，跳过整次重读；长字段按上限截断。不写库，不会打扰正在进行的对话。
- **控（经 Cursor Agent Host）**：输入消息、停止回合、回答 AskQuestion、新建会话与消息队列，都经本机 **Cursor Agent Host daemon** 的 `agent.v1.AgentHostService` Connect 接口下发（macOS / Linux：`~/.grok/agent-host-daemon/daemon.sock`；Windows：命名管道）——这是 IDE 本身在用的同一个进程，因此不修改 Cursor 数据库，也不依赖 Magpie 宿主。
- **页面**：`control/execution.html` + `execution-ui.js` 静态资源，移动端两级页面（列表 → 详情）；自带 Web App Manifest、192/512 图标与透传型 Service Worker，HTTPS 下可在 Chromium 内核浏览器（小米浏览器 / Chrome / Edge）「安装网页应用」到桌面（`display: standalone`，不缓存 API 与凭据）；项目布局、主题、折叠等偏好（含显示设置的字体大小与缩放比例、手机双指捏合缩放）保存在服务端 `execution-ui-settings.json` 并跨设备同步；文件引用预览限定在会话工作区内（`realpath` 校验，拒绝越界、二进制与超大文件）。
- **鉴权链**：链接与二维码不含密钥；打开后先在登录遮罩选择模式（「连接密钥」/「动态密码」/「连接密钥 + 动态密码」）并输入；只输动态码时仅匹配已启用的仅动态密码设备，恢复码同样可用，`POST /api/execution/auth` 通过后换取 **HttpOnly 会话 Cookie**（30 天，公网 https 下带 `Secure`）和只存在内存中的页面令牌。旧的 `#k=<连接密钥>` URL fragment 链接仍兼容（不会发送给服务器，页面读取后立即清掉地址栏 hash）。之后每个请求依次校验 Host → Origin → 连接密钥 / Cookie → 页面令牌；配置密钥后本机 / 局域网 / 公网统一校验，禁用、删除或重新生成密钥后下一个请求即返回 401（fail-closed）。执行页提供「退出」按钮，可随时结束当前浏览器的连接并回到登录遮罩重新连接。
- **托管**：控制台只记录意图 `executionService: on/off`；桥接监管器在配置端口拉起执行服务、崩溃按 1s→30s 退避重启、端口变化时重启，状态发布在 `execution-service.json`。

### 2.5 远程隧道控制原理

公网访问由桥接监管器托管的 **cloudflared** 子进程实现（`lib/execution-tunnel.js`）：控制台只记录意图 `executionTunnel: on/off` 与方式（provider），隧道进程由监管器拉起与回收，生命周期与桥接后台一致。

```text
手机浏览器 ──HTTPS──▶ Cloudflare 边缘（TLS 终止）══加密隧道（QUIC/HTTP2）══▶ cloudflared（本机，监管器托管）
                                                                              │ http://127.0.0.1:<executionPort>
                                                                              ▼
                                                                        执行服务（Host / Origin + 密钥校验）
```

| 方式 | cloudflared 命令 | 公网地址 |
|---|---|---|
| 快速隧道 `quick` | `cloudflared tunnel --url http://127.0.0.1:<port>` | 随机 `https://<x>.trycloudflare.com`（免账号；重启会换地址） |
| 固定域名 · Token `named-token` | `cloudflared tunnel run`，Token 经 `TUNNEL_TOKEN_FILE` 环境变量传入（不进命令行） | `https://<hostname>`（路由在 Cloudflare 后台配置） |
| 固定域名 · 本地配置 `named-config` | `cloudflared tunnel --config <config.yml> run` | `https://<hostname>`（ingress 在用户配置文件） |
| 外部入口 | 不托管进程 | 手动填写 `executionRemoteUrl`（仅接受 `https://`），自建隧道或反代 |

- **三层安全闸**：① 控制台只在「访问控制已启用 + 至少一个启用的连接密钥（`armed`）+ 执行服务运行 + cloudflared 可用」时允许开启；② 监管器 reconcile 再校验一次，并用回环 `/healthz` 确认执行服务健康，不健康就等待、不拉起；③ 执行服务只在 `armed` 时把 `executionRemoteUrl` 的 https origin 精确加入 Host / Origin 白名单（拒绝 `Origin: null` 与其它域名，非回环 `/healthz` 只回 `{ok:true}`）。
- **单一真相源 `executionRemoteUrl`**：托管隧道开启期间由监管器回填——快速隧道从 cloudflared 日志抓到随机地址，固定域名写入 `https://<hostname>`，控制台输入框只读。执行服务的远程放行、二维码、链接与页头按钮都只读这一个字段；停止隧道时清空自动回填值，手填的外部入口保留。
- **生命周期**：配置签名（provider | hostname | configPath | binary | 端口 | Token 摘要 | armed）变化即停旧起新；崩溃按 1s→30s 退避重启；快速隧道被 Cloudflare 限流（HTTP 429）时按 30s→5min 专用退避并保持冷却（手动重启不绕过）；关闭访问控制、禁用或删除全部密钥会自动停隧道。cloudflared 以 `--no-autoupdate`、参数数组方式拉起；快速隧道重启换地址后，二维码与链接自动更新。
- **地址变化邮件通知（`lib/mail-notify.js`）**：快速隧道首次分配地址与每次换址时，监管器用本机 `curl` + SMTP 把新地址发到用户邮箱（465 隐式 TLS / 其它端口 STARTTLS；授权码存 0600 独立文件、经 stdin 传给 curl）；10 分钟冷却窗口内只补发最新地址（仅约束崩溃/超时自动重启，手动重启控制台 / 隧道 / 执行服务或端口、配置变更会绕过冷却立即通知），邮件只含裸地址与新旧地址/时间/重启次数，不含连接密钥；固定域名不发送。
- **多机识别**：`hostLabel`（留空回退 `os.hostname()`）用于控制台页头徽标、浏览器标签页标题、手机执行页顶部徽标，以及地址变化/测试邮件的主题与正文（`主机：名称（系统主机名）`），多台电脑各自保存在本机设置中；快速隧道启动 45 秒未取得地址会自动结束进程并按崩溃退避重启。
- **cloudflared 获取**：`CURSOR_BRIDGE_CLOUDFLARED` 环境变量 → `executionTunnelBinary` 设置 → `<config>/tools/cloudflared`（控制台一键下载）→ `PATH`。一键下载从 GitHub Release API 取当前平台资产，必须取得 `digest: sha256:…` 并校验通过，安全解包、`--version` 探测后原子落盘（0700）。
- **安全边界**：TLS 在 Cloudflare 边缘终止，Cloudflare 可见明文（已接受的取舍）；代理节点只见加密隧道。控制台始终只监听 `127.0.0.1`，密钥与隧道的管理只在控制台进行。

完整接口、字段与验收清单见 [docs/remote-control-design.md](docs/remote-control-design.md)；面向使用的说明见 [docs/remote-control.md](docs/remote-control.md)。

### 2.6 更多原理

协议字段细节、模型目录与显示名规则、数据目录与安全说明见 [docs/architecture.md](docs/architecture.md)。

---

## 三、快速上手

> 使用前请先在 Magpie 中添加供应商、测试 API Key，并在 Agents 中为 Grok Build（Cursor）· Magpie Bridge 分配模型或路由组；供应商 Key 由 Magpie 保存，本插件只使用 Magpie 的本地网关与 Agent Key。

### 3.1 前置条件

- 支持 macOS（Apple Silicon 或 Intel x64）、Windows 10/11 x64 与 Linux x64/arm64（glibc 2.34 基线，需 systemd 用户实例，无 systemd 时回退为分离进程）。
- macOS 要求 Magpie 与 Grok Build 均安装在 `/Applications`；Windows 使用默认安装位置；Linux 安装位置与依赖见 [docs/install.md](docs/install.md)。
- Magpie 中已配置至少一个可用模型；无需安装 Cursor BYOK 或 Rust（复用 Magpie 自带的 Bun）。

### 3.2 安装

推荐在 **Magpie → Plugins** 添加固定版本地址：

```text
github:kingchen95272025/magpie-agent-cursor-bridge-enhanced#v0.3.98
```

本机源码安装：

```sh
cd <项目目录>
bash setup.command
```

安装或升级后，插件宿主会在首次安装或版本变化时**自动执行初始化并启动后台**，无需先手动点「启动」；尚未配置模型时引擎以「等待模型」就绪运行，之后在 Magpie 添加供应商并连接模型会自动热同步。自动初始化失败时控制台会显示原因，可点「启动」重试。

完成后在 **Magpie → Agents** 选择 **Grok Build（Cursor）· Magpie Bridge** 和一个模型，再重启 Grok Build；也可以直接在控制台「连接模型」卡片从 Magpie 模型目录选择并连接（引擎已在运行，无需重启）。

完整初始化流程、Windows / Linux 平台差异、手动初始化命令与上游插件冲突处理见 [docs/install.md](docs/install.md)。

### 3.3 连接与断开

```sh
magpie cursor-bridge group/opus     # 连接并选择模型
magpie cursor-bridge default        # 断开，Grok Build 恢复原代理
```

断开后 Grok Build 回到原来的模型来源；重新连接即可再次接管。连接状态可在 Magpie → Agents 或 `status.json` 查看。

### 3.4 切换模型

- 在 **Grok Build 模型菜单** 或 **Magpie Agents 页面**切换；Magpie 中当前选中的模型排在列表首位。
- 新增模型后桥接会在 15 秒内同步，Grok Build 菜单可能需要重新打开才能看到；已有聊天若仍显示 Auto，手动改选一次即可。
- 控制台开启「显示 Grok Build 官方模型」后，菜单会同时列出官方模型与带 `MAGPIE` 角标的 Magpie 模型（官方模型按 Grok Build 订阅计费）；切换开关会就地重启引擎（约 3–4 秒），菜单未更新时重新打开模型选择器或重启 Grok Build。关闭后只显示 Magpie 模型。详见 [docs/console.md](docs/console.md#模型显示名顺序隐藏请求格式与预设)。

### 3.5 控制台（Agent 行菜单）

Magpie 的代理卡片内部是内置 UI，插件无法把控件插进那张卡片；本插件通过 Magpie 的 **Agent 行菜单**提供入口（Magpie 0.1.3830 实测）：

- 在 **Grok Build（Cursor）· Magpie Bridge** 行的把手（或右键）选择「桥接控制台」；侧栏「插件」组也会出现同名页面。
- Agent 行与侧栏页使用 Grok Build（Cursor）官方图标（`ui/cursor.svg`，沿用原图标）；打开后跳转到本机控制台 `127.0.0.1:3580`（首次进入的引导页可修改端口）。
- `magpie.actions` 的菜单项对全部 Agent 行生效；从其他 Agent 行打开时会提示该入口只服务于 Grok Build（Cursor）· Magpie Bridge。

控制台提供启动 / 停止 / 状态 / 重启、强制重置、运行模式、可编辑参数、模型管理、快捷入口、日志与诊断、Grok Build 存储、最近调用、版本更新、分层自检与远程控制等；各卡片详细说明见 [docs/console.md](docs/console.md)。

控制服务只监听 `127.0.0.1:3580`（可在引导页修改，约 2 秒切换），每次启动生成随机口令，并校验 `Host` 与 `Origin`。它由 Magpie 插件宿主拉起，**后台桥接停止时仍能点「启动」**。`magpie web`（浏览器远程）下无法访问本机环回地址，控制台不可用。

> 从旧版本升级后，需要在 Magpie 插件页**关闭再开启**本插件（或重启 Magpie），宿主才会加载新的 `control/host.js`、页面与菜单清单。

### 3.6 状态与日志

```sh
bash setup.command status    # 输出 status.json 原文
```

`state` 取值：`connected` / `disconnected` / `paused` / `error` / `stopped`。`mode` 是控制台保存的运行模式，`engineMode` 是当前引擎实际使用的模式；两者短暂不一致表示切换尚未完成。

排障时优先查看（macOS 默认目录 `~/.config/magpie-cursor-bridge/`，Windows 为 `%APPDATA%\magpie-cursor-bridge\`）：

- `engine.log`——原生桥接诊断（`info` 级，`RUST_LOG=cursor_server=debug` 可提高详细度；轻量模式仅保留 error 级）
- `supervisor-error.log`——后台监视器错误
- `~/Library/Application Support/Cursor/logs/<时间戳>/`——Grok Build 侧日志

按现象整理的排障手册见 [docs/faq.md](docs/faq.md)。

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

| 问题 | 简答 |
|---|---|
| 它是什么？ | 开源的 Magpie 插件：把 Magpie 的模型与路由组接入 Grok Build（Cursor）模型菜单，附带控制台、多任务子代理、虚拟账号切换、手机远程控制（Beta）与 Android App（Cursor Bridge）；详见 [1.1 它解决什么问题](#11-它解决什么问题)。 |
| Cursor 和 Grok Build 是同一个软件吗？ | 是。Cursor 已更名为 Grok Build（原 Cursor），本文档统一写作「Grok Build（Cursor）」；Cursor CLI（`cursor-agent`）与 Grok CLI（`grok`）也共用本插件的 Magpie 模型目录，见 [3.9 扩展接入](#39-扩展接入)。 |
| 需要 Grok Build（Cursor）账号或订阅吗？ | 不需要：虚拟账号免登录用于 Magpie 模型与本地工具；需要官方市场 / 云端技能 / 云端 MCP 时在控制台「账号」卡片一键切回真实账号（切换前自动备份凭据）；官方模型可开启共存（默认关闭）。 |
| Cursor 免费吗？怎么免费用？ | Cursor（Grok Build）桌面客户端默认只认自家账号、订阅与官方后端。安装本插件后，虚拟账号 + Magpie 模型即可在不登录 Cursor 账号、不购买 Cursor 订阅的情况下在 Cursor 里对话、写代码与调用工具；插件 MIT 开源免费，不修改或破解客户端、不绕过官方登录；Cursor 官方模型仍需真实账号与订阅，模型费用取决于 Magpie 配置的供应商或套餐（部分有免费额度）。 |
| 支持哪些模型？计费走哪里？ | Magpie 中已接入的任意模型与路由组（如 Claude Opus / Sonnet / Fable、DeepSeek、Kimi、Qwen、GLM 等，以 Magpie 实际接入为准）；请求只发往本机 Magpie 网关 `127.0.0.1:3425/v1`，计费与路由由 Magpie 负责，带 `MAGPIE` 角标的模型走 Magpie 计费。 |
| Cursor 自定义模型怎么添加？ | Cursor（Grok Build）默认只读官方模型目录，不能直接填第三方地址。在 Magpie → 供应商添加自己的模型后，于 Magpie → Agents 为「Grok Build（Cursor）· Magpie Bridge」分配模型或路由组，约 15 秒内 Cursor 模型菜单出现带 `MAGPIE` 角标的模型；控制台「模型」卡片可改显示名、排序、隐藏、请求格式与默认 Context / Effort / Fast 预设；Cursor CLI / Grok CLI 共用同一套模型。 |
| 支持哪些平台与 Grok Build 版本？ | macOS（Apple Silicon / Intel x64）、Windows 10/11 x64、Linux x64 / arm64；适配 Grok Build（Cursor）3.28.x ～ 3.36.4；自动跟随客户端请求协议（HTTP/2、HTTP/1.1 SSE、Agent WebSocket）。 |
| 和原版有什么区别？ | 本仓库是 `nodlles/magpie-agent-cursor-bridge` v0.2.2 的增强版：修复 Grok Build 3.29+ `data_binary`，新增子代理接管、默认/轻量运行模式、跨平台后台服务、控制台、手机远程控制与 Android App；见 [第五节](#五与原版的升级点) 与 [docs/upgrade-from-upstream.md](docs/upgrade-from-upstream.md)。 |
| Cursor BYOK 是什么？和 cc-switch 什么关系？ | Cursor BYOK（Bring Your Own Key）指把自有模型密钥接入 Cursor 的方案（如已归档的 `leookun/cursor-byok`）。本插件自带基于 `cursor-byok-enhanced` 的引擎，无需单独安装 Cursor BYOK，也不要同时开启 Cursor BYOK 接管；cc-switch 管 API 配置切换，与 Magpie / 本插件不冲突、可并存，但不能替代 Magpie 的本地网关与调度能力。 |
| 会不会修改安装包或上传数据？ | 不改安装包、不注入代码；只在 `settings.json` 写 `http.proxy=127.0.0.1:58160` 并在 `settings-journal.json` 记录原值，断开/卸载还原；不复制供应商密钥，模型请求只发往本机 Magpie 网关；见 [1.2 它不是什么](#12-它不是什么)。 |
| Cursor 远程控制怎么用？安全吗？ | 控制台「远程控制」卡片新增连接密钥 → 启动执行服务（默认端口 `3590`）→ 手机扫码输入连接密钥或动态密码（TOTP / 双因素）即可远程操作 Cursor 会话；链接与二维码不含密钥；公网需自行开启 Cloudflare 快速隧道或固定域名；见 [手机远程控制（Beta）](#手机远程控制beta) 与 [docs/remote-control.md](docs/remote-control.md)。 |
| 安装前需要准备什么？ | 已安装 Magpie 并配置至少一个可用模型；无需 Cursor BYOK 或 Rust（复用 Magpie 自带 Bun）；见 [3.1 前置条件](#31-前置条件)。 |
| 怎么安装、更新、卸载？ | 在 Magpie → Plugins 添加 `github:kingchen95272025/magpie-agent-cursor-bridge-enhanced#v0.3.98`，在 Magpie → Agents 分配模型后重启 Grok Build；更新用控制台「版本更新」或改插件版本标签；`bash setup.command uninstall` 卸载并还原代理；见 [3.2 安装](#32-安装)、[3.7 更新](#37-更新)、[3.8 卸载](#38-卸载)。 |
| Cursor 有手机 App 吗？ | Cursor（Grok Build）官方客户端面向 macOS / Windows / Linux 桌面；配套 Android App 为 Cursor Bridge v0.2.8（Android 8.0+、arm64-v8a；独立仓库 `cursor-bridge-app`），一个 App 管理多台电脑并全屏复用 Cursor 远程控制页，支持 Keystore 凭据、系统通知与实况通知；推荐配合本插件 0.3.85+（Bot 模式 4 类通知与 Bot 管理入口需要 0.3.96+）。 |
| 免费吗？和 Magpie 官方什么关系？ | 本插件 MIT 开源免费，Magpie 由 yetone 开源；本桥接是社区增强版插件，与 Magpie 官方无关；模型费用由 Magpie 侧供应商或套餐决定。 |

官网在线 FAQ（含 FAQPage 结构化数据）见 <https://kingchen95272025.github.io/magpie-agent-cursor-bridge-enhanced/#faq>；英文 FAQ 见 <https://kingchen95272025.github.io/magpie-agent-cursor-bridge-enhanced/en.html#faq>。

按现象整理的排障手册见 [docs/faq.md](docs/faq.md)，涵盖协议、对话与续聊，模型、目录与计费，代理与网络，账号与官方功能，Auto-Review，控制台，远程控制，升级、安装与引擎，Windows，Linux，CLI 接管与 Remote-SSH 等问题。

---

## 四、如何开发

- 测试：`node --test test/*.test.js`；CI 在 macOS、Ubuntu、Windows 三平台运行。
- 构建与发布：`scripts/build-native*.sh` 构建五平台引擎（Windows 主机可用 `bash scripts/engine-build-common.sh windows-host` 经 Docker 并行构建 win32-x64 + linux-x64 + linux-arm64），`scripts/upload-engine-assets.sh` 上传 Release 资产。
- 引擎源码位于 [cursor-byok-enhanced](https://github.com/kingchen95272025/cursor-byok-enhanced)，不要直接改编译产物或在仓库给上游打补丁；版本号变更需同步 `version.js`、`package.json`、`integrity.json`。

目录结构、构建流程、发布引擎资产、修改引擎、测试覆盖与调试方法见 [docs/development.md](docs/development.md)。

---

## 五、与原版的升级点

相对上游 0.2.2，增强版核心改动集中在一个载荷字段、一段显示名处理与一处诊断转储，分别对应 Grok Build 私有协议上的具体断点；并在运行模式、子代理接管、跨平台分发与远程控制上做了增强。完整差异总览、0.2.3 / 0.2.4 / 0.2.7 原理详解、沿用上游原理与差异边界见 [docs/upgrade-from-upstream.md](docs/upgrade-from-upstream.md)。

| 项目 | 上游 0.2.2 | 当前增强版 |
|---|---|---|
| Grok Build 3.29+ | 30 秒后 “Connection stalled” | 正常对话（`data_binary` 优先，`data` 兜底） |
| 模型选择器显示名 | 三段长名 `Opus · routing group · group/opus` | 保留「模型名 · 供应商」标签（当前为 `Opus · routing group`）；控制台别名原样显示 |
| 运行模式 | 仅文件库 | 默认 / 轻量（SQLite 不落盘） |
| Multitask 后台子代理 | 完成后不接管，停在 Stopped | 完成即唤醒父代理并回写状态 |

---

## 六、致谢与免责声明

### 与上游的关系

基于 [nodlles/magpie-agent-cursor-bridge](https://github.com/nodlles/magpie-agent-cursor-bridge) `v0.2.2` 与本机 fork 增补；底层引擎直接使用 [kingchen95272025/cursor-byok-enhanced](https://github.com/kingchen95272025/cursor-byok-enhanced)（其本身基于 [leookun/cursor-byok v1.0.1](https://github.com/leookun/cursor-byok/tree/v1.0.1) 归档版的独立分支），构建时固定克隆其对应引擎标签（当前 `engine-0.2.77`），不再对上游打补丁；Linux 适配参考 [Ice0828/magpie-agent-cursor-bridge-linux](https://github.com/Ice0828/magpie-agent-cursor-bridge-linux)。

本仓库是公开增强版，GitHub topic 已标记 `magpie-plugin`；可从 Magpie 插件页安装（`github:kingchen95272025/magpie-agent-cursor-bridge-enhanced#v0.3.98`），也支持本机源码安装。

### 致谢

- 原生核心：[leookun/cursor-byok](https://github.com/leookun/cursor-byok) v1.0.1（MIT）
- 底层引擎（独立项目）：[kingchen95272025/cursor-byok-enhanced](https://github.com/kingchen95272025/cursor-byok-enhanced)（本插件固定标签并直接构建）
- 插件框架：[nodlles/magpie-agent-cursor-bridge](https://github.com/nodlles/magpie-agent-cursor-bridge) v0.2.2
- 第三方说明见 `THIRD_PARTY_NOTICES.md`

### 免责声明

本项目用于本机在 Magpie 与 Grok Build 之间做协议适配。Grok Build 的私有协议可能随版本变化，升级 Grok Build 前建议先确认桥接版本兼容性。使用本桥接产生的模型调用费用由 Magpie 侧的配置决定；远程控制公网流量的边界与限制见 [docs/remote-control.md](docs/remote-control.md)。

---

## 文档导航

| 想了解什么 | 文档 |
|---|---|
| 图文上手教程（Magpie 基础概念、供应商维护、控制台截图） | [docs/plugin-usage.md](docs/plugin-usage.md) |
| 安装步骤、初始化与 Windows / Linux 平台差异 | [docs/install.md](docs/install.md) |
| 控制台各卡片详细说明 | [docs/console.md](docs/console.md) |
| 远程控制：连接密钥、公网隧道、手机访问与排障 | [docs/remote-control.md](docs/remote-control.md) |
| 远程控制实现技术方案（接口、字段、安全与测试） | [docs/remote-control-design.md](docs/remote-control-design.md) |
| 三个项目关系：桥接层 · 引擎层 · App 端 | [docs/project-layers.md](docs/project-layers.md) |
| Android App（Cursor Bridge）下载、源码与文档 | [cursor-bridge-app](https://github.com/kingchen95272025/cursor-bridge-app)（[Releases](https://github.com/kingchen95272025/cursor-bridge-app/releases)） |
| Cursor CLI / Grok CLI、Agents Window、Remote-SSH 接管 | [docs/integrations.md](docs/integrations.md) |
| 协议细节、模型目录与显示名、数据与安全 | [docs/architecture.md](docs/architecture.md) |
| 常见问题与排障（按类别分组） | [docs/faq.md](docs/faq.md) |
| 完整能力清单与版本对照 | [docs/capabilities.md](docs/capabilities.md) |
| 与原版的差异总览与原理详解 | [docs/upgrade-from-upstream.md](docs/upgrade-from-upstream.md) |
| 开发、构建、发布、测试与调试 | [docs/development.md](docs/development.md) |
| 测试蓝图与发版回归计划（issue #62） | [docs/test-blueprint.md](docs/test-blueprint.md) |
| cursor-agent 接管调研与验证报告 | [docs/cursor-agent-takeover.md](docs/cursor-agent-takeover.md) |
| 复核报告（2026-12-03） | [docs/review-2026-12-03.md](docs/review-2026-12-03.md) |
| 全部文档索引（按目标查找） | [docs/README.md](docs/README.md) |
| 版本变更记录 | [CHANGELOG.md](CHANGELOG.md) |
| 推广短文（中英文外链 / GEO 文案） | [docs/promo-article.md](docs/promo-article.md) · [docs/promo-article-en.md](docs/promo-article-en.md) |
| 官网 / 在线演示、AI 搜索（GEO）优化与维护 | [docs/geo.md](docs/geo.md) · 官网 <https://kingchen95272025.github.io/magpie-agent-cursor-bridge-enhanced/>（`robots.txt` / `sitemap.xml` / `llms.txt` / `llms-full.txt`） |
