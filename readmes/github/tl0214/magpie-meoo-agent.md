# magpie-meoo-agent

把 [agnetmax/meoo-agent2api](https://github.com/agnetmax/meoo-agent2api) 的 Meoo（秒悟）**Agent OpenAPI** 协议做成 [Magpie](https://usemagpie.ai) / OpenCode 供应商插件：供应商 id 为 `meoo-agent`，模型 id 形如 `meoo-agent/auto`、`meoo-agent/qwen3.7-plus@deep`。

插件把 Magpie 网关转进来的 `/chat/completions` 改写成 Meoo Agent Run（启动 Run → 订阅具名 SSE → 自动回复交互），再把增量还原成 OpenAI 流式 / 非流式响应。

## 功能

- **三种登录方式**
  1. **网页 Cookie 登录（推荐）**：粘贴 meoo.com 的整行 Cookie（需含 `oneday_sid` 与 `login_oneday_ticket`），插件先校验 Cookie，再调 `/api/v1/cli/auth/approve` 自动签出个人 `meoo_ak_` API Key；**同时保存 Cookie 用于每日签到**。
  2. **设备授权登录**：生成 `https://meoo.com/cli/login?session_id=…` 链接，浏览器确认后自动取回个人 AK；**拿不到网页 Cookie，不能签到**。
  3. **个人 API Key**：直接填 `meoo_ak_…`，可选附带 Cookie（用于签到）和项目 `urlId`。拒绝 `meoo_project_service_…`（项目服务 AK）。
- **动态模型目录**：每个账号登录后调用 `GET /open/v1/agent/capabilities`，只保留 `availability=available` 的模型；`speed_tiers` 展开成模型变体（`@fast` / `@standard` / `@deep`）。目录读不到时回退到内置静态列表并标记 `fellBack`。
- **档位 / 模型拆分**：Magpie 变体会把 `模型@档位` 拼进请求的 `model`，插件拆回 `model` + `speed_tier`；也接受请求里的 `reasoning_effort` / `reasoning.effort` / `speed_tier`。
- **会话续接**：`chat.headers` 钩子把 Magpie 的 `sessionID`（网关请求头 `X-Session-Id`）以 `x-meoo-session` 交给 `loader.fetch`，按 `uid|sessionID` 记住 `conversation_id`。同一会话首轮折叠全部 `messages`，后续只发最新一条 `user` 消息。客户端不传会话头时，改用 `system` 前部 + 首条 `user` 前部的指纹做会话键（仅在请求已包含 `assistant`/`tool` 历史时启用，避免新会话首轮误接旧会话）。会话表是进程内 LRU（上限 300 条），宿主重启后第一轮会重新折叠完整历史。
- **超长上下文自动压缩**：首轮折叠后的消息超过单轮上限（默认 100,000 字符，`MEOO_MAX_MESSAGE_CHARS` 可调）时**不再报错**，而是自动压缩到上限内：最新用户消息优先完整保留（本身超长时保留开头与结尾），系统指令截断到配额，历史消息从最近往前保留、更早的省略；开头附带一段「上下文压缩说明」。续接会话时只截短本轮超长消息本身。
- **交互自动回复**：`run.input_required` 的 `confirmation` 自动回 `{decision:"approve"}`；`answers` 优先用 `input_schema` 里的默认值，否则回复「请按你的最佳判断继续」（可用 `MEOO_AUTO_ANSWER` 修改或置空禁用）。
- **项目自动解析与恢复**：每次对话前从项目列表选活跃项目（登录时保存的优先，其次首个未冻结项目，都没有就自动建 `{name:"AI 服务",type:"create-desktop"}`）；运行中遇到项目被冻结 / 被删除会自动切换并重试，并给出解冻提示。
- **事件流鲁棒性**：具名 SSE 增量解析；终态前断线自动重连同一 Run（上限 12 次，指数退避）；429 遵循 `Retry-After`；409 冲突只取消**同一会话自己**遗留的活动 Run 再重试，其他客户端（如网页端）正在跑时给出可读错误；客户端断开时尽力取消上游 Run。
- **用量**：`auth.usage` 读取 `/open/v1/cli-compat/account/points`，显示钱包型「积分」余额（不参与按占比路由），以及「累计消耗」「最早到期」两行纯文本。
- **签到**：`auth.checkin` 调网页 `GET /api/mc/entitlement/init` 领取每日登录积分（北京日，由 Magpie 调度）。今天已领过报 `claimed`（`credit: 0`）以便宿主记录当天时间戳；没有绑定 Cookie 的账号只读核对 `entitlement` / `points`，不能主动领取。
- **错误语义**：401（或上游 `NEED_LOGIN` 等）返回 `401` + `X-Magpie-Sign-In: expired`，让 Magpie 标记账号需要重新登录；其余错误保留上游原话，不把 404 透出给路由（避免被当成「模型不可用」）。

## 安装与使用

```bash
# 本地文件夹就地加载（会重启插件宿主）
magpie plugin add /workspace/magpie-meoo-agent

# 登录（终端会列出三种方式，选 1 粘贴 Cookie 最省事）
magpie plugin login meoo-agent

# 查看账号与模型
magpie plugin
magpie providers

# 自测一次对话（默认模型 / 指定变体）
magpie provider test meoo-agent
magpie provider test meoo-agent "qwen3.7-plus@deep"

# 积分余额
magpie quota

# 让 agent 用这个供应商的模型，例如：
magpie claude meoo-agent/auto
```

在应用里：打开「插件 → 添加插件」，填入本文件夹路径，再到「Meoo 秒悟（创作 Agent）」那一行登录。

### 从浏览器拿 Cookie

meoo.com 登录后打开开发者工具 → Network → 点任意 `meoo.com` 请求 → 复制 Request Headers 里的整行 `Cookie`（至少包含 `oneday_sid=…` 和 `login_oneday_ticket=…`）。Cookie 大约一天过期，签到报「Cookie 已失效（NEED_LOGIN）」时重新用网页 Cookie 登录一次即可。

### 环境变量

| 变量 | 说明 |
| --- | --- |
| `MEOO_BASE` | 上游站点源，默认 `https://meoo.com`；仅用于本地 mock / 测试 |
| `MEOO_AGENT_TIMEOUT_MS` | 单次 Agent 运行超时（毫秒，≥5000），默认 `600000`（10 分钟） |
| `MEOO_AUTO_ANSWER` | `run.input_required(answers)` 的兜底回复；显式置空字符串则遇到交互直接报错 |
| `MEOO_MAX_MESSAGE_CHARS` | 单轮消息字符上限，默认 `100000`（≥2000）；超过时自动压缩上下文而不是报错 |

## 已知限制与上游差异

- **不支持工具调用 / 函数调用**：Meoo Agent 协议没有 `tools`，模型的 `capabilities.toolcall=false`。请求里的 `tools` 字段会被忽略，模型只返回文本；依赖工具循环的 agent 需要自己加提示词或换用其他供应商。
- **不接收采样参数**：`temperature`、`max_tokens` 等会被忽略（`capabilities.temperature=false`）。
- **按积分计费**：响应里的 OpenAI `usage` token 数固定为 0（上游不返回 token 用量），实际消耗看 `magpie quota` 的积分余额；积分不足时由上游报错。
- **图片**：只支持最后一条 user 消息里的公网 `http(s)` 图片 URL（最多 10 张，作为 `attachments` 上传）；`data:` 内嵌图片会折成一句说明文字，`capabilities.input.image=false`。
- **长耗时**：Agent 一次运行通常数十秒到数分钟，默认超时 10 分钟；HTTP 响应本身就是流式的。
- **单轮长度**：首轮完整上下文超过 100,000 字符时会**自动压缩**（保留最新用户消息、系统要点与最近历史），不会直接失败；压缩会丢失较早的历史，若是全新的长对话建议先精简无关上下文。旧版插件会直接报 400，请确认 `magpie plugin add /workspace/magpie-meoo-agent` 加载的是新版本后重启 `magpie serve`。
- **会话状态不落盘**：`conversation_id` 映射保存在插件进程内存（LRU 300），Magpie 重启后新会话第一轮会把完整历史折叠成一条消息发给 Meoo（超长时按上述规则自动压缩）。
- **并发与冲突**：插件 `maxConcurrency=2`。同一 Meoo 项目同一时间只接受一个活动 Run；若网页端或别的客户端正在运行任务，会返回 409 并提示等它结束。插件只会取消同一会话自己遗留的 Run。
- **项目不固定**：每次请求按项目列表选择活跃项目，不会把切换后的项目写回登录快照；登录时想固定项目可在登录提示里填 `urlId`，或之后用 `meoo.com/chat/<urlId>` 链接重新登录。
- **签到依赖网页 Cookie**：设备授权 / 纯 API Key 账号只能只读核对当日是否已到账，无法主动领取。
- **上游协议可能变化**：请求指纹对齐官方 CLI 0.5.9（`X-Meoo-Client: cli`、`X-Meoo-CLI-Version`、`X-Meoo-Request-Id`、`Idempotency-Key`）与网页 Chromium 136 UA；若 Meoo 调整接口，需要更新 `src/constants.mjs` 与 `src/meoo.mjs`。

## 目录结构

```
index.mjs          插件入口：config / auth / provider / chat.headers 钩子
src/constants.mjs  上游地址、路径、请求指纹、档位名
src/util.mjs       字段读取、SSE 解析、消息折叠、OpenAI 响应构造
src/meoo.mjs       上游访问层：错误归类、Cookie、设备授权、控制面
src/projects.mjs   项目缓存、解析与冻结/删除恢复
src/agent.mjs      Agent Run：preflight、启动、SSE 驱动、交互回复、409/断线恢复
src/catalog.mjs    capabilities → Magpie 模型表、静态兜底模型
src/auth.mjs       三种登录方式与账号快照
src/chat.mjs       /chat/completions 翻译层（流式 / 非流式）
src/usage.mjs      积分用量
src/checkin.mjs    每日登录积分
test/              node:test 单元测试 + 本地 mock 端到端测试
```

## 开发与测试

```bash
cd /workspace/magpie-meoo-agent
node --test test/*.test.mjs      # 31 个测试：纯函数 + mock Meoo 端到端（登录/模型/流式/重连/冲突/取消/用量/签到/超长压缩/指纹续接）

# 手工联调：先起 mock（默认 8791 端口），再用 MEOO_BASE 指向它跑真实 Magpie
node test/mock-meoo.mjs
# 另一个终端：
export MEOO_BASE=http://127.0.0.1:8791
magpie plugin add .
printf '1\noneday_sid=mock; login_oneday_ticket=mock\n\n' | magpie plugin login meoo-agent
magpie provider test meoo-agent
magpie quota
```

mock 支持的测试消息：普通、`确认`、`补充`、`断线`、`失败`、`慢`、`拦截`；`GET /__state` 可查看 Run 与会话记录。

## 许可与致谢

- 协议细节与恢复策略来自 [agnetmax/meoo-agent2api](https://github.com/agnetmax/meoo-agent2api)（**AGPL-3.0-only**），本插件是其协议的 JavaScript / Magpie 移植，因此同样以 **AGPL-3.0-only** 发布，见 `LICENSE`。
- 插件钩子契约参考 Magpie 官方文档与社区插件 [shadyrispy/magpie-meoo](https://github.com/shadyrispy/magpie-meoo)。
- 本项目与 Meoo（秒悟）、阿里云及 Magpie 官方均无关联；使用时请遵守上游服务条款。Cookie 与 API Key 由 Magpie 保存在其自己的 `plugin-auth.json`（权限 600），插件不额外落盘凭据、不向第三方发送任何数据。
