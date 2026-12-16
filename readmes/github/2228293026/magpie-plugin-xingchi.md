# magpie-plugin-xingchi

星驰 API 网关（<https://api.xingchiapi.com>）的 magpie / OpenCode 供应商插件。

网关是 OpenAI Responses 兼容的编程客户端网关，只放行已知的编程客户端；插件负责
三件网关特有的事：**User-Agent 白名单**、**Responses 协议改写**和**每日签到**。

## 安装

```sh
magpie plugin add postdare/magpie-plugin-xingchi   # 从 GitHub 装
magpie plugin login xingchi                        # 选一种登录方式
magpie provider test xingchi                       # 冒烟
magpie quota                                       # 看额度
```

也可以把仓库克隆下来就地加载：

```sh
magpie plugin add ./magpie-plugin-xingchi
```

之后模型以 `xingchi/gpt-5.6` 这样的 id 出现。

## 三种登录方式

`magpie plugin login xingchi` 会让你选：

| 方式 | 怎么填 | 能用模型 | 能自动签到 |
| --- | --- | --- | --- |
| **Xingchi 浏览器登录** | 点一下，在弹出的浏览器里登录 | ✅ | ✅ |
| **Xingchi API key** | `sk-…` | ✅ | ❌ |
| **Xingchi 网页令牌** | 浏览器里的 `access_token` | ✅ | ✅ |

### 浏览器登录（有桌面环境时推荐）

选「Xingchi 浏览器登录」后，插件会起一个独立的 Chrome / Edge 窗口并打开
<https://xingchiapi.com/login>。你在那个窗口里正常登录（邮箱密码 + Turnstile，
或者 linux.do / GitHub 第三方登录都行），**登录完插件自动接手**，不用复制任何东西。

插件做的是：给浏览器开一个调试端口，用 CDP 读页面里的
`localStorage.auth_token` / `refresh_token`，再从面板已绑定分组的 key 中挑一把供网关用。
整个过程不需要你的密码，也不会默认新建或改绑 key。

每次登录都会创建全新的独立浏览器 profile，存放在以下目录的 `login-*` 子目录中：

| 平台 | 路径 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\magpie\xingchi-browser` |
| macOS / Linux | `~/.config/magpie/xingchi-browser` |

每次都需要在新窗口里登录或选择账号，避免添加账号时自动接收上次的登录状态。
窗口关闭后会尝试删除本次临时 profile；旧版本留下的 profile 不会被复用。
已添加到 Magpie 的账号凭据仍各自保存，不受临时 profile 清理影响。可以用环境变量改：

- `XINGCHI_BROWSER` —— 指定浏览器可执行文件（默认自动找 Chrome / Edge）
- `XINGCHI_PROFILE` —— 指定临时 profile 的父目录，每次登录仍创建新的 `login-*` 子目录

`XINGCHI_BROWSER` 必须指向运行 Magpie 的同一台机器上安装的浏览器，不能指向桌面电脑上的浏览器。

### 服务器 / Docker / 无桌面环境登录

无桌面环境请选择登录方式中的 **Xingchi 网页令牌**。`magpie plugin login xingchi 3` 可直接选择该方式；
在任意已登录星驰的浏览器控制台执行以下命令，复制结果并粘贴到令牌输入框：

```js
copy(JSON.stringify({
  access_token: localStorage.getItem("auth_token"),
  refresh_token: localStorage.getItem("refresh_token"),
}))
```

若使用 Magpie Web UI，可直接选择 **Xingchi 网页令牌（服务器/Docker 可用，无需浏览器，可自动签到）**。
API key 登录仍可调用模型，但不能访问需要网页登录 JWT 的签到、专属额度和抽奖接口。

浏览器登录报错 `Chrome or Edge was not found` 时，使用上述网页令牌方式。不要把远程电脑上的浏览器路径填入服务器的 `XINGCHI_BROWSER`。

### 为什么签到不能只靠 API key

签到接口在面板的 `/api/v1/user/checkin` 下，鉴权走的是**网页登录的 JWT**，
不是 API key（拿 API key 去调会被判成 `INVALID_TOKEN`）。而面板登录被
Cloudflare Turnstile 挡着，程序化提交会被拒（`turnstile verification failed`），
所以要么用真浏览器登录（上面的浏览器登录），要么手动复制一次令牌（网页令牌方式）。

### API key 必须绑定分组

面板里的 API key 必须挂在一个分组（group）上，否则网关直接回 403：

```
{"error":{"message":"API Key is not assigned to any group and cannot be used.
 Please contact the administrator to assign it to a group.","type":"permission_error"}}
```

默认情况下，插件只会复用已绑定分组的 key；不会自动创建 key、改绑未分组的 key 或扫描后为每个分组建 key。
如果账号没有已绑定分组的 key，请先到星驰面板创建并绑定，再登录。

只有显式启用 `autoProvisionKeys` 后，插件才会按旧行为创建/改绑所需 key；这会修改面板账号：

1. 先看面板里现有的 key，**只挑已经绑定分组的**；
2. 没有的话，从 `/api/v1/groups/available` 取一个可用分组；
3. 如果有一把插件自己建的（名字是 `magpie`）没绑分组，给它补上分组；
4. 都没有就新建一把，**并且带上 `group_id`**。

### 多账号

同一个供应商可以登录多个账号，每个账号单独记一套凭据：

```sh
magpie plugin login xingchi   # 再来一次，用另一个账号登录
```

插件会把面板里的邮箱作为账号标识（`accountId`）交给 magpie，所以不同邮箱的
登录会被存成不同账号，在供应商页和路由组里可以分别选、分别签到、分别看额度。
用同一个邮箱重复登录则是替换掉原账号。

### 专属额度

通过「Xingchi 浏览器登录」或「Xingchi 网页令牌」登录后，可在账号用量卡片查看专属额度。只用 API key 登录的账号无法读取专属额度。

### 每日签到

签到走 magpie 的 `auth.checkin` 钩子：开了签到开关后，magpie 每个北京日为每个
已登录账号调一次，结果显示在账号的用量卡片和设置里。

**取令牌**：先在浏览器登录 <https://xingchiapi.com/dashboard>，然后在控制台执行

```js
copy(JSON.stringify({
  access_token: localStorage.getItem("auth_token"),
  refresh_token: localStorage.getItem("refresh_token"),
}))
```

把复制到的 JSON 整块粘进「网页 access_token」那一栏即可；`refresh_token` 会
一并带出来（留空也能签，只是会话过期后要重新登录）。API key 那栏可以留空，
插件会从面板已存在且已绑定分组的 key 中挑选；默认不会替账号新建 key。

```sh
magpie plugin login xingchi   # 选「Xingchi 网页令牌」
```

之后：

```sh
magpie quota        # 额度窗口上会多一个「每日签到」条目
```

面板接口实测：

| 接口 | 返回 |
| --- | --- |
| `GET /api/v1/user/checkin` | `{ enabled, claimed_today, amount, total_count, total_amount }` |
| `POST /api/v1/user/checkin` | `{ status: { … }, amount }` |
| 重复领取 | `{ code, message, reason: "CHECKIN_ALREADY_CLAIMED" }` |

插件把结果映射成 magpie 的签到语义：

| 面板状态 | outcome |
| --- | --- |
| `enabled: false` | `inactive`（站点没开签到活动） |
| `claimed_today: true` | `done`（今天已签，带累计次数） |
| 领取成功 | `claimed`（带 `credit` 额度与 `streak` 累计次数） |
| `CHECKIN_ALREADY_CLAIMED` | `done` |
| 会话过期且 refresh_token 也失效 | `failed`（提示重新登录） |

会话过期时插件会用 `refresh_token` 调 `POST /api/v1/auth/refresh` 换一张新令牌，
并把它写回账号，所以正常情况下不会中途掉线。浏览器登录的账号还挂了 magpie 的
`auth.refresh` 钩子：令牌快过期时 magpie 会主动续期并写回。

### 转盘抽奖 + 开盲盒

星驰面板还有转盘抽奖和开盲盒：每消耗 500 额度得 1 次抽奖机会，每周一 0 点
（北京时间）清零，不抽就浪费；转盘每次 5% 概率给「盲盒次数+1」。

插件**按消耗驱动、且不连抽**：

- 账号累计消费增长时检查新机会；已确认的剩余票和盲盒继续作为待办处理。
  没有新消费或待办时使用缓存，每 30 分钟最多刷新一次显示状态；刷新发现的次数也会加入待办。
- 每次最多做一个动作（开一个盒 / 抽一次），**因新消费触发**时两次之间至少间隔
  **2 小时**。
- 已经确认存在的剩余票/盒是待办，用 **3 分钟**短间隔尽快清空，避免拖到周一清零前抽不完。
- 面板「约 2 分钟后计入」：消费后立刻查可能还没发新票，没抽到时最多再确认一轮，
  之后才把消费记下不再追（多半是订阅计费不计入抽奖）。
- 状态落在 `xingchi-lottery-gate.json`，进程重启也不会同一秒连抽；多账号各记各的。
- 同账号的并发请求串行处理，多账号共享状态读取并原子保存；网络失败保留待办和消费检查点。
- 抽奖与面板额度读取、令牌续期共用 3 秒预算，抽奖超时仍返回已读取的额度。

账号用量卡片显示「可抽 N 次 · 待开盲盒 M 个」，抽完显示「本周已抽完（共 N 次）」。

面板接口：

| 接口 | 返回 |
| --- | --- |
| `GET /api/v1/lottery` | `{ enabled, available_tickets, available_blind_boxes, daily_limit, draws_today, reset_at, prizes, recent_draws }` |
| `POST /api/v1/lottery/draw` | `{ prize_kind, prize_amount, available_tickets, available_blind_boxes, … }` |
| `GET /api/v1/lottery/blind-box` | `{ enabled, available, prizes, wheel_chance, reset_at }` |
| `POST /api/v1/lottery/blind-box/open` | `{ prize_kind, prize_amount, available }` |

奖品种类 `prize_kind`：`balance`（余额）、`dedicated`（专属额度）、`blind_box`
（盲盒次数+1）。错误码：`LOTTERY_NO_TICKET` / `LOTTERY_DAILY_LIMIT` /
`LOTTERY_BUSY`（自动退避重试）/ `BLIND_BOX_NO_CHANCE`。抽奖失败不影响额度展示。

## 选 UA

网关按 UA 第一段放行客户端，UA 就是「用哪个客户端身份访问网关」：

```sh
magpie plugin options magpie-plugin-xingchi '{"userAgent":"claude"}'
```

可用预设：`opencode`（默认）、`claude`、`cline`、`cursor`、`omp`、`pi`、`kilo`、`roo`，
也可以直接给完整的 UA 字符串。不选时保留上游 agent 自带的 UA（若在白名单里）。
详见下面的「User-Agent 白名单」。

## 网关限制与本插件的处理

### 1. User-Agent 白名单

网关按 UA 判定客户端，并对 Codex 和 OpenCode 检查最低版本。实测规则：

- Codex CLI 需 `>= 0.150`，OpenCode 需 `>= 2.0`；
- 大小写不敏感（`OPENCODE/1.0` 与 `opencode/1.0` 都放行）；
- 必须是 `<token>/…` 的形式，单独的 `opencode` 被拒。

星驰当前提示支持 Codex Desktop / Codex CLI（CLI 版本需 `>= 0.150`），以及 OpenCode
（需 `>= 2.0`）。Codex CLI 的请求标识使用 `codex_cli_rs/<版本>`，插件会保留该 UA。

已确认的客户端 token：

`claude-cli`、`claude-code`、`codex_cli_rs`、`opencode`、`omp`、`pi`、`cline`、`cursor`、`trae`、
`qoder`、`minis`、`zcode`、`hermes`、`hermes-agent`、`workbuddy`、
`deepseek-harness`、`kilo-code`、`roo-code`

其余（例如 Bun 默认的 `Bun/1.4.2`）返回 403：

```json
{"error":{"code":"client_not_allowed","message":"本站仅支持编程客户端使用：…"}}
```

#### 选 UA

UA 就是「用哪个客户端身份访问网关」，所以插件把它做成可选项：

```sh
# 预设名（客户端名 + 该客户端的真实版本格式）
magpie plugin options magpie-plugin-xingchi '{"userAgent":"claude"}'

# 或完整的 UA 字符串
magpie plugin options magpie-plugin-xingchi '{"userAgent":"claude-cli/2.1.327 (external, cli)"}'

# Codex CLI（下面的版本号应和本机 `codex --version` 一致）
magpie plugin options magpie-plugin-xingchi '{"userAgent":"codex_cli_rs/0.178.0"}'
```

可用预设：

| 预设 | 实际发送的 UA |
| --- | --- |
| `opencode`（默认） | `opencode/2.5.0` |
| `claude` | `claude-cli/2.1.327 (external, cli)` |
| `cline` | `Cline/3.0.74` |
| `cursor` | `Cursor/1.0.3` |
| `omp` | `omp/18.22.2` |
| `pi` | `pi/1.5.2 (darwin; node; arm64)` |
| `kilo` | `kilo-code/7.8.27` |
| `roo` | `Roo-Code/3.0.0` |

其他预设的客户端名和版本格式来自各客户端自己的 UA 构造方式。当前本机 Codex CLI 为
`0.178.0`，可按 `codex --version` 的结果填写实际版本。

不选时的行为：

- 上游 agent 自带的 UA 若在白名单里就**原样保留**（例如 Claude Code 的
  `claude-cli/2.1.327 (external, cli)` 或 Codex CLI 的 `codex_cli_rs/0.178.0`），网关看到的仍是真实客户端；
- 否则替换成默认的 `opencode/2.5.0`，满足网关要求的最低版本；
- 若选中的 UA 被网关 403 拒绝（`client_not_allowed`），插件自动用默认 UA 重试一次。
- 若网关明确说明不支持无头批处理，插件不会换客户端身份重试；需改用其允许的交互式客户端。
- 所有 `gpt-*` 和 `codex-*` 模型的请求与工具能力探测统一保留入站 Codex CLI UA；没有可识别的 Codex UA 时使用当前最新版 `codex_cli_rs/0.178.0`。这些路径不受 `userAgent` 覆盖影响，也不会回退成 OpenCode。GPT-6.2 Sol 在 2026-12-15 开始拒绝旧默认客户端身份。

#### 默认 UA 会被单独拉黑

白名单和版本号都满足，不等于放行：上游会按具体 UA 字符串拦截。2026-12-14 实测同一个
`gpt-6.3-astra` 请求，只改 UA：

| UA | 结果 |
| --- | --- |
| `opencode/2.4.5`（当时的默认值） | 403「仅支持最新交互式官方编程客户端使用…」 |
| `opencode/2.5.0` | 200 |
| `deepseek-harness/0.4.4` | 200 |
| `Cursor/1.0.3` | 200 |

所以默认值不能长期钉在一个版本上：`opencode/2.4.5` 被拦后，所有走默认 UA 的模型请求
都会 403。当前默认值已提到 `opencode/2.5.0`（见 issue #13 的实测定位）。
自选 `userAgent` 时请挑一个当前实测可用的新版本，不要沿用旧版本号。

#### GPT 与 Codex 模型的客户端身份

网关会拒绝过期 Codex UA。插件对所有 `gpt-*` 和 `codex-*` 的普通请求、分组请求和工具探测统一采用当前 Codex CLI 身份。入站 UA 低于 `0.178.0` 时更新到该版本，较新版本原样保留。模型列表接口没有具体模型 ID，仍使用通用 UA。

在当前本地 Magpie 路由中，GPT/Codex 模型由插件统一设置出站 Codex CLI 身份。若网关明确拒绝无头模式或账号环境，插件不会尝试通过冒充其他身份绕过限制。

注意：`insufficient dedicated balance for this group` 也是 403，但那是分组专属额度为 0，
换 UA 无解，与客户端门禁无关。

Claude 模型走 Anthropic Messages。星驰只放行系统提示里带 Claude Code 身份的 Claude 请求
（实测与 UA、请求头无关），所以发往星驰的 Claude 请求如果没有带，插件会在 Messages 的
`system` 或 Responses 的 `instructions` 最前面补上 `You are Claude Code, Anthropic's official CLI for Claude.`；
真 Claude Code 自带这句，原样不动。这相当于以 Claude Code 身份调用，可能违反星驰的使用规则。
插件保留调用方的 UA，不对 Claude 使用 UA 预设或重试，也不发通用 Responses 工具探测。
Claude Opus 4.8、5、5.5 声明 `low / medium / high / xhigh / max` 思考档位，
Claude 的 `max` 不套用 GPT 的 `xhigh` 降级规则。

### 2. Responses 协议

网关实测行为：

| 网关行为 | 插件的改写 |
| --- | --- |
| `previous_response_id` → `previous_response_id is not available for this user` | 删除该字段 |
| `store: true` 无链可用 | 强制 `store: false`，每轮全量回放上下文 |
| `input` 数组里的 `system` / `developer` 角色被丢弃；只发这些角色时上游报 `One of "input" or "previous_response_id" … must be provided` | 提升为 `instructions`；若 input 里只剩 system，则降级成一条 user 消息 |

**GPT 请求要区分两个入口**（[issue #19](https://github.com/2228293026/magpie-plugin-xingchi/issues/19)）：

- **直连星驰**：选择 OpenAI Responses，基础地址填 `https://api.xingchiapi.com/v1`，由客户端调用 `/responses`。星驰已停用 `/v1/chat/completions`。参见 [OMP 示例](examples/omp-models.yml) 的 `api: openai-responses`。
- **经 Magpie**：基础地址填 Magpie 的网关地址（本机默认 `http://127.0.0.1:3425/v1`），选择插件列出的 `xingchi/<模型 ID>`。插件将 GPT 模型声明为 `@ai-sdk/openai`，由 Magpie 把本地 Chat 请求转换为 Responses。只支持 Chat 的客户端也可以走这个入口。

#### 上游故障恢复（可选，默认关闭）

请求层可通过插件选项 `upstreamRecovery: true` 启用有界恢复：

```json
{ "upstreamRecovery": true }
```

- 仅用于同源 GPT 的 `POST /responses`，不改变模型、UA、权限或对话内容，不插入用户消息。
- 只在 HTTP 错误或 SSE 开头的明确错误**尚未交付任何正文、推理、工具调用**时重试。
  SSE 仍沿用最多 1 秒／64 KiB 的预读；超过预读边界、已经输出或中途断流时保持原错误，不能无损重放。
- 临时上游错误、502/503/504 等最多额外重试两次，退避 2／5 秒；明确的上游
  `loop detected` 最多额外尝试一次，等待至少 10 秒。所有故障恢复退避累计最多 15 秒。
  `loop` 不一定是暂时故障，有限重试不能修复上游路由配置。
- 遵守 `Retry-After`；若要求等待的时间超过退避预算，交还错误，不提前重试。
- 客户端取消立即停止；鉴权、未分配分组的 key、余额／额度（包括专属余额）、模型不可用、上下文超限、内容过滤及永久参数错误不靠恢复重试，即使中间层把错误包装成 503 也一样。
- 带服务端内置工具、后台模式、Claude、Chat Completions、跨域或非 POST 请求不参与此恢复。
- 同一失败不会无限重发；重试耗尽后保留最后响应的状态和错误。额外请求可能消耗额度。
  这里的上限是本插件的故障恢复上限，不包含宿主或客户端自己的重试。

这是插件内部的请求重试，适用于通过 Magpie 使用星驰的不同客户端，不需要安装客户端扩展。
它不会向客户端会话发送“继续”，也不能唤醒已经收到最终错误并暂停的客户端。

#### 会话轮次限制

插件根据上游反馈动态学习会话上限，不固定为 20 或 100 轮：

- **默认开启提前封装**（`presetTurnLimits: true`）。没有有效的模型回复预算时，
  插件按 100 个模型条目做预算，达到 100 个才封装，保留最近 95 次原生调用。比如有 105 次已完成的独立工具调用，
  首次发送时保留最近 95 次原生调用，前 10 次及结果写入历史 JSON。实际模型预算优先，包含零预算。
  预设只作用于配置网关的非 Claude `POST /responses`，不设定用户轮次上限，也不触发 Codex 自动续接。
  封装会改写 `input` 开头，上游的前缀缓存随之失效，因此不允许「提前 5 个位置就每轮重打包」：
  打包后原生部分只有 95 条，要到再次达到上限才会重打包，期间前缀保持不变（见 issue #16）。
  归档边界按 `repackQuantum`（默认 15 条模型条目）对齐：客户端每轮重发的是原始历史，
  边界只由轮数推算，因此连续多轮落在同一个边界上、归档字节完全相同，只有跨过对齐位置时才整体前移一次。
  真实 Claude Code 每轮约新增 3 个模型条目，15 条粒度意味着同一个归档大约能撑 5 轮；
  把粒度调到 5 会让归档几乎每轮都在变，实测 12 轮里出现 12 个不同的归档。
  重复的「当前请求」排在归档与附件之后，避免这条每轮都会变的文本把前缀提前打断。
- 设置 `presetTurnLimits: false` 可关闭预设，只根据上游反馈合并历史。收到明确的 `session_turn_limit_exceeded` 后，
  插件从结构化字段或中英文错误消息读取轮数，按新值封装原始历史并重试一次。
- 观察值按实际网关、API key 和模型隔离，分组切换使用该组的 key。
  缓存存放在 Magpie 配置目录的 `xingchi-turn-limits.json` 中，只包含密钥等信息的
  SHA-256 组合哈希、轮数和观察时间，不包含 API key 原文。
- 缓存有效期为一小时，成功请求不会延长有效期。上限降低时，新的超限错误立即更新缓存；
  模型预算到期后恢复预设，关闭预设时则等下一次上游反馈。插件不另外发送轮次探测请求。
- UA 回退和轮次超限各最多重试一次；默认保留额度、限流、上下文 token 超限、网络和普通上游错误。
  开启 `upstreamRecovery` 后，部分临时错误按上节策略处理；错误中没有可用轮数时仍不猜测上限。
- 流式请求只预读至首个输出事件，最多等待一秒、检查 64 KiB。开头的明确超限可以重试；
  流已经开始转发后，只更新下一次请求的观察值，保留当前的失败事件，不重放已输出的内容或工具调用。

**用户轮次和模型回复次数是两种限制。** 上游除了按 user 消息数计算的轮次，还会限制一次请求里
模型已经回复的次数，例如“当前会话模型已回复 105 轮”。后者在一条用户任务内连续调用工具时也会
触发，只数 user 消息会漏掉。插件对两者分别处理：

- 两种观察值分别缓存，互不覆盖。用户轮次的上限照上文的规则学习。
- 模型回复的反馈只有给出明确上限时才当作上限；只说“已回复 N 轮”时，N 是被拒绝时的次数，
  不是上限。插件把保留的原生模型条目减到 N 与本次已发送条目两者较小值的一半，再重试一次。
  这是有余量的预算，不是对上游上限的断言。
- 原生模型条目保守地统计助手消息、推理条目、各类工具调用和条目引用，工具结果不重复计算。
  超过预算时，把较早的已完成步骤连同工具结果封装为原文 JSON，可以在同一条用户任务内切分；
  推理条目和同一响应里的工具调用保持在同一侧，未完成的调用和跨边界的引用继续保留为原生条目。
- 同一通道并发返回多个反馈时取较小的预算，迟到的较大数字不会把它抬高；预算同样一小时后过期。

2026-11-25 13:05–13:07（北京时间），通过正在运行的 Magpie 网关验证上述模型回复限制（当时尚未启用提前封装）。
每个请求带两条 user 消息，中间是已完成的工具调用及结果：

| 经 Magpie 网关发送的历史 | 结果 |
| --- | --- |
| 105 次工具调用，流式，该账号尚无模型预算 | 首次被 HTTP 400 拒绝并报告 100 轮；重试发送 50 次原生调用，HTTP 200、`completed` |
| 205 次工具调用，普通 | 命中预算，直接发送 50 次原生调用，HTTP 200、`completed` |
| 105 次工具调用，流式 | HTTP 200、`completed`，收到 `response.completed` |
| 105 次工具调用，普通 | HTTP 200、`completed` |

四项都正确读回随机项目标记、用户纠正后的 `retry_limit=7`、任务值和最后一条工具结果里的步骤号
（105 或 205），没有产生新的工具调用。用量记录确认服务商为 `xingchi`、实际服务模型为
`gpt-6.1-sol`。直接调用星驰接口的对照也得到相同结果。

这次改动前的验证没有覆盖工具调用密集的历史。同日 12:04–12:15 的两次网关流式测试曾分别
在 60 秒后由客户端取消、在 112 秒后返回 `upstream_error: Unable to forward upstream stream`；
同一账号直连以及通过插件加载器的流式请求当时都正常。之后四次网关流式请求均正常完成，
但前两次失败的原因没有确定，不能排除上游通道偶发失败。

当前离线验证为 **181 项测试、661 个断言全部通过**，新增覆盖模型回复计数、同一用户任务内的
合并、推理与工具调用的边界、并发反馈和读取期间的过期变化。下列较早测试保留作对照。

2026-11-25 05:11–05:15（北京时间），动态机制完成后，重新验证真实星驰接口和正在运行的
Magpie 网关。直接接口测试使用第 3 分组的 `gpt-6.1-sol`；Magpie 测试使用
`http://127.0.0.1:3425/v1/responses` 和 `xingchi/gpt-6.1-sol`：

| 验证场景 | 结果 |
| --- | --- |
| 隔离缓存预置旧上限 100，直接通过插件发送 21 轮 | 上游先收到 21 条 user，返回 HTTP 400 并明确报告上限 20；插件学习新值，重试发送 16 条 user，HTTP 200、`completed` |
| 重新创建插件，读取上述持久缓存，发送 21 轮 | 只向上游发送一次请求，HTTP 200、`completed` |
| 直接通过插件发送 21 轮流式请求 | 只向上游发送一次请求，正常收到 `response.completed` |
| 经运行中的 Magpie 发送 21 轮普通请求，测试前缓存为空 | HTTP 200、`completed`，生成有效的 20 轮观察值 |
| 经运行中的 Magpie 发送 101 轮普通请求 | HTTP 200、`completed` |
| 经运行中的 Magpie 发送 21 轮流式请求 | HTTP 200，正常收到 `response.completed` |

六项均正确读回首轮的随机项目标记、用户纠正后的 `retry_limit=7` 和精确任务值
`remaining_task="update README"`。各组后续成功请求没有延长首次观察时间，缓存检查未发现 API key 原文。
Magpie 三项的响应头及对应的用量记录均确认服务商为 `xingchi`，请求模型为
`xingchi/gpt-6.1-sol`，实际服务模型为 `gpt-6.1-sol`。本机使用本项目目录作为本地插件，
测试时插件宿主的启动时间晚于所有提供商运行模块的修改时间，确认运行服务已加载新代码。

该次离线验证为 **154 项测试、576 个断言全部通过**，覆盖上限降低、缓存过期后提高上限、
账号／分组／模型／网关隔离、工具边界及流式错误；独立 CLI 预览也验证了自定义网关的
100 轮观察值对应 95 回合阈值。下列较早测试保留作原生边界及历史处理方式的对照。

2026-11-25 03:06–03:11（北京时间），用本机已登录账号的第 3 分组向真实网关发送
`gpt-6.1-sol` 请求，确认该通道当前上限为 **20 轮**：

| 请求 | 实际发送的 user 消息数 | 结果 |
| --- | --- | --- |
| 原生 20 轮历史，`store: false`，不带 `previous_response_id` | 20 | HTTP 200，`completed`，回复 `OK` |
| 原生 21 轮历史，同样关闭 store 且不带响应链 | 21 | HTTP 400，`session_turn_limit_exceeded`，错误明确写着“已满 20 轮” |
| 通过当时源码的插件 loader 发送 21 轮历史 | 16 | 普通和流式请求复测均为 HTTP 200、`completed`；流式收到 `response.completed` |
| 通过插件 loader 发送 101 轮历史 | 16 | HTTP 200，`completed` |

这次边界测试检查的是单次请求携带的历史轮数。封装后的 21／101 轮请求都正确读回了
首轮的随机项目标记、早期用户纠正后的 `retry_limit=7` 和未完成任务 `update README`；
原生 20 轮及原生 16 轮对照也读回了相同内容。

初次封装 21 轮的普通请求返回 `upstream_error: Upstream request failed`，初次流式请求
收到 `response.failed: Unable to forward upstream stream`；复测相同请求后均通过。
这些失败也计入实测记录，封装不保证上游通道始终可用。
第 4 分组的模型清单可读取，但请求返回 HTTP 403、`insufficient dedicated balance for this group`，
因此本次没有验证该分组的轮次上限。

2026-11-25 03:24–03:27（北京时间），补充通过正在运行的 Magpie 网关验证。
本机 Magpie 已将本项目目录登记为本地插件，测试实际调用
`http://127.0.0.1:3425/v1/responses`，模型为 `xingchi/gpt-6.1-sol`：

| 经 Magpie 网关发送的历史 | 结果 |
| --- | --- |
| 21 轮，普通响应 | HTTP 200，`completed`，早期项目标记和纠正后的值正确 |
| 21 轮，流式响应 | HTTP 200，收到 `response.completed`，项目标记、纠正值及待办正确 |
| 101 轮，普通响应 | HTTP 200，`completed`，项目标记、纠正值及待办正确 |

三项均首次通过。响应头确认 `x-magpie-provider: xingchi` 和
`x-magpie-model: xingchi/gpt-6.1-sol`；对应的 Magpie 用量记录也确认实际服务商为
`xingchi`、所请求及实际服务的模型为 `gpt-6.1-sol`。
前一组实测直接加载源码并访问星驰，本组验证经过了 Magpie 正在运行的服务。

不同模型和分组的实际限制以上游返回为准；该次实测的 20 轮是通道当时的观察值。
以下 100 轮数据是旧版通道的历史实测，不能据此判断当前上限。

2026-11-21 19:59–20:00（北京时间），绕过插件直接向星驰的 `/v1/responses`
发送 `gpt-6.1-sol` 请求，使用 `store: false`，不带 `previous_response_id`，实测结果为：

| 请求历史 | 结果 |
| --- | --- |
| 99 条 user、98 条 assistant | HTTP 200，`completed`，回复 `OK` |
| 100 条 user、99 条 assistant | HTTP 200，`completed`，回复 `OK` |
| 101 条 user、100 条 assistant | HTTP 400，`session_turn_limit_exceeded` |

101 轮请求的上游错误内容为：

> 当前会话已满 100 轮对话，请新开一个会话继续（Codex 输入 /new，其他客户端新建对话）。
> This conversation has reached 100 turns. Please start a new session to continue.

因此当时实测通道存在 **100 轮检测**，`store: false` 和完整历史重放也会触发。
上述测试检查的是请求体携带的历史轮数，没有连续发送 101 次请求。
同日 17:34–18:27 的历史请求记录曾出现“已满 10 轮”的错误，不能用该旧值代表当前状态；
也不能将这次历史实测结果推广到所有模型和分组。

**API 调用次数与历史轮数不同。** 一次用户任务中的多次工具调用可能产生很多模型请求，
而请求中的 user 消息数量不随每次工具调用增加；客户端压缩历史后，后续请求携带的历史
也会改变。因此同一客户端会话可以累计数百次 API 请求，不能据此判断请求历史已超过轮数上限。

当 Responses 的 `input` 超过当前通道的**已观察上限**时，插件合并旧历史：

- 最近的原生轮数为“已观察上限减 5”，至少保留一轮；更早的消息以带原始角色和字段的
  JSON 封装为一条历史消息，保留可读原文与原始角色，不生成摘要。上限为 20 时，最近 **15 轮**原生，
  通常合并成 **16 条 user 消息**；上限为 10 时通常合并成 6 条，上限为 100 时通常合并成 96 条。
  工具依赖可能使原生历史保留更多轮，只有合并后不超过实际观察上限时才发送封装。
- 最近的工具调用与结果保持原格式。跨越边界的工具引用会连同原始调用保留；若无法找到
  能减少轮数的安全边界，保持原请求，避免拆开未完成的工具链。
- 旧图片、文件、音频继续作为原生附件发送，历史 JSON 用编号关联它们。
- 封装说明明确要求按原始角色和时间顺序阅读，延续尚有效的用户约束、纠正记录与未完成任务；
  区分助手陈述、工具证据和当前指令，保留精确路径、代码与数值，避免重复执行已经完成的工具调用。
- 归档只排除顶层 `type: "reasoning"` 记录的 `encrypted_content`。该不透明密文进入
  JSON 文本后无法作为原生推理状态复用，还会占用普通输入 token。可见推理摘要、其他字段、
  用户文字及工具结果保持完整；嵌套业务对象里的同名字段也保持完整。近期原生 reasoning
  的密文、未完成工具链和跨边界引用继续沿用原生协议。
- 此操作改变旧历史的消息结构。排除归档密文可减少这部分输入 token；可读历史、工具输出和
  附件仍占上下文，封装不会扩大模型窗口，也不能保证解决所有 `context_length_exceeded`。
- 旧版两种说明格式（包括按 100／95 轮生成的封装）继续被识别并展开，避免嵌套 JSON。
  即使轮数未超限或预算未知，也会清理其中已归档的 reasoning 密文。无法识别或解析的
  容器保持原样；本地会话记录与调用方输入对象保持不变。

**升级方式：** 更新插件并让 Magpie 重新加载。默认 `historyPacking: true` 即可生效，
无须迁移会话或调整客户端的窗口、压缩阈值。`historyPacking: false` 会同时关闭
历史合并、预设提前封装及旧归档清理。

2026-11-21 20:45（北京时间），旧版按 100／95 轮规则将 101 轮历史发送为 96 条 user 消息，
实测返回 HTTP 200、`completed`；模型能读回第一条旧消息的原文标记，
也能同时读出近期原生工具调用的结果。

20:54–20:55 的补充对照中，原生 100 轮和带详细封装说明的 101 轮请求均正确返回相同的
项目标识、早期纠正后的数值、旧工具测试结果、近期工具结果和最新待办，且没有重新调用
已完成的工具。这是有限场景的语义验证，封装仍会改变旧历史的消息结构。

开发者可运行定向回归：

```bash
bun test tests/history-reasoning.test.mjs tests/history-reasoning-loader.test.mjs test/history.test.mjs test/adaptive-history.test.mjs test/stream-limits.test.mjs
```

显式真实接口探针位于 `probes/history-reasoning.mjs`。设置 `XINGCHI_API_KEY` 后运行
`bun probes/history-reasoning.mjs`；可用 `XINGCHI_MODEL` 指定模型（默认 `gpt-6.1-sol`）。
它生成合成历史，最多执行 4 次请求，每次超时 60 秒、输出上限 512 token，比较修复前后
输入 usage，并检查旧信息找回、原生推理与工具续跑、流式完成。请求会消耗账号额度，
输出包含用量与结果状态，密钥及原生推理密文不会写入报告。

可在下文的 Magpie 插件选项中把 `historyPacking` 改为 `false`，关闭历史合并。
关闭后或遇到无法安全合并的历史时，若上游仍报轮次超限，按提示新建会话。

#### 插件选项

打开 **插件 → 已安装 → 星驰 Xingchi → 选项**。如果有多份星驰插件，选 Magpie 正在使用的那份；
使用下方钩子时，脚本也应来自同一份以本地绝对路径登记的插件。

| 选项 | 默认值 | 用途 |
| --- | --- | --- |
| `userAgent` | 未设置 | 指定上游客户端 UA。支持 UA 预设名或完整字符串；留空时保留识别到的 Codex / OpenCode UA，其他 UA 回退到 `opencode/2.5.0`。 |
| `historyPacking` | `true` | 合并较早的可读历史，排除文本归档中的不透明推理密文；无需 Codex 钩子。 |
| `presetTurnLimits` | `true` | 缺少模型回复预算时，按 100 个模型条目做预算，达到上限才封装；需要开启 `historyPacking`。 |
| `repackQuantum` | `15` | 归档边界的对齐粒度（模型条目）。粒度越大，同一个归档能撑更多轮、前缀缓存命中更久，代价是每次封存归档得更多。实际上限为「预算的 1/4」，小预算会自动缩小。 |
| `codexAutoHandoff` | `false` | 通过下方的 Codex 钩子自动创建续接会话。 |
| `codexAutoOpen` | `true` | 交接完成后在 Codex 桌面端打开新会话；仅在自动续接开启时作用。 |
| `autoProvisionKeys` | `false` | 允许登录时创建/改绑 API key，并为没有 key 的分组建 key。会修改星驰面板；默认关闭。 |
| `probeToolCapabilities` | `false` | 同步模型时主动探测工具能力，可能产生费用。关闭时仍读取普通请求中已确认的工具限制。 |

如果选项显示为 JSON 编辑框，修改对应的 `true` / `false` 后点击 **保存**，其余字段保持原样。
只用原文封装时，将 `codexAutoHandoff` 设为 `false`，自动创建和跳转都会停止；
想自动创建但不跳转时，将 `codexAutoOpen` 设为 `false`。
如果通过命令行修改了选项，而 Magpie 界面仍显示旧值，请先刷新插件页再查看，避免把旧值重新保存。

#### Codex 自动续接（可选）

1. 确认本机能运行 `node` 和支持 `app-server`、`Stop` 钩子的 `codex`。
2. 将 [示例](examples/codex-handoff.hooks.json) 的 `Stop` 条目合并进 Codex 的 `hooks.json`
   （默认 `~/.codex/hooks.json`），保留已有钩子，并把脚本路径改成实际的绝对路径。示例的 `--all-projects`
   覆盖所有通过 Magpie 使用 `xingchi/` 模型的本机 Codex 会话，包括其他项目和 Git worktree。
   如需限制在单个目录，把 `--all-projects` 换成该目录的绝对路径。重新打开 Codex，并在钩子管理界面审核此命令。
3. 在 Magpie 中保存 `codexAutoHandoff: true`。示例中的 `magpie` 模式会在每次运行时读取插件的已保存选项，
   之后把它改回 `false` 即可停止续接，无需删除钩子。用非默认 Magpie 数据目录时，
   可用环境变量 `XINGCHI_MAGPIE_PLUGINS_FILE` 指向其中的 `plugins.json`。
   也可独立运行：`preview` 只提示，`auto` 直接续接，`off` 停用；独立模式不受 Magpie 开关控制，
   但 `preview` 和 `auto` 仍读取已保存的网关地址，以匹配对应的上限缓存。

钩子读取同一缓存中当前模型、分组及已登录账号的有效观察值，取其中较小的上限。
没有观察值时不自动创建会话。它按本地 Codex 用户回合计数，阈值为“已观察上限减 5”，
至少为 2，避免交接自身的第一轮再次触发交接；上限为 1 时不自动续接。
例如上限为 20 时，达到 15 回合后，在回复结束时创建一个新的
Codex 会话，沿用当前会话的工作目录和 Magpie 模型路由，发出一条带交接资料的消息。新会话以只读权限启动，
交接回复只整理状态并等待下一条用户指令。交接完成后，标题会设为 `星驰续接 · YYYY-MM-DD HH:mm:ss`
（北京时间），脚本会请求 Codex 桌面端打开新会话。若只想创建，可关闭 `codexAutoOpen`，或在钩子命令末尾加 `--no-open`。
没有桌面端或打不开时，仍可执行提示中的 `codex resume <会话ID>`。需要编辑文件时，在新会话中选择相应权限。

交接会把旧会话的首轮需求、部分较早的用户要求和最近四轮的文本摘录发给同一模型，以保留约束与任务状态。
旧会话及其已有的本地记录不会被修改、归档或删除。新会话只带文字摘录，图片、工具原始输出和未选中的历史不会自动带入。
续接阈值随观察值变化，仍是本地触发点，不等同于请求体实际携带的历史轮数。
每个旧会话最多尝试创建一次，即使等待超时也不会另建重复会话。如果提示失败，可先查看提示中的新会话 ID；
必要时在核实没有新会话后，删除 Codex 配置目录下 `xingchi-handoff/<旧会话ID>.txt` 以允许重试。

### 3. 每日签到

见上面的「每日签到」一节。签到接口不在网关的 `/v1` 下，而在面板的 `/api/v1`
下，用网页登录的 JWT 鉴权。

### 4. 按模型的上游通道（能力实测，不写死）

网关按模型分上游账号池，**池子会变**：

- `/v1/models` 只列出这个账号池现在真能用的模型。清单之外的模型会报
  `Model "x" is not supported by any configured account in this group`。
  插件的 `provider.models` 钩子以这个实时清单为准，静态清单只用来补名字和
  上下文/输出上限。
- **能不能带工具调用，取决于该模型当前被路由到哪个上游账号**，也会变。
  同一个 `gpt-6.1-sol`：某天带工具被拒（`requires Responses for tool calls;
  this account only supports Chat Completions`），另一天又正常。

**默认不发额外探测请求。** 普通 Responses 请求带有函数或自定义工具时，如果网关在输出前
通过 JSON 错误或 SSE 失败事件明确拒绝工具调用，插件会记住这次拒绝。当前错误原样返回，
不会为了测试工具能力重发请求。助手正文里引用的报错、单个 `tool_choice` 参数错误、限流和
账号池缺少模型，都不能证明通道不支持工具。

下次刷新模型清单时，插件将该模型的 `tool_call` 和 `capabilities.toolcall` 设为 `false`，
并加上「曾拒绝工具调用」标签。标签是近期记录，插件不会擅自删除请求中的工具或切换模型。

开启 `probeToolCapabilities: true` 后，刷新模型清单还会发带 `tool_choice` 的强制调用请求，
**可能产生费用**。每次刷新最多 4 个并发，跳过 Claude 和已知的专属余额或倍率大于 1 的分组。

| 网关回答 | 判定 |
| --- | --- |
| 主动探测成功 | 支持工具 |
| 明确说不支持工具（`only supports Chat Completions` 等） | 不支持，`tool_call: false` |
| 主动探测遇到限流 / 5xx / 模型不在池子里 / 网络问题 | 保留原值，冷却 30 分钟，之后刷新时才可再次探测 |

探测用 `tool_choice` 强制调用：只带 `tools` 而不强制时，模型可以走纯文本回答，
网关的通道检查就不会触发（实测 `tool_choice: none` 在不支持工具的通道上也通过，
会误判成支持）。

明确的结果缓存 6 小时。冷却期间，普通请求收到的明确拒绝仍能更新记录。
Magpie 配置目录下的 `xingchi-tool-probes.json` 只保存网关、实际分组 key 和模型 ID 的组合哈希、
时间及结果，不保存 key 原文、对话或报错正文。同名模型只对清单选中的分组读取或探测能力。

### 5. 其他已验证事实

- 工具调用：Responses 使用 `function_call` / `function_call_output`，支持 `strict: true`。
- 推理：Responses 的 `reasoning.effort` 接受
  `minimal / low / medium / high / xhigh / max`。
- 流式：Responses 返回标准 `response.*` SSE 事件。
- 限流：`Upstream rate limit exceeded`、`Service temporarily unavailable`
  是上游账号的配额与抖动，与协议无关；换个模型或过一会儿就好。
- 上下文：实测 gpt-5.6 接受 600k+ token 的输入（网关不截断）。
- 图片模型（`gpt-image-*`）在本账号未开通（`Image generation is not enabled for this
  group`），插件不暴露它们。

## 全部渠道（分组）与倍率

面板按**分组**划分模型：每个分组有自己的倍率（`rate_multiplier`）和自己的模型清单，
而**一把 API key 只属于一个分组**（用别的分组的 key 请求，会得到
`Model "x" is not supported by any configured account in this group`）。

所以「同时显示全部渠道」的做法是：

1. 插件读面板的分组清单（`/api/v1/groups/available`），并查完现有 key 的所有分页。
   刷新模型只复用已有 key，不在面板创建或改绑。只有浏览器或网页令牌登录时才补缺失的分组 key；
   列表读取不完整时不会补建。新增渠道没有 key 时，需要重新登录或在面板手动配置；
2. 每个分组的模型清单都用**那把 key** 去问网关；
3. 模型 ID 保持上游原名，不加分组后缀。同名模型只显示一条：优先有余额的分组，
   同等条件下优先账号的主分组。显示名保留所选分组的倍率。
4. 模型与分组的对应关系记在该账号内部的 `modelGroups` 元数据中，loader 据此使用对应的
   分组 key，发给厂商的模型 ID 仍为原名。

**余额不足的渠道会标出来。** 有些分组从「专属余额」里扣钱（`balance_source:
dedicated`），账号没有那笔余额时列出来也是 503，所以名字后面会加「（余额不足）」，
渠道仍然列出来（你能看到有哪些渠道），但别去选它。

分组信息缓存在插件旁边的 `xingchi-groups.json`：只有 API key 的账号没有面板会话，
读这份缓存才能标出倍率。

## 模型

登录后插件拉网关的**实时清单**（`/v1/models`），只列出这个账号池现在真能用的文本模型；
图片模型（`gpt-image-*`）过滤掉。

静态模型的上下文和最大输出参考 [`models.dev/api.json`](https://models.dev/api.json)。
`gpt-5.6-*`、`gpt-6-sol/luna/astra`、`gpt-6.1-*`、`gpt-6.3-astra`、`gpt-5.5`、`gpt-5.4` 为 1050000/128000；
`gpt-6` 沿用 `gpt-6-astra` 别名规格；`gpt-5.4-mini` 与 `gpt-5.2` 为 400000/128000；
`gpt-5.3-codex-spark` 为 128000/32000。`codex-auto-review` 无上游目录条目，保留 128000/32768 兜底。

**GPT-6.1 Sol 总上下文为 1050000 tokens，最大输出为 128000。**输出额度包含在总窗口中。
星驰这把 Key 的模型专属 Codex 清单另报 `context_window: 500000`、`max_context_window: 872000`；
普通 `/v1/models` 不返回该信息。插件公布的是模型目录规格，不代表星驰各渠道均已实测支持完整窗口，也不改变上游的会话轮次限制。

星驰的 Codex 模型目录为 `gpt-6.3-astra` 提供 `priority` Fast 服务档。插件将其声明给 Magpie，Codex 的 Fast 开关选中后会发送 `service_tier: "priority"`；星驰标注该档会增加用量。

工具能力由实测决定（见「按模型的上游通道」），不写死在清单里。

## 思考等级与「思考过程」显示

模型清单列出的思考档位通常对应 Responses 请求里的 `reasoning.effort`。
星驰的 Codex 模型目录为 `gpt-6.3-astra` 列出了 `persistent`（持续思考）；插件按用户要求暴露这一档并原样发送。当前本机分组的实测请求曾返回 `response.failed / invalid_request`，因此目录声明不等于此渠道已验证可用。
同一 Astra 分组的短请求对照中，`max` 原样发送返回 HTTP 200、`completed`；`ultra` 原样发送返回 HTTP 400。插件保留 `max`，并将 `ultra` 映射到已实测接受的 `max`。这证明接口接受 `max`，不单独证明它与其他档位的实际推理深度差异。

**思考一定会跑，但「思考过程」不一定显示得出来。** 实测（同一个问题、同一个
模型、`effort=high`、连发 6 次）：

```
摘要事件数：0  2  0  0  2  0
```

每次请求的 `reasoning` 项都在（模型确实在推理），但**摘要文本要不要转发给客户端，
取决于这次请求命中了上游账号池里的哪一个账号**——只有一部分账号会转发 reasoning
摘要。所以界面上的「思考过程」时有时无，和客户端、和插件都无关，是上游账号池的
行为。

插件侧能做的是显式带上 `summary: "auto"`（上游愿意转发时一定会转），已经加了。

另外两点：

- 之前上游返回 2xx 但没有可领的，是 `done` 不是 `failed`，magpie 不会再问；
- 上游的 `/v1/chat/completions` 已停用（`chat_completions_disabled`），
  只能用 Responses API。

## 用量与账号卡片

网关的 `/v1/usage` 现在返回（老版本是 `quota` 对象，两种都认）：

```json
{ "balance": 297.42, "remaining": 297.42, "unit": "USD", "mode": "unrestricted",
  "planName": "钱包余额", "daily_usage": [ … ], "usage": { "today": { … }, "total": { … } } }
```

插件把它映射成 magpie 的账号卡片：

| 卡片上的 | 来自 |
| --- | --- |
| **额度 X / Y USD · 剩余 Z%** | 累计消费 / 累计获得（余额 + 累计消费），带进度条 |
| **今日消费 X USD · N 次请求 · N tokens** | 网关的 `usage.today` |
| **每日签到 今日已签到 · 累计 N 次 ↻ 明天 00:00** | 面板的 `/user/checkin` |
| **余额 X USD** | 顶层的 `balance`，magpie 据此画「余额走势」曲线 |

**关于走势图。** magpie 的规则是：一张卡片**有窗口时，曲线画的是窗口的**，没有窗口
才画余额的曲线（`noteCardHistory`：`q.Balance != "" && len(q.Windows) == 0`）。
所以插件把额度窗口的「剩余」做成**正好等于钱包余额**——窗口的
`limit - amount = 余额`——这样窗口的曲线就是余额走势，而顶层的 `balance`
另外给出卡片底部的「余额」那一行。

窗口的读数由 magpie 记进 `quota-history.json`，读满两次、间隔够久就会画出曲线
（每读一次只留一个点，间隔太近的会顶掉上一个）。

密钥配了额度上限时（面板里的「设置配额上限」），额度窗口改用真的上限，
显示成「已用 / 上限」。

用了「网页令牌」登录时，账号卡片上还会多一个「每日签到」的窗口，显示今天是否已签、
累计签到次数。这是 `aside` 窗口，不参与路由决策。

## 排障：请求失败怎么定位

客户端常把上游错误统一包装成一句话（例如 `Upstream request failed`、`自定义模型出现错误`），
真正的状态码、耗时和原因都被盖掉了。不要按那句文案去猜，先读 Magpie 自己的记录：

```sh
magpie usage --csv --provider xingchi --last 2h
```

看这几列：`time`、`model`、`http_status`、`duration_ms`、`first_response_ms`、
`prompt_tokens`、`cache_read_tokens`、`provider_account`、`outcome`、`error_message`。

| `outcome` / 现象 | 含义 | 处理 |
| --- | --- | --- |
| `OK` | 正常 | — |
| `UPSTREAM_REQUEST_FAILED` + `first_response_ms` 很大 | 上游在出首字节前就挂了（常是 503），本轮不计费 | 打开 `upstreamRecovery`（见下）；频繁出现说明上游拥塞，换账号或分组 |
| `CONNECTION_RESET`、`CLIENT_DISCONNECTED` | 连接被重置 / 客户端自己断开 | v0.5.3 起连接级失败会在响应头之前自动重发一次；客户端断开不重发 |
| `400` + `chat_completions_disabled` | 请求到达了星驰已停用的 Chat 接口，不能据此判定密钥无效 | [核对入口和协议](#2-responses-协议)。经 Magpie 时用 `magpie model apis xingchi` 检查；若只有 Responses 一个接口，保留 `auto` 即可 |
| `403` + `insufficient dedicated balance for this group` | 该分组专属额度为 0 | 不是客户端问题，充值或换分组 |
| `403` + `仅支持最新交互式官方编程客户端` | 客户端身份或交互模式被拒 | 所有 `gpt-*` 与 `codex-*` 请求使用当前 Codex CLI UA；明确提示无头或账号环境时，仍需满足星驰的客户端限制 |
| `404 MODEL_NOT_SUPPORTED_BY_GROUP`、`502 ACCOUNT_MODEL_UNAVAILABLE` | 清单里有、你这个分组不提供该模型 | 换有该模型的分组，或用别的模型 |
| 记录里**查不到**这一笔 | 请求没到 Magpie | 问题在客户端或它的网络层 |

**「网页抓取失败」多半不是抓取问题。** 工具结果里已经有正文/摘要，紧接着才报错的，
错误发生在随后的模型请求上；`prompt_tokens = 0` 就说明上游还没开始生成。
只有工具结果本身是验证页、空内容或 4xx 时，才需要怀疑站点校验：
APS、部分期刊和新闻站点会拦自动抓取，这类无法通过配置绕过，让模型换来源或人工贴内容即可。

### 上游恢复（默认关闭）

插件对可重试的上游故障有**有界**重试：最多补 2 次，退避 2 秒、5 秒，累计不超过 15 秒；
额度、鉴权、内容过滤、轮次/上下文超限这类永久错误一律不重试，也不会为恢复而改写对话内容。
默认关闭，需要时打开：

```sh
magpie plugin options magpie-plugin-xingchi   # 先看现有选项，别覆盖掉
# 把 "upstreamRecovery": true 合并进原来的 JSON
```

代价是慢请求可能多等一轮（例如上游 100 秒后才给 503），所以默认不替用户做这个决定。

**例外：上游路由死循环默认就会重试。** 上游偶尔把请求在节点池里转回自己，返回
`loop detected: request looped back from upstream ext-channel#N`。这种故障换一次节点基本就好，
所以不需要打开 `upstreamRecovery`：插件会在**尚未向客户端交付任何输出**时立即重发，
退避 200 毫秒、最多两次，既不占用上面那 15 秒预算，也不会让任务无故中断。
一旦正文、推理或工具调用已经开始交付，就不再重放。

### 首字节迟迟不来

`upstreamRecovery` 只能在失败**已经返回**之后补救，救不了「上游一直不吐字」。这类停顿
交给 magpie 自己换账号更快（插件不控制账号选择）：

```sh
magpie provider first-token xingchi 30    # 30 秒没出首字节就换下一个账号/密钥
magpie provider first-token xingchi       # 看当前值；off 表示一直等
```

配合 `upstreamRecovery` 一起用覆盖两种情形：**不出字**（首字节超时换账号）与
**出错误**（5xx 有界重试）。

### 确认缓存是否真的生效

同一会话连续几轮的 `cache_read_tokens` 应该**随上下文增长**，而不是固定不变或恒为 0：

| 现象 | 说明 |
| --- | --- |
| 第一轮为 0，随后几轮明显大于 0 | 正常，前缀缓存命中 |
| 每 5 条模型轮次出现一次 0，之后恢复 | 正常，归档边界对齐点的封存代价（见「会话轮次限制」） |
| 长期固定在一个值（例如只等于系统提示+工具定义） | 前缀在归档开头之前就变了，检查 `instructions`/工具定义是否每轮都在变 |
| 多笔之间 0 与非 0 交替，且 `provider_account` 不同 | 账号轮换导致跨账号缓存未命中 |

## 自行测试

```sh
bun test                                        # 离线：协议、动态上限、历史合并、流式错误、续接、认证、签到及冒烟判定
XINGCHI_API_KEY=sk-… bun run scripts/smoke.mjs   # 打真实网关
```
