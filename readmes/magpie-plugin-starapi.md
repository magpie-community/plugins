# magpie-plugin-starapi

[magpie](https://usemagpie.ai) 的供应商插件，接 **Star API（飓星API）· `token.stellaisle.com`**。一个插件管三件事：

- **对话** — 走 `/v1` 的 OpenAI 兼容接口，模型清单自动同步，按分组路由
- **额度** — 钱包余额、赠金余额（带到期日）、累计消费与请求次数、每日签到状态
- **签到** — 面板的每日签到，钱直接进钱包余额

```sh
magpie plugin add magpie-plugin-starapi
magpie plugin login starapi
```

也可以在浏览器里点：`magpie://plugin?name=magpie-plugin-starapi`

> 只针对 `token.stellaisle.com` 这一个站。其它 new-api 中转站可以照这个插件的思路改，但分组名、签到接口、权限都要重新核对。

## 为什么这个站值得单独写插件

它是 [new-api](https://github.com/QuantumNous/new-api) 系面板，看着和一堆中转站长得一样，但接的时候有三个坑，每个都会让你以为「接口挂了」：

### 1. 面板接口返回的 key 全是打码的

`GET /api/token/`、`POST /api/token/` 的响应里，`key` 字段长这样：

```json
{ "key": "yZ9e**********PcR9" }
```

拿它去请求 `/v1/chat/completions`，必然 401 `Invalid token`。这不是权限问题，所有 key 都这样——面板故意不回明文。

**明文在另一个接口上**，而且必须是 `POST`：

```sh
POST /api/token/{id}/key          # → {"data":{"key":"Xr691hsr...(48 字符)"}}
POST /api/token/batch/keys        # 批量版，body {ids:[...]}
```

（`GET` 同一个路径回 404。前端那个「复制」按钮走的就是这个 POST。）

所以**自动建 key 是可行的**：建完用这个接口把明文读回来就行。

### 2. 建 key 必须选分组，而分组是租约制的

`POST /api/token/` 的 `group` 留空会被拒：

```json
{ "message": "请选择令牌分组", "success": false }
```

更要命的是分组不等价：同一个模型在不同分组下表现完全不同。新建的 key 拿去试真实请求，会撞两种错：

| 错误码 | 含义 |
| --- | --- |
| `503 model_not_found` | `No available channel for model X under group Y (distributor)` — 这个分组没有这个模型 |
| `403 lease_group_denied` | `该渠道分组当前不可用` — 这个分组的**租约过期了** |

`/api/pricing` 列的 147 个模型是**全站价目表**，不代表你的账号能用——它的 `enable_groups` 字段全是空数组。真正带分组归属的是 `/api/models`（`{分组id: [模型…]}`），但它按 id 索引，和 `/api/user/self/groups` 返回的分组名对不上。

结论：**一把 key 能不能跑，只能建完实测**。插件就是这么做的——建完立刻打一次最小真实请求，通了留下，不通**当场删掉**，不在你账号里留垃圾。

### 3. 签到要先充值

`POST /api/user/checkin` 的返回看着像成功（HTTP 200），实际是：

```json
{ "message": "Top up any amount this month to unlock daily check-in.", "success": false }
```

当月没充过值，签到是锁着的。插件会把这种情况报成 `ineligible` 并说明原因，而不是假装签到了。

另外 `GET /api/user/checkin` 用访问令牌调会被拒：

```json
{ "code": "ACCESS_TOKEN_ROUTE_DENIED", "message": "Access tokens with limited permissions cannot call this API" }
```

而 `/api/user/access_tokens/scopes` 本身又要求浏览器会话（`AUTH_SESSION_REQUIRED`），绕不过去。**想自动签到，就必须有浏览器会话 Cookie。**

## 两套凭据，各管一段

| 用途 | 接口 | 凭据 |
| --- | --- | --- |
| 对话 | `/v1/chat/completions` | API key（`sk-…`） |
| 额度、签到、建 key | `/api/*` | 浏览器会话 Cookie（+ `New-Api-User: <uid>`） |

登录页挂着 Cloudflare Turnstile（`/api/status` 里 `turnstile_check: true`），账号密码没法程序化登录，所以插件不碰密码。

## 装

```sh
magpie plugin add github:2995288295/magpie-plugin-starapi   # 从 GitHub 装（推荐）
magpie plugin add ./                                        # 本地目录（改代码时）
magpie plugin login starapi
```

装完在 magpie 的「供应商」里就能看到 **Star API 飓星**。

> **以 GitHub 为准。** 这个插件只在 GitHub 上维护，代码、tag、Release 都在那边。
> npm 上还留着一个 0.6.1 的历史版本，不保证同步——用 `github:` 装能拿到最新代码。

## 两种登录方式

登录时 magpie 会列出两个选项，按你需要选。

### 1. API key（仅对话）

粘一把 `sk-…` 就行，最快。额度读不到、签到不能用——插件会说明原因，不会显示成 0。

### 2. 浏览器登录（探测分组 · 额度 · 每日签到 · 自动建 key）

登录时 magpie 先弹两个输入框，**都可以留空**：

| 提示 | 留空时 |
| --- | --- |
| 要开通哪些分组 | 自动选最便宜的可用分组（倍率最低的那个） |
| 已有 API key | 填了就跳过探测和建 key，直接用这把 |

然后插件起一个**一次性 Chrome**（独立临时 profile，不碰你日常浏览器的数据），打开控制台，你正常登录，插件通过 CDP 把 Cookie 和 `localStorage.uid` 取回来。关掉窗口后临时 profile 整个删除。

登录成功后走**两段式**：

**第一段 · 探测（不花钱、不留 key）**

给你账号下的每个分组各建一把临时 key `magpie probe <分组>`，拿它问一次 `/v1/models`，问完立刻删掉。探测完整份分组表，回一份「哪个分组有几个模型」的清单。

**第二段 · 开通（只为选中的建 key）**

按你填的分组名（或自动挑的最便宜那组）建真正要用的 key `magpie <分组>`，验通即留。没模型的组一律删 key 不保留。

## 探测会不会花钱？

不会。这几项的配额变化实测精确为 0：

| 操作 | 花费 |
| --- | --- |
| `GET /v1/models` | **0** |
| `POST /api/token/` 建 key | **0** |
| `DELETE /api/token/{id}` 删 key | **0** |
| 一次 200 token 的真实对话 | 0.0009 ~ 0.0059 元（视模型） |

所以探测全程只花时间（23 个分组约 25 秒），不产生费用；探测完账号里 key 数量不变。

真实对话是唯一花钱的动作，插件只在你要聊天时才发。**如果你在 magpie 里点「测试」验证供应商，那会真发一次对话**，这个钱是站点收的，不是插件探测收的。

## key 失效会自己重建

你在面板里删掉 `magpie <分组>` 的 key、或者站点把它置为停用，插件不会立刻把你踢回登录页：

1. 请求返回 401；
2. 插件用留着的 Cookie 认出这是哪个分组的 key，重建一把并验通；
3. 拿新 key 重试原请求，日志里留一行「key 已失效，已自动为 X 重建一把并继续」。

只有 Cookie 也过期了，才会抛 `signIn: "expired"` 让你重新登录。

重建出来的 key 在进程内缓存 30 分钟，同一分组的后续请求直接命中，不会每次 401 都重建一遍。

## 钩子做了什么

| 钩子 | 行为 |
| --- | --- |
| `config` | 注册 `starapi` 供应商，`npm: @ai-sdk/openai-compatible`，先放 10 个常见模型占位 |
| `auth.methods` | 上面两种；浏览器登录成功后统一校验 `/api/user/self`，再走探测 → 开通两段 |
| `auth.loader` | 只回 `baseURL` / `apiKey`，请求原样透传；上游 401 才抛 `signIn: "expired"` |
| `auth.usage` | 钱包余额（`quota ÷ quota_per_unit`）、赠金余额（带到期时间）、累计消费 + 请求数、签到进度（本月几天 · 累计多少 · 下一个里程碑差几天） |
| `auth.checkin` | `GET /api/user/checkin` 看状态 → 未签到且已解锁才 `POST` |
| `provider.models` | 有分组 key 时按分组列模型；否则先问 `/api/user/models`，空则退回 `/api/pricing` |

金额一律按 `/api/status` 的 `quota_per_unit` 与 `usd_exchange_rate` 换算；`quota_display_type` 是 CNY 且自定义符号还是占位符 `¤` 时用 `¥`。

签到的 `cents` 是分，除以 100 才是元。里程碑字段是 `days`（不是 `required`）：7 / 14 / 30 天分别 ¥1 / ¥3 / ¥5，已领过的（`awarded_at` 非 0）不重复算。

## 分组与倍率

列表里**一个模型只有一条**（不是每个分组各一条），后面跟着倍率和分组标签：

```
gpt-6.2-astra        0.18×   企业稳定特价
```

- **倍率**是这一条最便宜的那个分组的价格系数（`0.18×` = 官方价的 18%）。
- **标签**是那个分组的简短说明，取自站点自己的分组描述（`企业稳定特价`、`高稳定官key`、`企业定制专用`…）。
- 真正走哪个分组由插件在请求时决定：**按倍率从低到高依次试**，第一个跑不通就换下一个，最多试 4 个，所以不必手动挑「哪一组有渠道」。
- 想固定某一组，可用老式的 `模型@分组号` id（如 `gpt-6.2-astra@enterprise_2`），那种写法只走指定的分组。

## 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `baseUrl` | `https://token.stellaisle.com/v1` | 对话接口地址 |
| `siteUrl` | `https://token.stellaisle.com` | 面板地址，同源站点改这个就够 |
| `expandGroups` | `false` | 按分组展开：同一个模型在几个分组各列一条，用来比价。默认关，一个模型只列一条 |

「全部分组都会扫一遍」是默认行为，不需要开关：每次列模型（10 分钟缓存）都会问一遍
「账号能用哪些分组」，登录时没开通的分组会就地探一次（临时 key 探完即删），
探出模型就顺手建好长期 key 挂回登录态。所以站点后来补了渠道的分组，不用重新登录也能出现。

## 开发

```sh
npm test          # 69 个用例，不需要联网、不碰账号
npm run verify:dry  # 只读地检查站点连通性与账号（不建 key、不发对话）
npm run verify      # 完整端到端验证（会建临时 key，跑完必删）
```

> Node 24 下必须带 glob；写 `node --test test/` 会因为 ESM 解析报错，所以 `package.json` 里写成 `node --test test/*.test.mjs`。

push 与 PR 会自动在 Node 20 / 22 / 24 上跑一遍（`.github/workflows/test.yml`）。

公共接口（`/api/status`、`/api/pricing`、`/api/group-plaza`）都过了 5 分钟内存缓存：开一次模型选择框会连着问好几遍，站点对密集请求会直接返空 body。缓存到空值时只记 60 秒。

`_internal` 里放可单测的纯函数：金额换算、货币符号、打码识别、签到状态归类、文案拼装、北京时间零点重置，以及 `createWorkingKey` / `probeKey`（依赖通过参数注入，测试用假 panel 与假 fetch）。

`browser.mjs` 是一个手写的极简 CDP 客户端（`/json/version` → WebSocket → `Network.getAllCookies` + `Runtime.evaluate`），零第三方依赖。

## 已知限制

- 账号密码 / GitHub / LinuxDO / Passkey 登录都不自动化，全靠浏览器登录那一次
- Cookie 会过期，过期后签到报「登录态已失效」，重新 `magpie plugin login starapi` 即可
- `/api/user/models` 在部分账号下返回 `data: null`，此时模型清单来自公开 `/api/pricing`，**可能比账号实际可用的更宽**——选中不可用的模型会收到 `model_not_found`
- 自动建 key 的分组只能靠「先建再验」，验不过会当场删掉；无法预先判断哪些分组有有效租约

## License

MIT
