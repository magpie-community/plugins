# magpie-plugin-gateways

星驰、ChatflowsAI、OmniAI、Apifuli、Apikey Casa、轻享AI、OpenMinds、AGI、KEY RUO、Pirten 与 JarvisAI 编程网关的 magpie / OpenCode 供应商插件。

| 站点 | API 网关 | 账号面板 |
| --- | --- | --- |
| Xingchi（星驰） | <https://api.xingchiapi.com> | <https://xingchiapi.com> |
| ChatflowsAI | <https://ai.chatflowsai.com> | <https://ai.chatflowsai.com> |
| OmniAI | <https://sub.omniai.cc> | <https://sub.omniai.cc> |
| Apifuli（AI福利站） | <https://apifuli.com> | <https://apifuli.com> |
| Apikey Casa（福利站） | <https://apikey.casa> | <https://apikey.casa> |
| 轻享AI | <https://gogo.aiqingxiang.xyz> | <https://gogo.aiqingxiang.xyz> |
| OpenMinds | <https://openminds.one> | <https://openminds.one> |
| AGI | <https://api.duduplus.cv> | <https://api.duduplus.cv> |
| KEY RUO | <https://api.keyruo.com> | <https://api.keyruo.com> |
| Pirten | <https://free.pirten.com> | <https://free.pirten.com> |
| JarvisAI | <https://jarvisai.to> | <https://jarvisai.to> |

十一个站点共用 Responses 协议适配、余额读取与签到处理（AGI、KEY RUO、Pirten 没有签到活动，OpenMinds 为每日领取）；动态对话限制只用于需要的站点，
Apifuli、Apikey Casa、轻享AI、OpenMinds 与 JarvisAI 关闭轮次学习与历史封装；AGI 与 KEY RUO 启用自适应的轮数学习与历史封装；Pirten 默认保留原始会话与工具记录（preserve），不做打包和自动批次切换。下面带日期的线上实测记录来自星驰，
不代表其他站点也已完成真实账号验证；各站点的具体模型、分组、签到活动及轮次上限以上游返回为准。

网关是 OpenAI Responses 兼容的编程客户端网关，只放行已知的编程客户端；插件负责
三件网关特有的事：**User-Agent 白名单**、**Responses 协议改写**和**每日签到**。

## 安装

```sh
magpie plugin add kaipol/magpie-plugin-gateways      # 从 GitHub 装
magpie plugin login xingchi                        # 或 chatflowsai / omniai / apifuli / apikey-casa / qingxiang / openminds / agi / keyruo / pirten / jarvisai
magpie provider test xingchi                       # 冒烟
magpie quota                                       # 看额度
```

也可以把仓库克隆下来就地加载：

```sh
magpie plugin add ./magpie-plugin-gateways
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
| `pirten` | `magpie plugin login pirten` | `pirten/…` |
| `jarvisai` | `magpie plugin login jarvisai` | `jarvisai/…` |

每个供应商都有浏览器登录、API key 和网页令牌三种方式；也可以统一用
`magpie plugin login <供应商id> <1|2|3>`（1 浏览器登录、2 API key、3 网页令牌）完成命令登录，
命令提示和过期错误都会使用实际供应商 id 与名称。账号、额度、签到、分组模型列表和请求转发都只属于该供应商。同一邮箱在不同站点是两个独立账号，互不覆盖。
Apifuli、Apikey Casa、轻享AI、OpenMinds 与 JarvisAI 只适配签到/余额和常规供应商能力，
**不使用对话轮次学习与历史封装**；AGI 与 KEY RUO 使用自适应的轮次学习与历史封装；
Pirten 默认保留原始会话（preserve）、支持 `ultra`/`persistent` 推理档位，并可在 78 轮或 180K tokens 时通过 Codex 钩子交接。

浏览器登录会打开对应站点的 `/login`，每次使用独立的临时 profile。网页令牌格式
与下文相同，需从对应站点获取；只有 API key 时选择该供应商的「API key」方式。

`userAgent`、`historyPacking` 等通用选项作用于十一个供应商。`baseUrl`、`panelBaseUrl`
只覆盖星驰地址，不会把其他站点的账号改道到这个地址。
浏览器登录默认使用站点面板地址；自定义网关对应其他登录面板时，需同时设置 `panelBaseUrl`。

旧版本曾把三个站点合并在 `xingchi` 供应商下登录。那批账号仍可继续使用：
`xingchi` 会按账号里的站点标记路由，无需重新登录；新账号请使用各自的供应商。

动态轮次和模型回复预算继续按实际网关、key 和模型分别缓存，分组缓存也按站点隔离。
ChatflowsAI、Apifuli、Apikey Casa、轻享AI、OpenMinds 与 JarvisAI 不写这些观察值，
请求始终带原始历史发送，也不做本地轮次拒绝；AGI、KEY RUO 与其他启用轮次学习的站点一样写入观察值。Codex 续接钩子会读取各供应商账号和实际模型分组的观察值。

## 三种登录方式

每个供应商各列出三种登录方式。下面以 Xingchi 为例，其他供应商选择相同方式时
使用各自的账号和凭据：

| 方式 | 怎么填 | 能用模型 | 能自动签到 |
| --- | --- | --- | --- |
| **Xingchi 浏览器登录** | 点一下，在弹出的浏览器里登录 | ✅ | ✅ |
| **Xingchi API key** | `sk-…` | ✅ | ❌ |
| **Xingchi 网页令牌** | 浏览器里的 `access_token` | ✅ | ✅ |

### 浏览器登录（推荐）

选「Xingchi 浏览器登录」后，插件会起一个独立的 Chrome / Edge 窗口并打开
<https://xingchiapi.com/login>。你在那个窗口里正常登录（邮箱密码 + Turnstile，
或者 linux.do / GitHub 第三方登录都行），**登录完插件自动接手**，不用复制任何东西。

插件做的是：给浏览器开一个调试端口，用 CDP 读页面里的
`localStorage.auth_token` / `refresh_token`，再拿这个会话去面板的
`/api/v1/keys` 挑一把（或新建一把）API key 供网关用。整个过程不需要你的密码。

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

登录与模型刷新时插件的 key 处理规则：

1. 先看面板里现有的 key，**只挑已经绑定分组的**；
2. 默认只复用已有 key，不创建也不会改绑；显式开启 `autoProvisionKeys: true` 后，没有可用 key 时才从 `/api/v1/groups/available` 取一个可用分组，补绑名为 `magpie` 的未分组 key，或新建一把并带上 `group_id`；
3. 主 key 在面板中消失或被禁用时，模型刷新会保留仍可用的分组 key，并在后续请求中拒绝回落到失效主 key（返回 503 `primary_key_unavailable`，响应头 `X-Magpie-Sign-In: kept` 表示仍有可用分组 key，`expired` 表示全部失效）；额度卡片仍读取面板数据，并标记 `signIn` 状态；
4. 分组清单、key 清单读取失败或结构异常时不会当作空账号清空路由，保留上次已确认的分组与模型映射。

### 多账号

同一个供应商可以登录多个账号，每个账号单独记一套凭据：

```sh
magpie plugin login xingchi      # 再来一次，用另一个星驰账号登录
magpie plugin login chatflowsai  # ChatflowsAI 是另一个供应商
```

插件会把面板里的邮箱作为账号标识（`accountId`）交给 magpie。同一供应商内不同邮箱
会被存成不同账号，在供应商页和路由组里可以分别选、分别签到、分别看额度；
同一供应商用同一个邮箱重复登录则是更新原账号。十个供应商之间账号完全独立，互不覆盖。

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
| OpenMinds | `GET /claim/api/status`、`POST /claim/api/daily` | 每日领取页 `/custom/claim` 的接口；北京时间 23:59 窗口自动领取，手动领取不受时段限制 |
| AGI | 无签到活动 | 只接入供应商、余额与计费 |
| KEY RUO | 无签到活动 | 只接入供应商、余额与计费 |
| Pirten | 无签到活动 | 只接入供应商、余额与计费 |
| JarvisAI | `GET /perks/api/status`、`POST /perks/api/checkin` | 福利页 `/perks/` 的接口；状态在 `checkin` 子对象，金额与连签看状态；北京时间 0 点重置 |

所有有签到的站点（星驰、ChatflowsAI、OmniAI、Apifuli、Apikey Casa、轻享AI、JarvisAI，以及 OpenMinds 每日领取）都会在额度刷新时
顺带补签/领取（北京时间每日一次，失败 30 分钟后再试），不需要依赖 magpie `settings.json` 里
`pluginCheckins` 的默认值，也不需要手动打开供应商签到开关；已签过或站点未开放时不会重复领取。
OpenMinds 的自动领取只在北京时间 23:59 到当日结束的窗口内执行，窗口外额度刷新不会提前领取；
手动 `auth.checkin` 不受时段限制。AGI 与 KEY RUO 没有签到活动，只显示余额与计费。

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

OpenMinds 每日领取（`/custom/claim` 页面背后的接口，直接返回 JSON、不带 `{code,data}` 包装）的返回：

| 接口 | 返回 |
| --- | --- |
| `GET /claim/api/status` | `{ enabled, claimed_today, claimed_amount, available, target_usd, balance }` |
| `POST /claim/api/daily` | `{ amount }` |
| 未登录/已领取 | HTTP 401 `{ error: "请先登录" }`，或状态里 `claimed_today: true` |

JarvisAI 福利签到（`/perks/` 页面背后的接口，同样直接返回 JSON）的返回：

| 接口 | 返回 |
| --- | --- |
| `GET /perks/api/status` | `{ user: { banned }, checkin: { done, amount, streak, tomorrow, ladder } }` |
| `POST /perks/api/checkin` | `{ amount, streak, capped?, cap? }` |
| 未登录/不可用 | HTTP 401 `{ error: "请先登录" }`，或状态里 `banned: true` |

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
magpie plugin options magpie-plugin-gateways '{"userAgent":"claude"}'
```

可用预设：`opencode`（默认）、`claude`、`cline`、`cursor`、`omp`、`pi`、`kilo`、`roo`，
也可以直接给完整的 UA 字符串。不选时保留上游 agent 自带的 UA（若在白名单里）。
详见下面的「User-Agent 白名单」。

## 网关聚合（NewAPI / Sub2API）

除了上面十个固定站点，插件还内置两类可自定义地址的网关聚合供应商。每个账号是一组
**Base URL + API Key**，多个账号自动汇成同一个模型池，由 Magpie 做负载与故障切换；
同一个模型可以来自同一站点的多把 key，也可以来自不同站点。

| 供应商 | 工厂 / slot 导出 | 适配能力 |
| --- | --- | --- |
| **NewAPI / One API** | `NewapiPlugin`、`NewapiSite1`…`NewapiSite8` | `/v1/models` 模型目录、API key 转发；可选 **System access token** 读取钱包余额、订阅余量和每日签到（`/api/user/self`、`/api/subscription/*`、`/api/user/checkin`）；供应商图标使用 New API 官方图标 |
| **Sub2API** | `Sub2apiPlugin`、`Sub2apiSite1`…`Sub2apiSite8` | `/v1/models` 模型目录、API key 转发、`/v1/usage` 套餐/配额限制/钱包余额；GPT/Codex 请求自动补官方客户端身份与会话头 |

### 登录方式

| 供应商 | 提问 | 说明 |
| --- | --- | --- |
| NewAPI | `baseURL`、`apiKey`、`accessToken`（可选）、`userId`（可选） | `baseURL` 在未配置站点时询问，带不带 `/v1` 都行；`accessToken` 填 NewAPI 控制台的 System access token（`nap_…` 或旧版令牌），只用于余额、订阅和签到，留空仍可正常使用模型；旧版令牌通常还需 `userId`（面板里用户 ID 或令牌归属用户） |
| Sub2API | `baseURL`、`apiKey` | 地址同样可带 `/v1` |

同一个供应商可以登录多个账号（不同站点的 key，或同一站点的多把 key），账号名取面板用户名
或 `host …key 末四位 [hash]`。每个账号只使用自己的 Base URL 与 key，loader 拒绝把凭据发往
该账号站点以外的地址。

### 按地址区分供应商（`sites` 选项）

默认所有账号聚合在 `newapi` / `sub2api` 一个供应商下（同一 provider 下
多个账号分别用各自的地址和 key 读模型，模型清单可以不同）。若想让**不同地址的网关**像固定
站点那样各占一行独立供应商（各自显示登录邮箱与模型数、独立模型目录、额度、路由组前缀
`<id>/<model>`），在插件选项里配置 `sites` 数组（每类最多 8 个，对应上面的 slot 导出）：

```json
{
  "sites": [
    { "id": "relay-a", "kind": "newapi", "name": "Relay A", "url": "https://api.a.example", "models": ["gpt-*"] },
    { "id": "relay-b", "kind": "sub2api", "name": "Relay B", "url": "https://api.b.example", "exclude": ["*-embedding"] }
  ]
}
```

- `id`：provider id（小写字母/数字/`-`/`_`，≤40）；不写时用地址的 host 派生
- `kind`：`newapi`（默认）/ `sub2api`，决定由哪类 provider 接管
- `name`：显示名称；不写用 `id`
- `url`：站点根地址（可带 `/v1`，会自动去掉）；不写时每次登录询问
- `models` / `exclude`：可选模型过滤，支持精确 id、尾部 `*` 前缀和 `/正则/`
- 配置了固定 `url` 的站点，登录时不再询问地址，直接填 API key（NewAPI 另有可选的访问令牌/用户 ID）

**不同地址分开，同一地址不分开**：每个不同 `url` 各占一行 provider；同一个 `url` 的多个
账号不再新增行，而是登录到同一个 provider 下（重复条目会被忽略并在 stderr 提示）。需要同站
多账号时，在该 provider 下再次登录、填另一把 API key 即可，各自读取自己的模型清单。

也可以按类型分开放：`newapiSites` / `sub2apiSites`（同 `sites` 条目格式，不写 `kind`）。
`NewapiSite1`…`NewapiSite8`、`Sub2apiSite1`…`Sub2apiSite8` 等 slot 与对应 `*Plugin` 使用
同一份配置，按顺序取第 1…8 个该类站点；未配置对应站点时回退到第一个站点或通用供应商，
不会出现空供应商。

### 用量与额度

- **NewAPI**：配置了 `accessToken` 时显示钱包余额（`额度` 窗口 = 已用 / 余额 + 已用）、
  活跃订阅的「已用 / 总量」（`amount_total`、`amount_used`，按 `quota_per_unit` 换算）、
  `plan` 与到期时间；没有访问令牌时只做模型，不请求面板。
- **Sub2API**：`quota_limited` 显示密钥配额与限速窗口；订阅分组显示日/周/月窗口；
  钱包分组显示余额与 `额度` 窗口（已用 = 累计消费，总量 = 余额 + 累计消费）。

### 每日签到（NewAPI）

NewAPI 账号若保存了 `accessToken`，`auth.checkin` 会读取
`GET /api/user/checkin?month=YYYY-MM` 判断今日状态，未签到时 `POST /api/user/checkin`；
额度卡片会多一个「每日签到」窗口。不执行站点返回的脚本、不绕过人机验证，遇到验证码按失败
上报。

## 网关限制与本插件的处理

### 1. User-Agent 白名单

网关按 UA 的**第一段**（`/` 之前）判定客户端，并对 Codex 和 OpenCode 检查最低版本。实测规则：

- Codex CLI 需 `>= 0.150`（GPT/Codex 模型当前要求 `>= 0.178.0`），OpenCode 需 `>= 2.0`（旧版插件会自动替换为默认 `opencode/2.5.0`）；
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
magpie plugin options magpie-plugin-gateways '{"userAgent":"claude"}'

# 或完整的 UA 字符串
magpie plugin options magpie-plugin-gateways '{"userAgent":"claude-cli/2.1.327 (external, cli)"}'

# Codex CLI（下面的版本号应和本机 `codex --version` 一致）
magpie plugin options magpie-plugin-gateways '{"userAgent":"codex_cli_rs/0.178.0"}'
```

可用预设：

| 预设 | 实际发送的 UA |
| --- | --- |
| `opencode`（默认） | `opencode/2.5.0` |
| `codex` | `codex_cli_rs/0.178.0` |
| `deepseek` | `deepseek-harness/0.4.4` |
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
  `claude-cli/2.1.327 (external, cli)` 或 Codex CLI 的 `codex_cli_rs/0.178.0`），网关看到的仍是真实客户端；
- 否则替换成默认的 `opencode/2.5.0`，满足网关要求的最低版本；
- 若选中的 UA 被网关 403 拒绝（`client_not_allowed` 或中文「仅支持最新交互式官方编程客户端」），插件自动用默认 UA 重试一次；
- 若网关明确说明不支持无头批处理，插件不会换客户端身份重试；需改用其允许的交互式客户端。
- 所有 `gpt-*` 和 `codex-*` 模型的请求与工具能力探测统一保留入站 Codex CLI UA；没有可识别的 Codex UA 时使用当前最新版 `codex_cli_rs/0.178.0`。这些路径不受 `userAgent` 覆盖影响，也不会回退成 OpenCode。GPT-6.2 Sol 在 2026-12-15 开始拒绝旧默认客户端身份。

#### 默认 UA 会被单独拉黑

白名单和版本号都满足，不等于放行：上游会按具体 UA 字符串拦截。2026-12-14 实测同一个
`gpt-6.3-astra` 请求只改 UA：`opencode/2.4.5`（旧默认值）回 403「仅支持最新交互式官方
编程客户端使用…」，`opencode/2.5.0`、`deepseek-harness/0.4.4`、`Cursor/1.0.3` 回 200。
默认值不能长期钉在一个版本上；当前默认值已提到 `opencode/2.5.0`。自选 `userAgent`
时请挑当前实测可用的新版本，不要沿用旧版本号。KEY RUO 与星驰共用此门禁，同一修复对两者生效。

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

本节只适用于启用该能力的供应商。**Apifuli、Apikey Casa、轻享AI、OpenMinds 与 JarvisAI 不参与**：插件不读取也不写入它们的轮次观察值，
不封装历史、不因超限重试，请求按原始历史发送（仍会做 `store`、`previous_response_id`
和 system/developer 角色等协议改写）。

插件根据上游反馈动态学习会话上限，不固定为 20 或 100 轮；对已经实测过的站点还会用已知上限提前压缩：

- 星驰带一个模型轮数预设 100：2026-12-10 实测该分组 `gpt-6.1-sol` 在 105 轮历史时返回
  “当前会话模型已回复 100 轮，达到上限”。插件把 100 作为上限，归档按 `repackQuantum`
  对齐留出余量（默认 15 条粒度时原生约 95 个模型动作），在会话变长前压缩历史。
- OmniAI 带一个模型轮数预设 100：2026-12-15 实测上游按同样措辞返回
  “当前会话模型已回复 100 轮，达到上限”（与星驰同口径）。插件同样在触顶前提前压缩。
- KEY RUO 带一个模型轮数预设 105：上游报错为“当前会话模型已回复 105 轮，达到上限”。
  该站也可能把这类错误报成 `invalid_request_error`，插件会按消息里的
  中英文轮数措辞识别并学习。
- AGI 带一个模型轮数预设 105：上游报错同为“当前会话模型已回复 105 轮，达到上限”。
  与 KEY RUO 同样按 105 轮提前打包，并从 `invalid_request_error` 消息里学习更紧的上限。
- **Pirten 长会话续跑（`sessionContinuity: true` 默认开启，Pirten 专属）**：
  上游实测确认 Pirten 有**两种彼此独立**的单会话硬上限，且客户端是 ZCode 等编程 Agent 时 Codex Stop 钩子不会触发：
  1. **累计 API 调用上限**：`Pirten: 本会话累计调用已达 100 次上限，请新开会话继续（前面已合格记录不受影响）`（HTTP 400 或 429，200 流式 `response.failed` 帧同样识别）。上游按会话标识累计请求次数，**换别名即可重置计数**：
     - 每累计 **90 次**请求对同一会话主动轮换一次会话别名（同步改写 `session_id`、`x-session-id`、`prompt_cache_key`，并同步已存在的 `session-id`/`thread-id` 等头），**完整保留原始 `input` 历史与原生工具记录**；
     - 撞限后在向客户端交付任何字节之前，立即强制换一个新别名并携带完整历史静默重试（最多 2 次；并发请求同时撞限会去重共用同一个新别名，避免双倍轮换）。ZCode 等客户端完全无感，也看不到 400/429。
  2. **可见历史轮数上限**：`Pirten: 当前会话已达 100 轮上限，请新开会话继续（前面已完成对话不受影响）`（HTTP 400）。实测该上限**换别名躲不过**（上游按历史轨迹前缀关联会话），因此插件用**无损 JSON 检查点折叠**把早期历史压成 1 条 `user` 消息：
     - 可见模型轮数达到 **80 轮**触发，每次固定折叠 **66 个模型轮**（步长 `80-14=66`），保留最近 **14 个模型轮**为完整原生消息/工具调用对（并行工具算同一轮，绝不拆散 `call_id` 配对或 `item_reference`）；
     - 归档部分以 JSONL 逐条存放**完整原文（不摘要、不截断工具参数和输出）**，你的原始约束（如「同一会话连续 15~100 轮助手回复」）原文仍在模型上下文里，同时使模型可见的原生历史轮数远低于 100；固定步长保证相邻两轮之间检查点前缀字节级一致（命中上游 Prompt Cache），仅剥离归档中上游不会复用的旧 `reasoning.encrypted_content`；
     - 若上游仍偶发返回轮次上限，插件自动做一次保留最近 **4 轮**的应急折叠 + 换别名再试一次。
  - **路由友好兜底**：若别名重试与应急折叠用尽后仍被拒，插件返回 **HTTP 503**（不含 `上限`/`额度`/`limit`/`quota` 字样）供 Magpie 路由组切换其他账号/成员，避免上游 400 让 Magpie「不换号直接终止」、也避免 429 被当作额度耗尽让 key 休息 15 分钟。
  - **不做的事（由 `preserveHistory: true` 保证，仅对 Pirten 生效）**：不使用星驰式的有损/半压缩摘要打包（`packResponsesHistory`），不按工具调用次数切 `[EXECUTION BATCH]` 批次（`batchSwitching` 默认关闭），也不启用会丢结构的「每 20 工具调用拆摘要」。设置 `sessionContinuity: false` 可退回 0.17.0 的纯原样透传（撞 100 上限直接把 400/429 交给客户端）。
  - **其他供应商不受影响**：`preserveHistory` 与 `sessionContinuity` 在代码里严格按站点配置作用域生效，并已移出 `package.json.magpie.options` 全局默认项，避免 Magpie 把默认值物化进 `plugins.json` 后误关星驰/AGI/KEY RUO 的 `historyPacking`。
  - **上下文 token 预算保护（针对第三种上限「当前会话上下文已接近 250K 上限」）**：Pirten 在单会话总输入
    （缓存+新增）接近 250K（实测约 245K）时返回 HTTP 400 `当前会话上下文已接近 250K 上限，请直接新开一个会话继续`。
    无损折叠只按模型轮数（80 轮）触发且不减少原文 token，因此大工具输出会话可能在不到 80 轮时就先撞 250K，
    且文案含「上限」会被 Magpie 误判为「额度用尽」让 key 休息 15 分钟。为此 `sessionContinuity` 同时做三件事：
    1. **提前按 token 预算折档（`pirtenMaxInputTokens`，默认 170000）**：在请求发出前估算 `instructions + tools + input`
       的混合中英文 token 数，超过水位即把早期历史折成检查点——所有 `user` 消息（含你的原始约束）100% 原文保留、
       归档中的工具输出截取前 400 + 后 400 字符、旧 `reasoning.encrypted_content` 与内联 base64 剥离，原生可见尾部
       限制在最多 40 个模型轮；目标水位为预算的 72%（约 122K），未到高水位前完全不改写，且归档行与切点无关，
       切点后移时已入档前缀字节不变（保住 Prompt Cache）。
    2. **撞 250K 自动缩减重试并记住安全水位**：上游仍报 250K 上下文上限时，按当次估算量收紧该会话的本地预算并记入
       2 小时学习缓存，缩小 `maxTokens`、强制折叠保留最近 8（再试为 4）轮、换新会话别名静默重试最多 2 次。
    3. **503 路由友好兜底 + 提前声明 200K 窗口**：重试用尽仍被拒时返回 HTTP 503 `pirten_context_boundary`（文案不含
       `上限/额度/limit/quota`），让 Magpie 切换账号/成员而不是把 key 判为额度用尽休息 15 分钟。同时模型 `limit`
       声明调整为 `{ context: 200000, input: 200000, output: 128000 }`，让客户端更早触发自身自动压缩（由下方
       `compactModel` 中间件改道执行压缩摘要）。
  - **不启用 `ultra` 档位**：Codex 的 `ultra` 会发送 `multi_agent_reasoning_effort` 并自行派生子代理，
    与 Pirten「禁子代理」规则冲突。Pirten 模型只列出 `low/medium/high/xhigh/max/persistent` 档位；
    即使请求显式带 `reasoning.effort: "ultra"` 也会降为 `max`，并从 `tools` 中剔除常见的多代理/子代理工具定义
    （`multi_agent*`、`spawn_agent`、`spawn_subagent` 等）。`persistent` 保留。
  - **压缩请求改道到备用模型（`compactModel`，默认 `qingxiang/gpt-6.1-sol`）**：
    Pirten 不支持上下文压缩（压缩请求会返回 400「本站不支持上下文压缩」甚至 503「未知模型」），
    因此本包通过 `package.json` 的 `magpie.middleware` 注册了一个轻量网关中间件
    （`pirten-compact.middleware.mjs`，只运行在 Magpie 网关进程内，不参与 provider 导出）：
    - 在选供应商之前（`onRequest`）识别发往 Pirten 的压缩请求（`/responses/compact` 路径、
      `request_kind: "compaction"`、`compaction_trigger`、标准 `CONTEXT CHECKPOINT COMPACTION` 提示等；
      **不会**因为历史回放里带有旧 `type: "compaction"` 结果项而误判后续普通轮次），
      直接把 `body.model` 改为 `compactModel`（`provider/model` 格式），交给 Magpie 用该备用供应商的
      账号池和路由执行压缩，不消耗 Pirten 调用、也不接触 Pirten 的 API key。
    - 默认值为 `qingxiang/gpt-6.1-sol`（对应插件内置的轻享AI供应商）。**请确保你在 Magpie 中已登录该供应商
      且它有这个模型**；如果没有，在插件「选项」中把 `compactModel` 改成你已登录的不限轮数供应商模型
      （例如 `xingchi/gpt-6.1-sol`、`apifuli/gpt-6.1-sol` 等）。设为 `"passthrough"` 表示显式允许压缩请求发往 Pirten；
      设为空串或其他非法值/指回 `pirten/...` 时，中间件返回本地 409 拒绝。
    - 双保险：若压缩请求绕过中间件直达 Pirten 的 `loader.fetch`，插件在本地返回
      HTTP 503（`pirten_compaction_blocked`，让 Magpie 路由组能切换到非 Pirten 成员）而不发出上游请求（显式 `compactModel: "passthrough"` 除外）。
      压缩改道成功后，后续普通轮次里若带着 `type: "compaction"` 的检查点结果项，插件也会把它展开为
      普通文本消息再发给 Pirten。
  - **通过率暂停保护**：上游返回 HTTP 403「通过率过低…暂停 API 调用」（如
    `账号因长期对话通过率过低已暂停 API 调用`）时，插件在本地按凭据缓存该响应 2 分钟，
    冷却期内直接返回本地副本、不再向 Pirten 发请求（避免宿主重连反复打上游），冷却结束后
    自动恢复透传。暂停本身只能由 Pirten 官方解除；该 403 原样交给 Magpie，路由组可按原状态码切换其他成员。
- 预设是冷启动预算：一旦上游给出更紧的轮数反馈，学习值优先；学习值到期后回落到预设。
  不想使用预设时把插件选项 `presetTurnLimits` 设为 `false`，只按上游报错动态学习。
- 上限未知或缓存过期时，发送原始历史。收到明确的 `session_turn_limit_exceeded` 后，
  从结构化字段或中英文错误消息读取轮数，按新值封装原始历史并重试一次。
- 观察值按实际网关、API key 和模型隔离，分组切换使用该组的 key。
  缓存存放在 Magpie 配置目录的 `xingchi-turn-limits.json` 中，只包含密钥等信息的
  SHA-256 组合哈希、轮数和观察时间，不包含 API key 原文。
- 缓存有效期为一小时，成功请求不会延长有效期。上限降低时，新的超限错误立即更新缓存；
  上限提高时，缓存到期后重新发送原始历史，直到触及新的上限。这些请求也是实际业务请求，
  不另外发送探测请求。
- UA 回退和轮次超限各最多重试一次；额度、限流、上下文 token 超限、网络和普通上游错误
  保留其原有失败结果。错误中没有可用轮数时不猜测上限。Sub2API 账号等待队列满的 429
  （`gateway_queue_full` / `Too many pending requests`）例外：零输出时会在同一账号做
  1.5s / 3s / 5s 的短退避重试（见下文“Too many pending requests”一节）。
- 流式请求只预读至首个输出事件，最多等待一秒、检查 64 KiB。开头的明确超限可以重试；
  流已经开始转发后，只更新下一次请求的观察值，保留当前的失败事件，不重放已输出的内容或工具调用。
- **路由区分**：限轮数供应商（星驰、OmniAI、AGI、KEY RUO、Pirten）与不限轮数供应商
  （ChatflowsAI、Apifuli、Apikey Casa、轻享AI、OpenMinds）分开处理。在限轮数
  供应商上，原文能打包压进预算的长会话照常提前打包发送；打包后仍超预算（含未完成工具
  调用无法安全打包、关闭 `historyPacking` 直接撞限）时，在调用上游之前就返回零输出 502
  （错误码 `turn_limit_routed_away`），让 magpie 路由组直接换到不限轮数成员，不再把
  长历史实际发过去触发 `session_turn_limit_exceeded`。打包重试用完仍被上游轮次拒绝时同样
  转 502；已输出内容后不转，避免重复文本或工具调用。单供应商直连时这条 502 表现为
  本次失败，可用 `/new` 新开会话；`routeAwayLongSessions: false` 可关闭此拦截。

**用户轮次和模型回复次数是两种限制。** 上游除了按 user 消息数计算的轮次，还会限制一次请求里
模型已经回复的次数，例如“当前会话模型已回复 105 轮”。后者在一条用户任务内连续调用工具时也会
触发，只数 user 消息会漏掉。插件对两者分别处理：

- 两种观察值分别缓存，互不覆盖。用户轮次的上限照上文的规则学习。
- **执行批次切换（默认全部站点关闭；显式 `batchSwitching: true` 才开启，且不依赖 `historyPacking`）**：
  开启后，当出站 Responses `input` 的工具调用达到约 20 次（`EXECUTION_BATCH_TOOL_CALLS`）时，
  插件把出站 `input` 改写为一条新的用户任务摘要（`[EXECUTION BATCH N · ref]`，含最近与较早的用户要求摘要），
  保留最近 10 对原生工具调用/返回，并据此轮换 `prompt_cache_key`、`session-id`、`thread-id`、
  `x-client-request-id` 等标识；显式开启时若上游报累计调用上限，会推进批次再试一次。注意它会把原生工具调用
  换成摘要文本，只建议在专门规避上游历史前缀指纹的场景手动开启，不建议在考核真实工具使用/轮数的任务上开启。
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
| `historyPacking` | `true` | 在原会话内合并较早的原文；无需 Codex 钩子（Pirten 因默认 `preserveHistory: true` 不受影响）。 |
| `preserveHistory` | Pirten 默认开启（不在全局选项页显示，可手填） | 仅对 Pirten 生效：关闭星驰式摘要打包与预拦截，由 `sessionContinuity` 无损续跑接管。 |
| `sessionContinuity` | Pirten 默认开启（可手填 `false` 关闭） | Pirten 专属双上限续跑：80 轮无损 JSON 检查点折叠（留 14 轮）+ 会话别名每 90 次调用轮换及撞限静默重试。 |
| `pirtenMaxInputTokens` | `170000` | 仅 Pirten `sessionContinuity` 生效：发送前输入 token 预算高水位（撞 250K 后自动学习收紧）。 |
| `compactModel` | `qingxiang/gpt-6.1-sol` | Pirten 压缩请求改道目标（`provider/model` 格式，经 Magpie 备用供应商执行）；设为 `"passthrough"` 允许发往 Pirten；非法值在本地 409 拒绝。 |
| `codexHandoffDirectPirten` | `false` | 允许 Codex 自动续接钩子处理不经 Magpie、直接以 `OpenAI` provider 连 `free.pirten.com` 的会话（需配合钩子参数 `--direct-pirten`）。 |
| `presetTurnLimits` | `true` | 使用站点已知的模型轮数上限提前压缩（星驰 100、OmniAI 100、AGI 105、KEY RUO 105，归档按 `repackQuantum` 对齐留余量）。设为 `false` 后只按上游报错动态学习。 |
| `batchSwitching` | `false` | 执行批次切换（可选）：每约 20 次工具调用改写为任务摘要 + 最近 10 对原生工具并轮换会话标识。所有站点默认关闭，显式设为 `true` 开启。 |
| `repackQuantum` | `15` | 归档边界对齐粒度（模型条目）。粒度越大同一归档撑得越久、前缀缓存命中更久；实际上限为预算的 1/4。 |
| `routeAwayLongSessions` | `true` | 路由区分：限轮数供应商上打包后仍超预算、或关打包撞限时，零输出 502 让路由组换不限轮数成员。设为 `false` 后恢复原样透传轮次错误。仅影响启用轮次限制的供应商。 |
| `upstreamRecovery` | `false` | 上游故障有界恢复（仅同源 GPT POST /responses 且未交付输出前重试临时错误/loop/连接级失败；默认仅 loop 与连接级失败各补一次）。设为 `true` 时临时错误最多再试两次、总退避 ≤15 秒。 |
| `autoProvisionKeys` | `false`（星驰） | 登录时是否创建/改绑分组 key。星驰默认关闭（只复用已绑分组的现成 key），显式 `true` 才创建；其余站点默认开启，显式 `false` 可关。 |
| `toolProbe` / `probeToolCapabilities` | `false` | 主动工具能力探测。默认关闭，不会为探测额外发请求；真实请求遇到“只支持 Chat Completions”会记录并沿用。设为 `true` 时对符合条件分组主动探测（跳过专属余额与倍率>1 分组）。 |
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
   覆盖所有通过 Magpie 使用 `xingchi/`、`chatflowsai/`、`omniai/`、`apifuli/`、`apikey-casa/`、`qingxiang/`、`openminds/`、`agi/`、`keyruo/`、`pirten/` 或 `jarvisai/` 模型的本机 Codex 会话，
   包括其他项目和 Git worktree。如果 Codex **直连** `https://free.pirten.com/v1`（配置里 `model_provider = "OpenAI"`、
   `base_url = "https://free.pirten.com/v1"`，不经过 Magpie 插件），请把钩子命令加上 `--direct-pirten`（或开启插件选项
   `codexHandoffDirectPirten: true`），命令形如 `node ".../scripts/codex-handoff.mjs" auto --all-projects --direct-pirten`
   （参考 [直连示例](examples/codex-handoff-pirten-direct.hooks.json)）。为避免劫持官方 OpenAI 会话，只有在显式开启
   `--direct-pirten` 且模型为 `gpt-6.3-astra` 时，钩子才会接管非 `magpie` provider 的转录，并按原 `modelProvider` 创建续接线程。
   直连模式不经 Magpie，因此 `compactModel` 改道中间件不会生效（Pirten 上游会直接拒绝压缩，需要客户端或交接钩子换会话）。
   如需限制在单个目录，把 `--all-projects` 换成该目录的绝对路径。重新打开 Codex，并在钩子管理界面审核此命令。
3. 在 Magpie 中保存 `codexAutoHandoff: true`。示例中的 `magpie` 模式会在每次运行时读取插件的已保存选项，
   之后把它改回 `false` 即可停止续接，无需删除钩子。用非默认 Magpie 数据目录时，
   可用环境变量 `XINGCHI_MAGPIE_PLUGINS_FILE` 指向其中的 `plugins.json`。
   也可独立运行：`preview` 只提示，`auto` 直接续接，`off` 停用；独立模式不受 Magpie 开关控制，
   但 `preview` 和 `auto` 仍读取已保存的网关地址，以匹配对应的上限缓存。

钩子读取同一缓存中当前模型、分组及已登录账号的有效观察值，取其中较小的上限。
按本地 Codex 用户回合计数，默认阈值为“已观察上限减 5”，至少为 2，避免交接自身的第一轮再次触发交接；
上限为 1 时不自动续接。Pirten 使用站点预设：78 个用户回合或上下文达到 180000 tokens
（读取 Codex 转录里的 `token_count` / `last_token_usage` / `model_context_window`）任一满足即触发。
其他站点没有观察值时仍不自动创建会话。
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

插件**默认不发送任何工具探测请求**：模型一律先按支持工具处理（`tool_call: true`）。
真实请求如果被上游明确拒绝（`only supports Chat Completions` 等），插件会把这个模型的
工具能力记为 `false` 并写入缓存，下一次刷新模型清单时生效，不会为了探测额外消耗额度。
需要主动测量时，可以设置插件选项 `toolProbe: true`：对每个模型发一个带 `tools` 且
`tool_choice` 强制调用的小请求，按网关的回答分类：

| 网关回答 | 判定 |
| --- | --- |
| 2xx | 支持工具 |
| 明确说不支持工具（`only supports Chat Completions` 等） | 不支持，`tool_call: false` |
| 限流 / 5xx / 模型不在池子里 / 网络问题 | **没测出来**，保留原值，不当成不支持 |

主动探测用 `tool_choice` 强制调用：只带 `tools` 而不强制时，模型可以走纯文本回答，
网关的通道检查就不会触发（实测 `tool_choice: none` 在不支持工具的通道上也通过，
会误判成支持）。

探测/学习结果按（网关, key, 模型）缓存 6 小时，没测出来的结果缓存 30 分钟，最多 4 个并发。
缓存同时写入 Magpie 配置目录的 `magpie-tool-probes.json`（key 只存 SHA-256 组合哈希），
Magpie 或插件重启后继续复用；同名模型在不同分组中使用各自的 key 分别记录。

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

实时清单里未收录的模型只使用上游明确返回的 `limit` / `context_length` / `context_window` /
`max_input_tokens` / `max_output_tokens`，不再把 `max_tokens` 当作上下文窗口或凭空写死 128000/32768。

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

**ChatflowsAI / OmniAI 的「Too many pending requests, please retry later」429。** 这两个站点
跑的是 Sub2API 网关（已核对 0.2.18 源码），这个 429 的 code 是 `gateway_queue_full`：触发点是
**某个上游账号的并发等待队列已满**（`openAI.account_wait_queue_full`，默认 `fallback_max_waiting`
100、sticky 只有 3 个等待名额，每个等待最多 30–45 秒），不是账号额度或本地并发超限——所以即使
本机同时只跑 1–2 个请求，遇到其他用户把某账号的计划队列占满时，也会在 1 秒左右快速返回 429。
确认过程：本地 `usage.jsonl` 里 02:42 只有 1–2 个会话在跑，但 4 个 ChatflowsAI 账号在 5 秒内全部
返回该 429，随后路由组自动切到其他供应商成功（没有一次成为最终失败）。

插件对此做**零输出短退避重试**：仅当响应是 429 且错误文案含 `Too many pending requests` /
`gateway_queue_full`、且请求尚未输出任何内容时，等待 1.5s / 3s / 5s 后在同一账号重试（最多 3 次，
合计约 9.5 秒）；三次都满则原样返回 429 交给 Magpie 路由组切下一个供应商或账号。重试期间不写
工具探测缓存、不改分组、不改请求体，普通 429 限流（如 `Upstream rate limit exceeded`）不走这条
重试。因 ChatflowsAI 默认整段缓冲，失败仍是零输出，路由组可以安全换成员。

**关于额度与走势图。** 钱包制没有真实额度上限，但 magpie 只认带数值的 `amount` / `limit`
额度窗口，没有数值会判为「剩余额度未知」并排在已知额度账号之后。插件因此对所有钱包制站点
统一构造「额度」窗口：已用 = 累计消费，总量 = 余额 + 累计消费（与上游口径一致），
显示为「已用 / 总量 · 剩余 %」，顶层的 `balance` 仍给出卡片底部的真实「余额」。
网关真的报了 `quota.limit`（面板里设置了配额上限）时优先用真实上限。
若累计消费不可得或合计为 0，则退回只显示「累计消费」/「余额」的纯文本行。

用了「网页令牌」登录时，账号卡片上还会多一个「每日签到」的窗口，显示今天是否已签、
累计签到次数。这是 `aside` 窗口，不参与路由决策。

## 自行测试

```sh
bun test                                             # 离线：协议、动态上限、历史合并、流式错误、多站点隔离、续接、认证、签到及冒烟判定
MAGPIE_API_KEY=sk-… bun run scripts/smoke.mjs        # 打真实网关，默认星驰
MAGPIE_API_KEY=sk-… bun run scripts/smoke.mjs omniai # 指定站点：xingchi / chatflowsai / omniai
```
