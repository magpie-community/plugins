# 检测站 Detection Station · magpie-detection-station

[![npm](https://img.shields.io/npm/v/magpie-detection-station.svg)](https://www.npmjs.com/package/magpie-detection-station)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![magpie plugin](https://img.shields.io/badge/magpie-plugin-6f42c1.svg)](https://github.com/lianghua1/magpie-detection-station)
[![GitHub release](https://img.shields.io/github/v/release/lianghua1/magpie-detection-station.svg)](https://github.com/lianghua1/magpie-detection-station/releases)

**Magpie 插件：AI 中转站检测 / 模型真伪检测 / 假 API 识别。** 把 **[检测站报告中心](https://github.com/lianghua1/ai-relay-detection-station)** 接进 [Magpie](https://usemagpie.ai/)：在 Magpie 里直接对已接入的提供商/模型（或任意外部接口）发起 **17 类 AI 中转站检测与模型真伪检测**——模型指纹、协议对账、通道审计、计费一致性、能力题库——在页面里看实时进度、浏览与复核报告；同时把检测能力作为 **MCP 工具** 提供给每个 Agent。

> 适合排查这些问题：API 中转站有没有偷换模型 / 掺假 / 混池？DeepSeek、GPT、Claude、Grok、Gemini 是不是官版或同族降级？协议、SSE、计费与 usage 是否被改写？是不是「降智」了？

检测站报告中心是独立运行的本机服务（默认 `http://127.0.0.1:8795`）。本插件负责 Magpie 侧的连接与展示，并提供 **一键安装便携检测引擎**（Windows x64，约 263 MB，从 GitHub Releases 下载并校验 SHA-256）：首次打开工作台点一下就能自动装好并启动，不需要自己装 Python、Node 或 13 个上游工具。插件**不读取或保存 Magpie 的 API Key / 账号凭据**。

## 目录

- [为什么用它](#为什么用它)
- [17 个检测项目](#17-个检测项目)
- [安装](#安装)
- [首次使用：一键安装检测引擎](#首次使用一键安装检测引擎)
- [前置条件](#前置条件)
- [使用](#使用)
- [配置](#配置)
- [安全与边界](#安全与边界)
- [常见问题 FAQ](#常见问题-faq)
- [关键词](#关键词)
- [English overview](#english-overview)
- [开发与测试](#开发与测试)
- [许可](#许可)

## 为什么用它

- **一个入口测 Magpie 里的模型**：读取本机 Magpie 网关的 `/v1/models` 与 `/v1/magpie/accounts?models=full`，列出已接入的提供商 / 账号 / 模型 / 路由组；检测请求发到 `http://127.0.0.1:3425/v1`，由 Magpie 用自己已配置的账号和路由转发，**插件全程拿不到也不需要你的 Key**。检测会消耗对应账号额度。
- **也测任意外部接口**：填 Base URL / API Key / 模型 / 声明型号，直接测外部中转站（New API、One API、各种 OpenAI / Anthropic 兼容中转都行）。Key 只在本次请求里转发给本机检测站，不落盘、不回显。
- **17 个检测项目按型号推荐**：从检测站读取项目清单与参考库支持情况（`exact` 有该型号参考样本 / `generic` 通用 / `family` 仅同族 / `none` 无样本），按型号默认勾选推荐项目；高成本项目、多项目或非快速强度会二次确认。
- **页面工作台**：选择提供商/模型，查看逐项状态（等待 / 运行 / 完成 / 失败 / 已取消）、耗时与摘要；可随时停止检测；完成后自动刷新报告库。
- **报告库与复核**：默认只统计/展示“有效报告”（排除标记为误报的报告），优先用检测站给出的结论（未见异常 / 存疑 / 有问题 / 无法判定 / 不适用）筛选，支持按复核标记、项目、结论、关键词筛选，列表底部可“显示更多”（首屏 30 份，每次 +50，最多 300 份）；打开报告后先看**通俗结论卡**、关键指标、逐项结果和排版后的 Markdown 正文，原始 JSON / Markdown 收在“查看原始报告（技术细节）”里，设置 **误报 / 已复核** 标记与备注。
- **给 Agent 的 MCP 工具**：8 个工具出现在 Magpie 的插件工具服务器（`http://127.0.0.1:3425/mcp/magpie/tools`）里，所有可接入的 Agent 都能调用。

## 17 个检测项目

具体项目与默认推荐以检测站版本为准；常见项目如下：

| 分组 | 项目 | 用途 |
|---|---|---|
| 身份指纹 | `dubias` | 整数分布指纹 + tokenizer 探测 |
| 身份指纹 | `ModelTrace` | 三次长整数挑战，多视角归因 |
| 身份指纹 | `model-fp` | 常数 token 偏移 / logprobs 是否返回 / 协议怪癖 / 确定性 |
| 身份指纹 | `LLMprobe-engine` | 96 个探针跑四层能力，判同族降级 |
| 身份指纹 | `ccfingerprint` | 问模型自己是谁：上下文长度、知识截止、能力通过率 |
| 身份指纹 | `ccfp-iq` | 随机出题降智检测：每次新题 + 本地判分 + 长上下文 + 多轮 |
| 能力题库 | `mmlu-pro` / `gsm8k` / `gpqa` / `aime` / `ceval` | 公开题库随机抽题并本地判分（MMLU-Pro、GSM8K、GPQA、AIME、C-Eval） |
| 通道审计 | `channel-probe` | 识别直连 / 轻量中转 / Codex 通道，区分通道包装与模型掺假 |
| 通道审计 | `stealthprint` | usage 计数是否编造：重复请求差值 + 本地 tokenizer 残差 |
| 协议对账 | `veridrop` | 字段 / SSE / 思维签名对账官方基线 |
| 协议对账 | `relaycheck` | 协议保真：max_tokens、stop_reason、计费是否对得上 |
| 协议对账 | `casbin-gateway` | A–F 真实性评级 + 计费一致性 |
| 链路审计 | `api-relay-audit` | 14 步审计：SSE 流完整性、用量改写、错误泄漏 |

费用/额度分档（低 / 中 / 高）由检测站给出，工作台里会标注。默认强度是 **快速（quick）**。

## 安装

从 npm 安装（推荐）：

```sh
magpie plugin add magpie-detection-station
```

或者在 Magpie 里打开 **插件 → 发现**，搜索 `magpie-detection-station`、`detection`、`relay`、`model` 或「检测站」，在 **npm 上的插件** / **非官方插件 · GitHub** 里找到 **检测站** 点安装。

也可以直接指定 GitHub 仓库（仓库带 `magpie-plugin` topic）：

```sh
magpie plugin add github:lianghua1/magpie-detection-station
```

分享 / 直达链接：`https://usemagpie.ai/p/magpie-detection-station`（只打开插件详情页，不会自动安装）。

开发时也可以直接加载本地文件夹：

```sh
magpie plugin add D:\magpie-detection-station
```

安装后在 Magpie 的插件页面打开 **检测站**（侧栏插件分组）即可进入工作台，在页面里选择要检测的提供商/模型或外部接口。

> 在 Magpie 的「已安装」里，插件行会显示「页面 / 工具」标签和自动生成的提示：“为侧边栏添加一个页面；运行本地服务，可读取本地文件，包括你的 Agent 会话”。这是 Magpie 对所有**带本地页面服务**的插件统一显示的说明（因为工作台会监听 `127.0.0.1:43882`）。本插件实际只读取你配置的检测站与 Magpie 网关地址，不读取 Agent 会话，也不读取 Magpie 的提供商名单或凭据。

## 首次使用：一键安装检测引擎

新用户不需要自己准备 Python 环境或克隆 13 个上游工具：

1. 在 Magpie 里安装本插件，打开 **检测站** 页面。
2. 如果本机还没有可用的检测站，工作台顶部会显示 **「首次使用：先安装本地检测引擎」**，点 **一键安装并启动**。
3. 插件会自动完成：从 [GitHub Releases](https://github.com/lianghua1/ai-relay-detection-station/releases/tag/engine-v1) 下载 `detection-station-engine-win-x64-v1.zip`（约 263 MB，页面显示进度，可取消）→ 校验 SHA-256 → 解压到 `%LOCALAPPDATA%\magpie\magpie-detection-station\engine\` → 在本机 `127.0.0.1:8795` 启动检测站（只监听回环地址）。
4. 启动完成后页面自动加载 17 个检测项目，可以直接选择 Magpie 模型或填写外部接口发起检测；报告库、备注、Key 存档都在引擎目录里。

引擎由插件托管：插件启动时如果发现引擎已安装但没在运行，会自动拉起；插件/Magpie 退出时一并关闭。

- **已经装过检测站报告中心？** 先启动它，工作台会自动连上；也可以在「设置」里把地址改成你的报告中心。插件只托管本机回环 HTTP 地址（`http://127.0.0.1:<端口>` / `localhost`），填了外部地址就不会去启动本地引擎。
- **一键引擎目前只提供 Windows x64**（便携包内含 Python 3.13、Node、Bun、17 个项目的运行文件与公开题库，约 263 MB）。macOS / Linux 请手动运行检测站报告中心，再把地址填到「设置」里。
- **手动安装引擎**：下载 [引擎压缩包](https://github.com/lianghua1/ai-relay-detection-station/releases/download/engine-v1/detection-station-engine-win-x64-v1.zip)，解压到 `%LOCALAPPDATA%\magpie\magpie-detection-station\engine\`（使 `engine\station\报告中心\server.py` 存在），再回工作台点「重新检查」或「启动检测引擎」。
- 引擎日志在 `engine\logs\station.log`，数据在 `engine\data\`，报告库在 `engine\station\报告库\`。

## 前置条件

1. **本地检测引擎或检测站报告中心**：首次使用在工作台点「一键安装并启动」即可（Windows x64）；已有自己的检测站报告中心时需先启动它（默认 `http://127.0.0.1:8795`，可用检测站自带的桌面快捷方式或 `报告中心/启动.bat`）。
2. **Magpie** 已安装并运行（页面服务需要较新的版本；`magpie.page.service` 在 Magpie 0.1.7xxx 已支持）。
3. 通过 Magpie 网关检测时，Magpie 网关需运行（默认 `http://127.0.0.1:3425`），且所选模型在 Magpie 里可用。

检测站未启动时，工作台会显示一键安装/启动引导；插件不会偷偷下载或启动其他程序，下载与启动都由你点击触发（已安装的引擎会在插件启动时自动拉起）。

## 使用

### 在 Magpie 里检测一个已接入的模型

1. 启动检测站报告中心，确认 Magpie 网关在线。
2. 打开 **检测站** 页面。顶部两个状态胶囊会显示 `检测站在线` / `Magpie 网关在线`。
3. 在“发起检测”里选择提供商，再从 `/v1/models` 与账号模型列表中选一个模型（也可以直接在“模型 ID”里手填 `provider/model` 或路由组 `auto/...`）。
4. 插件会调用检测站的 `/api/detect/support`，自动按型号勾选推荐项目；按需调整项目、协议（自动 / OpenAI / Anthropic）、强度（快速 / 标准 / 完整）和声明型号。
5. 点击 **开始检测**。检测站会异步执行，页面每 1.5 秒刷新进度；完成后在“报告库”里按复核标记 / 项目 / 结论 / 关键词筛选，报告超过首屏 30 份时点列表下方 **显示更多** 继续加载（最多 300 份）。点开报告会先显示通俗结论卡（结论、风险、评分、需要注意的问题）、关键指标、逐项结果；Markdown 报告会排版成标题 / 表格 / 列表，原始内容收在底部“查看原始报告（技术细节）”里。可写备注或标记误报 / 已复核。
6. 工作台“发起检测”里填写的模型 ID 会经检测站查询参考库支持情况；换模型或切换 Magpie 网关 / 外部接口后会立即重新查询并刷新推荐项目（手动改过勾选后不会再自动覆盖，可点 **按型号推荐** 恢复）。

> **额度提示**：通过 Magpie 网关检测会用 Magpie 的账号向真实上游发请求，消耗对应额度；默认强度为“快速”。同一轮检测内部最多同时运行 6 个项目（由检测站控制），同时最多存在 2 个检测会话。

### 检测外部接口（中转站 / New API / One API / 自建 API）

在“发起检测”顶部切到 **外部接口**，填写 Base URL、API Key 和接口上的模型 ID（以及可选的声明型号）；其余步骤相同。API Key 仅随本次 `POST /api/detect/start` 转发给本机检测站，不写入配置、不进入日志、不回显。

### 让 Agent 调用检测

安装插件后，8 个工具会出现在 Magpie 的插件工具服务器里，Agent 可以直接调用（例如对 Agent 说“用检测站测一下 `auto/deepseek-v4.1-flash-1214`”）。也可以把 MCP 地址 `http://127.0.0.1:3425/mcp/magpie/tools` 加到支持 MCP 的 Agent 里。

| 工具 | 作用 |
|---|---|
| `status` | 检测站是否在线、地址、最近/当前检测会话 |
| `projects` | 列出 17 个检测项目；传 `model` 时附带参考库支持情况与推荐项目 |
| `detect_start` | 发起一轮检测（异步，立即返回 `runId`）；默认经 Magpie 网关，也可 `source=external` |
| `detect_status` | 查询检测状态与逐项进度（可带 `runId`） |
| `detect_cancel` | 停止正在运行的检测 |
| `reports` | 查询报告库摘要（默认排除误报，可按项目/结论/关键词筛选） |
| `report` | 读取单份报告正文（可限制返回字符数） |
| `flag` | 设置报告的 `reviewed` / `ignore` 标记与备注 |

工具名会由 Magpie 加上插件短名前缀，例如 `magpie-detection-station_status`、`magpie-detection-station_detect_start`。

## 配置

### 插件选项（`magpie plugin options`）

`package.json` 里的 `magpie.options` 只是建议默认值；用户保存的选项会覆盖默认值。工作台“设置”里保存的地址又优先于插件选项。

```sh
magpie plugin options magpie-detection-station '{"port":43882,"stationUrl":"http://127.0.0.1:8795","gatewayUrl":"http://127.0.0.1:3425"}'
```

| 选项 | 默认 | 说明 |
|---|---|---|
| `port` | `43882` | 本地工作台服务端口（只绑定 `127.0.0.1`）；被占用时可改 |
| `stationUrl` | `http://127.0.0.1:8795` | 检测站报告中心地址 |
| `gatewayUrl` | `http://127.0.0.1:3425` | Magpie 网关地址（用于读取模型目录和转发检测） |
| `stationToken` | 空 | 可选：检测站设置了 `REPORT_CENTER_TOKEN` 时填这里（只存插件选项，不下发到页面） |
| `gatewayKey` | 空 | 可选：如果 Magpie 网关要求网关密钥，填这里（只存插件选项，不下发到页面） |

`port` 改动后需要让插件重载（`magpie plugin on/off magpie-detection-station` 或重启 Magpie）。工作台里“端口被占？随机换一个”按钮在插件页设置表单中。

### 检测引擎

- 默认安装目录：`%LOCALAPPDATA%\magpie\magpie-detection-station\engine\`（可用环境变量 `DS_ENGINE_DIR` 改到别处）。
- 目录结构：`station\报告中心\server.py`（报告中心）、`station\_env\`（便携 Python）、`station\_tools\`（便携 Node/Bun）、`station\01-fingerprint\…` 等项目文件、`station\报告库\`（报告）、`data\`（Key 存档/备注等设置）、`logs\station.log`（引擎日志）。
- 引擎包：`detection-station-engine-win-x64-v1.zip`（276,175,290 字节，SHA-256 `a25c6046aebe0f80823da33e84aa65856f080576fad222f9b4f029e5bb7150ef`），发布在 [ai-relay-detection-station Releases](https://github.com/lianghua1/ai-relay-detection-station/releases)。
- 引擎启动的端口取自「检测站地址」的端口（默认 `8795`）；插件用 `REPORT_CENTER_STATION_ROOT` / `REPORT_CENTER_DATA_DIR` / `REPORT_CENTER_PORT` 把它限定在插件数据目录与回环地址上。
- 一键安装只在点击按钮时下载；下载完成后校验 SHA-256，不匹配会删除并报错。

### 数据目录

插件只在本地保存设置与运行所需的小文件：

- Windows：`%LOCALAPPDATA%\magpie\magpie-detection-station\settings.json`
- macOS / Linux：`$XDG_CONFIG_HOME/magpie/magpie-detection-station/` 或 `~/.config/magpie/magpie-detection-station/`

工作台服务每次启动生成随机访问令牌并注入页面（`x-ds-token`）；所有 `/api/*` 都需要令牌且校验 `Host` / `Origin` / `Sec-Fetch-Site`，只监听回环地址，不监听局域网。

## 安全与边界

- **不读 Magpie 密钥**：只调用 Magpie 网关的模型目录接口（`/v1/models`、`/v1/magpie/accounts?models=full`，返回的都是模型元数据与账号展示名）；不读取 `providers.json`、`plugin-auth.json` 等凭据文件，也不声明任何读取 Magpie 数据的页面权限。
- **外部 API Key 不落盘**：仅用于当次检测请求，转发给本机检测站后不保存；检测站的报告本身不会包含 Key。
- **网络边界**：工作台只连接你配置的检测站与 Magpie 网关（默认回环）；一键安装引擎时只访问 GitHub Releases 下载经过 SHA-256 校验的压缩包；不加载任何外部脚本 / 字体 / 统计。
- **检测结果含义**：检测站报告是模型指纹、协议一致性、计费与能力题目的综合线索，不等于数学意义上的身份证明；请结合报告内容与复核标记使用。

## 已知限制

- 通过 Magpie 网关检测时，站点只会按 Magpie 当前路由选一个账号（或按路由组自动选择），不保证固定到某个账号；检测会受 Magpie 的限流、额度和路由策略影响。需要精确到具体账号或外部接口时请用“外部接口”模式直接填该账号的 Base URL / Key。
- 检测站报告库、Key 存档与历史文件都在检测站自己的数据目录里，本插件只调用其 HTTP 接口，不直接改报告文件。
- 插件不包含定时巡检与告警；可用上游检测站或 Magpie 的定时任务自行编排。
- 首次读取报告库时，大报告库可能需要十几秒到更久（插件已放宽超时并在页面提示）。

## 常见问题 FAQ

**这是 Magpie 官方的检测插件吗？**
不是。本插件由 [lianghua1](https://github.com/lianghua1) 维护，以 `magpie-plugin` topic 发布在 GitHub 与 npm；Magpie 会在「发现 → 非官方插件 · GitHub」里标注未经审阅。

**怎么检测 DeepSeek / GPT / Claude / Grok / Gemini 是不是官版、有没有被中转站掺假或降智？**
在插件工作台选模型/接口，运行对应推荐项目（如 `dubias`、`model-fp`、`ccfp-iq`、`LLMprobe-engine`、`veridrop`、`casbin-gateway`、`api-relay-audit`），然后看报告里的综合结论与各项摘要。检测是采样与指纹线索，不是绝对证明；对可疑渠道建议多项目、多轮、不同时间复测。

**支持 New API、One API、自建 OpenAI / Anthropic 兼容中转吗？**
支持。它们都通过“外部接口”模式检测：填 Base URL、API Key 和接口上的模型 ID 即可。插件不会连接 New API/One API 的数据库，也不会读取它们的渠道配置。

**会消耗我的模型额度吗？**
会。检测会向目标发送真实请求。默认“快速”强度，建议先用低成本项目（`model-fp`、`channel-probe`、`casbin-gateway`、`stealthprint`）。通过 Magpie 网关检测时消耗的是 Magpie 里对应账号的额度。

**会读取或上传我的 API Key 吗？**
插件不读取 Magpie 的账号凭据文件；经 Magpie 网关检测时使用占位 key `magpie-local`，由 Magpie 网关替换成账号凭据。外部接口模式填写的 Key 只随当次 `POST /api/detect/start` 转发给本机检测站，不落盘、不回显。

**检测失败 / 显示检测站离线怎么办？**
如果本机还没有检测引擎，工作台会显示 **一键安装并启动**，点一下等它下载解压启动即可（约 263 MB）；如果已经装过，点 **启动检测引擎** 或 **重新检查**。如果用的是自己的检测站报告中心，确认它已启动且 `http://127.0.0.1:8795/api/health` 可访问；需要看引擎日志时打开 `%LOCALAPPDATA%\magpie\magpie-detection-station\engine\logs\station.log`。Magpie 网关默认 `http://127.0.0.1:3425`。

**支持 macOS / Linux 吗？**
插件本体只使用 Bun/Node 原生 API，工作台只监听 `127.0.0.1`。一键安装的便携检测引擎目前只提供 Windows x64；macOS / Linux 需要自行运行检测站报告中心，再把检测站地址填到「设置」里（当前主要验证环境为 Windows）。

**页面服务端口 43882 被占用怎么办？**
在插件页面选择“端口被占？随机换一个”并保存，或 `magpie plugin options magpie-detection-station '{"port":43900}'`，然后重载插件。若端口暂时被旧实例占用，插件会在后台重试几分钟。

**插件详情页和分享链接在哪里？**
`https://usemagpie.ai/p/magpie-detection-station`；在浏览器打开会调起 Magpie 插件页展示 README 与安装按钮（不会自动安装）。

## 关键词

Magpie 插件 · Magpie plugin · AI 中转站检测 · API 中转站检测 · 模型真伪检测 · 模型检测 · 假 API 识别 · 偷换模型检测 · 掺假检测 · 降智检测 · 模型指纹 · 协议对账 · 计费一致性 · usage 校验 · New API · One API · OpenAI 兼容中转 · Anthropic 协议 · DeepSeek · GPT · Claude · Grok · Gemini · MCP 工具 · MCP server · OpenCode 插件 · 页面工作台 · 检测站 · Detection Station · AI relay audit · LLM fingerprint · model authenticity · LLM detection.

## English overview

**Detection Station for Magpie** (`magpie-detection-station`) connects your local Detection Station report center to Magpie. Run 17 AI-relay and model-authenticity checks — fingerprinting, protocol conformance, channel audit, billing/usage consistency and capability benchmarks — against models behind Magpie's gateway or any external OpenAI/Anthropic-compatible endpoint (New API, One API, custom relays). It ships a loopback workbench page for live progress, report browsing and review flags, plus 8 MCP tools (`status`, `projects`, `detect_start`, `detect_status`, `detect_cancel`, `reports`, `report`, `flag`) so every agent can run and read detections.

- One-click engine: on first use the workbench offers to download a portable detection engine for Windows x64 (~263 MB) from [GitHub Releases](https://github.com/lianghua1/ai-relay-detection-station/releases/tag/engine-v1), verify its SHA-256, extract it under `%LOCALAPPDATA%\magpie\magpie-detection-station\engine\` and start it locally — no manual Python / Node / 13-tool setup. Existing report centers keep working via the station URL setting.
- Install: `magpie plugin add magpie-detection-station` (or `github:lianghua1/magpie-detection-station`)
- Requires: Magpie (for the page service and gateway); gateway-mode detections also need Magpie's gateway on `http://127.0.0.1:3425`.
- Privacy: never reads or stores Magpie API keys; external API keys are forwarded once to the local Detection Station and are not persisted; the workbench binds `127.0.0.1` only and requires a per-start token.
- Detections send real requests and consume quota. Results are combined evidence, not mathematical proof of model identity.

## 开发与测试

仓库零运行时依赖（只需要 Bun，Magpie 自带宿主）：

```sh
bun test tests/      # 31 个单元/集成测试
bun run check        # 发布前自检
npm pack --dry-run   # 查看 npm 包内容
```

- `tests/unit.test.mjs`：配置解析、URL 校验、报告筛选、检测请求构造、路径/来源安全等纯逻辑测试。
- `tests/service.test.mjs`：起一个临时回环工作台服务，验证 token / Host / Origin 防护、设置读写、以及使用假的检测站/网关桩验证 `health`、`catalog`、`projects`、`start/status/cancel`、`reports/report/meta` 与工具函数。
- `tests/report-view.test.mjs`：报告详情渲染——结论卡、关键指标、逐项结果、Markdown 排版、无结论时的回退，以及 XSS 转义。
- `tests/engine.test.mjs`：便携检测引擎管理——回环地址判定、状态上报、SHA-256 校验失败处理、从压缩包安装/启动/停止/重装（用假引擎包）以及 `/api/engine*` 端点。
- `tests/check.mjs`（`bun run check`）：发布前自检——`package.json` 的 `magpie` 元数据（精简的 summary、无额外权限/动作声明）、各文件版本号一致性、页面服务端口、8 个工具契约，以及运行时代码不引用 Magpie 凭据文件。

### 目录结构

```
index.mjs              插件入口：启动工作台服务 + 返回 tool 钩子
lib/config.mjs         默认值、URL 清洗、settings.json 存储
lib/engine.mjs         便携检测引擎：下载、SHA-256 校验、解压、启停与托管
lib/station.mjs        检测站 HTTP 客户端、报告筛选与检测参数构造
lib/magpie.mjs         读取 Magpie 网关模型目录
lib/tools.mjs          8 个 MCP 工具定义
lib/server.mjs         回环工作台服务、静态资源与 /api 路由
page/                  Magpie 页面壳（探测并跳转到工作台 / 设置表单）
ui/                    工作台页面与前端逻辑（原生 HTML/CSS/JS，report-view.js 负责报告排版）
tests/                 单元与集成测试
```

## 许可

MIT © lianghua1。检测站本身（`ai-relay-detection-station`）与检测站内各上游检测项目分别遵循各自仓库的许可。
