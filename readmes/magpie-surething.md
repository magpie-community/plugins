# 智能体 SureThing · magpie 供应商插件

把 **SureThing（[surething.io](https://surething.io)）的一个 agent** 接成 magpie / OpenCode 里的一个模型。

> SureThing 是「业务 agent」平台（agent 在 Gmail / Slack / Notion / 社媒里干活），不是通用大模型 API。
> 它对第三方开放、能产出文字的通道是**每个 agent 一条 HTTPS webhook**：POST 任意内容 → 同步回 `reply`。
> 所以这个插件的一对一关系是：**一条 webhook = 一个模型**；多 agent 就在 magpie 里多贴一条 URL（= 多账号）。

## 装法

```bash
# 本机目录（已装好这台机器上）
"D:\AI\magpie\magpie.exe" plugin add "D:\项目\反代\magpie-surething"

# 或从 GitHub（推到仓库后）
magpie plugin add Johorion/magpie-surething

# 或市场：搜 surething
```

装完打开 magpie 的供应商卡片 **智能体 SureThing**，三种登录方式：

| 方式 | 你要做的 | 说明 |
|---|---|---|
| **打开浏览器自动读取凭证（项目对话 · Free 可用）** ← 推荐 | 在弹出的窗口里登录一次，剩下全自动 | 抓浏览器会话，走**项目对话**（credits 计费）。Free 账号唯一可行的路 |
| **agent webhook（出声要付费计划）** | 在弹出的窗口登录，等它抓 URL | 服务端 `POST /api/agent-webhooks/<id>` 对 Free 回 **402 SUBSCRIPTION_REQUIRED**，只有付费计划能生成 |
| **SureThing agent webhook URL** | 自己去 UI 生成，复制粘贴 | 已经有 URL / 想指定某个 agent |

### 两条通道的实测事实（2026-12-09，Free 账号）

```
# 付费通道：造不出来
POST /api/agent-webhooks/r7se22sow4x2gu58
→ 402 {"error":{"code":"SUBSCRIPTION_REQUIRED","message":"A paid plan is required to create agent webhooks"}}

# 会话通道：能用
POST /api/assistant/stream-v2  {message, conversation_id, client_message_id, file_ids}
→ 202 {"accepted":true,"user_message_id":"msg-t7ez…","assistant_message_id":"msg-k8Qv…"}
GET  /api/projects/<projectId>/messages?limit=8
→ role:"assistant"  text:"<bubble>Pong. I'm here and working.</bubble>"

# 进 magpie 之后
magpie provider test surething
✓ chat  5591 ms · surething-agent
```

会话通道的请求流程：`chat 请求 → POST stream-v2 → 轮询 messages 等 assistant 正文 → 去掉 <bubble>/<suggestions> 等 UI 标签 → 包成 SSE`。每次请求花一次对话的 credits，用 SureThing 自己的对话记忆（不重发历史）。

## 自动获取是怎么做到的

```bash
# 命令行也能单独跑（拿到就自动成为 magpie 的凭据）
node scripts/grab-webhook.mjs | & "D:\AI\magpie\magpie.exe" plugin login surething
```

它起一个**一次性 profile 的独立 Chrome**（不动你日常那个），全程在真实页面上下文里干活：

1. 页面就绪后，带登录态 `fetch /api/projects` → `/api/projects/<id>/agents`（只读 GET）
2. 探到 webhook 资源就直接取 URL；探不到就用**文案驱动点击**兜底：`Add to other tools` → `Generate webhook URL` → 从弹窗里读回 `https://…`
3. 打印那一行 URL，进程退出

实测（2026-12-09，未登录态）：

```
启动受控浏览器：C:\Program Files\Google\Chrome\Application\chrome.exe
等页面就绪：about:blank
等登录：https://surething.io/login?next=%2Fprojects · /api/projects → 401
```

也就是说：**登录这一步只能由人做**（SureThing 只提供浏览器/设备流登录，webhook URL 也只在那个对话框里出现），登录之后的一切脚本自己完成。

参数与环境变量：

| 项 | 作用 |
|---|---|
| `--timeout <秒>` | 等登录的总时长，默认 300 |
| `--profile <目录>` | 复用某个 profile（下次免登录） |
| `--keep-profile` | 跑完不删临时 profile |
| `--url <地址>` | 起始地址，默认 `https://surething.io/projects` |
| `SURETHING_TMP` | 临时 profile 落盘位置，默认 `D:\DevCache\temp`（不写 C 盘） |
| `SURETHING_NO_BROWSER=1` | 关掉浏览器启动（测试 / 调试用） |

## 拿到 webhook URL（一次性，官方界面）

1. 登录 <https://surething.io> → 进入一个项目 → **Agents** 列表
2. 选一个 agent → 点 **Add to other tools**（旁边是 Add to Slack）
3. **Generate webhook URL** → 复制整条 URL

> 官方对它的定性：**URL 就是唯一凭据，当密码对待**。Rotate 会立刻作废旧 URL（在 magpie 里就是一个新账号）；
> Disable 会停掉调用。webhook 只对付费计划开放，每次调用按一条消息扣 credits。
> 文档：<https://surething.io/docs/integrations/agent-webhooks>

## 模型与行为

| 项 | 值 |
|---|---|
| provider id | `surething` |
| 模型 | **一个项目 × 一个档位 = 一条模型**：`surething-<项目>-<档位>`，如 `surething-website-smart`、`surething-influencer-search-ultra` |
| 四档引擎（官方 MODEL 选择器） | `ultra`（Fable 5.2，2× credits）· `smart`（Opus 5.5，默认）· `standard`（Sonnet 5.5，0.5×）· `lite`（GPT-6 Luna，0.05×） |
| 上下文 | 保守声明 32k（webhook 不报告真实窗口） |
| 工具调用 / 图片 | 不支持（`toolcall` / `attachment` 关闭，出现时按 400 说明原因） |
| 并发 | 2（官方限流：单 webhook 10 次/分钟） |
| 额度条 | 只显示一行「由 SureThing 钱包按每次消息扣」，**不写 `used`** —— 没有真实读数时传 0 等于「满额」，智能路由会把这个号排到队首（官方契约：厂商没给 `used` 就不要传） |
| 卡片按钮 | 宿主支持 `cardActions` 时，账号卡片上多一个 **重新读取浏览器凭证**（走 `auth.usage` 的 `actions` + `auth.action`），点一下重开受控 Chrome 并写回新凭据 |

### 消息怎么发过去

- 默认：只发**最后一条 user 文本**。SureThing 侧自己保存对话，重复发历史会让 agent 看到两遍同样的话。
- 供应商卡片上的开关 **附带对话上下文**：打开后把 `system` 与之前的轮次拼成 `[role] 内容` 一起发，适合每个 magpie 会话都要冷启动的场景。
- 回复一次性拿到后包成 SSE 交给宿主（provider 路径永远要求流式）。

### 状态码怎么分流（照 ERROR-CODES 的规矩）

| 上游 | 插件返回 | 含义 |
|---|---|---|
| 200 + `reply` | SSE 正常流 | 拿到回答 |
| 202 | 504 `upstream_timeout` | agent 约 55 秒没做完，结果留在 SureThing 对话里 |
| 401 / 403 / 404 | 401 `session_expired` | URL 被 Rotate / Disable，或在 UI 外被删 |
| 402 | 402 | 计划不含 webhook 或 credits 用尽 |
| 429 | 429 `rate_limited` | 超过 10 次/分钟，透传 `Retry-After` |
| 5xx | 503 `upstream_unavailable` | 上游抖动，可换号重试 |

## 局限（先读再决定要不要用）

**它不是「一个模型」，是一个业务 agent 的对话框。** 下面每一条都是实测出来的，不是保守估计。

### 1 · 不是 chat 模型

| 事实 | 后果 |
|---|---|
| `tool_call: false` | agent 发不出工具调用。你在 Claude Code / Codex 里让它改文件，它只能**用文字告诉你改什么**，不会真的动手 |
| `attachment: false` | 图片 / PDF / 文件一律 400。它只吃文本 |
| 每次请求 = 给 agent 发一条**消息** | agent 会自己规划、跑步骤、调它自己的工具（Gmail、Slack、浏览器…），这些**你控制不了也看不到中间过程**，只拿得到最后的 `<bubble>` 正文 |
| 回复是 agent 写的「话」 | 它可能拒绝、跑偏、去查资料、或者干脆说「我做了」（实际在它那边做了）—— 这是 agent 行为，不是模型补全 |

### 2 · 上下文很短（最要命的一条）

```
magpie 侧：agents 发来的 system + 历史 + 工具说明 —— 全部丢弃
实际发过去：只有最后一条 user 文本
SureThing 侧：它自己的对话记忆（cell_memory），不是你的 token 窗口
```

- **默认只发最后一条 user 消息**，前面的 system 提示、工具定义、多轮历史都不传。你的 agent 以为自己有 32k 上下文，实际上对面只收到一个礼节性的短句
- 打开插件选项 **附带对话上下文** 也只是把 `[system] …` + 前几轮拼成一段文本一次性发过去；它不是真正的多轮上下文，长对话会直接糊成一大段
- **不要用它写长代码、改大文件、做多步推理**。超过一两千字的需求，agent 只会看到开头和结尾
- 每个**项目**有自己的对话记忆：`surething-code-*` 和 `surething-writing-*` 是两套完全独立的记忆，互相不知道对方聊过什么

### 3 · 慢，而且没有真流式

- 上游是 `202 accepted` + 轮询 `messages`，**一次性拿到全文再包成 SSE** —— 首字延迟 = 总耗时
- 实测一次 4.6–6 秒（简单问题）；agent 多跑几步就到 20–60 秒；**150 秒没正文就 504**
- 10 分钟一次的「自动刷新积分」会开一个受控 Chrome，约 25 秒（不花 credits，但占你一个窗口）

### 4 · 没有 token 用量

- 回复里没有 prompt / completion tokens，magpie 的用量统计对这个 provider 是**空的**
- 上下文窗口是**保守声明**的 32k（上游根本不上报），别拿它当真
- 唯一能读到的是「最近一次实际用的引擎」（`claude-opus-5-5` / `model_tier`）

### 5 · 反代层的脆弱点（用浏览器会话这条路）

| 依赖 | 会怎么坏 |
|---|---|
| 浏览器 cookie（`__Secure-better-auth.session_token`） | 过期就 401，得重连一次（卡片按钮，10 秒，不用输密码） |
| 内部端点 `/api/assistant/stream-v2`、`/api/projects/<id>/messages` | 是**网页内部接口**，不是公开 API；SureThing 一改版就断，需要重新逆 |
| 余额从项目页 DOM 里读 | 界面一改文案/结构，「积分」就读不到（目前靠 `1,115 credits` 这个正则） |
| 项目列表 / 工作区 | 一个 cookie 只对应一个工作区。你两个账号就是两个工作区，**项目不共享**，余额共享 |
| 模拟官方客户端 | 用的是你自己的账号和你自己的 cookie，但上游随时可能对「非官方调用」加风控（限流、掉登录） |

### 6 · 账号与计费

- **webhook 通道要付费计划**：`POST /api/agent-webhooks/<id>` 对 Free 账号回 `402 SUBSCRIPTION_REQUIRED`
- **会话通道花 credits**：每条消息按档位扣（`ultra` 2× / `smart` 1× / `standard` 0.5× / `lite` 0.05×），agent 多跑几步会按实际消耗扣更多
- 你在 SureThing 网页里自己发的消息也扣同一个钱包，magpie 这边**不知道**，余额会偏，点「刷新积分」才对得上
- 并发压到 2：官方对单 webhook 是 10 次/分钟，会话通道也不适合并发压测

### 7 · 什么时候**别**用它

- 写代码 / 重构 → 直接用 Claude Code、Codex，或任何真模型 API
- 长文档摘要、多轮深聊 → 上下文一断就废
- 需要工具调用的自动化 → 它不给 tool_call
- 要精确 token 计费 / 上下文控制 → 上游什么都不上报

**它适合的场景**：让 SureThing 里那些「已经会做事」的 agent（找客户、发邮件、盯竞品、出日报）能被 magpie 当成一个可选模型调一下，或者在一个统一入口里问它一句业务问题。仅此而已。

## 本地开发

```bash
node scripts/check.mjs     # 契约自查（退出码 0 才算过）
node scripts/check-ua.mjs  # 出站 UA
node --test                # 语义测试
node scripts/score.mjs     # 自评

# 端到端：登录一条（形状合法的）webhook 后，让 magpie 真发一次
magpie plugin login surething
magpie provider test surething
magpie plugin logout surething
```

### 两个按官方契约定的实现细节（踩过才知道）

1. **`type: "api"` 的登录方式故意不写 `authorize`。** 官方文档写明「api 型没有格式校验那一层」，实测 magpie 调 `authorize(inputs)` 时传的是 `{}` —— 用户粘进来的 URL 由宿主在 authorize 之外保存。写了 authorize 只会让登录永远失败。所以校验放在 `loader` 的第一次真实请求上：形状不对回 400 + 一句「怎么拿对的 URL」。
2. **额度窗口不写 `used`。** SureThing 的 webhook 不回用量，写 0 会被当成满额，智能路由把这个号排到队首。只给 `display`，magpie 按「从未读到用量」权衡。

## 许可

MIT（见 [LICENSE](./LICENSE)）。本插件与 SureThing（Super Intent, Inc.）无隶属关系，只是把它公开的 agent webhook 接进 magpie。
