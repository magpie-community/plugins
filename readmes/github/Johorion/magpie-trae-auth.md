<div align="center">

<img src="assets/icon.svg" width="112" alt="Trae">

# Trae for magpie

### 把 Trae CN 与 Trae Global 接入 magpie / OpenCode

一个社区维护的非官方供应商插件：通过浏览器登录自己的 Trae 账号，在 magpie 中统一使用 Trae CN 与 Trae Global 的模型、额度和签到信息。

[![version](https://img.shields.io/badge/version-0.2.114--nas.20261230--r5-111111)](CHANGELOG.md)
[![providers](https://img.shields.io/badge/providers-2-2f81f7)](#通道)
[![models](https://img.shields.io/badge/models-22%20public%20(Trae%20CN)-6ea8fe)](#模型目录)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>非官方插件 · 社区维护 · 来源与许可见 <a href="NOTICE.md">NOTICE</a> / <a href="PROVENANCE.md">PROVENANCE</a> · 原作者 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

## 简介

**Trae for magpie** 是一个面向 magpie / OpenCode 的供应商插件，包名 `magpie-trae-auth`，版本 `0.2.114-nas.20261230-r5`，同时提供两个 provider：

- `trae-cn`：接入 Trae CN（trae.cn）
- `trae-global`：接入 Trae Global（trae.ai）

安装后，在 magpie 的供应商列表中选择对应站点并浏览器登录自己的 Trae 账号，即可在 OpenCode 中通过 magpie 调用 Trae 提供的模型。插件负责模型目录、登录与续期、请求转发、流式响应、额度读取，以及 Trae CN 的每日签到。

它主要解决以下问题：

- **接入成本**：不必分别配置两套客户端，也不用把账号密码交给插件；登录沿用 Trae 自己的浏览器授权流程。
- **请求可用性**：优先使用 Trae IDE 的对话接口；Trae CN 账号被 4011 拒绝时，自动尝试后续通道，并处理流超时与重试。
- **模型体验一致**：Trae CN 提供 22 条统一的公开模型目录、清晰可读的上下文长度，以及 2xx 响应的模型名回显归一。
- **额度可读**：在 magpie 中直接查看 Credits 窗口、最早到期批次之后仍有效的积分（`outlasts`）、重置时间，以及 Trae CN 的每日签到状态。

本仓库独立维护并发布，不跟随其他仓库自动更新，安装以本仓库为准。来源与许可证记录见 [NOTICE.md](NOTICE.md) 与 [PROVENANCE.md](PROVENANCE.md)。

> 非官方插件，与 Trae / ByteDance 没有隶属或合作关系。Trae 的协议、端点与业务码可能随官方客户端升级而变化，使用前请阅读[已知限制](#已知限制)。

## 亮点

- **两个 Trae 站点，一个插件**：`trae-cn` 与 `trae-global` 共用一套实现，分别使用对应站点的登录与接口；免费账号也可使用。
- **Trae CN 22 条公开模型目录**：提供统一的公开 id 与显示名、1M / `<n>K` 上下文标注；不展示内部代理、自动、顾问和上下文分档条目，旧的 raw id 仍可作为请求别名。
- **Trae CN 双通道自动回退**：对话先走官方 3.4.44 的 `POST api5-normal.mchost.guru/api/agent/v5/generate`（AES-256-GCM 密封体）；v5 返回 `4011 access_rejected [U002]` 时，自动改走官方 `POST /api/agent/v3/create_agent_task`（`agentv3.mjs`，扁平 body、工具声明补齐、AES-256-GCM 密封）；两者都拒绝才把错误返回。GUI 的插件选项 `agent_v5` / `agent_v3` 默认开启，可分别关闭。
- **客户端工具回路**：v5 请求带的 `tools` 以 deferred MCP 工具经 `ToolSearch` / `DeferExecuteTool` 加载并还原为 OpenAI 风格 `tool_calls`；v3 agent task 把声明的工具放进 `mcp_tool_list` 并补齐 `available_tool_list` 的协议槽位（避免上游因工具太少返回 4011），工具调用同样回传为 `tool_calls`，客户端执行后以下一条 `tool` 消息带回。
- **对齐 Trae 客户端的请求形态**：设备值 URL 编码，按账号哈希固定 CPU/OS 组合，发送 `X-Device-Id`、`X-Machine-Id`、`X-Device-Cpu`、`X-Device-Brand`、`X-Device-Type`、`X-Os-Version` 等请求头以及随机 `traceparent`。不同链路使用各自对应的客户端版本：登录与设备交换为 IDE `3.4.46` / `20250325`、`plugin_version` `2.3.127174`（Trae Global 为 `3.5.51` / `20260401`），模型对话主请求为 SOLO 客户端 `0.1.69` / `20260917`（仅 Trae CN IDE 独有模型使用 `3.4.30` / `20261201`），agent-v3 任务为 `3.4.38` / `20261124`，v5 generate 为 `3.4.44` / `20261222`。
- **登录方式保持简洁**：每个站点仅提供个人与企业两个浏览器登录入口，不保存账号密码，也不提供文件导入或按 uid 合并登录；Trae CN 新登录设备为 16 位数字 id + 32 位 hex machine id，Trae Global 为 19 位数字 + 32 位 hex。
- **流式与重试可调**：只重试“尚未得到回答”的失败——请求抛出网络错误、网关返回 502/503/504，或 SSE 尚未出现首个事件就超过首包时限。默认最多尝试 3 次，等待 400 / 1200 ms 并加 0–199 ms 抖动；普通 4xx / 429 / 500 不重试，流已输出首个事件后也不重试。首包等待 300 秒、流内静默 120 秒，均可通过环境变量调整或关闭。
- **额度与签到信息清晰**：`outlasts` 表示最早到期批次之后仍有效的积分；额度用尽返回 429，并附带下一个北京时间 0 点的 `resets_at`。Trae CN 每日签到会自动执行 `status` → `claim` → 再次 `status`，可能实际领取当日积分，结果按设备显示；同一台机器一天只有第一个签到的账号能拿到，其余账号显示为不可签或已签。Trae Global 没有每日签到。
- **回显归一**：仅改写 2xx 的 JSON / SSE 响应中**已存在的字符串** `model` 字段（顶层、`message.model`、`response.model`），不新增字段。命中 Trae CN 公开表时改写为公开 id；未命中公开表或 Trae Global 时写本次请求的 model id；非 2xx、`[DONE]` 与其它 `content-type` 原样返回。

## 安装

从 GitHub 安装：

```sh
magpie plugin add github:Johorion/magpie-trae-auth
magpie provider refresh trae-cn
```

或者克隆后从本地目录安装（适合需要查看或修改代码的情况）：

```sh
git clone https://github.com/Johorion/magpie-trae-auth.git
magpie plugin add ./magpie-trae-auth
magpie provider refresh trae-cn
```

安装完成后：

1. 在 magpie 的供应商列表中选择 **Trae CN** 或 **Trae Global**，按提示用浏览器登录。
2. `magpie plugin list` 中可见 `trae-cn`、`trae-global` 两个 provider。
3. 在 OpenCode 的模型选择中确认对应的 Trae 模型已出现，即可开始对话。

更新时，在插件目录执行 `git pull`，再重新加载或重启 magpie；也可以先关闭再开启插件：

```sh
magpie plugin off github:Johorion/magpie-trae-auth && magpie plugin on github:Johorion/magpie-trae-auth
```

> **关于图标**：官方 Trae 标志——深色圆角底 + 绿色框形双眼；`assets/trae-icon.png`（512×512）是同一标志的 PNG，写进 `package.json` 的 `magpie.icon`（`data:image/png;base64`）与 `registry-entry.json` 的 `icon`，安装后 magpie 插件行 / 供应商与插件目录（如 magpie-eggs）显示的都是这张官方图标；`assets/icon.svg` 是官方 `trae-logo.svg` 原样，用作本 README 顶部的 LOGO。

## 登录

在 magpie 的供应商列表里选择 **Trae CN** 或 **Trae Global**，按提示用浏览器登录 Trae 账号；企业账号走控制台的浏览器登录。登录方式和 Trae IDE 自己的授权页一致，不保存账号密码。

- 只有两个浏览器登录入口：`Trae CN account (browser)`、`Trae CN enterprise account (browser)`（Global 同理）。
- 授权页按官方 3.4.46 使用 PKCE：`auth_from=trae`、`client_id=ono9krqynydwx5`、`code_challenge` + `code_challenge_method=S256`、`loginScope=toc`、`doubao_passport=1`、`plugin_version=2.3.127174`；授权与设备交换的 IDE 版本：Trae CN 为 `3.4.46` / `20250325`，Trae Global 为 `3.5.51` / `20260401`；回环回调 `http://127.0.0.1:<port>/authorize`。
- 登录回调接收 `authCodeInfo`（含 `AuthCode`），用 `AuthCode + CodeVerifier` POST `/trae/api/v3/oauth/ExchangeToken` 换 JWT，再 POST `/cloudide/api/v3/trae/GetUserInfo` 读取账号；旧 `userJwt` / `refreshToken` 回调仍兼容。
- Trae CN 新登录设备为 16 位数字 `device_id` + 32 位 hex `machine_id`，并生成 ECDSA P-256 设备密钥用于绑定续期；Trae Global 为 19 位数字 + 32 位 hex。
- 4011 时的 `chatDevice()`（15 位数字 + 64 位 hex）只用于对话侧兜底、agent 任务与 v5 通道，不写回、不改已存凭据或续期设备。
- 不提供 `auth.import`（从文件导入账号）或 `auth.same`（按 uid 合并登录）。

## 本地客户端读取与隐私

magpie 的登录令牌只保存在 magpie 自己的凭据存储中，插件不保存账号密码。为完成 Trae CN 每日签到，插件需要知道本机已登录的 Trae 客户端使用的是哪个设备，因此会**只读**查找下列位置的 `User/globalStorage/storage.json`：

- **Windows**：`%APPDATA%` 与 `~/AppData/Roaming` 下的 `Trae CN`、`TRAE SOLO CN`、`trae-cn` 配置目录；
- **macOS**：`~/Library/Application Support` 下的 `Trae CN`、`TRAE SOLO CN`；
- **Linux**：`$XDG_CONFIG_HOME`（默认 `~/.config`）下的 `Trae CN`、`TRAE SOLO CN`、`trae-cn`。

为了判断某个客户端配置是否与当前 magpie 账号属于同一账号，插件会解析该文件中客户端自己保存的登录信封（`iCubeAuthInfo://icube.cloudide`，可能是明文或被客户端固定的 AES 编码混淆）。插件只取 `userId` 与对应的 `deviceId`：不保存、不使用、不上传客户端的 token，不向客户端文件写入任何内容；文件不存在、读不了或解不出时会跳过并回退到插件自己的签到设备。该读取只影响 Trae CN 签到所用的设备 ID，不用于登录、续期或额度读取，也不会把客户端的登录状态同步进 magpie。除此之外，插件不扫描其它本地文件。

## 通道

| Provider id | 登录到 | 端点 |
|---|---|---|
| `trae-cn` | Trae CN（trae.cn） | `api.trae.cn`（登录、额度、签到）、`trae-api-cn.mchost.guru`（模型列表）、`api5-normal.mchost.guru`（对话 v5 / `create_agent_task` 与结算）、`console.enterprise.trae.cn`（企业席位） |
| `trae-global` | Trae 国际版（trae.ai） | `growsg-normal.trae.ai`（登录）、`coresg-normal.trae.ai`（SG 模型）/ `coreva-normal.trae.ai`（US 模型）、`api-sg-central.trae.ai` / `api-us-east.trae.ai`（用量） |

- Trae CN 对话优先走 v5：`POST api5-normal.mchost.guru/api/agent/v5/generate`（`v5bridge.mjs`，AES-256-GCM 密封体，3.4.44 / `20261222` 头，`ToolSearch` → `DeferExecuteTool` 工具回路）。v5 被 4011 拒绝时改走 `POST api5-normal.mchost.guru/api/agent/v3/create_agent_task`（`agentv3.mjs`，扁平 body、工具槽位补齐、AES-256-GCM 密封）；`agent_v5` 关闭时先走 `llm_utils_chat` 并在 4011 时回退 agent task，`agent_v3` 关闭时不使用 agent task。
- 账号级限流（流内 `4011 rate limit`）仍按账号返回，插件映射为 429；命中限流账号时由 magpie 换号重试。
- 模型列表来自账号自己的 `/api/ide/v1/batch_get_detail_param`（失败时用 `/api/ide/v1/get_detail_param`），按套餐过滤；Trae CN 3.4.x IDE 的 `builder_v3` / `builder` 列表也会问一次。
- Trae CN 每日签到走 `/trae/api/v2/ug/checkin_credits/status` 与 `/claim`：插件会自动提交领取请求并再次读取状态，因此可能实际领取当日积分。签到归属看设备，同一台机器一天只有第一个签到的账号能拿。Trae Global 没有每日签到。
- 额度/积分：消费者账号读 Credits 页（`credits()`），企业席位读控制台用量；Trae Global 读美元账单，不做本地精简或改名。

## 模型目录（Trae CN 公开表，22 条）

规则：每个厂商 × 系列只留最新/旗舰、同代取上下文最大的那一档（Trae 列出 `-max` 双胞胎时用 `-max`，否则用本体）；内部代理/自动/顾问条目（`*-auto`、`*_advisor`、`search_agent_*`、`*_subagent*`、`aquila`、`sagitta`、上下文分档 350K–500K 等）不露出。只有在该账号的目录里一条公开表条目都没有命中时，才回退返回账号过滤后的原始目录。

| 公开 id | 显示名 | 上游 raw（`api.id`） | 上下文 |
|---|---|---|---|
| `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | `deepseek-v4.1-flash-1214-max` | 1M（1,000,000） |
| `deepseek-v4-pro` | DeepSeek V4 Pro | `DeepSeek-V4-Pro-max` | 1M（1,000,000） |
| `glm-5.3` | GLM-5.3 | `glm-5.3-max` | 1M（1,000,000） |
| `glm-5.3-flash` | GLM-5.3-Flash | `glm-5.3-flash-max` | 1M（1,000,000） |
| `glm-5.3-flashx` | GLM-5.3-FlashX | `glm-5.3-flashx-max` | 1M（1,000,000） |
| `glm-5v-turbo` | GLM-5V-Turbo | `glm-5v-turbo` | 200,000（`200K`） |
| `kimi-k3` | Kimi-K3 | `kimi-k3-max` | 1M（1,000,000） |
| `kimi-k3.2-flash` | Kimi-K3.2-Flash | `kimi-k3.2-flash-max` | 1M（1,000,000） |
| `kimi-k2.7-code` | Kimi-K2.7-Code | `kimi-k2.7-code` | 200,000（`200K`） |
| `minimax-m4` | MiniMax-M4 | `minimax-m4-max` | 1M（1,000,000） |
| `minimax-m3.1-flash` | MiniMax-M3.1-Flash | `minimax-m3.1-flash-max` | 1M（1,000,000） |
| `qwen3.8-max` | Qwen3.8-Max | `qwen3.8-max-max` | 1M（1,000,000） |
| `qwen3.8-flash` | Qwen3.8-Flash | `qwen3.8-flash-max` | 1M（1,000,000） |
| `qwen-3.7-plus` | Qwen3.7-Plus | `qwen-3.7-plus-max` | 1M（1,000,000） |
| `qwen3-coder` | Qwen3-Coder-Next | `qwen3-coder` | 116,000（`116K`） |
| `doubao-seed-2.1-pro` | Doubao Seed 2.1 Pro | `Doubao-Seed-2.1-Pro-max` | 1M（1,000,000） |
| `doubao-seed-2.2-turbo` | Doubao Seed 2.2 Turbo | `doubao-seed-2.2-turbo` | 256,000（`256K`） |
| `doubao-seed-evolving` | Doubao Seed Evolving | `Doubao-Seed-Evolving-max` | 1M（1,000,000） |
| `doubao-seed-code` | Doubao Seed Code | `Doubao-Seed-Code` | 256,000（`256K`） |
| `mimo-v2.6-pro` | MiMo-V2.6-Pro | `mimo-v2.6-pro-max` | 981,504（`982K`） |
| `mimo-v2.6-flash` | MiMo-V2.6-Flash | `mimo-v2.6-flash-max` | 981,504（`982K`） |
| `step-5-preview` | Step 5 Preview | `step-5-preview-max` | 1M（1,000,000） |

### 规则

- **公开 id**：干净 slug、带版本、无厂商前缀；`api.id` 留 Trae 的 raw config_name（含 `-max`）。模型表在 `index.mjs` 的 `TRAE_CN_KEEP` 里按这个顺序列，Trae 账号目录里没列出的那一条不会出现；若所有条目都未命中，则回退为该账号过滤后的原始 `listed` 表。
- **显示名**：模型名 + 版本/变体，不带厂商前缀和括号；去标点小写后包含公开 id 的字母数字串。
- **上下文**：真实上下文 ≥ 1,000,000 一律写 `limit.context = 1_000_000`（显示 1M），不写上下文 tag；< 1,000,000 保留真实值并写 `tag = Math.round(context / 1000) + "K"`；未知不写 `limit`、不写 tag、不猜。
- **请求别名**：公开 id、raw config_name、raw `-max` id（大小写不敏感）都映到同一个上游内部 id；转发前换成 raw（有 `-max` 双胞胎时用 `-max`）。
- **回显**：只处理 2xx 的 JSON / SSE 响应（含 201/202），只改写其中已存在的字符串 `model` 字段（顶层、`message.model`、`response.model`）——命中公开表时改为对应公开 id，否则（含 Trae Global）写本次请求的模型 id；不新增字段，非 2xx、`[DONE]` 与其它 `content-type` 原样透传。
- **Trae Global**：模型表与行为照原实现，不做精简与改名。

## 插件选项

Trae CN 在供应商编辑器的 **插件选项（Plugin options）** 中提供两个开关，默认都开启：

| 选项 | 默认 | 说明 |
|---|---|---|
| `agent_v5` | 开 | 每个请求先走 Trae CN 的 v5 通道；关闭后先走旧 `llm_utils_chat`（v5 总拒绝时可少试一次） |
| `agent_v3` | 开 | 对话被 4011 拒绝时改走 `create_agent_task` 智能体任务；关闭后直接返回 4011 |

其余可调项为 magpie 进程的环境变量（修改后重启 magpie 生效）：

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `MAGPIE_TRAE_V5_INPUT_TOKENS` | `180000` | v5 路径 prompt token 预算（同上口径） |
| `MAGPIE_TRAE_ASK_TRIES` | `3` | 未得到回答的失败（网络错误、网关 502/503/504、首包超时）最多尝试次数（≥ 1；1 关闭重试） |
| `MAGPIE_TRAE_STREAM_HEAD_MS` | `300000` | 等流式首个事件的超时（毫秒；`0` 关掉） |
| `MAGPIE_TRAE_STREAM_IDLE_MS` | `120000` | 流开始后两段事件之间允许的最长静默（毫秒；`0` 关掉） |
| `MAGPIE_TRAE_V5_STALL_MS` | `120000` | v5 无进展超时（毫秒） |
| `MAGPIE_TRAE_DEBUG` | 空（关） | `1` 时把每次对话请求的 URL 与去内容的形状摘要写到 stderr（`app.log`）；不写请求头与令牌 |
| `TRAE_USAGE_API_HOST` | 站点默认结算 host | 覆盖结算查询 host（一般不用） |
| `MAGPIE_TRAE_SESSION_SALT` | `~/.config/magpie/trae-session-salt` | 会话盐文件路径；文件不存在时自建，坏文件会被忽略 |

## 额度说明

- 消费者账号的额度按 Credits 窗口返回：`used` / `limit` / `runsOut` / `runsOutAt`；企业席位读控制台用量；Trae Global 为美元账单。
- `outlasts` 是「最早到期那批之后仍然有效的积分」，窗口里只在 `round(outlasts) > 0` 时出现，算法 `max(0, min(dated − lapsing, limit − used))`：`dated` 是有可读截止时间、仍有余额、未到期包的剩余之和；`lapsing` 是最早到期那批的剩余；**没有截止时间的包不计入**，`runsOutAt` 也只看有截止时间的包。
- 额度用尽返回 429（Trae 业务码 4008）；同日积分页已空时错误里带 `resets_at`（下一个北京时间 0 点）。
- Trae CN 每日签到按设备算：插件会自动调用 `status` → `claim` → `status`，可能实际领取积分；同一台机器一天只有第一个签到的账号能拿到，其余账号得到「本设备今日不可签 / 已签」（不是失败）。Trae Global 无每日签到。
- 积分过期后不会退回。登录凭据只由 magpie 自己的配置目录保存；插件对本地 Trae CN 客户端配置的只读访问仅用于签到设备对齐，详见[本地客户端读取与隐私](#本地客户端读取与隐私)。

## 测试

以下命令均在插件根目录运行。测试为离线执行，不联网、不读取真实凭据：

```sh
npm test         # node --test：离线测试
npm run check    # 形状 / 规则 / 文档事实检查，输出 CHECK_OK
npm run doctor   # 离线只读体检，输出 JSON
npm run probe    # 默认 dry-run；加 --live 才访问本机 magpie 的只读探测端口
```

## 已知限制

- 公开表是手写的，Trae 新出模型不会自动出现在表里；需要人工核对 `TRAE_CN_KEEP` 与目录是否对得上（见 [CHANGELOG.md](CHANGELOG.md)）。
- Trae CN 的 v5 与 agent task 通道都可能被上游 `4011` 限流或拒绝；插件按 `agent_v5` → `agent_v3` 自动回退，两者都拒绝时返回最后一次错误。不同账号、模型或工具组合的表现可能不同。
- `create_agent_task` 的 `user_input` 有 256 KiB 上限（上游超限时返回 403/4011）；超过约 120 KB 对话文本时插件不再发送该任务，而把 `llm_utils_chat` 的 4011 转成 `400 context_length_exceeded`，提示客户端压缩上下文。
- 若某个入口代理会把响应的 `model` 统一写成请求的字符串，则回显归一在该入口看不出差别；其行为由 `tests/` 的离线断言和 `index.mjs` 证明。
- 企业席位、付费套餐的模型可见性按控制台接口的形状实现，未在全部套餐上验证。登录 URL 已按官方 3.4.46 使用 `auth_from=trae` 与 PKCE；若登录页提示“此账户存在风险，请联系 … 查询”，这是 Trae 账号侧风控处置，需按提示联系官方处理，插件无法绕过账号级限制。
- 协议、端点与业务码可能随 Trae 客户端升级变化（完整列表见 [ERROR-CODES.md](ERROR-CODES.md) 与 [docs/protocol.md](docs/protocol.md)）。
- 本仓库的发布验证以离线测试为主；离线校验结果不能替代真实账号验证，不同账号、企业席位或模型组合的表现可能不同。反馈问题时请附上 `MAGPIE_TRAE_DEBUG=1` 的日志（日志不包含请求头与令牌）。

## 版本说明

- **`0.2.114-nas.20261230-r5`（本版）**：按官方 Trae CN 3.4.46 更新浏览器登录：`auth_from=trae`、PKCE `code_challenge` / `S256`、`loginScope=toc`、`doubao_passport=1`、`plugin_version=2.3.127174`、`x_app_version=3.4.46`；回调支持 `authCodeInfo`，新增 `AuthCode + CodeVerifier` → `/trae/api/v3/oauth/ExchangeToken` → `/cloudide/api/v3/trae/GetUserInfo` 流程，并保留旧回调兼容。
- **`0.2.114-nas.20261230-r4`**：合并 `magpie-community/plugins` `packages/trae` 0.2.114 运行时（v5 首通道、agent task 4011 回退、工具槽位补齐、256 KiB 上限保护、v5 上下文续接与 `ToolSearch`/`DeferExecuteTool` 修复）；保留本仓库的公开模型表、回显归一、抗风控请求头、登录方式和图标。删除已被取代的 `agentv5.mjs` / `agent_template.json` 与旧测试。
- **`0.2.93-nas.20261230-r2`**：恢复 `magpie.icon`（`assets/trae-icon.png` 的 `data:image/png;base64`），安装后 magpie 插件行与供应商显示 Trae 图标，与 magpie-eggs 目录图标一致；运行时代码与 r1 相同（create_agent_task 通道与客户端工具回路）。
- **`0.2.93-nas.20261230-r1`**：Trae CN 对话改走 `create_agent_task`（旧 v5 被 4011 `access_rejected [U002]` 拒绝后的主路径），客户端工具经 `ToolSearch` → `DeferExecuteTool` 回传为 OpenAI `tool_calls`，`Read` / `Glob` 归属与名字、参数别名对齐客户端声明。
- **`0.2.93-nas.20261226-r2`**：从清单移除 `magpie.icon` 恢复 magpie 默认插件图标；运行时代码与 r1 相同。本版同时整理公开文档与元数据，补充第三方许可声明。
- **`0.2.93-nas.20261226-r1`**：带 Trae CN 22 条公开模型表、回显归一、agent-v3 任务通道（含图片上传、按 `task.session_id` 计费）、v5 generate 第三通道（含 `ToolSearch`/`DeferExecuteTool` 内部加载器续跑）、4011 长拒绝识别、有限重试与流超时、`outlasts` 等额度修正；保留 0.2.71 的浏览器登录与抗风控请求头。
- **明确不提供**：`auth.import` / `auth.same` 登录入口；新登录 15/64 设备（仍为 16 位 + 32 hex，`chatDevice()` 的 15/64 仅用于对话侧）。
- 详细逐版本记录见 [CHANGELOG.md](CHANGELOG.md)，来源与许可见 [NOTICE.md](NOTICE.md) / [PROVENANCE.md](PROVENANCE.md)。

## 目录结构

| 路径 | 内容 |
|---|---|
| `index.mjs` | 插件主体：钩子、登录、模型列表、对话转发、credits/outlasts、checkin、公开模型表、回显归一、抗风控 `ideHeaders` |
| `agentv3.mjs` | Trae CN agent-v3 任务（`create_agent_task`）：请求体 AES-256-GCM 加密、工具声明与槽位补齐、图片上传、SSE 事件转 parts |
| `v5bridge.mjs` | Trae CN v5 generate 主通道：AES-256-GCM 密封体、`ToolSearch` → `DeferExecuteTool` 工具回路、上下文续接与 SSE 事件 |
| `v5template.json` | v5 请求的官方 run_context 模板 |
| `opencode.mjs` / `opencode2.mjs` | OpenCode 1.x / 2.x 入口 |
| `assets/icon.svg` | README 顶部 LOGO 图（仅文档展示） |
| `assets/trae-icon.png` | 官方 Trae 应用图标（512×512）：`magpie.icon`（data URI，安装后 magpie 插件行显示）与 `registry-entry.json` 的 `icon`（插件目录展示） |
| `docs/protocol.md` | 端点、模型列表、错误码与 credits 规则 |
| `scripts/` | `check.mjs`、`doctor.mjs`、`probe-live.mjs` |
| `tests/` | 离线测试（公开表、上下文、回显、credits/outlasts、v5 通道、登录与请求头兼容回归） |
| `README.upstream.md` | 来源 0.2.93 README 原样存档 |

## 许可

MIT，见 [LICENSE](LICENSE)。来源与致谢见 [NOTICE.md](NOTICE.md) 与 [PROVENANCE.md](PROVENANCE.md)。
