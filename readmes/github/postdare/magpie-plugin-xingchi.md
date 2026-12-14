# magpie-plugin-xingchi

星驰 API 网关（<https://api.xingchiapi.com>）的 magpie / OpenCode 供应商插件。

网关是 OpenAI Responses 兼容的编程客户端网关，只放行已知的编程客户端；插件负责
三件网关特有的事：**User-Agent 白名单**、**Responses 协议改写**和**单会话轮次上限**。

## 安装

```sh
magpie plugin add postdare/magpie-plugin-xingchi   # 从 GitHub 装
magpie plugin login xingchi                        # 输入 sk-… key
magpie provider test xingchi                       # 冒烟
magpie quota                                       # 看额度
```

也可以把仓库克隆下来就地加载：

```sh
magpie plugin add ./magpie-plugin-xingchi
```

之后模型以 `xingchi/gpt-5.6` 这样的 id 出现。

## 设置页

插件带一个「星驰轮次守护」设置页（Magpie 左侧导航），可调启用、超限处理方式、折叠段写法、阈值、
保留策略与日志。页面保存是**读 → 只改 `turnGuard` → 整体写回**，其他插件选项（`userAgent` /
`baseUrl`）原样保留；命令行改选项的注意事项见「选 UA」一节。

## 每日签到

签到接口在面板 `https://api.xingchiapi.com/api/v1/user/checkin`，鉴权走**网页登录的 JWT**；
拿 API key 去调会被判 `INVALID_TOKEN`（实测）。宿主每个北京日为每个已登录账号调一次
`auth.checkin`，结果显示在账号卡片上。

登录方式：`magpie plugin login xingchi` 选「**Xingchi 网页令牌（可自动签到）**」，填三项：

| 字段 | 说明 |
| --- | --- |
| 网页 access_token | 浏览器登录 `xingchiapi.com` 后，`localStorage.auth_token` |
| refresh_token（可选） | `localStorage.refresh_token`，用于自动续期 |
| API key（必填） | 发网关请求用；签到本身不用它 |

流程：查状态 → 没签就领取；已签或重复领取按已签处理；站点没开签到活动返回 inactive；
面板回 401 时用 refresh_token 续期一次并把新令牌写回账号，续不了就提示重新登录。
只用 API key 登录的账号没有网页令牌，签到直接返回 inactive，不发任何请求。

关闭自动签到（选项是整包覆盖写，按「选 UA」那节的读 → 改 → 写回改）：

```sh
opts=$(magpie plugin list --json | jq -c '.plugins[] | select(.spec | test("magpie-plugin-xingchi")) | .options // {}')
magpie plugin options magpie-plugin-xingchi "$(echo "$opts" | jq -c '.checkinEnabled = false')"
```

没做的：浏览器自动登录（CDP 开窗口登录）、在面板里自动挑/建 API key——这两项要额外依赖和
写面板数据，需要时再加。

## 选 UA

网关按 UA 第一段放行客户端，UA 就是「用哪个客户端身份访问网关」。

> **改插件选项前先看这条**：`magpie plugin options <插件> <json>` 是**整体覆盖写入**，不是
> 合并；无参的 `plugin options` 也不能查询当前值（读用 `magpie plugin list --json`）。
> 直接写 `'{"userAgent":"claude"}'` 会把 `turnGuard` / `baseUrl` 等其他字段一起清掉。
> 正确做法是读 → 改字段 → 整体写回。

```sh
# 读当前选项（spec 的实际取值以这条命令的输出为准）
magpie plugin list --json | jq '.plugins[] | select(.spec | test("magpie-plugin-xingchi")) | .options'

# 只改 userAgent，其余字段原样保留
opts=$(magpie plugin list --json | jq -c '.plugins[] | select(.spec | test("magpie-plugin-xingchi")) | .options // {}')
magpie plugin options magpie-plugin-xingchi "$(echo "$opts" | jq -c '.userAgent = "claude"')"
```

可用预设：`opencode`（默认）、`claude`、`cline`、`cursor`、`omp`、`pi`、`kilo`、`roo`，
也可以直接给完整的 UA 字符串。不选时保留上游 agent 自带的 UA（若在白名单里）。
详见下面的「User-Agent 白名单」。

## 网关限制与本插件的处理

### 1. User-Agent 白名单

网关按 UA 的**第一段**（`/` 之前）判定客户端。实测规则：

- 只看第一段，版本号不参与校验（`opencode/任意版本` 都放行，`zzz/1.0` 被拒）；
- 大小写不敏感（`OPENCODE/1.0` 与 `opencode/1.0` 都放行）；
- 必须是 `<token>/…` 的形式，单独的 `opencode` 被拒。

实测放行的 token：

`claude-cli`、`claude-code`、`opencode`、`omp`、`pi`、`cline`、`cursor`、`trae`、
`qoder`、`minis`、`zcode`、`hermes`、`hermes-agent`、`workbuddy`、
`deepseek-harness`、`kilo-code`、`roo-code`

其余（例如 Bun 默认的 `Bun/1.4.2`）返回 403：

```json
{"error":{"code":"client_not_allowed","message":"本站仅支持编程客户端使用：…"}}
```

网关自报的支持列表（Codex、Kilo、Roo、Copilot、Grok）与实际放行集**不一致**：
`codex_cli_rs`、`kilo`、`roo`、`copilot`、`grok-cli` 实测都被 403 拒绝。

#### 选 UA

UA 就是「用哪个客户端身份访问网关」，所以插件把它做成可选项。下面两条是**整体覆盖**写法的
样子（会清掉其他选项）；要保留 `turnGuard` 等字段，按上面「选 UA」一节的读 → 改 → 写回
写法把 `userAgent` 换成对应值：

```sh
# 预设名（客户端名 + 该客户端的真实版本格式）
magpie plugin options magpie-plugin-xingchi '{"userAgent":"claude"}'

# 或完整的 UA 字符串
magpie plugin options magpie-plugin-xingchi '{"userAgent":"claude-cli/2.1.327 (external, cli)"}'
```

可用预设：

| 预设 | 实际发送的 UA |
| --- | --- |
| `opencode`（默认） | `opencode/2.4.0` |
| `claude` | `claude-cli/2.1.327 (external, cli)` |
| `cline` | `Cline/3.0.74` |
| `cursor` | `Cursor/1.0.3` |
| `omp` | `omp/19.6.0` |
| `pi` | `pi/1.5.2 (darwin; node; arm64)` |
| `kilo` | `kilo-code/7.8.27` |
| `roo` | `Roo-Code/3.0.0` |

每个预设的客户端名和版本号都取自该客户端自己（npm 上的当前版本 /
客户端自己的 UA 构造代码）。**版本要跟着网关的白名单走**：实测 2026-12-14 起
OpenCode 要求 ≥2.0（1.19.6 直接 403），所以默认写 `opencode/2.4.0`。

不选时的行为：

- 上游 agent 自带的 UA 若网关放行就**原样保留**（如 `omp/…`、`Cursor/…`、
  `Cline/…`、`kilo-code/…`、`Roo-Code/…`、`pi/…`）；
- 否则替换成默认的 `opencode/2.4.0`；
- 若选中的 UA 被网关 403 拒绝（`client_not_allowed`），插件自动用默认 UA 重试一次。

网关现在**按"客户端名 + 版本"放行**，实测（同一把 key、同一模型）：

| UA | 结果 |
| --- | --- |
| `opencode/1.19.6` | 403 `client_not_allowed` |
| `opencode/2.0.0` / `2.4.0` / `2.6.1` | 200 |
| `claude-cli/2.1.327 (external, cli)` | 403（网关明说不支持 Claude Code 跨协议） |
| `omp/18.22.2`、`pi/1.5.2`、`Cline/3.0.74`、`Cursor/1.0.3`、`kilo-code/7.8.27`、`Roo-Code/3.0.0` | 200 |

所以 `claude` 预设现在会被拒——选中它也没关系，403 回退会自动换成默认 UA 重试。
插件只在 UA 缺少版本号或客户端名不在白名单、OpenCode 主版本 < 2、或选了 Claude Code
这几种情况下才替换上游 UA。

### 2. Responses 协议

网关实测行为：

| 网关行为 | 插件的改写 |
| --- | --- |
| `previous_response_id` → `previous_response_id is not available for this user` | 删除该字段 |
| `store: true` 无链可用 | 强制 `store: false`，每轮全量回放上下文 |
| `input` 数组里的 `system` / `developer` 角色被丢弃；只发这些角色时上游报 `One of "input" or "previous_response_id" … must be provided` | 提升为 `instructions`；若 input 里只剩 system，则降级成一条 user 消息 |

`chat/completions` 形态的请求体（含 `messages`）不做协议改写，只参与下面的轮次折叠。

### 3. 单会话轮次上限（100 轮）

网关对单个会话的模型回复轮数有硬上限，满 100 轮直接回
`HTTP 400：当前会话模型已回复 100 轮`。客户端自带的压缩只按 token 阈值触发，
工具密集的长任务往往先撞上轮数红线。

> 实测（2026-12-11，`gpt-6.1-sol`）：网关的触发条件**同时取决于 user 消息条数与模型块数**，
> 规则不完全透明。观测样本：
>
> | 请求体 | 结果 |
> | --- | --- |
> | 101 条 user + 100 个模型块（每块一条 user 分隔） | 400（报 100 轮） |
> | 100 条 user + 99 个模型块 | 放行 |
> | **1 条 user + 100 个模型块**（块间只有 `function_call_output`） | **放行** |
> | 1 条 user + 110 / 130 / 150 个模型块 | 400（都报 105 轮） |
> | 150 条 user + 0 个模型块 | 放行 |
> | 150 条连续 assistant 消息 + 1 条 user（算 1 个块） | 放行 |
> | 100 个模型块 + 每 2 / 4 块一条 user（51 / 26 条 user） | 放行 |
>
> - 模型块 = 一段连续的 `reasoning` / `function_call` / assistant 消息；一轮里 3 个模型项仍算一块，
>   只有 `reasoning` 的块、只有工具调用的块也算一块。连续 assistant 消息算一块。
> - 计数按请求体**无状态**计算（先发 100 块被拒，紧接着发小请求体照常通过）。
> - 原文里的轮数**不等于请求体里的块数**（110 / 120 / 150 块都报 105 轮）。插件的匹配不写死
>   100，`已回复 N 轮` 任意 N 都认。
> - 原文：`当前会话模型已回复 100 轮，达到上限。Codex 请输入 /compact 压缩上下文后继续，
>   或输入 /new 新开会话；其他客户端请新建对话。This conversation has reached 100 model turns.`
>
> 插件按**模型块**计数、阈值 85：在上面所有被拒样本里块数都 ≥ 100，所以插件总是先于网关折叠，
> 折叠后保留 ≤ 85 块。规则不透明，所以仍然不依赖它精确——数错了有下面的 400 兜底与升级链。

插件在 `auth.loader` 的 `fetch` 里、出网关之前处理，只改**发出去的请求体副本**，
客户端本地历史与会话文件一个字节都不动：

- **主动折叠**：轮数超过 `maxTurns`（默认 85）时，把最早的若干轮折叠成一段结构化摘要
  （全部用户指令、已涉及文件、阶段性结论、最近的工具调用与结果），原样保留最近
  `keepRecentTurns`（默认 30）轮完整工具上下文与初始任务。
- **无损归档（`digest: "lossless"`）**：折叠段不写摘要，原样打包成**一条** user 消息
  （说明头 + 原文 JSON 数组），角色、字段、工具调用与结果一条不丢，只换传输形态；
  图片/文件/音频附件换成 `archived_attachment N` 编号，原件附在后面。再次打包前先展开旧
  归档，不会层层嵌套。代价是 **token 一点不省**（摘要模式省 token 但有损）。
- **固定步长分段**：步长 = `maxTurns - keepRecentTurns`（默认 55），同一段内后续请求的
  折叠前缀逐字节一致，上游 Prompt Cache 仍能命中；折叠后 `prompt_cache_key` 追加
  `-ep<段号>`，避免与旧前缀的缓存条目冲突。
- **配对不破**：切点落在"工具输出之后"，保留段里不会出现调用已折叠、输出还在的孤儿
  `call_id`（这类输出挪进摘要），也不会把未闭合的调用留在保留段。
- **被动兜底**：网关仍回 400 且报文含轮数上限文案时，只保留最近 `emergencyKeepTurns`
  （默认 12）轮紧急折叠并重试一次——阈值没拦住、或会话本来就卡在 100 轮的，直接点
  重试即可复活。
- **升级链**：折叠重试后网关**仍**判超限（网关按会话而不是按请求体计数时，折叠请求体
  无解），或已经没得可折了 → 插件把这次 400 伪装成上下文溢出
  （`code: context_length_exceeded`，message 含 `reduce the length of the messages`）
  交回宿主，由宿主压缩会话后重试。宿主认不出来时用户只看到这条 400（message 里带网关
  原文），不破坏任何状态。
- **同一段历史只交宿主一次**：记录键 = 模型 + 轮数 + 首条 user 文本（不用
  `prompt_cache_key`——插件自己会改写它，宿主也可能不下发）。宿主不认这个错、或压缩没降
  轮数而原样重试时，再交只会空转，此时退回紧急折叠（折叠不了就交回网关的真实 400）。宿主
  真的压缩过（轮数下降）就会换键，可以再交。记录 TTL 30 分钟、上限 500 条，超出淘汰最旧。

Responses（`input`）与 chat completions（`messages`）两种形态都折叠。

#### 走宿主压缩时宿主侧必须配好

升级链与 `onLimit: "compact"` 都依赖宿主把这条错误判成 context overflow 并**真正减少
轮数**。omp 的溢出恢复按 `compaction.methodOrder` 走（默认
`remote, snapcompact, handoff, shake, soft`），其中：

| 方法 | 溢出恢复时能否降轮数 |
| --- | --- |
| `remote` | 对本网关不适用（V2 需 `openai-responses` + `remoteCompaction.v2StreamingEnabled`；V1 `/responses/compact` 限 OpenAI / Codex / Bedrock，自定义网关未验证） |
| `snapcompact` | 自动压缩要求当前模型支持图片输入；本插件的模型是 text-only，会被跳过 |
| `handoff` | 溢出恢复时被跳过（它的请求会复用溢出的输入） |
| `shake` | 只把工具结果/大块替换成 `local://N.log` 引用、删旧推理块——**不降轮数**，按 token 达标就算成功，重试会再次撞 100 轮 |
| `soft` | LLM 摘要，历史换成一条压缩条目，**轮数真的下降** |

所以要让这条路有效，宿主侧把摘要法放在前面，例如：

```yaml
compaction:
  methodOrder: [soft]
```

（`soft` 之外的顺序也可以，但必须保证 `shake` 不是最后一个能跑通的方法。）另外溢出恢复
会**先试 context promotion**：配置了更大上下文的模型时宿主会切模型而不是压缩。

插件没有给 provider 配 `remoteCompaction`：网关是否提供原生压缩端点未经证实，需要网关
原文/文档才能决定。

> 选项是**整包覆盖**写的（见「选 UA」一节的说明）：改 `turnGuard` 要读 → 改 → 整体写回，
> 否则 `userAgent` / `baseUrl` 会被清掉。

```sh
opts=$(magpie plugin list --json | jq -c '.plugins[] | select(.spec | test("magpie-plugin-xingchi")) | .options // {}')

# 开日志 / 调阈值 / 切模式 / 无损归档：都只动 turnGuard
magpie plugin options magpie-plugin-xingchi "$(echo "$opts" | jq -c '.turnGuard = ((.turnGuard // {}) + {log: true})')"
magpie plugin options magpie-plugin-xingchi "$(echo "$opts" | jq -c '.turnGuard = ((.turnGuard // {}) + {maxTurns: 80, keepRecentTurns: 25})')"
magpie plugin options magpie-plugin-xingchi "$(echo "$opts" | jq -c '.turnGuard = ((.turnGuard // {}) + {onLimit: "compact"})')"
magpie plugin options magpie-plugin-xingchi "$(echo "$opts" | jq -c '.turnGuard = ((.turnGuard // {}) + {digest: "lossless"})')"

# 关闭（同样整体写回，保留其他字段）
magpie plugin options magpie-plugin-xingchi "$(echo "$opts" | jq -c '.turnGuard = false')"
```

| 参数 | 默认 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 总开关；`"turnGuard": false` 等价于 `enabled: false` |
| `onLimit` | `"fold"` | `"fold"`：插件自己折叠请求体；`"compact"`：**不折叠**，请求原样发出，网关判超限时把 400 伪装成上下文溢出（`context_length_exceeded`）交回宿主，由宿主执行真正的会话压缩后重试 |
| `digest` | `"summary"` | `"lossless"`：折叠段写成原文 JSON 归档（不丢信息、不省 token），重新打包前先展开旧归档；`"summary"`：启发式摘要（省 token、有损） |
| `mode` | `"checkpoint"` | `"handoff"` 时默认只保留最近 12 轮 |
| `maxTurns` | `85` | 触发折叠的轮数（20–98） |
| `keepRecentTurns` | `30` | 折叠后原样保留的最近轮数（4 – `maxTurns-5`） |
| `emergencyKeepTurns` | `12` | 网关已报超限时紧急折叠保留的轮数 |
| `maxDigestChars` | `18000` | 摘要长度上限（2000–60000） |
| `rotateCacheKey` | `true` | 折叠后轮换 `prompt_cache_key` |
| `log` | `false` | 排查用：**每条路径**都打一行（计数多少轮 / 是否折叠 / 解析失败 / 已关闭 / 未识别形态）。一行都没有 = 请求根本没走插件的 `auth.loader.fetch` |

### 4. 按模型的上游通道（能力实测，不写死）

网关按模型分上游账号池，**池子会变**：

- `/v1/models` 只列出这个账号池现在真能用的模型。清单之外的模型会报
  `Model "x" is not supported by any configured account in this group`。
  插件的 `provider.models` 钩子以这个实时清单为准，静态清单只用来补名字和
  上下文/输出上限。
- **能不能带工具调用，取决于该模型当前被路由到哪个上游账号**，也会变。
  同一个 `gpt-6.1-sol`：某天带工具被拒（`requires Responses for tool calls;
  this account only supports Chat Completions`），另一天又正常。

所以插件登录后**逐个实测**每个模型的工具能力：发一个带 `tools` 且
`tool_choice` 强制调用的小请求，按网关的回答分类：

| 网关回答 | 判定 |
| --- | --- |
| 2xx | 支持工具 |
| 明确说不支持工具（`only supports Chat Completions` 等） | 不支持，`tool_call: false` |
| 限流 / 5xx / 模型不在池子里 / 网络问题 | **没测出来**，保留原值，不当成不支持 |

探测请求带 `stream: true`：网关（至少一次实测）会对非流式请求回
`403 batch_processing_not_allowed`（"仅支持流式交互编程"），不带 stream 会让探测全部失效。

探测用 `tool_choice` 强制调用：只带 `tools` 而不强制时，模型可以走纯文本回答，
网关的通道检查就不会触发（实测 `tool_choice: none` 在不支持工具的通道上也通过，
会误判成支持）。

探测结果按（网关, key, 模型）缓存 6 小时，最多 4 个并发——账号池不会几分钟一变，
不必每次登录都重打一轮。

### 5. 其他已验证事实

- 工具调用：Responses 的 `function_call` / `function_call_output` 与 chat 的
  `tool_calls` / `tool` 角色都正常；`strict: true` 也被接受。
- 推理：`reasoning.effort`（Responses）与 `reasoning_effort`（chat）接受
  `minimal / low / medium / high / xhigh / max`。
- 流式：Responses 返回标准 `response.*` SSE 事件；chat 返回标准 `chat.completion.chunk`。
- 流式要求：实测过一次非流式请求被拒（`403 batch_processing_not_allowed`，「仅支持流式交互
  编程」），但同一脚本下一轮又放行了——规则不稳定。插件的探测一律用 `stream: true`；
  客户端自己的请求仍由宿主决定是否流式。
- 限流：`Upstream rate limit exceeded`、`Service temporarily unavailable`
  是上游账号的配额与抖动，与协议无关；换个模型或过一会儿就好。
- 上下文：实测 gpt-5.6 接受 600k+ token 的输入（网关不截断）。
- 图片模型（`gpt-image-*`）在本账号未开通（`Image generation is not enabled for this
  group`），插件不暴露它们。

## 模型

登录后插件拉网关的**实时清单**（`/v1/models`），只列出这个账号池现在真能用的文本模型；
图片模型（`gpt-image-*`）过滤掉。

静态兜底清单里有 16 个 id 及其上下文/输出上限（取 omp 内置目录里同名 id 的值：
`gpt-5.6-*`、`gpt-6-*` 为 272000/128000，`gpt-6.1-*` 为 500000/128000，目录里没有的
用通用默认 128000/32768），只用来给实时清单补名字和上限。

工具能力由实测决定（见「按模型的上游通道」），不写死在清单里。

## 用量

`/v1/usage` 返回 `{ quota: { limit, used, remaining, unit }, usage: { today, total } }`，
插件把它映射成 magpie 的额度窗口与余额。

## 自行测试

```sh
bun test                                        # 单元：UA 选择、请求体改写、轮次折叠、能力探测分类
XINGCHI_API_KEY=sk-… bun run scripts/smoke.mjs   # 打真实网关
```
