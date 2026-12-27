# CapyBridge for Magpie

> 插件名 **CapyBridge** · 供应商显示名 **Capy** · provider id `capy` · 当前版本 **v0.5.0**

把 [Capy AI](https://capy.ai) 的模型——尤其是广告赞助的免费 **DeepSeek V4.1 Flash 1214 (`1214-ads`)** 等模型——接入 [Magpie](https://usemagpie.ai) 本地网关，供 DeepSeek Harness（DSH）、Codex、Claude Code、OpenCode 等支持 OpenAI 兼容接口的 Agent 使用，并可连续调用客户端本地工具。

`magpie-capy-plus` 是 Magpie 的 provider 插件：插件名 **CapyBridge**，供应商卡片显示为 **Capy**，图标使用 Capy 桌面端原生图标；`provider id` 仍是 `capy`（协议、环境变量、状态目录保持兼容）。DSH 优先优化。

> **本项目不是 Capy 或 Magpie 官方插件。** 基于 [wengchengjian/magpie-capy-desktop](https://github.com/wengchengjian/magpie-capy-desktop)（MIT，`0.3.18`）二次开发，早期协议参考 [baiz329/magpie-capy-server](https://github.com/baiz329/magpie-capy-server)（MIT）等社区实现，详见 [NOTICE.md](./NOTICE.md) 与文末「参考源与许可」。

## ⚠️ 封号与使用风险（请先读完再装）

- 本插件通过逆向与协议对齐模拟 Capy 桌面客户端，调用的是私有 `/app` 接口而非官方对话推理 API。官方条款与可接受使用政策限制逆向、绕过模型入口限制等行为；社区已有协议对齐实现作者账号被封的先例（包括上游参考项目作者）。
- 请评估风险并自行承担责任；**不建议在绑定信用卡/充值余额或存放重要项目的 Capy 主账号上使用**，不要开启自动充值。
- 广告免费模型（`*-ads`）受**服务端出口 IP 国家限制**，且数据保留为 **No ZDR**（非零数据保留，广告合作方可能保留对话数据用于匹配广告）。不要向其中发送密码、Token、私钥或未公开敏感代码。

## 它做什么

```text
登录方式        本机 Capy 客户端导入（Windows DPAPI）/ 浏览器登录 / 粘贴 Cookie
协议对齐        Capy 桌面端 0.14.0（Chrome 156.0.8078.100 / Electron 45.3.3）+ latest.yml 自动探测
模型目录        全部实时获取（公共 /models + app /models + routing 免费发现），无硬编码模型表
机器权限        默认 files（客户端经工具桥执行命令不受影响；远端设备不可直接跑本地 bash）
并发保护        maxConcurrency = 2（避开官方广告模型并发槽位排队）
```

### 核心能力

- **模型目录实时获取、免费判定动态化**：不内置静态模型表。公共 `GET /api/v1/models`（`billing`/`reasoningModes`）与登录后的 `/app/models`（`efforts`/`limits`/`pricing`/`ads`）合并，再叠加 `/app/orgs/{org}/models/routing` 的 `-ads` 免费发现。免费只按实时数据判定（`billing === "Free"`，或 app 明确零消耗），app 明确收费/BYOK 的模型不会被误标免费。最近一次成功目录写入 `model-catalog.json`，只用于未登录初始声明与接口临时不可用兜底。
- **原生工具桥主轨**：默认让 Capy 使用它自己的原生工具（`read`/`bash`/`write`/`edit`/`apply_patch` 等），经设备隧道 `/v1/invocations` → `ToolBridgeHub.hold()` 映射成客户端（DSH 等）工具调用，客户端结果再整形回 Capy 原生结果信封。不再把客户端工具表以 JSON 信封提示词注入，从源头消除协议竞争。Windows 上 `bash` 自动包进 Git Bash 执行并映射 `workdir`/`timeoutMs`。DSH `pwsh` 的 `description` 取重定向后的真实命令（跳过 Capy 前置的 `__capy_co_author` git guard，超长省略）；Capy 每轮开场的三条只读探测（`.agents/skills`、`.claude/skills`、`git rev-parse --show-toplevel`）在设备隧道入口按实际执行目录本地应答，不再每轮产生三张失败的 `pwsh` 卡片。`MAGPIE_CAPY_NATIVE_TOOL_BRIDGE=0` 可回退旧 JSON 信封模式。
- **动态工具代理 `capy_bridge_call`**：Capy 云端只在新 run 开局同步一次 MCP 工具表；DSH lazy 解锁（如 BCDP `bcdp_help` 后从 1 个 `bcdp_*` 解锁到 33 个）或 MCP `load_tools` 中途装载的新工具不会自动进入 Capy 工具表。插件在 `mcp_sync` 里常驻一个代理 MCP 工具 `capy_bridge_call`（在 Capy 工具面板里通常显示为 `tools.dsh.capyBridgeCall`）：支持 `{"name","describe":true}` 查参数与按名执行任意当前 DSH 工具；新工具解锁/装载后会在工具结果末尾一次性通知模型，不必等工具列表刷新。
- **工作目录对齐**：桥接的命令、相对路径与默认 `workdir` 以 DSH 会话目录（`clientRoot`）为根；Capy 自动生成的临时 worktree（`/.capy/worktrees/<jam>`）绝对路径在命令、`cwd`、`apply_patch` 补丁路径中重定向到 `clientRoot`。新建与复用线程的提示词都附带「工作目录说明」，告诉模型实际执行目录与 Capy 环境说明里 worktree 根目录的差异。
- **长会话线程复用与 compaction 接续**：多轮工具往返复用同一个 Capy jam（默认 6 小时 TTL、256 条持久化映射）；`previous_response_id` 与 `conversation` 两种复用都只发增量、不重发全历史。DSH 压缩/裁剪历史导致前缀失配时，若线程空闲且无挂起工具，会原地接续并附压缩说明，取末尾整块 user 消息（真实问题 + 时间/记忆等合成快照）一次发清，不换线程。
- **设备隧道断线自愈**：WebSocket 建连后断开自动重连（2s→4s→…→30s 退避），并记录断线/重连日志；心跳每 10 秒 `ping`，25 秒收不到任何云端控制帧则主动关闭重连。若设备确认离线且实时流也静默超过 30 秒（`MAGPIE_CAPY_DEVICE_OFFLINE_GRACE_MS` 可调），当前请求以明确错误结束并中断云端挂起线程，不再无限等待。
- **真实上下文用量与可读的额度卡片**：解析 realtime `step-finish`/`finish` usage 并以 `/events/context-usage` 的真实 `usedTokens` 填入 OpenAI `usage`。额度页：`余额`、`Token`（显示统计起点与缓存读/写）、`无头设备`（只显示连接状态，不用假百分比）。Capy 对纯免费账号 `/usage/balance` 返回空金额字段时显示「未返回余额 · 免费模型可用」，不再像余额耗尽。
- **同代理出口与安全**：HTTP、realtime 与设备隧道 WebSocket、浏览器登录、附件下载都走同一代理出口；默认 `MAGPIE_CAPY_MACHINE_TOOLS=files` 禁止远端设备直接执行 bash；保留 DPAPI 凭据保护、路径约束、附件 SSRF 防护与日志脱敏。支持 OpenAI Chat Completions 与 Responses API。

## 模型

以下是常见免费模型示例，**实际上架以 Capy 实时目录与你所在地区为准**（`magpie provider models capy` / `magpie models dsh` 可查看）：

| 模型 id | Capy 侧名称 | 备注 |
|---|---|---|
| `deepseek/deepseek-v4.1-flash-1214-ads` | DeepSeek V4.1 Flash 1214 | 1M 上下文，推理档 `none/low/high/max`，支持图片输入；广告赞助免费 |
| `deepseek/deepseek-v4.1-flash-ads` | DeepSeek V4.1 Flash 1017 | 1M 上下文，广告赞助免费 |
| `zai/glm-5.3-flash-ads` | GLM-5.3-Flash | 1M 上下文，广告赞助免费 |
| `particle/particle-1` | Particle-1 | 纯免费（非广告、无地区限制） |

登录后 `magpie provider models capy` 会列出 Capy 账号目录里的 80 个模型，但**只有被实时标记 `free` 的零消耗模型不花 Capy credits**；其余付费模型需要账号 credits 或绑定 BYOK 订阅/密钥。建议只暴露要用的免费模型（见下）。

## 安装

通过 GitHub 安装（无需 npm）：

```bash
magpie plugin add github:y1297053372/magpie-capy-plus#v0.5.0
# 之后跟随 main： magpie plugin add github:y1297053372/magpie-capy-plus
```

Magpie 桌面端：**Plugins → Add a plugin → GitHub**，填 `y1297053372/magpie-capy-plus`。

> Git 源插件默认**不会静默自动更新**（Magpie 只提示有更新，由你确认，或手动 `magpie plugin update`）。不建议给反代插件开无人值守自动更新，以免上游 breaking 变更破坏会话。

## 登录与快速上手

1. **登录 Capy**：Magpie「供应商」卡片找到 **Capy**，选一种登录方式（本机客户端导入仅限 Windows；服务器用 Cookie 方式），或运行：
   ```bash
   magpie plugin login capy
   ```
2. **只暴露想用的免费模型**（以 1214-ads 为例）：
   ```bash
   magpie provider models capy deepseek/deepseek-v4.1-flash-1214-ads
   ```
3. **接入 DSH 并设推理档位**：
   ```bash
   magpie dsh capy/deepseek/deepseek-v4.1-flash-1214-ads
   magpie dsh effort high
   ```
   新开 DSH 会话生效；已打开的会话用 `/model` 切换。推理档 `high` 是速度/工具格式稳定性的平衡；`none` 关闭思考后工具 JSON 稳定性会下降；重难题可手动切 `max`（延迟较高）。
4. **可选：给模型起个好认的名字**。Magpie 的模型列表有时会直接显示原始 id，可以：
   ```bash
   magpie model name "capy/deepseek/deepseek-v4.1-flash-1214-ads" "DeepSeek V4.1 Flash 1214（免费）"
   # 复原：在命令末尾加 --reset
   ```
   本机已给四个免费模型加过「（免费）」后缀，只是 Magpie 侧显示名，不影响模型 id 与调用。

### 网络与代理要点

- 在代理客户端给 `*.capy.ai` 配一条固定到**同一个支持地区节点**的规则，不要用负载均衡/自动跨国跳节点组。
- 插件检测到 `MAGPIE_CAPY_PROXY` 或系统 `HTTP_PROXY`/`HTTPS_PROXY` 时，HTTP、WebSocket 与浏览器登录都走同一代理。
- 保持 `maxConcurrency: 2`，不要并发轰炸免费模型（官方对广告模型有并发槽位，超并发会排队）。

## 环境变量与常用选项

| 变量 | 默认 | 说明 |
|---|---|---|
| `MAGPIE_CAPY_MACHINE_TOOLS` | `files` | 无头设备的原生机器工具：`off` 全禁；`files` 仅文件类；`full` 才允许设备直接执行 bash（不推荐）。客户端经工具桥执行命令不受影响 |
| `MAGPIE_CAPY_MAX_REQUEST_MB` | `64` | 请求体大小上限（MiB），含 base64 图片的长会话需要更大值 |
| `MAGPIE_CAPY_NATIVE_TOOL_BRIDGE` | `1` | 原生工具桥主轨；`0` 回退旧 JSON 信封提示词模式。实时通道已配置但暂不可用时返回可重试错误，不静默降级（`MAGPIE_CAPY_REALTIME=0` 整体关闭时才走旧信封） |
| `MAGPIE_CAPY_REALTIME` | `1` | `0` 关闭 realtime WS 加速（线程复用也依赖实时通道） |
| `MAGPIE_CAPY_THREAD_REUSE` / `MAGPIE_CAPY_THREAD_PERSIST` | `1` | 多轮线程复用 / 跨重启持久化映射 |
| `MAGPIE_CAPY_THREAD_TTL_MS` / `MAGPIE_CAPY_THREAD_MAX` | `21600000`（6h） / `256` | 复用条目保留时长与最多条数 |
| `MAGPIE_CAPY_REUSE_ON_COMPACTION` | `1` | 前缀失配且线程空闲时原地接续（`0` 关闭，改为新线程重发全历史） |
| `MAGPIE_CAPY_TOOL_WAIT_MS` | `600000`（10 分钟） | 工具桥等待客户端回传结果的超时；到期的挂起调用会被结算并提示不要盲目重试 |
| `MAGPIE_CAPY_MCP_RESULT_MAX_CHARS` | `120000` | 经 `mcp_call` 桥接回传给 Capy 的文本结果上限，超出保留头尾并标注省略 |
| `MAGPIE_CAPY_STRIP_COAUTHOR_GUARD` | `0` | 设为 `1` 时剥离 Capy 云端给 bash 命令前置的 git co-author guard（`__capy_co_author=…` 到 `unset __capy_co_author`）；命令更干净，但经桥接执行的 `git commit` 不再自动追加 `Co-authored-by: capy-ai[bot]` 尾注。默认保留，忠实还原 Capy 行为 |
| `MAGPIE_CAPY_DEVICE_OFFLINE_GRACE_MS` | `30000` | 设备离线且实时流静默超过该时长后中止请求（避免云端挂起时无限等待） |
| `MAGPIE_CAPY_PREWARM_DEVICE` | `1` | 登录/刷新/模型列表时后台预热无头设备隧道；`0` 关闭 |
| `MAGPIE_CAPY_PROXY` | 系统代理 | 指定代理 URL；`off` 强制直连 |
| `MAGPIE_CAPY_PROXY_FALLBACK` | — | 设为 `direct` 时允许代理不可用后退回直连（默认 fail-closed，防出口 IP 错位） |

完整变量（`MAGPIE_CAPY_DEVICE_ID`、`MAGPIE_CAPY_WORKSPACE`、`MAGPIE_CAPY_PROJECT_ID`、`MAGPIE_CAPY_STATE_DIR`、`MAGPIE_CAPY_PROVIDER_ID` 等）见 [docs/internals.md](./docs/internals.md) §9；实现细节与逆向结论也在该文档。

## 常见问题

- **提示「会话正在处理中」/ 503**：多轮工具回填导致会话锁不释放的根因已修复；若因外部并发同会话请求触发，等 1–2 秒重试即可。
- **403 `region_unsupported` / 地区拒绝**：出口 IP 不在 Capy 广告模型放行名单；换到支持国家的固定节点再试。
- **`max_tokens` 不严格等于 token 数**：Capy 线程协议由平台控制输出预算，`max_tokens`/`max_completion_tokens`/`max_output_tokens` 由插件按估算 token 本地截断（`finish_reason: "length"` / Responses `incomplete`）；非默认采样参数（`temperature`/`top_p`/`n>1`）明确返回 400，不静默忽略。
- **`AccountSuspended`**：账号被 Capy 暂停（Clerk 登录可能仍有效，App 接口返回 403）；插件会退避不再反复配对，请到 capy.ai 查看或申诉。
- **广告模型返回 `502` / `ads_not_loaded`「Ads pay for this free model… has not loaded them for your recent messages」**：Capy 要求该线程最近消息的广告已被官方客户端加载。按提示用官方 Capy 网页或桌面端打开这条线程、看到广告卡片后再试，或改用非广告模型（如 `particle/particle-1`）。插件把该错误映射为 403 `ads_not_loaded`（不可重试，避免 Magpie 对同一线程反复重试），并在广告模型的复用线程发新消息前尝试 `GET /app/orgs/{org}/jams/{jam}/ad` 预检（日志 `thread_ad_preflight`，失败不阻断发送）。
- **设备掉线后请求很快报错**：插件会自动重连无头设备；若 30 秒仍连不上，会用明确错误结束本次请求（日志有 `capy device tunnel closed` / `device_tunnel_reconnected` / `heartbeat timeout`），不会再挂到用户手动取消。
- **额度页显示「余额 0% (未返回余额 · 免费模型可用)」**：正常。Capy 对纯免费/广告模型账号的 `/usage/balance` 返回全空金额字段（`remainingDollars:null` 等），并非余额耗尽；「无头设备」只是连接状态，不显示百分比。
- **DSH 的 bcdp 初始 `backend=none` / `available:false`**：只是受管浏览器还没启动；第一次 `bcdp_navigate` 会自动拉起，无需手动激活通道。
- **DSH MCP 想按需装载（可选）**：`node scripts/setup-dsh-mcp-on-demand.mjs` 会在 `~/.dsh/cordis.patch.yml` 写标记块，把 Magpie 托管的 MCP 改为 `on-demand`（只常驻 `load_tools`）；`--uninstall` 恢复，重启 DSH 生效。

## 状态与日志在哪里

- **源码**：本仓库。Magpie 直接加载 `D:\Development\magpie-capy-plus`（GitHub 安装的副本则在 Magpie 的插件目录），不会把源码复制到状态目录。
- **运行状态** `%LOCALAPPDATA%\magpie-capy-desktop`：`threads-*.json`（线程复用时序映射）、`client-tools.json`（最近工具表）、`model-catalog.json`（模型目录快照）、`headless-*.json`（无头设备凭据，DPAPI 加密）、`desktop-version.json`。删掉会丢复用缓存与设备配对，**不要外发**。
- **日志** `%LOCALAPPDATA%\Magpie\logs\app.log`：搜 `plugin":"capy"` 或事件名 `mcp_sync_bridged`、`reuse_continue`、`reuse_compaction_reconciled`、`capy device tunnel closed`、`device_tunnel_reconnected`。

## 开发与验证

```bash
node scripts/check.mjs .        # 品牌/元数据门禁 + 全量语义测试
node scripts/privacy-scan.mjs   # 提交前凭据/隐私扫描
```

- 修 bug 必须附回归测试；提交前 `node scripts/check.mjs .` 与 `node scripts/privacy-scan.mjs` 都要通过。
- 版本发布：把 `package.json` 的 version 与 `CHANGELOG.md` 的 `## x.y.z` 对应，推 `vX.Y.Z` tag 后 GitHub Actions 的 `release.yml` 会校验版本/祖先/测试、从 CHANGELOG 抽正文建 Release；**npm 发布默认关闭**，只有仓库变量 `ENABLE_NPM_PUBLISH=true` 时才执行。
- 不要提交 `plugin-auth.json`、Cookie、Clerk JWT、`capy_` API Key、`capyd_` 设备令牌或含这些的日志截图。Issue 请附：Magpie 版本、插件 tag/commit、模型 ID、脱敏报错文本、复现步骤、代理出口国家。

## 参考源与许可

- 上游主体：[wengchengjian/magpie-capy-desktop](https://github.com/wengchengjian/magpie-capy-desktop)（MIT，0.3.18）——本仓库在其基础上二次开发，保留原 MIT LICENSE 与 NOTICE。
- 协议与工程参考：`baiz329/magpie-capy-server`、`haohaomin/capy2api-go`、`pingmike2/capy-magpie`、`B1NXiN/Capy-Proxy`、`ThanatosXingYu/Capy2Api` 等（完整列表与许可见 [NOTICE.md](./NOTICE.md) 与 [docs/internals.md](./docs/internals.md) §10）。

本仓库新增代码以 **MIT** 许可发布；使用本插件即表示你理解逆向接口与 Capy 服务条款带来的账号风险。
