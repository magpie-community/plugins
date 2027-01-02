<div align="center">

<img src="./assets/capy-icon.png" alt="CapyBridge" width="88" height="88" />

# CapyBridge for Magpie

**将 Capy AI 免费 1M 模型无损接入 Claude Code、Codex、DSH、OpenCode 等任意 AI 编程助手**

原生设备隧道 · 占位 MCP 动态工具桥 · 全链路双向压缩 · Magpie 窗口内自动配置检测向导

<p>
  <a href="https://github.com/y1297053372/magpie-capy-bridge/releases/tag/v1.3.1"><img src="https://img.shields.io/github/v/release/y1297053372/magpie-capy-bridge?label=version&color=2563eb" alt="Release" /></a>
  <a href="https://github.com/y1297053372/magpie-capy-bridge/actions/workflows/ci.yml"><img src="https://img.shields.io/badge/tests-3%2C552%20passed-16a34a" alt="Tests" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-0f766e" alt="License" /></a>
  <a href="https://usemagpie.ai"><img src="https://img.shields.io/badge/Magpie-Plugin-7c3aed" alt="Magpie Plugin" /></a>
</p>

<p>
  <strong>简体中文</strong> · <a href="./README_EN.md">English</a> ·
  <a href="#快速上手">快速上手</a> ·
  <a href="#3-capy-端必配与推荐设置">Capy 必配指南</a> ·
  <a href="#常用配置">常用配置</a> ·
  <a href="#常见问题faq">常见问题</a> ·
  <a href="./CHANGELOG.md">更新记录</a>
</p>

</div>

---

**CapyBridge** 将 [Capy AI](https://capy.ai) 接入 [Magpie](https://usemagpie.ai) 本地网关（当前版本 **1.3.1** · 供应商显示名 **Capy** · provider id `capy`），通用适配各类 OpenAI 兼容客户端与 AI 编程助手（深度实测 **DSH、Claude Code、Codex、OpenCode**，同时支持 Cline 等其他接入 Magpie 的 Agent），让客户端透明调用 Capy 模型与本机工具。

> [!NOTE]
> 这是面向 Capy 和 Magpie 的**非官方社区插件**，基于 [wengchengjian/magpie-capy-desktop](https://github.com/wengchengjian/magpie-capy-desktop)（MIT，0.3.18）二次开发，优先适配 DSH（详见[来源声明](./NOTICE.md)）。使用前请务必阅读下方[封号与使用风险](#-封号与使用风险)，**切勿使用主号或发送敏感代码**。

```mermaid
flowchart LR
  A["DSH / Claude Code / Codex / OpenCode / Cline"] -->|"OpenAI Chat / Responses"| B["Magpie 本地网关<br/>多账号负载均衡 · 免费额度路由"]
  B --> C["CapyBridge 插件<br/>原生设备隧道 · bridge 占位 MCP · 双向压缩 · SQLite WAL"]
  C -->|"Realtime WebSocket + mcp_sync"| D["Capy AI 云端<br/>1M 免费/广告模型 · 原生工具协议"]
```

## 为什么选 CapyBridge

| 维度 | 传统提示词 / 代码块模拟反代 | CapyBridge |
| --- | --- | --- |
| **工具调用与扩展 MCP** | 将完整工具表硬塞进提示词或靠正则拦截代码块，易丢参数、污染上下文 | **原生设备隧道 + 原生工具协议 + `bridge` 占位 MCP**（`mcp_sync` / `capy_bridge_call`），基础工具直走原生通道，扩展工具/子代理/自定义 MCP 动态原样透传 |
| **长会话与 `/compact` 压缩** | 客户端压缩后常见前缀失配 400 或上下文断链，云端压缩易误中断 | **全链路三层双向压缩**：通用识别各大 Agent `/compact` 自动换短线程 + 云端压缩按回执等待续流 + 可选 DSH 摘要严格隔离 |
| **上手与配置核对** | 漏配 `bridge` MCP 或 `Compact at` 难以察觉，踩坑后才报错 | **Magpie 窗口内原生登录向导**：登录后自动只读实查云端配置，配齐静默通过、缺项即时提示；账号行按需展示缺口胶囊 |
| **多账号与免费模型路由** | 付费余额归零易导致免费模型一并降权，本机导入易与桌面端互相踢号 | **零余额不降权免费模型**；推荐「浏览器登录」每次生成独立 Clerk 会话，多号长期共存互不干扰 |
| **稳定性与跨重启恢复** | 重载或并发分支易丢状态、重复执行本地工具 | **SQLite WAL 持久化** + 跨 Agent 分支隔离 + 宿主重载一次性交付证明核对 + **3,552 项**双后端离线回归测试 |

## ⚠️ 封号与使用风险

- 插件通过逆向私有 `/app` 接口模拟 Capy 桌面端。逆向或绕过模型入口限制可能违反服务条款，社区已有封号先例。**请勿使用主号、绑卡、预充值或开启自动充值**，也不要使用存有重要项目的账号。风险由使用者承担。
- 广告赞助模型（`-ads`）受出口 IP 所在国家或地区限制，不承诺零数据保留（**No ZDR**）。广告合作方可能保留对话数据用于广告匹配。请勿发送密码、令牌、私钥或敏感代码。
- 插件不发送桌面端遥测（`/telemetry/*`），也不调用 `/me/acquisition`。对话、附件、工具说明与执行结果仍会发往云端。请只开放必要工具，保留客户端的命令和写入审批。

## 快速上手

### 1. 安装

先安装并启动 Magpie。用下面的命令固定到正式版，无需单独安装 npm 包。

```bash
magpie plugin add github:y1297053372/magpie-capy-bridge#v1.3.1
magpie plugin list
```

列表中 `magpie-capy-bridge` 显示 `on` 即已启用。还可通过以下方式安装。

- **跟随 `main`** 可运行 `magpie plugin add github:y1297053372/magpie-capy-bridge`。手动执行 `magpie plugin update` 会更新所有已启用的插件，请先等工具执行完毕。
- 在 **Magpie 桌面端** 打开 **Plugins → Add a plugin → GitHub**，填写 `y1297053372/magpie-capy-bridge`。需要固定版本时用上面的带标签命令。

更新插件前，建议先让在途的工具调用结束。如果热重载恰逢工具交付，新宿主可核对完整回填，但无法接管旧工具的执行或保证对话自动继续。

> **安装后必看**：在 Magpie 中登录 Capy 后，请务必完成下方[第 3 步「Capy 端必配与推荐设置」](#3-capy-端必配与推荐设置)（添加唯一占位 MCP `bridge` 并将 `Compact at` 调高至上限），否则扩展工具桥接不会生效，且 1M 模型会在 400K 提前触发云端压缩。

### 2. 登录 Capy

在 Magpie 的「供应商」里打开 **Capy** 卡片，或运行 `magpie plugin login capy`，任选一种方式登录。

| 方式 | 操作 |
| --- | --- |
| 本机导入（Windows） | 先在本机 Capy 桌面端登录一次。导入时只读登录信息，无需保持桌面端运行。**注意**：此方式与本机 Capy 桌面端共用同一 Clerk 会话，后续在桌面端退出或切换账号会导致已导入账号 401 失效；多账号场景请改用「浏览器登录」。 |
| 浏览器登录（推荐） | 优先打开你的系统默认 Chromium 系浏览器（如 Edge、Chrome、Brave、Vivaldi 等）**独立临时配置窗口**完成官方登录（非 Chromium 默认浏览器时回退到本机已安装的 Chromium 浏览器），登录后自动返回并清理临时目录。每次登录生成独立 Clerk 会话，与 Capy 桌面端及日常浏览器互不干扰，适合多账号长期共存。 |
| Cookie 登录（无头环境） | 第一框填发往 `clerk.capy.ai` 的完整 Cookie 请求头，须含 `__client`。第二框填 `capy.ai` 的 `__session` 值或 Clerk 会话 ID。只在本机登录框填写。**注意**：与来源浏览器共用同一会话，请勿在该浏览器中点击退出。 |

插件会在所选组织创建名为 `CapyBridge` 的 API 密钥。运行 `magpie provider models capy` 查看账号目录，确认要用的模型带有 `free` 标记。

**登录后自动配置检测与 Magpie 原生引导**：通过「本机导入」或「浏览器登录」完成 Capy 登录时，插件会自动只读检测当前账号/组织在 Capy 云端的两项必配（`bridge` 占位 stdio MCP 与模型 `Compact at` 阈值）：两项均已配齐时零额外步骤直接完成登录；任一项缺失时会直接在 **Magpie 原生登录弹窗内** 展示实时检测状态与具体缺失原因，并提供「前往 GitHub README 查看图文步骤 ↗」（仅在你主动点击时才打开浏览器）、「我已配好，重新检测」与「稍后配置，直接完成登录」三个原生按钮（浏览器登录超过 45 秒未完成会自动切到安全等待步骤防止超时；查询超时等未知状态按组织最多兜底提示一次；Cookie 无头登录与刷新不触发）。同时，Magpie 供应商页各 Capy 账号行（紧挨「无头设备」前、长串 `Token` 挪至末尾）会按需展示未配齐的 **「占位 MCP」** / **「压缩上限」** 状态提醒，配齐后自动隐藏保持清爽。可在 Magpie 的 Capy 供应商顶部选项随时开关「登录后自动检测 Capy 端配置并提醒」，也可通过环境变量 `MAGPIE_CAPY_SETUP_GUIDE=0` 关闭。

### 3. Capy 端必配与推荐设置

**要用扩展工具，请在 Capy 桌面端的 Settings → MCP & plugins 添加一个 stdio MCP Server。** 命令、读写、编辑和补丁可直接桥接；所有客户端声明的扩展工具与动态代理（例如 DSH 的 `web_search`/`subagent`、Claude Code 的 `WebFetch`/`TodoWrite`，以及 Codex 和其他 Agent 的自定义工具/MCP）都依赖这里触发 MCP 同步。

| 字段 | 填写内容 |
| --- | --- |
| Name | `CapyBridge` |
| Key | **必须填 `bridge`** |
| Command / Arguments | `node` / `-e`、`0`（即 `node -e 0`） |
| Owner / Project | `Organization` / `All projects` |
| Transport | `STDIO` |
| Enabled | 开启 |
| Variables | 留空 |

![在 Capy 中添加 CapyBridge 占位 MCP 配置](./docs/images/capy-mcp-add.png)

在 Capy 端**只启用这一个占位服务**，客户端自己的 MCP 可保留。插件向每个启用的服务同步同一份扩展工具表，多开会重复占用上下文。`bridge` 是这个唯一占位服务的 Key，模型看到的工具前缀是 `tools.bridge.*`。

**保存后刚点 Refresh 显示 0 个工具或连接失败，不代表插件失败。** 桌面端测试可能在自己的设备上执行占位命令，命令随即退出。通过 Magpie 发起一次对话后，插件会在无头设备上直接处理 `mcp_sync`（无需运行占位命令），回到该页面即可看到状态变为 `Connected` 并同步出 `capy_bridge_call` 与客户端扩展工具：

![CapyBridge 占位 MCP 连接成功并同步扩展工具](./docs/images/capy-mcp-connected.jpg)

再检查以下设置，减少重复指令和过早压缩。

| Capy 设置 | 建议 |
| --- | --- |
| Settings → Models → 右上角 `Catalog` → 当前模型 → `...` → Compact at (your threads) | 先切换到右上角 **Catalog** 标签页才能看到模型列表。如果 1M 模型的组织默认值是 `400,000` tokens，建议调到 `1,048,576`，或用 `950,000` 留出余量，让客户端先压缩。以该模型允许的上限为准。 |
| Settings → Agent → Instructions | 建议留空，避免与客户端的系统指令和项目规范冲突。 |
| Settings → Agent → Skills | 停用与客户端重复或用不到的云端技能。 |
| Settings → Models → `Catalog` | 关闭不用的付费模型，并在 Magpie 侧限制可选列表，减少误扣费。 |
| Settings → Agent → Git & pull requests | 核对 Git 共同署名设置。需要去掉桥接命令附加的 Capy 署名时，见下方 `MAGPIE_CAPY_STRIP_COAUTHOR_GUARD`。 |

| 调整前（默认 `400,000`） | 调整后（`Compact at (your threads)` 调至 `1,048,576`） |
| --- | --- |
| ![Models 页默认 Compact at 400,000](./docs/images/capy-compact-before.jpg) | ![Models 页将 Compact at 调高至 1,048,576](./docs/images/capy-compact-after.jpg) |

> [!TIP]
> 配好后回到 Magpie 的登录弹窗点 **「我已配好，重新检测」** 即可验证通过。如果 CapyBridge 帮到了你，欢迎点个 ⭐ **Star** 关注后续版本与 Capy 协议适配更新，遇到问题或新客户端适配需求欢迎到 [Issues](https://github.com/y1297053372/magpie-capy-bridge/issues) / [Discussions](https://github.com/y1297053372/magpie-capy-bridge/discussions) 反馈。

### 4. 接入客户端（DSH / Claude Code / Codex 及其他 Agent）

以下以 DeepSeek V4.1 Flash 1214 为例。先在 Magpie 中只开放这个模型。若目录里没有它，请将下文的模型 ID 换成可用的免费模型。

```bash
magpie provider models capy deepseek/deepseek-v4.1-flash-1214-ads
```

给客户端选模型时加上 `capy/` 前缀。按需执行对应的一行，然后新开会话。

| 客户端 | 选模命令 | 查看可选模型 |
| --- | --- | --- |
| DSH | `magpie dsh capy/deepseek/deepseek-v4.1-flash-1214-ads` | `magpie models dsh` |
| Claude Code | `magpie claude capy/deepseek/deepseek-v4.1-flash-1214-ads` | `magpie models claude` |
| Codex | `magpie codex capy/deepseek/deepseek-v4.1-flash-1214-ads` | `magpie models codex` |

- **其他 OpenAI 兼容客户端 / Agent**（如 OpenCode、Cline、Roo Code、Aider、自研工具等）：按 Magpie 常规方式指向本地网关（`/v1/chat/completions` 或 `/v1/responses`），模型 ID 填 `capy/<模型 ID>` 即可使用模型目录、流式输出、基础工具桥接与可解析的会话复用。通用适配依赖标准协议字段：工具须在本轮 `tools` 中声明；续聊须提供稳定会话标识或完整历史；自动压缩切换只在能识别标准摘要头且提交完整历史时生效。插件没有原生 Anthropic Messages 入口，也不依赖客户端私有命令或界面；DSH、Claude Code、Codex、OpenCode 的专属兼容仅覆盖已实现并测试的协议形状。
- DSH 已打开的会话可用 `/model` 切换。模型支持时，日常编码可用 `magpie dsh effort high`。复杂任务可试 `max`，耗时更长。选 `none` 关闭思考可能降低工具参数的稳定性。
- 模型显示名不再附「（免费）」。如需自定义名称，可运行 `magpie model name "capy/deepseek/deepseek-v4.1-flash-1214-ads" "DeepSeek V4.1 Flash 1214"`。恢复时把最后的名称替换成 `--reset`。

### 5. 验证接入

1. 在有 README 的测试项目里问「请用只读工具确认当前目录，读出 README 的第一行，不要修改文件」。核对客户端工具卡片、目录和返回内容。
2. 在[日志](#状态目录与日志)中找到本轮的 `mcp_sync_bridged`。确认 `serverKeys` 含 `bridge`，`toolsSource` 为 `context` 时表示使用当前会话的工具。`count` 包含一个常驻代理 `capy_bridge_call`，其名称在日志中会脱敏为 `capy_…`。若只有 1 项，说明本次没有同步其他扩展工具。
3. 额度卡片中的「无头设备」会显示 MCP 状态。看到「未检测到 MCP 同步」时，请在 Capy 配置 `bridge` 占位 MCP 后再对话。尚未用到扩展工具时不会主动告警。

**一键自检。** 在插件源码根目录运行 `node scripts/doctor.mjs` 或 `npm run doctor`，检查 Node 版本、SQLite 驱动、状态目录、缓存时间、Windows Git Bash 和代理配置。报告末尾列出 Capy 端必配清单。自检只读，默认还会请求公开版本清单，超时为 4 秒。

不联网时用 `node scripts/doctor.mjs --offline`。加上 `--json` 可输出结构化报告，例如 `npm run --silent doctor -- --offline --json`。代理地址只显示协议、主机和端口，分享前仍请确认主机名可公开。

## 核心特性一览

| 能力 | 使用效果 |
| --- | --- |
| 实时模型目录 | 合并公共目录、账号目录和路由信息，免费模型优先显示。 |
| 原生工具桥 | Capy 通过设备隧道调用客户端声明的工具，默认不把工具表拼进提示词。`capy_bridge_call` 可按名查询或调用中途加载的工具。 |
| 纯 Shell 客户端 | 没有独立读取工具时，可通过兼容的 Shell 调用 Node，按行读取 UTF-8 文本。独立读取工具优先。 |
| 流式保活 | Chat 和 Responses 等待上游输出时，默认每静默 15 秒发送一条 SSE 注释，不计入回复或用量。 |
| 工作目录对齐 | 命令和相对路径优先使用 DSH 或 Codex 的目录快照，再看 `x-magpie-work-dir`。目录须为本机存在的绝对路径，否则回退到 Capy 工作区。默认引导模型把脚本、中间产物和输出文件放在当前工作目录，保留用户指定的路径。 |
| 跨 Agent 分支隔离 | 任意 Agent（DSH、Claude Code、Codex、OpenCode 等）带着工具历史 Fork、开侧边对话、回退改问或编辑最近答复时，自动核对并隔离为独立线程（首轮纯文字），不污染原会话和挂起工具桥；多子代理共享宿主头时各自独立选路。 |
| 标准接口兼容 | 合法范围内的非默认采样参数（`temperature`、`top_p`、`presence_penalty`、`frequency_penalty`）默认兼容放行不再误报 400；工具结果支持直接携带内联图片（含 Chat、Responses 与 Magpie 拆分图片回声）；主轨绝不将模型正文 JSON 误当工具调用。 |
| 长对话 | 复用线程，通常只发送增量。时钟、环境或记忆快照变化时，插件会核对原对话和上次答复。识别客户端压缩摘要后可切短线程。Capy 云端自行压缩时，会核对投递回执并限时等待续流。纯时钟、后台通知或独立快照等被动尾消息不会触发新线程或误建任务。 |
| 跨重启续聊 | Magpie 的 Bun 宿主默认用 SQLite WAL 保存会话和响应引用，自动导入旧 JSON。重载后可凭完整历史和交付记录一次性核对工具回填，不重放工具。 |
| 连接与登录 | 设备隧道通过心跳检测掉线并退避重连。短效 Clerk JWT 自动续票，减少长时间排队后误报登录过期的情况。 |
| 额度与路由 | 混合账号付费余额用尽时，当前账号目录确认的免费模型仍有独立可用额度，不因付费余额归零而降权。Token 和设备状态只作展示。Capy 无每日签到。 |
| 代理与安全 | HTTP、WebSocket、浏览器登录和附件下载共用代理配置。限制远程附件地址与设备文件路径，日志对敏感字段脱敏。 |

协议、工具映射与线程处理细节见 [docs/internals.md](./docs/internals.md)。

## 模型与免费判定

**只把当前目录标为 `free` 的模型视为零消耗。** 名称、`-ads` 后缀和旧快照都不能保证免费。其他模型可能消耗 Capy credits 或需要自备密钥（BYOK）。实际费用与可用地区以 Capy 为准。

| 常见免费模型示例 | 模型 ID | 说明 |
| --- | --- | --- |
| DeepSeek V4.1 Flash 1214 | `deepseek/deepseek-v4.1-flash-1214-ads` | 广告赞助，已验证图片输入 |
| DeepSeek V4.1 Flash 1017 | `deepseek/deepseek-v4.1-flash-ads` | 广告赞助，已验证图片输入 |
| GLM-5.3-Flash | `zai/glm-5.3-flash-ads` | 广告赞助 |
| Particle-1 | `particle/particle-1` | 非广告模型 |

- 插件合并公共目录的免费标记（`billing` 为 `Free`）与账号目录的零价判定。账号侧要求 Capy 自营、可用、非 BYOK，路由未锁定或跳过，输入和输出价格均为 0，列出的缓存读写价格也须为 0。缺价不按零价处理。
- 路由可补充发现广告模型，但不会把账号目录明确收费、不可用或 BYOK 的条目改成免费。仅从路由发现的广告模型会补上 `none`、`low`、`high`、`max` 四档推理选项。
- 首次成功拉取前，模型列表可能为空。完整的公共目录缓存 10 分钟，账号目录缓存 5 分钟。接口短暂失败、只返回部分模型或返回空表时，插件用已有目录和最近完整快照补缺，下次查询即可重试。完整刷新后才替换快照、移除已下线的模型。列表中恢复显示的模型仍须核对当前账号的额度与可用性。

## 常用配置

### Magpie 插件选项（Capy 卡片中的布尔开关）

Magpie 插件选项界面目前仅支持布尔开关，日常常用开关如下；涉及代理地址、自定义浏览器路径、存储引擎和超时阈值等配置请通过下方环境变量设置。

| 选项 | 默认 | 作用 |
| --- | --- | --- |
| 附带会话头（多轮续聊同一线程） `session-header` | 默认开启 | 给请求附带 `x-capy-session`（最多 128 字符），让多轮对话自动接着同一线程回答。仅排查缓存问题时关闭。 |
| 对话压缩后自动换短线程（通用） `compaction-switch` | 默认开启 | 开对应 `auto`，关对应 `off`。适配 DSH、Claude Code、Codex、OpenCode 等所有客户端，无需额外脚本。 |
| 广告拦截时等待并自动续跑 `wait-on-ads` | 默认关闭 | 遇到广告未加载拦截且尚无输出时，自动打开原线程网页并保持 SSE 连接等待广告加载，随后在原线程重试。每回合读取一次。 |
| DSH 专用压缩桥接（需装扩展脚本） `compaction-bridge` | 默认关闭 | 仅配合可选的 DSH 压缩桥接脚本使用，启动带鉴权的本机环回接收端隔离摘要并核对检查点。未安装脚本时保持关闭。支持运行时开关。 |

### 常用环境变量

在启动 Magpie 的环境中设置，改完重启宿主。下表用 `1` 表示开启、`0` 表示关闭，`_MS` 的单位为毫秒。「未设」表示默认不指定该值。

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `MAGPIE_CAPY_PROXY` | 自动 | 指定代理 URL，`off`、`false` 或 `none` 强制直连。 |
| `MAGPIE_CAPY_BROWSER` | 自动查找 | 指定浏览器登录用的可执行文件路径。 |
| `MAGPIE_CAPY_SETUP_GUIDE` | 随界面，默认开 | `0`/`false`/`off` 强制关闭登录后配置检测与 Magpie 弹窗引导，`1`/`true`/`on` 强制开启；设置后优先于 Magpie 顶部开关。 |
| `MAGPIE_CAPY_WAIT_ON_ADS` | 随界面，默认关 | `1` 开启广告等待，`0` 强制关闭。设置后优先于界面。 |
| `MAGPIE_CAPY_OPEN_ON_ADS` | 随广告等待开关 | `0` 禁止自动打开网页，适合无头环境。`1` 可单独启用浏览器提示，每轮至多一次。 |
| `MAGPIE_CAPY_ADS_WAIT_MS` | `90000` | 广告等待窗口，范围 5000–600000 毫秒。 |
| `MAGPIE_CAPY_ADS_RETRY_MS` | `8000` | 广告拦截后再次尝试前的等待时间，范围 1000–60000 毫秒。 |
| `MAGPIE_CAPY_ADS_KEEPALIVE_MS` | `10000` | 广告等待期间的 SSE 保活间隔，范围 1000–60000 毫秒。 |
| `MAGPIE_CAPY_COMPACTION_SWITCH` | 随界面，默认 `auto` | 设置后优先于界面。`auto` 识别标准摘要，`off` 关闭自动切换，`always` 放宽到首条非系统消息已替换且非系统消息数未增加的历史，可能误判普通编辑。 |
| `MAGPIE_CAPY_COMPACTION_BRIDGE` | `0` | 设为 `1` 可强制开启 DSH 接收端。设为 `0` 仍允许界面开启。 |
| `MAGPIE_CAPY_THREAD_REUSE` | `1` | 复用 Capy 线程，依赖实时通道。 |
| `MAGPIE_CAPY_THREAD_PERSIST` | `1` | 持久化线程和响应引用。`0` 仅在内存保留这些映射。 |
| `MAGPIE_CAPY_STORE` | `auto` | 自动选存储，也可指定 `sqlite`（内置 SQLite WAL）或 `file`（JSON）。 |
| `MAGPIE_CAPY_TOOL_WAIT_MS` | `900000` | 每个工具从排队起独立计时，默认 15 分钟（高于 DSH 等客户端 10 分钟自动转后台阈值），含审批、执行和回传，最短 1 秒。 |
| `MAGPIE_CAPY_MCP_RESULT_MAX_CHARS` | `120000` | 单条 MCP 文本保留的 UTF-16 码元数。正数最低按 200 处理，超长约按 7∶3 保留头尾。 |
| `MAGPIE_CAPY_MAX_REQUEST_MB` | `64` | 请求体上限，单位 MiB。至少为 1，向下取整，无效时用 64。 |
| `MAGPIE_CAPY_STRICT_PARAMS` | `0` | 设为 `1` 时，`temperature`、`top_p`、`presence_penalty`、`frequency_penalty` 的合法非默认值改回返回 400；默认忽略这些非默认值并限频记录日志。 |
| `MAGPIE_CAPY_RQ_AMBIGUITY` | `isolate` | 工具结果同时带新问题且归属有歧义时的策略：默认 `isolate` 在证据齐全时隔离为纯文字分支并保留父桥，设为 `reject` 直接拒绝。 |
| `MAGPIE_CAPY_STRIP_COAUTHOR_GUARD` | `0` | 设为 `1` 时，未声明解析能力的桥接 Bash 命令会移除共同署名脚本，失去脚本添加的 Git 署名。请求或工具的明确声明优先。 |
| `MAGPIE_CAPY_STATE_DIR` | 随系统 | 覆盖[状态目录](#状态目录与日志)。使用 DSH 压缩桥接时两端须指向同一目录。 |

未指定插件代理时，依次查找 `HTTPS_PROXY`、`HTTP_PROXY`、`ALL_PROXY`（也识别对应小写名），再查 Windows 系统代理。HTTP 和 WebSocket 对本机地址及 `NO_PROXY` / `no_proxy` 匹配项直连。请让 `*.capy.ai` 使用同一稳定出口，避免跨地区切换。

### 进阶与排障环境变量

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `MAGPIE_CAPY_REALTIME` | `1` | `0` 关闭实时 WebSocket，同时停用线程复用和原生工具桥，工具改用旧 JSON 信封。 |
| `MAGPIE_CAPY_NATIVE_TOOL_BRIDGE` | `1` | `0` 仅切换到旧 JSON 信封工具模式。实时通道临时故障不会自动切换。 |
| `MAGPIE_CAPY_PREWARM_DEVICE` | `1` | 未固定设备时，允许登录或刷新登录态后后台预连接无头设备。查看模型列表不会连接设备。 |
| `MAGPIE_CAPY_DEVICE_OFFLINE_GRACE_MS` | `30000` | 确认无头设备离线且响应流持续静默达到此时长后中止请求。 |
| `MAGPIE_CAPY_PROXY_FALLBACK` | 未设 | 默认代理失败时报错。`direct` 允许部分 HTTP 代理故障时直连，可能暴露本机出口。Bun 的 WebSocket 代理适配失败仍拒绝直连。 |
| `MAGPIE_CAPY_MACHINE_TOOLS` | `files` | 无头设备直接执行的机器工具。`files` 允许工作区和文件操作，`off` 禁用，`full` 还允许远程下发 Bash 命令，风险高。此项不限制客户端工具桥。 |
| `MAGPIE_CAPY_BASH` | `bash` | 设备直接执行 Bash 命令时用的 shell。 |
| `MAGPIE_CAPY_DEVICE_NAME` | 主机名 | 无头设备显示名，最长 80 个字符。主机名不可用时尝试用户名，再用 `capy-headless`。 |
| `MAGPIE_CAPY_WORKTREE_BASE` | `~/.capy/worktrees` | 无头设备临时工作区的根目录。 |
| `MAGPIE_CAPY_PROVIDER_ID` | `capy` | 覆盖供应商标识。建议保留默认值，本文命令均使用 `capy`。 |
| `MAGPIE_CAPY_PROJECT_ID` | 未设 | 固定新线程所在的 Capy 项目。 |
| `MAGPIE_CAPY_DEVICE_ID` | 未设 | 指定设备。指向其他设备时，该回合不连接插件自己的无头设备。 |
| `MAGPIE_CAPY_WORKSPACE` | 未设 | 固定工作区，接受 `linked:<绝对目录>`、`worktree`、`worktree:repo1,repo2` 或 JSON 对象。 |
| `MAGPIE_CAPY_PROMPT_VARIANT` | `auto` | `auto` 和 `default` 不指定变体。`minimal` 显式尝试精简版，普通新建线程遇 403 可退回默认。 |
| `MAGPIE_CAPY_THREAD_TTL_MS` | `21600000` | 复用记录默认保留 6 小时。 |
| `MAGPIE_CAPY_THREAD_MAX` | `256` | 线程复用记录数量上限。 |
| `MAGPIE_CAPY_REUSE_ON_COMPACTION` | `1` | 允许有明确标识的会话核对变更后的完整历史。`0` 也会关闭依赖这项核对的自动摘要识别，普通失配请求可能重建线程。 |
| `MAGPIE_CAPY_CONTEXT_WARN_RATIO` | 未设 | 正数启用按窗口比例预警。启用轮换后，未指定比例时采用 `0.8`。 |
| `MAGPIE_CAPY_CONTEXT_WARN_TOKENS` | 未设 | 正数启用绝对 token 数预警，优先于比例，记录 `context_usage_warning`。 |
| `MAGPIE_CAPY_CONTEXT_ROTATE` | `0` | 设为 `1` 开启按用量轮换，优先用服务端压缩阈值，缺失时才按窗口比例计算。 |
| `MAGPIE_CAPY_CONTEXT_ROTATE_TOKENS` | 未设 | 正数可独立启用轮换，优先于服务端阈值。要完全关闭轮换，须同时清除此值并关闭轮换开关。 |
| `MAGPIE_CAPY_CONTEXT_ROTATE_RATIO` | `0.95` | 轮换的备用窗口比例，单设此项不会开启轮换。 |
| `MAGPIE_CAPY_CONTEXT_ROTATE_COOLDOWN_MS` | `60000` | 成功轮换后的最短间隔。还须先观察到用量回落，再次达到阈值才会轮换。 |

项目、设备和工作区三项只要指定一项，就跳过整组自动匹配。全部留空时，插件按 `x-magpie-work-dir` 尝试匹配关联项目和目录，匹配不到时使用临时工作区。

<details><summary>自定义宿主直接加载插件时的初始化参数</summary>

- 直接调用 `CapyAuthPlugin` 时，第二个参数可指定 `providerId`、`projectId`、`deviceId`、`workspace`、`promptVariant`、`proxy`，未指定时按上表解析。`toolsEnabled`、`realtime`、`prewarmDevice` 默认开启，后两项也可由对应环境变量关闭。
- 自动切换依次读取环境变量、`compactionSwitchMode`、`compaction-switch`、界面开关，最后默认 `auto`。`compactionBridge` 或 `compaction-bridge` 为 `true` 可主动启用桥接，默认不强制开启。启用后默认启动监听，将 `compactionBridgeServer` 设为 `false` 可只保留内存处理。

</details>

### DSH 可选扩展

普通压缩切换无需安装。需要下列功能时，在本仓库源码根目录运行对应脚本。两者默认均未安装。

- 要**隔离摘要请求**，请打开 `compaction-bridge`，运行 `node scripts/setup-dsh-compaction-bridge.mjs`。DSH 在手动、压力或溢出压缩时登记摘要并提交检查点。只隔离登记且匹配的请求。接收端不可用、超时或无法核对工具图片时，DSH 仍按原流程压缩。
- 要**按需加载 MCP**，请运行 `node scripts/setup-dsh-mcp-on-demand.mjs`，将 Magpie 托管的 `magpie-mcp-*` 改为按需加载，常驻 `load_tools`。可用 `DSH_MCP_PROFILE` 指定配置（默认 `desktop`），用 `--dsh-dir <目录>` 或 `DSH_APP_DIR` 指定 DSH 应用目录，不再写死本机安装路径。

脚本在 `DSH_HOME`（默认 `~/.dsh`）的 `cordis.patch.yml` 写入独立标记块，并分别生成 `capybridge-compaction-bridge.cjs` 或 `mcp-on-demand-patch.cjs`。在原命令后加 `--uninstall` 可卸载对应扩展。安装和卸载后均需重启 DSH。

## 常见问题（FAQ）

### 模型不可用或额度显示异常怎么办？

| 现象 | 建议操作 |
| --- | --- |
| 目录为空或客户端找不到模型 | 先用 `magpie provider models capy` 核对登录与完整 ID，再用对应的 `magpie models` 命令检查客户端可见范围。 |
| 401 登录失效 | 插件最多复用短效 Clerk JWT 35 秒，能读到过期时间就提前 20 秒停止复用。会话请求遇到鉴权过期会换票重试一次；额度检查检测到 Clerk 401 也会直接上报登录失效。若通过「本机导入」或「Cookie 登录」并在桌面端/原浏览器退出或切号，原会话会被 Clerk 立即撤销——多账号请改用「浏览器登录」以获得独立会话；Clerk 会话自然到期后同样只需重新登录。 |
| 403 `region_unsupported` | 核对当前出口地区和代理分流。所在地区不支持广告模型时，选用当地可用的非广告模型。 |
| 403 `ads_not_loaded` | 在官方网页或桌面端打开原线程，等广告卡片加载。可开启 `wait-on-ads` 自动尝试续跑，或改用非广告模型。已输出内容、正在回填工具或新线程尚未受理时不会自动重投。 |
| 403 `AccountSuspended` | 账号已暂停，插件会暂停设备配对尝试 60 秒。请到 Capy 查看账号状态或申诉。 |
| 429 或一直排队 | 按提示的等待时间重试，减少并行请求。插件声明的最大并发数为 2，广告模型还受上游槽位限制。 |
| 余额显示 0% 或已用尽 | 「免费模型」表示目录已确认免费选项。付费余额耗尽时查看独立的免费窗口。若出现「未返回余额 · 免费模型可用」，上游未返回金额且未确认免费清单，请刷新账号目录核对。 |

### 客户端压缩后，为什么云端占用没降？

- **自动切换需要压缩后的完整历史。** 保持会话标识、模型和工作目录不变，随历史提交具体新问题。插件默认识别首条非系统消息中的标准摘要，核对编辑、记忆更新和工具配对。原线程空闲或失败、没有待处理工具且短历史无需裁剪时，才可安全切换。只发 `/compact` 字样或增量引用不会触发自动识别。
- **原线程可能保留旧上下文。** 若只核对了末尾消息，插件可能继续使用原线程。输入用量优先反映线程当前占用，可能含历史，不能据此推算单轮费用。用日志中的 `jam_rotation_committed` 确认切换。
- **Capy 云端也会自动压缩。** 已有投递回执的复用线程若尚无正文或待交付工具，插件会在确认压缩后最多再等 15 秒接收后续输出。插件不输出或记录云端摘要正文。若仍提示 502「原消息已送达」，先查看原线程和工具结果，避免重复提交。
- **按用量轮换**默认关闭。增量请求、历史不完整、上轮答复无法核对或有工具待回填时会推迟。切换失败保留原映射，看到部分输出后请先核实进度。

### 工具不见了，或命令跑错了目录？

1. 确认客户端本轮声明了该工具，Capy 端只启用 `bridge`，并核对 `mcp_sync_bridged`。同步后新加载的工具可让模型用 `tools.bridge.capyBridgeCall` 查询和调用。例如传 `{"name":"web_search","describe":true}` 只查参数，执行时传准确的 `name` 和 `arguments`。
2. 在客户端重新打开正确目录，再让模型只读核对。桥接会重定向 Capy 自动创建的临时 worktree 路径，保留用户指定的其他绝对路径和显式工作目录。Windows 上 DSH 的 PowerShell 工具和 Codex 的 `exec_command` 执行 POSIX 命令时需要 Git Bash。

### 工具超时、断流或宿主重启后怎么继续？

**先检查执行状态。** 核对目标文件、命令输出、本地进程和远端任务。取消、断线、超时或宿主重载后，工具仍可能在运行，写入、提交或部署也可能已经完成。不要原样重跑。

- **实时订阅未确认**时，只有错误明确允许重试且原工具桥仍在等待，才可在连接恢复后重传已有结果。连接和订阅确认合计最多等待 12 秒，工具计时继续。部分并行调用超时，其他调用继续等待。
- **409 本地恢复冲突**表示工具结果无法确认、结果写回超时，或历史和恢复记录无法核对。看到 `retryable: false` 或“工具可能已执行”时，请保留原会话和工作目录，停止自动重试，不要重发旧结果。核实进度后追加具体问题，例如「根据已有记录，哪些文件还需核实？先不要执行命令」。
- **重启或重载后首次回填**需要原会话的完整历史、助手发出的工具调用和逐项对应的真实结果。即使旧宿主在新宿主启动后才交付工具，插件也会检查最新交付记录。若旧宿主还在收尾，插件最多等待 2.5 秒。只有确认旧桥已安全关闭或旧进程已退出、记录有效且没有冲突时，才会核对一次。纯回填只收到本地确认，结果未转发给 Capy。请保留这段历史并追加具体问题。若收到 409，请先核实执行状态，避免重发旧结果。
- **重载回填同时带追问**时，插件须确认原线程空闲或失败，才会在独立线程里只投递新问题，首轮仅用文字回答。两种恢复都不会重新执行工具。缺少交付证明、过期、重复回填或归属不符时会拒绝恢复。
- **切回 Capy 模型后继续对话**时，请保留完整历史并在最后一次答复后提出新问题。仅有模型切换通知不会发起续聊。旧宿主已退出且工具桥空闲时，插件可另开线程，保留旧记录并排除未确认的调用、结果和附件。若回退已移除旧的单项调用，插件会逐一核对剩余调用编号。
- **看到「对话历史较长」提示时**，说明新分支的提示词超过了 100 万字符，插件已缩短或省略较早的消息和工具结果，优先保留最新问题和近期上下文。整条省略的消息不再上传附件。提示只在发生裁剪的首轮显示一次，可能出现在工具调用前。后续要引用早期决定、数据或文件时，请在问题中补充原文或重新附上文件。要求输出 JSON 对象或 JSON Schema 的请求不会添加这段文字。
- **未确认的并行工具只剩部分记录**时，无法从整批摘要核实哪些结果属于旧操作。如果历史仍含工具，插件会保留现场并返回 409。过滤过工具历史的分支丢失时也会停止重建。请先检查文件或进程状态，避免重复执行，再用新对话补充必要背景。
- **400 仅收到快照或普通响应引用失效**时，补上真实问题。Responses 客户端应移除失效的 `previous_response_id`，携带所选分支的完整历史。涉及工具回填的失效引用按 409 处理。无法还原历史时，从故障前最后一条完整答复另开分支，说明已核实的进度。
- 遇到 **503 会话忙、等待处理或设备离线**，先检查待审批操作和在途请求，等线程空闲或设备重连。若只有推理或正文中断，请先核对原线程，插件不会把推理当成最终答复。

## 状态目录与日志

| 系统 | 默认状态目录 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\magpie-capy-desktop` |
| macOS | `~/Library/Application Support/magpie-capy-desktop` |
| Linux 等 | `$XDG_STATE_HOME/magpie-capy-desktop`，未设时为 `~/.local/state/magpie-capy-desktop` |

**从旧版升级时沿用原状态目录。** `auto` 在 Bun 中使用 SQLite WAL。Node.js 需有内置 SQLite 且满足对应版本要求（24.x 从 24.15 起，25.x 从 25.7 起，26.x 及更高版本均可）。其他运行时（含 Node 22）默认使用 JSON。只有 SQLite 初始化失败时才会告警并回退 JSON，运行中写入失败不会切换后端。

- SQLite 按账号一次性导入有效的 `threads-*.json`，保留原件。后续进度只写 `conversations.sqlite`，切回 `file` 只能看到 JSON 中的进度。请勿单独删除 `-wal` 或 `-shm` 文件。
- `model-catalog.json`、`client-tools.json` 和 `desktop-version.json` 分别缓存模型、工具清单和桌面端版本。`invocation-ledger.json` 保存防重摘要、交付证明和一次性恢复标记，不保存原始命令、参数或输出。
- **请勿外发状态目录。** `headless-*.json` 保存设备凭据，Windows 使用 DPAPI 保护令牌，其他平台以明文保存。启用本机桥接后，`compaction-bridge.json` 含临时访问令牌。清空状态会丢失会话映射和设备配对。

Windows 日志位于 `%LOCALAPPDATA%\Magpie\logs\app.log`。按插件 `capy` 和下列事件名查找，分享前请再次脱敏。

| 排查目标 | 事件名 |
| --- | --- |
| 工具同步、线程复用 | `mcp_sync_bridged`、`reuse_continue`、`reuse_compaction_reconciled` |
| 压缩识别、切换提交、用量 | `compaction_auto_switched`、`jam_rotation_committed`、`context_usage_sample` |
| 云端压缩与续流 | `cloud_compaction_observed`、`cloud_compaction_continued` |
| 设备和宿主恢复 | `device_stall_aborted`、`device_tunnel_reconnected`、`host_restart_recovery` |

## 已知限制

### 工具与会话

- **暂不支持 Capy 原生附件上传。** 使用 `message_user(files)` 交付文件时，插件会安全拒绝设备端的暂存和上传请求。若当前客户端声明并允许使用 `present`，插件会提示模型先用它交付文件，成功后再发送不带附件的最终文字。仅看到文字不能证明文件已送达。
- **默认保留 Git 共同署名。** Claude Code 2.1.358 等客户端可能无法解析 Capy 在 Bash 命令前添加的脚本。客户端可在请求中传 `{"capabilities":{"coAuthorGuard":false}}`，或让宿主透传 `x-magpie-client-capabilities: co_author_guard=unparseable`。当前 Magpie 宿主默认不透传客户端自定义请求头，经宿主接入时可用 `MAGPIE_CAPY_STRIP_COAUTHOR_GUARD=1` 兜底。插件会在构造命令前剥离该脚本，提交会失去它添加的 `Co-authored-by` 尾注。
- **共同署名设置的适用范围。** 插件依次检查请求中指定工具的能力、请求通用能力、工具自身能力和宿主开关。启动 Magpie 时设置 `MAGPIE_CAPY_STRIP_COAUTHOR_GUARD=1` 会影响同宿主内没有明确声明的客户端，声明支持时仍保留脚本。客户端照常检查命令，插件不会因拒绝或执行失败而改写重跑。
- **新工具通知只随 MCP 文本结果返回。** 同步后新增的工具，只有在结算时实际把通知附到 MCP 文本末尾，才算已报告，同一批只提示一次。`bash`、`read` 或图片先返回不会消耗通知。一直没有 MCP 文本结果就不会单独推送。
- **工具按线程隔离。** 有线程时只用当前声明或同线程未过期的清单做发现。无会话的设置页可显示最近的缓存。查参数、执行和交付新调用仍须核对当前声明。普通消息省略 `tools` 不沿用旧表，匹配的结果回填可省略。显式 `tools: []` 允许回填但禁止新调用。
- **排队期间允许修改工具说明。** 只改标题、说明或未用可选参数，且不影响工具选择和执行能力时，仍交付原调用。实际参数约束、工作目录、调用限制或读图能力发生冲突时，插件停止交付，不改派其他工具。
- **工具结果和追问分开发送。** 在原会话中把追问放在整批结果之后。匹配成功并写回结果后，插件才会把新问题及其附件作为独立消息发送。追问不改变命令退出码、错误标志或图片内容。只有结果时不追加消息。
- **调用限制仍生效。** 匹配到多个同等候选或原生工具无法映射时，桥接拒绝猜测。`tool_choice` 可禁用或指定工具，要求调用却只返回正文会报错。`parallel_tool_calls=false` 时不接收第二个并发调用。
- **内置工具通知有上限。** 同一次实时响应累计计数，不分工具名。第 6 次计入时结束本轮并尝试中断线程。原生桥下 `execute` 和可桥接工具的通知不计数。`web_fetch` 或 `web_search` 通知不能证明请求已执行，也不会触发客户端重复调用。
- **防重有期限。** 同编号、同内容的调用可等待原操作或读取本进程缓存，内容冲突会被拒绝。结果正文仅存内存，合计最多 32 MiB。结果与磁盘摘要各最多 256 条、保留 30 分钟。重启、编号缺失或记录过期后可能无法确认结果。共享状态目录的实例请统一版本和存储后端，避免同时操作同一会话。
- **长输出可能只在内存中。** 来源可核实的结构化输出和多段并行结果可转存到 `~/.capy/tool-outputs`，支持文件工具分页读取，命令行和其他进程不可见。单份上限 8 MiB，共 64 份、16 MiB，空闲 30 分钟失效。无法核实归属的普通文件操作仍可能在项目下创建 `~` 目录。
- **会话标识应稳定且独立。** 并行会话和子代理分别传 `x-magpie-session`、`x-magpie-subagent`，也支持 Claude Code、OpenCode 会话头。无标识时普通请求通常至少需 3 条消息，同目录、同首问和相同历史仍可能混淆。
- **跨 Agent 侧边对话与分支隔离。** 主会话工具仍在执行时，DSH、Claude Code、Codex、OpenCode 等客户端均可保留完整历史开侧边对话、Fork 或回退改问。核对成功后，子支首轮仅用文字回答，只接收新问题的附件，后续可正常使用工具；原会话仍可继续结算原工具。继承的占位结果不能证明原操作是否完成，请在主会话核实。
- **回退不会撤销已执行的操作。** 有标识的完整历史最多保留 16 个回退核对点。改问可另建分支，旧响应仍指向原线程。单独的 DSH 记忆或环境快照不能发起任务。仅有快照时返回 400。记忆换位时若原答复或工作目录无法核对，会提示先检查执行状态。
- **切换后请保留最新响应 ID。** 成功轮换会使旧 ID 失效，插件随后会尝试清理无引用且无待办的旧线程。关闭自动识别仍会核验 DSH 桥接检查点。桥接提交的防重记录只在当前实例保留 5 分钟。压缩保存失败、切换结果不明或原问题尚未答复时，请先核实进度再继续。
- **流式错误请看事件内容。** 本地恢复冲突会带 `x-should-retry: false`。流已建立时 HTTP 状态仍为 200，409 和 `retryable: false` 在错误事件中。

### 兼容接口与附件

- 插件提供 `GET /models`、`POST /chat/completions` 和 `POST /responses`，支持流式与非流式输出。Claude Code 通过 Magpie 适配，插件没有原生 Anthropic Messages 入口。Chat 可传 `conversation_id`，Responses 可用 `conversation` 或 `previous_response_id` 续聊，`store: false` 不登记本次响应引用。
- 原生工具桥已配置但实时通道暂不可用时，工具请求返回可重试的 503 `upstream_unavailable`。只有新线程尚无输出且遇到连接故障或空结束时，才可能改读同一线程的公共事件流。
- `max_tokens`、`max_completion_tokens` 和 Responses 的 `max_output_tokens` 只按本地估算截断正文，不含推理或工具参数。Chat 的 `stop` 最多 16 条，每条不超过 256 个字符。`response_format` 和 `text.format` 只提示模型输出 JSON，插件不校验 Schema。
- 两种接口的 `temperature`（默认 1，范围 0–2）、`top_p`（默认 1，范围 0–1）及 Chat 的 `presence_penalty`、`frequency_penalty`（默认 0，范围 -2–2，Responses 不检查）只接受范围内的有限数字。合法但非默认的值默认会被忽略并继续返回正常正文，同时按路由和参数每 60 秒最多记录一次 `unsupported_parameter_ignored`；设置 `MAGPIE_CAPY_STRICT_PARAMS=1` 可恢复严格模式，此时合法非默认值也返回 400。非法类型、越界值，以及 `n≠1`、`logprobs`/`top_logprobs`、`seed` 或非空 `logit_bias` 始终返回 400。
- 提示词超过 100 万字符可能被裁剪。回退到旧答复并改写问题时，分支需要保留完整历史，超长仍会返回 400 并保留原会话。默认设置下，请求体超过 64 MiB 会返回 413。附件支持 data URL、裸 Base64 和公网 HTTP(S) 链接（端口 80 或 443），最多 32 个、合计 128 MiB，单文件另有 250 MiB 上限。续聊通常只上传新增文件，历史链接仍会校验，过期可能导致失败。
- **本地读图优先用专用工具。** Claude Code 的 `Read` 和 OpenCode 的 `read` 也可读取 PNG、JPEG、WebP 和 GIF。通用读取工具可通过 `outputSchema`、`outputTypes` 或请求中的 `capabilities.tools.Read.output` 声明图片输出，工具名须与声明一致。也兼容明确说明能读图的工具。
- **未声明时只探测一次。** 若当前工具桥上只有一个兼容的通用读取工具，且仅传一个字符串路径即可调用，插件会用首次读图确认能力。返回能匹配原调用的有效图片后可继续读图。只返回文本则保留文本结果，不再自动探测。工具明确仅支持文本、候选不唯一、能力撤回，或路径是远端附件编号或 `capy://` 地址时，请直接附图。
- 工具返回的图片支持 Chat 和 Responses 内联图片、Magpie 拆分的带编号消息、DSH 图片回声，以及 OpenCode 等客户端紧跟工具结果发送的文件名和图片。并行读图时，完整文件名和图片类型须与各自的成功结果一一对应。文件重名或合并消息缺少归属信息时，请逐张读取。已识别的工具图片不会重复上传，紧跟工具结果的纯图片也可能被识别成回声。要补发用户图片，请附在有明确追问的消息中。
- 通用 Agent 适配以标准 Chat Completions / Responses 字段为限。自动压缩切换、分支隔离和记忆换位依赖可识别的标准或兼容消息形状；插件没有原生 Anthropic Messages 入口，也不解析客户端私有命令或界面状态。

## 开发与验证

使用 Node.js `^22.19.0 || >=24.0.0`。在源码根目录运行。下例用 Bash 为离线测试单独指定临时状态目录。

```bash
node --no-warnings scripts/privacy-scan.mjs
MAGPIE_CAPY_STATE_DIR="$(mktemp -d)" node --no-warnings scripts/check.mjs .
MAGPIE_CAPY_STATE_DIR="$(mktemp -d)" node --test tests/*.test.mjs  # 仅跑测试
npm pack --dry-run
```

PowerShell 可用临时目录隔离状态。下面的写法会清理目录和当前进程的环境变量，并保留测试退出码。

```powershell
$state = Join-Path ([System.IO.Path]::GetTempPath()) ("capy-offline-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $state | Out-Null
$exitCode = 0
try {
  $env:MAGPIE_CAPY_STATE_DIR = $state
  node --no-warnings scripts/check.mjs .
  $exitCode = $LASTEXITCODE
} finally {
  Remove-Item Env:\MAGPIE_CAPY_STATE_DIR -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $state -Recurse -Force -ErrorAction SilentlyContinue
}
exit $exitCode
```

`check.mjs` 包含 9 项品牌与元数据检查和全量语义测试（当前 3552 项，1.3.0 发布时为 3524 项）。修复请附回归测试，详见 [维护约定](./AGENTS.md)。[反馈问题](https://github.com/y1297053372/magpie-capy-bridge/issues) 时请附 Magpie 和插件版本、模型 ID、复现步骤、出口地区与脱敏报错，勿附凭据、原始日志或状态文件。

## 参考源与许可

- 本仓库 `magpie-capy-bridge`（原名 `magpie-capy-plus`）基于 [wengchengjian/magpie-capy-desktop](https://github.com/wengchengjian/magpie-capy-desktop)（MIT，0.3.18）二次开发，保留原始版权、[LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md) 归属声明。
- Capy 协议实现按 MIT 许可从 [baiz329/magpie-capy-server](https://github.com/baiz329/magpie-capy-server) 的 TypeScript 源码转写为 ESM。另参考 `haohaomin/capy2api-go`、`pingmike2/capy-magpie`、`B1NXiN/Capy-Proxy`、`ThanatosXingYu/Capy2Api` 等社区项目，完整来源及各自许可见 [NOTICE.md](./NOTICE.md)。
- 本仓库新增代码以 [MIT 许可](./LICENSE) 发布。
