# magpie-plugin-juhe

星驰、ChatflowsAI、OmniAI、Apifuli、Apikey Casa、轻享AI、OpenMinds、AGI、KEY RUO 编程网关，以及 **TokenRouter**、**FreeGG** 的 magpie / OpenCode 供应商插件（本地增强版）。

| 站点 | API 网关 | 账号面板 |
| --- | --- | --- |
| Xingchi（星驰） | <https://api.xingchiapi.com> | <https://xingchiapi.com> |
| ChatflowsAI | <https://ai.chatflowsai.com> | <https://ai.chatflowsai.com> |
| OmniAI | <https://sub.omniai.cc> | <https://sub.omniai.cc> |
| Apifuli（AI福利站） | <https://apifuli.com> | <https://apifuli.com> |
| Apikey Casa（福利站） | <https://apikey.casa> | <https://apikey.casa> |
| 轻享AI | <https://gogo.aiqingxiang.xyz> | <https://gogo.aiqingxiang.xyz> |
| OpenMinds | <https://openminds.one> | <https://openminds.one> |
| AGI | <https://agi.zyxzy.top> | <https://agi.zyxzy.top> |
| KEY RUO | <https://api.keyruo.com> | <https://api.keyruo.com> |
| TokenRouter | <https://api.tokenrouter.com/v1> | <https://www.tokenrouter.com> |
| FreeGG | <https://freegg.app/v1> | <https://freegg.app> |

星驰系九个站点共用 Responses 协议适配、余额读取与签到处理（OpenMinds、AGI、KEY RUO 没有签到活动）；动态对话限制只用于需要的站点，
Apifuli、Apikey Casa、轻享AI、OpenMinds、AGI 与 KEY RUO 明确关闭轮次学习与历史封装。下面带日期的线上实测记录来自星驰，
不代表其他站点也已完成真实账号验证；各站点的具体模型、分组、签到活动及轮次上限以上游返回为准。

**本仓库在原始九站基础上新增/改动的部分**（详见「TokenRouter 与 FreeGG」与文末「改动记录」）：

- 新增两个供应商：**TokenRouter**（New-API 面板 + OpenAI Chat Completions 网关）与 **FreeGG**（New API v1.0.0-rc.49 面板 + 仅 OpenAI Responses 网关，无签到）；
- **每个站点都带自己的图标**：`auth.icon` 取自该站自己的 favicon / logo（原九站 + TokenRouter 用 tokenrouter 的 logo、OpenMinds 用 openminds 的 favicon、FreeGG 用 freegg 的 `logo.png`）；
- 所有站点账号卡片新增**「用量概览」**窗口：`今日 $x · 累计 $y · N 次请求 · M tokens`（来自面板 `usage/dashboard/stats`，`aside: true`）；
- **浏览器登录改版**：不再起临时 Chromium 窗口，改为打开系统默认浏览器（正在用的 ego，自带登录缓存）并由插件直接读浏览器 Local Storage 取 `auth_token`，或按站点提示粘贴 Cookie/令牌。

网关是 OpenAI Responses 兼容的编程客户端网关，只放行已知的编程客户端；插件负责
三件网关特有的事：**User-Agent 白名单**、**Responses 协议改写**和**每日签到**。

## 安装

```sh
magpie plugin add kaipol/magpie-plugin-xingchi      # 从 GitHub 装
magpie plugin login xingchi                        # 或 chatflowsai / omniai / apifuli / apikey-casa / qingxiang / openminds / agi / keyruo
magpie plugin test xingchi                       # 冒烟
magpie plugin login tokenrouter                   # TokenRouter（New-API 面板）
magpie plugin login freegg                        # FreeGG（New API rc.49，需 new_api_refresh Cookie）
magpie quota                                       # 看额度
```

也可以把仓库克隆下来就地加载：

```sh
magpie plugin add ./magpie-plugin-xingchi
```

插件向 Magpie 提供十一个**独立供应商**，分别登录、分别保存账号：

| 供应商 | 登录命令 | 模型 id 前缀 |
| --- | --- | --- |
| `xingchi` | `magpie plugin login xingchi` | `xingchi/…` |
| `chatflowsai` | `magpie plugin login chatflowsai` | `chatflowsai/…` |
| `omniai` | `magpie plugin login omniai` | `omniai/…` |
| `apifuli` | `magpie plugin login apifuli` | `apifuli/…` |
| `apikey-casa` | `magpie plugin login apikey-casa` | `apikey-casa/…` |
| `qingxiang` | `magpie plugin login qingxiang` | `qingxiang/…` |
| `openminds` | `magpie plugin login openminds` | `openminds/…` |
| `agi` | `magpie plugin login agi` | `agi/…` |
| `keyruo` | `magpie plugin login keyruo` | `keyruo/…` |
| `tokenrouter` | `magpie plugin login tokenrouter` | `tokenrouter/…` |
| `freegg` | `magpie plugin login freegg` | `freegg/…`（若已有同名自定义供应商，magpie 会把插件 id 显示为 `freegg-plugin`） |

星驰系九个供应商都有浏览器登录、API key 和网页令牌三种方式；账号、额度、签到、
分组模型列表和请求转发都只属于该供应商。同一邮箱在不同站点是两个独立账号，互不覆盖。
Apifuli、Apikey Casa、轻享AI、OpenMinds、AGI 与 KEY RUO 只适配签到/余额和常规供应商能力，
**不使用对话轮次学习与历史封装**。

浏览器登录现在会打开**系统默认浏览器**（你正在用的 ego，自带登录缓存），不是临时 profile：
插件直接读取浏览器 Local Storage 的 `auth_token` 自动完成登录（详见下节）。
TokenRouter 与 FreeGG 的登录方式见「TokenRouter 与 FreeGG」章节。

`userAgent`、`historyPacking` 等通用选项作用于原有九个站点供应商；TokenRouter / FreeGG 为独立实现，不参与这些轮次/历史选项。`baseUrl`、`panelBaseUrl`
只覆盖星驰地址，不会把其他站点的账号改道到这个地址。
浏览器登录默认使用站点面板地址；自定义网关对应其他登录面板时，需同时设置 `panelBaseUrl`。

旧版本曾把三个站点合并在 `xingchi` 供应商下登录。那批账号仍可继续使用：
`xingchi` 会按账号里的站点标记路由，无需重新登录；新账号请使用各自的供应商。

动态轮次和模型回复预算继续按实际网关、key 和模型分别缓存，分组缓存也按站点隔离。
ChatflowsAI、Apifuli、Apikey Casa、轻享AI、OpenMinds、AGI 与 KEY RUO 不写这些观察值，
请求始终带原始历史发送，也不做本地轮次拒绝。Codex 续接钩子会读取各供应商账号和实际模型分组的观察值。

## 三种登录方式

每个供应商各列出三种登录方式。下面以 Xingchi 为例，其他供应商选择相同方式时
使用各自的账号和凭据：

| 方式 | 怎么填 | 能用模型 | 能自动签到 |
| --- | --- | --- | --- |
| **Xingchi 浏览器登录** | 点一下，在弹出的浏览器里登录 | ✅ | ✅ |
| **Xingchi API key** | `sk-…` | ✅ | ❌ |
| **Xingchi 网页令牌** | 浏览器里的 `access_token` | ✅ | ✅ |

### 浏览器登录（推荐）

选任意星驰系站点的「浏览器登录」后，magpie 会调用 `authorize()` 返回的 `url`
（`<站点>/login`），用**系统默认浏览器**打开它——也就是你平时在用的 ego，已经登录过的
站点直接就是登录状态。插件不会起临时窗口，也不需要你的密码。

插件做的是：轮询读取本机 Chromium 系浏览器（ego lite / Chrome / Edge / Chromium）的
Local Storage leveldb（`…\User Data\Profile *\Local Storage\leveldb\*.ldb|*.log`），
找该站点 host 后面 `auth_token` 位置的 JWT，校验 `exp` 未过期并顺带取 `refresh_token`，
再拿这个会话去面板 `/api/v1/keys` 挑一把（或新建一把）API key 供网关用。读到后 1~3 秒内
自动完成；3 分钟读不到会提示改用「网页令牌」手工粘贴。

> 旧版本是起一个独立的 Chrome / Edge 窗口并用 CDP 读 localStorage（每次都是全新
> profile，要重新登录、也没有缓存）。现在已废弃那套，改为默认浏览器 + 直接读浏览器存储。

浏览器存储位置（只读，不修改浏览器数据）：

| 平台 | 路径 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Citro Labs\ego lite\User Data`、`%LOCALAPPDATA%\Google\Chrome\User Data`、`%LOCALAPPDATA%\Microsoft\Edge\User Data`、`%LOCALAPPDATA%\Chromium\User Data` |
| 老的环境变量 | `XINGCHI_BROWSER` / `XINGCHI_PROFILE` 已不再用于登录流程 |

### 为什么签到不能只靠 API key

签到的状态与领取都用**网页登录的 JWT**，不是 API key（拿 API key 去调会被判成
`INVALID_TOKEN`）。星驰挂在面板的 `/api/v1/user/checkin` 下；ChatflowsAI 和 OmniAI
使用自定义签到页 `/checkin/` 的 `/api/checkin/status` 与 `/api/checkin`。面板登录被
Cloudflare Turnstile 挡着，程序化提交会被拒（`turnstile verification failed`），
所以要么用真浏览器登录（上面的浏览器登录），要么手动复制一次令牌（网页令牌方式）。

### API key 必须绑定分组

面板里的 API key 必须挂在一个分组（group）上，否则网关直接回 403：

```
{"error":{"message":"API Key is not assigned to any group and cannot be used.
 Please contact the administrator to assign it to a group.","type":"permission_error"}}
```

浏览器登录时插件会自己处理这件事：

1. 先看面板里现有的 key，**只挑已经绑定分组的**；
2. 没有的话，从 `/api/v1/groups/available` 取一个可用分组；
3. 如果有一把插件自己建的（名字是 `magpie`）没绑分组，给它补上分组；
4. 都没有就新建一把，**并且带上 `group_id`**。

### 多账号

同一个供应商可以登录多个账号，每个账号单独记一套凭据：

```sh
magpie plugin login xingchi      # 再来一次，用另一个星驰账号登录
magpie plugin login chatflowsai  # ChatflowsAI 是另一个供应商
```

插件会把面板里的邮箱作为账号标识（`accountId`）交给 magpie。同一供应商内不同邮箱
会被存成不同账号，在供应商页和路由组里可以分别选、分别签到、分别看额度；
同一供应商用同一个邮箱重复登录则是更新原账号。所有供应商之间账号完全独立，互不覆盖。

### 专属额度

通过该供应商的「浏览器登录」或「网页令牌」登录后，可在账号用量卡片查看专属额度。只用 API key 登录的账号无法读取专属额度。

### 每日签到

签到走 magpie 的 `auth.checkin` 钩子：开了签到开关后，magpie 每个北京日为每个
已登录账号调一次，结果显示在账号的用量卡片和设置里。

**取令牌**：先在浏览器登录目标站点的面板（以 Xingchi 为例：<https://xingchiapi.com/dashboard>），然后在控制台执行

```js
copy(JSON.stringify({
  access_token: localStorage.getItem("auth_token"),
  refresh_token: localStorage.getItem("refresh_token"),
}))
```

把复制到的 JSON 整块粘进「网页 access_token」那一栏即可；`refresh_token` 会
一并带出来（留空也能签，只是会话过期后要重新登录）。API key 那栏可以留空，
插件会用会话去面板的 `/api/v1/keys` 里自动挑一把现成的，没有就建一把。

```sh
magpie plugin login xingchi   # 或 chatflowsai / omniai / apifuli / apikey-casa，选对应供应商的「网页令牌」
```

之后：

```sh
magpie quota        # 额度窗口上会多一个「每日签到」条目
```

各站点的签到接口：

| 站点 | 状态 / 领取 | 周期与奖励 |
| --- | --- | --- |
| Xingchi | `GET/POST /api/v1/user/checkin` | 由面板返回；通常北京时间 0 点重置 |
| ChatflowsAI | `GET /api/checkin/status`、`POST /api/checkin` | 由站点返回；实测每日 12:00 重置，固定 50 额度 |
| OmniAI | 同上 | 由站点返回；实测每日 0:00 重置，金额与连续天数随状态变化 |
| Apifuli | `GET/POST /api/v1/redeem/checkin` | 由面板返回；北京时间 0 点重置，连续签到逐日提高人民币余额 |
| Apikey Casa | 同上 | 由面板返回；北京时间 0 点重置，签到奖励直接进入余额 |
| 轻享AI | `GET /api/v1/check-in/status`、`POST /api/v1/check-in` | 由面板返回；北京时间 0 点重置，奖励与连续天数看状态 |
| OpenMinds | 无签到活动 | 只接入供应商、余额与计费 |
| AGI | 无签到活动 | 只接入供应商、余额与计费 |
| KEY RUO | 无签到活动 | 只接入供应商、余额与计费 |

所有有签到的站点（星驰、ChatflowsAI、OmniAI、Apifuli、Apikey Casa、轻享AI）都会在额度刷新时
顺带补签（北京时间每日一次，失败 30 分钟后再试），不需要依赖 magpie `settings.json` 里
`pluginCheckins` 的默认值，也不需要手动打开供应商签到开关；已签过或站点未开放时不会重复领取。
OpenMinds、AGI 与 KEY RUO 没有签到活动，只显示余额与计费。

星驰的接口返回：

| 接口 | 返回 |
| --- | --- |
| `GET /api/v1/user/checkin` | `{ enabled, claimed_today, amount, total_count, total_amount }` |
| `POST /api/v1/user/checkin` | `{ status: { … }, amount }` |
| 重复领取 | `{ code, message, reason: "CHECKIN_ALREADY_CLAIMED" }` |

ChatflowsAI 与 OmniAI 的接口返回（字段按站点略有增减，插件按实际值读取）：

| 接口 | 返回 |
| --- | --- |
| `GET /api/checkin/status` | `{ enabled, checked_in, can_checkin, amount, streak, next_reset_at, period_key }` |
| `POST /api/checkin` | `{ code: 0, data: { amount, … } }` |
| 重复领取 | HTTP 409 或 `{ code: 409, message }` |
| 站点未部署签到 | HTTP 404 |

Apifuli 与 Apikey Casa 的接口返回（Apikey Casa 没有 `consecutive_days` 时插件不显示连续天数）：

| 接口 | 返回 |
| --- | --- |
| `GET /api/v1/redeem/checkin?month=YYYY-MM&page=1&page_size=1` | `{ enabled, checked_in, reward, consecutive_days, rewards, records }` |
| `POST /api/v1/redeem/checkin` | `{ code: 0, data: { reward, consecutive_days, checked_in } }` |
| 重复领取 | HTTP 409 或错误消息含「已签到/已领取」 |

轻享AI（新版 Sub2API 签到）的接口返回：

| 接口 | 返回 |
| --- | --- |
| `GET /api/v1/check-in/status` | `{ enabled, checked_in_today, today_reward, current_streak, streak_broken, base_reward }` |
| `POST /api/v1/check-in` | `{ code: 0, data: { already_checked_in, reward_amount, koi_win? } }` |
| 重复领取 | `already_checked_in: true` 或 HTTP 409 |

插件把结果映射成 magpie 的签到语义：

| 站点状态 | outcome |
| --- | --- |
| `enabled: false` | `inactive`（站点没开签到活动） |
| 状态接口 404 | `inactive`（站点没有提供签到） |
| `claimed_today: true` / `checked_in: true` | `done`（今天已签，带累计次数或连续天数） |
| 领取成功 | `claimed`（带 `credit` 额度和可用的 `streak`） |
| `CHECKIN_ALREADY_CLAIMED` / HTTP 409 | `done` |
| 会话过期且 refresh_token 也失效 | `failed`（提示重新登录） |

会话过期时插件会用 `refresh_token` 调 `POST /api/v1/auth/refresh` 换一张新令牌，
并把它写回账号，所以正常情况下不会中途掉线。浏览器登录的账号还挂了 magpie 的
`auth.refresh` 钩子：令牌快过期时 magpie 会主动续期并写回。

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

UA 就是「用哪个客户端身份访问网关」，所以插件把它做成可选项：

```sh
# 预设名（客户端名 + 该客户端的真实版本格式）
magpie plugin options magpie-plugin-xingchi '{"userAgent":"claude"}'

# 或完整的 UA 字符串
magpie plugin options magpie-plugin-xingchi '{"userAgent":"claude-cli/2.1.327 (external, cli)"}'
```

可用预设：

| 预设 | 实际发送的 UA |
| --- | --- |
| `opencode`（默认） | `opencode/1.19.6` |
| `claude` | `claude-cli/2.1.327 (external, cli)` |
| `cline` | `Cline/3.0.74` |
| `cursor` | `Cursor/1.0.3` |
| `omp` | `omp/18.22.2` |
| `pi` | `pi/1.5.2 (darwin; node; arm64)` |
| `kilo` | `kilo-code/7.8.27` |
| `roo` | `Roo-Code/3.0.0` |

每个预设的客户端名和版本号都取自该客户端自己（npm 上的当前版本 /
客户端自己的 UA 构造代码），不是随手编的。

不选时的行为：

- 上游 agent 自带的 UA 若在白名单里就**原样保留**（例如 Claude Code 的
  `claude-cli/2.1.327 (external, cli)`），网关看到的仍是真实客户端；
- 否则替换成默认的 `opencode/1.19.6`；
- 若选中的 UA 被网关 403 拒绝（`client_not_allowed`），插件自动用默认 UA 重试一次。

Claude 模型走 Anthropic Messages。星驰只放行系统提示里带 Claude Code 身份的 Claude 请求
（实测与 UA、请求头无关），所以发往星驰的 Claude 请求如果没有带，插件会在 Messages 的
`system` 或 Responses 的 `instructions` 最前面补上 `You are Claude Code, Anthropic's official CLI for Claude.`；
真 Claude Code 自带这句，原样不动。这相当于以 Claude Code 身份调用，可能违反星驰的使用规则。
插件保留调用方的 UA，不对 Claude 使用 UA 预设或重试，也不发通用 Responses 工具探测。
Claude Opus 4.8、5、5.5 声明 `low / medium / high / xhigh / max` 思考档位，
Claude 的 `max` 不套用 GPT 的 `preserveMax`/`xhigh` 规则。

### 2. Responses 协议

网关实测行为：

| 网关行为 | 插件的改写 |
| --- | --- |
| `previous_response_id` → `previous_response_id is not available for this user` | 删除该字段 |
| `store: true` 无链可用 | 强制 `store: false`，每轮全量回放上下文 |
| `input` 数组里的 `system` / `developer` 角色被丢弃；只发这些角色时上游报 `One of "input" or "previous_response_id" … must be provided` | 提升为 `instructions`；若 input 里只剩 system，则降级成一条 user 消息 |

`chat/completions` 形态的请求体（含 `messages`）原样放行。

#### 会话轮次限制

本节只适用于启用该能力的供应商。**Apifuli、Apikey Casa、轻享AI、OpenMinds、AGI 与 KEY RUO 不参与**：插件不读取也不写入它们的轮次观察值，
不封装历史、不因超限重试，请求按原始历史发送（仍会做 `store`、`previous_response_id`
和 system/developer 角色等协议改写）。

插件根据上游反馈动态学习会话上限，不固定为 20 或 100 轮：

- 上限未知或缓存过期时，发送原始历史。收到明确的 `session_turn_limit_exceeded` 后，
  从结构化字段或中英文错误消息读取轮数，按新值封装原始历史并重试一次。
- 观察值按实际网关、API key 和模型隔离，分组切换使用该组的 key。
  缓存存放在 Magpie 配置目录的 `xingchi-turn-limits.json` 中，只包含密钥等信息的
  SHA-256 组合哈希、轮数和观察时间，不包含 API key 原文。
- 缓存有效期为一小时，成功请求不会延长有效期。上限降低时，新的超限错误立即更新缓存；
  上限提高时，缓存到期后重新发送原始历史，直到触及新的上限。这些请求也是实际业务请求，
  不另外发送探测请求。
- UA 回退和轮次超限各最多重试一次；额度、限流、上下文 token 超限、网络和普通上游错误
  保留其原有失败结果。错误中没有可用轮数时不猜测上限。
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

**ChatflowsAI 不启用对话限制。** ChatflowsAI 已关闭本插件的对话轮次限制与历史封装：
不按用户输入或模型动作计数，不在本地拒绝请求，不改写历史；上游自己的限制错误会原样透传。
ChatflowsAI 仍保留整段缓冲，用来把中断的 200 流转成零输出的可切换错误。

**追加式历史冻结（混合策略）。** 当学到的模型动作上限达到 96 以上，且原生模型动作超过该上限时，
较早的闭合历史改为按文档式窗口冻结：每块最多 90 个模型动作，保留最近的原生动作（至少 6 个），
块使用 `HISTORY_FREEZE_V1` 标记并带稳定的 `block=N` 编号；工具调用、结果、图片、文件和音频
保留为原生内容。冻结块只追加、不重写；后续请求保留旧块，只冻结新的闭合历史，以减少缓存前缀
变化。未决工具、未知类型和独立图片继续留在原生尾部。

与新版 TAAF 冻结设计合并后，每条记录带稳定的 `block` / `seq` 编号，冻结块之后还会附加一条
受限的 `[HISTORY_FREEZE_INDEX]` 索引：列出用户锚点与工具调用状态（是否观察到 output），
默认最多 12 KiB，旧行先省略。索引指向 `block#N:seq#M`，冻结块本身仍是事实来源；如果用户
轮次预算放不下这条索引，插件会自动去掉索引再冻结。冻结还会保证 `item_reference` 的目标和
reasoning 与其后的模型动作落在同一段，任意 `*_call` / `*_output` 工具类型都能配对；可选
`maxBlockTextBytes` 文本预算会把过大的片段留在原生侧，`prepareFreeze` / `measureHistory`
可在发送前报告动作数、条目数和字节数。当前插件仍按学习到的上限决定何时触发，没有采用固定
65% 的保守阈值。

用户轮次限制优先：如果冻结块本身会超出用户轮次预算，整段回退到单归档格式；模型动作上限低于
96 时也继续用单归档。因此低上限通道不受 90/6 窗口限制，高上限通道则获得更稳定的旧块结构。
该冻结路径目前只经离线测试（结构、块稳定、图片、未决工具、回退），尚未在真实上游按 90/6
窗口逐轮验证。

2026-11-25 13:05–13:07（北京时间），通过正在运行的 Magpie 网关验证上述模型回复限制。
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
  JSON 封装为一条历史消息，不生成摘要、不删减原文。上限为 20 时，最近 **15 轮**原生，
  通常合并成 **16 条 user 消息**；上限为 10 时通常合并成 6 条，上限为 100 时通常合并成 96 条。
  工具依赖可能使原生历史保留更多轮，只有合并后不超过实际观察上限时才发送封装。
- 最近的工具调用与结果保持原格式。跨越边界的工具引用会连同原始调用保留；若无法找到
  能减少轮数的安全边界，保持原请求，避免拆开未完成的工具链。
- 旧图片、文件、音频继续作为原生附件发送，历史 JSON 用编号关联它们。
- 封装说明明确要求按原始角色和时间顺序阅读，延续尚有效的用户约束、纠正记录与未完成任务；
  区分助手陈述、工具证据和当前指令，保留精确路径、代码与数值，避免重复执行已经完成的工具调用。
- 此操作改变旧历史的消息结构，不减少其 token 占用，也不提高模型上下文窗口。
- 旧版按 100／95 轮生成的封装也会继续合并，展开原有历史并保留原文，避免嵌套 JSON。

2026-11-21 20:45（北京时间），旧版按 100／95 轮规则将 101 轮历史发送为 96 条 user 消息，
实测返回 HTTP 200、`completed`；模型能读回第一条旧消息的原文标记，
也能同时读出近期原生工具调用的结果。

20:54–20:55 的补充对照中，原生 100 轮和带详细封装说明的 101 轮请求均正确返回相同的
项目标识、早期纠正后的数值、旧工具测试结果、近期工具结果和最新待办，且没有重新调用
已完成的工具。这是有限场景的语义验证，封装仍会改变旧历史的消息结构。

可在下文的 Magpie 插件选项中把 `historyPacking` 改为 `false`，关闭历史合并。
关闭后或遇到无法安全合并的历史时，若上游仍报轮次超限，按提示新建会话。

#### Codex 自动续接（可选）

打开 **插件 → 已安装 → Xingchi / ChatflowsAI / OmniAI → 选项**。如果有多份本插件，选 Magpie 正在使用的那份；
使用下方钩子时，脚本也应来自同一份以本地绝对路径登记的插件。

| 选项 | 默认值 | 用途 |
| --- | --- | --- |
| `historyPacking` | `true` | 在原会话内合并较早的原文；无需 Codex 钩子。 |
| `bufferChatflowsStream` | `true` | ChatflowsAI 先读完整个回复再交给 magpie；星驰只对 max 推理档这样做。上游 200 后中断时保持零输出并返回可切换错误；代价是首字延迟到整段完成。关闭后全部恢复边读边转发，但已输出的中断无法再换供应商。 |
| `codexAutoHandoff` | `false` | 通过下方的 Codex 钩子自动创建续接会话。 |
| `codexAutoOpen` | `true` | 交接完成后在 Codex 桌面端打开新会话；仅在自动续接开启时作用。 |

如果选项显示为 JSON 编辑框，修改对应的 `true` / `false` 后点击 **保存**，其余字段保持原样。
只用原文封装时，将 `codexAutoHandoff` 设为 `false`，自动创建和跳转都会停止；
想自动创建但不跳转时，将 `codexAutoOpen` 设为 `false`。
如果通过命令行修改了选项，而 Magpie 界面仍显示旧值，请先刷新插件页再查看，避免把旧值重新保存。

1. 确认本机能运行 `node` 和支持 `app-server`、`Stop` 钩子的 `codex`。
2. 将 [示例](examples/codex-handoff.hooks.json) 的 `Stop` 条目合并进 Codex 的 `hooks.json`
   （默认 `~/.codex/hooks.json`），保留已有钩子，并把脚本路径改成实际的绝对路径。示例的 `--all-projects`
   覆盖所有通过 Magpie 使用 `xingchi/`、`chatflowsai/`、`omniai/`、`apifuli/`、`apikey-casa/`、`qingxiang/`、`openminds/`、`agi/` 或 `keyruo/` 模型的本机 Codex 会话，
   包括其他项目和 Git worktree。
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
交接回复只整理状态并等待下一条用户指令。交接完成后，标题会设为 `网关续接 · YYYY-MM-DD HH:mm:ss`
（北京时间），脚本会请求 Codex 桌面端打开新会话。若只想创建，可关闭 `codexAutoOpen`，或在钩子命令末尾加 `--no-open`。
没有桌面端或打不开时，仍可执行提示中的 `codex resume <会话ID>`。需要编辑文件时，在新会话中选择相应权限。

交接会把旧会话的首轮需求、部分较早的用户要求和最近四轮的文本摘录发给同一模型，以保留约束与任务状态。
旧会话及其已有的本地记录不会被修改、归档或删除。新会话只带文字摘录，图片、工具原始输出和未选中的历史不会自动带入。
续接阈值随观察值变化，仍是本地触发点，不等同于请求体实际携带的历史轮数。
每个旧会话最多尝试创建一次，即使等待超时也不会另建重复会话。如果提示失败，可先查看提示中的新会话 ID；
必要时在核实没有新会话后，删除 Codex 配置目录下 `xingchi-handoff/<旧会话ID>.txt` 以允许重试。

### 3. 每日签到

见上面的「每日签到」一节。星驰的签到接口在面板的 `/api/v1` 下；ChatflowsAI 与
OmniAI 在自定义签到页的 `/api/checkin` 下。两者都用网页登录的 JWT 鉴权。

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

探测用 `tool_choice` 强制调用：只带 `tools` 而不强制时，模型可以走纯文本回答，
网关的通道检查就不会触发（实测 `tool_choice: none` 在不支持工具的通道上也通过，
会误判成支持）。

探测结果按（网关, key, 模型）缓存 6 小时，最多 4 个并发——账号池不会几分钟一变，
不必每次登录都重打一轮。
同名模型在不同分组中使用各自的 key 分别探测，工具能力同时同步到宿主读取的能力字段。

### 5. 其他已验证事实

- 工具调用：Responses 的 `function_call` / `function_call_output` 与 chat 的
  `tool_calls` / `tool` 角色都正常；`strict: true` 也被接受。
- 推理：`reasoning.effort`（Responses）与 `reasoning_effort`（chat）接受
  `minimal / low / medium / high / xhigh / max`。
- 流式：Responses 返回标准 `response.*` SSE 事件；chat 返回标准 `chat.completion.chunk`。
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

分组信息缓存在 Magpie 配置目录中：星驰默认地址保留 `xingchi-groups.json`，其他站点或自定义
地址使用带网关／面板地址哈希的文件名。只有 API key 的账号没有面板会话，读取对应站点缓存标出倍率。

## 模型

登录后插件拉网关的**实时清单**（`/v1/models`），只列出这个账号池现在真能用的文本模型；
图片模型（`gpt-image-*`）过滤掉。

**全部 16 个静态兜底模型**的上下文/输出值已按上游目录 [`models.dev/api.json`](https://models.dev/api.json)（2026-11-20）同步。
`gpt-5.6-*`、`gpt-6-sol/luna/astra`、`gpt-6.1-*`、`gpt-5.5`、`gpt-5.4` 为 1050000/128000；
`gpt-6` 沿用 `gpt-6-astra` 别名规格；`gpt-5.4-mini` 与 `gpt-5.2` 为 400000/128000；
`gpt-5.3-codex-spark` 为 128000/32000。`codex-auto-review` 无上游目录条目，保留 128000/32768 兜底。

**GPT-6.1 Sol 总上下文为 1050000 tokens，最大输出为 128000。**输出额度包含在总窗口中。
星驰这把 Key 的模型专属 Codex 清单另报 `context_window: 500000`、`max_context_window: 872000`；
普通 `/v1/models` 不返回该信息。客户端配置采用所选的模型 API 窗口，不代表星驰每个上游渠道均已实测支持完整 1050000。

工具能力由实测决定（见「按模型的上游通道」），不写死在清单里。

## 思考等级与「思考过程」显示

模型清单里的等级就是 magpie 发给厂商的 `reasoning.effort`：low / medium / high /
xhigh / max（magpie 还会自己加一个 ultra，它发出去时按 max 处理）。

**max 档位由 `preserveMax` 控制，默认开启：**

| 选项 | 行为 |
| --- | --- |
| `preserveMax: true`（默认） | GPT 的 `max` 原样发送，`ultra` 归一为 `max`；只有上游明确返回“不支持/无效的 effort 或 max”时，插件才把这次请求改成 `xhigh` 重试一次 |
| `preserveMax: false` | 恢复旧行为：GPT 的 `max`/`ultra` 一律发送 `xhigh` |

上游如果只是静默忽略 `max`，不会触发降级重试；需要看实际服务记录或 `tier_served`。
Claude 的 `max` 始终保留，不受该开关影响。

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

**网关用量为零时的面板回退。** 部分站点（实测 ChatflowsAI）的网关 `/v1/usage`
只返回余额，`usage.today` / `usage.total` 全为 0，真实消耗只在面板的
`/api/v1/usage/dashboard/stats` 里。插件在网关字段为 0 或缺失时并行读取该面板统计
（旧版本回退 `/api/v1/usage/stats?period=today`），用 `today_actual_cost`、
`total_actual_cost`、`today_requests`、`today_tokens` 补上「累计消费」和「今日消费」。
这需要面板令牌，即浏览器登录或网页令牌方式；只有 API key 的账号没有这份面板数据。

**额度查询超时。** 网关 `/v1/usage` 最多等 9 秒，面板统计、面板余额和签到状态并行读取。
网关超时、断连或返回非 2xx 时，插件改用面板的 `dashboard/stats` 与 `/user/profile` 余额，
仍然显示「累计消费」「今日消费」和「余额」，不再让整张卡片报 `The operation timed out`。
只有网关和面板都拿不到数据时才返回错误。

**ChatflowsAI 整段缓冲与路由组切换。** Magpie 的路由组只在“还没有任何回复内容发给 agent”
时切换到下一个成员。ChatflowsAI 偶尔先返回 200、发出部分文本后再中断，此时 Magpie 为
避免重复输出会拒绝切换。插件默认把 ChatflowsAI 的 Responses 流先读完：正常时一次放出完整
流，失败时还没有字节流向 magpie，改为返回 502/429 等可切换错误，路由组就能继续问下一个
供应商。代价是 ChatflowsAI 的首字时间变成整段生成时间；可在插件选项里把
`bufferChatflowsStream` 设为 `false` 恢复流式。

星驰只对 `reasoning.effort=max` 的请求做同样的整段缓冲：max 档的长回复最容易在正文之后被
上游 `HTTP/2 stream failed` 或 `response stream timed out` 中断，缓冲后这类失败仍是零输出，
路由组可以安全换成员；普通档位继续边读边转发，`max` 请求的首字时间变为整段生成时间。
缓冲失败后的同账号重试只在一定时间内进行（约 90 秒），已经等了几分钟的长请求不再重试，
避免把等待时间翻倍。此行为只作用于 `/responses` 流，Chat Completions 的 `[DONE]` 流和
普通 JSON 响应不受影响。

**关于额度与走势图。** 钱包制没有真实额度上限，`余额 + 累计消费` 不是一个站点配额。
插件不再造一个「已用 / 上限」的假额度窗口：钱包账号只显示「累计消费」和「今日消费」，
顶层的 `balance` 给出卡片底部的「余额」，magpie 也就用这条余额曲线画走势。
只有网关真的报了 `quota.limit`（面板里设置了配额上限）时才显示「额度」窗口，
显示成「已用 / 上限」。这样 ChatflowsAI 不会再出现 430 / 1700 这种被误读成额度的数字。

用了「网页令牌」登录时，账号卡片上还会多一个「每日签到」的窗口，显示今天是否已签、
累计签到次数。这是 `aside` 窗口，不参与路由决策。

**「用量概览」窗口（2026-12-18 新增，所有站点）。** 除上述窗口外，每个站点的账号卡片都新增
「用量概览」窗口，显示 `今日 $x · 累计 $y · N 次请求 · M tokens`（`aside: true`）。
星驰系站点来自面板 `usage/dashboard/stats` 的 `today_*` / `total_*` 字段（TokenRouter / FreeGG 为各自面板接口）；
这需要面板会话令牌（浏览器登录或网页令牌方式），只有 API key 的账号只能显示余额/无面板数据。

## TokenRouter 与 FreeGG（扩展站点，2026-12-18 / 12-21）

这两家不是星驰系 Sub2API 面板，单独实现（`createTokenRouterPlugin` / `createFreeGGPlugin`，
导出 `TokenRouterPlugin` / `FreeGGPlugin`，不在 `SITES` 里）。

### TokenRouter（tokenrouter.com）

- 控制台 `https://www.tokenrouter.com` 是 New-API 系；面板 API 在
  `https://tokenrouter-backend-api.tokenrouter.com/backend-api`，**鉴权三件套缺一不可**：
  `Authorization: Bearer <localStorage.token>` + `Cookie: session=<HttpOnly session>` + `TokenRouter-User: <uid>`。
  另有 `Origin/Referer: https://www.tokenrouter.com/`。
- 网关 `https://api.tokenrouter.com/v1`：**OpenAI Chat Completions（`/v1/chat/completions`）为主协议**
  （插件 config provider `npm: "@ai-sdk/openai-compatible"`，模型条目 `api.npm` 同）。`/v1/responses`
  虽能通，但底层是 Chat 引擎转的，不支持 `prompt_cache_key` / `prompt_cache_retention` / `store` /
  `include` / `truncation` / `previous_response_id` / `text.verbosity`，所以插件在 loader 里仍保留
  `trSanitizeInit/trSanitizeBodyText` 剥离这些字段做兜底（如果客户端走 Responses）。
- 登录方式：浏览器登录（默认浏览器打开控制台，粘贴 `{"token":"…","session":"…","uid":"…"}` 三合一 JSON）、
  API key（仅转发）、网页令牌（token / session / uid / 可选 apiKey）。
- 登录成功后默认新建（或复用）名为 `magpie` 的 API key（`POST /api/token/` 创建后立即返回完整 key，无 `sk-` 前缀需补）。
  过期时间 30 天（`expired_time=-1` 永不过期需 IP 白名单 /24 或更窄，`0.0.0.0/0` 被拒）。
- 用量窗口：账户余额 / 今日消耗 / 用量概览。额度换算 `quota_per_unit=500000`（USD），
  面板数据来自 `/api/user/self`、`/api/user/self/balance`、`/api/data/self`、`/api/status`。
  余额为 0 的账号调用付费模型返回 403 `insufficient_user_quota`；免费模型可用。
- 已知：`z-ai/glm-5.3-flash-free` 上游会挂起（45s 超时），`deepseek/deepseek-v4.1-flash-1214-free` 正常。

### FreeGG（freegg.app）

- New API **v1.0.0-rc.49**（`/api/status` 的 `version`）；面板与网关同域 `https://freegg.app`，网关 `https://freegg.app/v1`。
- 站点图标：`https://freegg.app/logo.png` 压到 128×128 PNG 存为 `FREEGG.icon`。
- **鉴权（和 TokenRouter 完全不同）**：
  - 面板是 GitHub OAuth 登录；浏览器里是 HttpOnly Cookie `new_api_refresh`（path `/api/user/auth`，约 30 天），
    登录状态不在 localStorage（localStorage 只有 status / system-config-storage 之类）。
  - `POST /api/user/auth/refresh`（Cookie: `new_api_refresh=<值>`）→ `{success, data:{access_token, access_expires_at,
    token_type:"Bearer", session:{…}, user:{id, username, role, quota, used_quota, group, request_count, …}}}`
  - `access_token` 仅 **15 分钟**；响应 **Set-Cookie 轮换** `new_api_refresh`，插件把新值写回 metadata 并
    （调试期）同步回 ego 的 cookie，否则两边的 cookie 链会失步被踢回 `/sign-in`。
  - 用 `Authorization: Bearer <access_token>` 调面板接口：`/api/user/self`、`/api/user/self/groups`、
    `/api/user/models`、`/api/token/?p=1&size=100`、`/api/data/self`、`/api/log/self/stat`、`/api/log/self/`。
  - `POST /api/token/` 创建令牌**只返回 `{message, success}` 没有 data**；随后要
    `GET /api/token/?p=1&size=100` 找新 id，再 `POST /api/token/<id>/key` 拿 48 位 key（补 `sk-`）。
    已有的 `dsh` 令牌 id=10250，插件自动建的 `magpie` 令牌 id=10260。
  - 没有签到：`/api/status.checkin_enabled=false`，`/api/user/checkin` 返回 "Check-in feature is not enabled"。
  - `/api/user/self/balance` 404（没有这个接口）；`/api/user/token` 403（系统级 access token，普通用户拿不到）。
  - `GET /api/usage/token`（API key Bearer）→ `{data:{unlimited_quota, user_quota:{total_available, total_used}, …}}`，
    magpie 自带的新 API 余额探测会用它（÷500000 → $）。
- **网关只提供 OpenAI Responses API**：
  - `GET /v1/models` → `gpt-6.1-sol`（`owned_by: advanced_custom`，`supported_endpoint_types: ["openai","anthropic","openai-response"]`），当前账号只看到 1 个模型。
  - `POST /v1/chat/completions` → **410 endpoint_retired**：FreeGG 现在只服务 `POST /v1/responses`，Chat Completions 与 Anthropic Messages 已下线。
  - 所以插件 `npm: "@ai-sdk/openai"`（Responses），**不是** `@ai-sdk/openai-compatible`。
  - 2026-12-21 实测 `POST /v1/responses` 返回 **401 "无效的令牌"**（`magpie provider test freegg-plugin` 同样）：
    响应头 `x-oneapi-request-id` 与 body 里的 request id 不同，站点 `/api/log/self` 记录为
    `status_code=401, error_type: openai_error, request_path:/v1/responses`（type=5 错误日志），
    `dsh` 与新建 `magpie` token 都一样 → **freegg 上游渠道返回的 401，站点侧问题**，与插件协议/key 无关。
- 登录方法：oauth「FreeGG 浏览器登录」（默认浏览器打开控制台 + 粘贴 `new_api_refresh` Cookie 值）、
  网页令牌「FreeGG 刷新 Cookie」（`new_api_refresh` 值，可带整段 `new_api_refresh=…`，可选 API key）、「FreeGG API key」。
- 用量窗口：账户余额 / 今日消耗 / 用量概览（`quota_per_unit=500000`，`user.quota/500000` → 余额，`used_quota/500000` → 累计，
  今日来自 `/api/data/self` 小时桶）。2026-12-20 为 $100，次日 +$20 每日额度 → $120。
- ⚠️ 若 magpie 里已有用户手工创建的 `id=freegg` 的 custom 供应商（protocol responses，key 是 dsh 的），
  插件 provider 会被 magpie 命名为 **`freegg-plugin`**；`magpie quota freegg-plugin` / `magpie provider freegg-plugin`
  才是本插件，`magpie quota freegg` 是那个旧 custom 供应商。

### 自动同步

插件仓库：<https://github.com/x-x-xqh/magpie-plugin-xingchi>（private，main）。
Windows 计划任务 `magpie-plugin-xingchi-sync`（每 5 分钟）运行会话目录 `同步插件到GitHub.ps1`：
`magpie-plugin-xingchi-current/` → robocopy 到 `github-repo/` → `git add -A` → commit `sync: <时间>` → push；
无改动不提交。仓库另含 `插件结构与接入说明.md`（完整接入标准、每站字段、探站脚本说明、历次排障记录）。

## DSH 接入星驰 GPT-6.1 Sol / GPT-6.3 Astra（Responses + Codex 请求头）

星驰 2026-12-23 起对 OpenAI 模型（GPT 系）启用了客户端白名单：只放行官方 Codex 客户端，
`opencode/…`、`claude-cli/…` 等 UA 会返回 `403 client_not_allowed`；`/v1/chat/completions` 已停用，
必须用 **Responses API**（`/v1/responses`）。

本插件（v0.13.0 之后）已处理：

- `config.provider.xingchi.npm = "@ai-sdk/openai"`（Responses），模型条目 `api.npm = "@ai-sdk/openai"`；
- 星驰的 OpenAI 模型请求统一带 `User-Agent: codex_cli_rs/0.179.0` 和 `originator: codex_cli_rs`；
- Claude 模型与其它站点维持原来的 UA 放行表；
- 403 时不再回退到 `opencode` UA。

DSH 侧只需要在 **Magpie · Responses** 里选 `xingchi/gpt-6.1-sol` 或 `xingchi/gpt-6.3-astra`，
请求经 `http://127.0.0.1:3425/v1/responses` 由本插件改写请求头后发往星驰。

## 改动记录（相对原始九站 README）

| 日期 | 改动 |
| --- | --- |
| 2026-12-18 | 给每站加自己的 `auth.icon`（站点 favicon/logo）；新增「用量概览」窗口（今日/累计/请求/tokens） |
| 2026-12-18 | 接入 **TokenRouter**：New-API 面板三件套鉴权 + 余额/用量窗口 + API key 自动创建；协议确定为 **OpenAI Chat Completions**（`@ai-sdk/openai-compatible`）；保留 Responses 字段剥离兜底 |
| 2026-12-18 | 浏览器登录改走**系统默认浏览器**（ego，带缓存） |
| 2026-12-19 | 星驰系站点浏览器登录进一步自动化：直接读本机浏览器 Local Storage leveldb 的 `auth_token`（ego/Chrome/Edge），不用手工粘贴（参考 jarvisai 的 default-browser 流程；WorkBuddy/Trae 用的是站点 OAuth 回调/state 轮询） |
| 2026-12-19 | OpenMinds 面板会话过期排障：网页 JWT 过期 + 无 refresh_token → 读 ego localStorage 新 token 写回 `plugin-auth.json` |
| 2026-12-21 | 接入 **FreeGG**：`new_api_refresh` Cookie → 15 分钟 `access_token`（轮换 cookie）；仅 Responses 网关；无签到；provider 名 `freegg-plugin`（避开已有 custom `freegg`） |
| 2026-12-23 | 星驰 OpenAI 模型适配 Codex 客户端校验：Responses 协议 + `User-Agent: codex_cli_rs/0.179.0`、`originator: codex_cli_rs` 请求头，供 DSH 经 Magpie 网关直接使用 |
| 2026-12-19 | 插件推到 GitHub `x-x-xqh/magpie-plugin-xingchi`（private）+ 文档 `插件结构与接入说明.md` + Windows 计划任务每 5 分钟自动同步 |

## 自行测试

```sh
bun test                                             # 离线：协议、动态上限、历史合并、流式错误、多站点隔离、续接、认证、签到及冒烟判定
MAGPIE_API_KEY=sk-… bun run scripts/smoke.mjs        # 打真实网关，默认星驰
MAGPIE_API_KEY=sk-… bun run scripts/smoke.mjs omniai # 指定站点：xingchi / chatflowsai / omniai
```
