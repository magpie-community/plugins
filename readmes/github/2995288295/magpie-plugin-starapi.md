# magpie-plugin-starapi

[magpie](https://usemagpie.ai) 的供应商插件，接 **Star API（飓星API）· `token.stellaisle.com`**。一个插件管三件事：

- **对话** — 走 `/v1` 的 OpenAI 兼容接口，模型清单自动同步
- **额度** — 钱包余额、赠金余额（带到期日）、累计消费与请求次数
- **签到** — 面板的每日签到，钱直接进钱包余额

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
magpie plugin add ./                        # 本地目录（开发时）
magpie plugin add magpie-plugin-starapi     # 发布到 npm 后
magpie plugin login starapi
```

## 两种登录方式

登录时 magpie 会列出两个选项，按你需要选。

### 1. API key（仅对话）

粘一把 `sk-…` 就行，最快。额度读不到、签到不能用——插件会说明原因，不会显示成 0。

### 2. 浏览器登录（额度 · 每日签到 · 自动建 key）

插件起一个**一次性 Chrome**（独立临时 profile，不碰你日常浏览器的数据），打开控制台，你正常登录，插件通过 CDP 把 Cookie 和 `localStorage.uid` 取回来。关掉窗口后临时 profile 整个删除。

这条路上有两个都是**可选**的输入，两个都留空就是全自动：

| 提示 | 留空时 |
| --- | --- |
| 令牌分组 | 跟账号里最近用过的那把 key 同分组（它至少证明过自己能用） |
| 已有 API key | 自动新建一把 `magpie` 无限额度 key，验通即用 |

自动建 key 的完整链路：建 → `POST /api/token/{id}/key` 取明文 → 打一次真实请求验证 → 通了保留，失败则 `DELETE` 掉并告诉你具体原因（换分组 / 粘现有 key）。

## 钩子做了什么

| 钩子 | 行为 |
| --- | --- |
| `config` | 注册 `starapi` 供应商，`npm: @ai-sdk/openai-compatible`，先放 10 个常见模型占位 |
| `auth.methods` | 上面两种；浏览器登录成功后统一校验 `/api/user/self` |
| `auth.loader` | 只回 `baseURL` / `apiKey`，请求原样透传；上游 401 才抛 `signIn: "expired"` |
| `auth.usage` | 钱包余额（`quota ÷ quota_per_unit`）、赠金余额（带到期时间）、累计消费 + 请求数 |
| `auth.checkin` | `GET /api/user/checkin` 看状态 → 未签到且已解锁才 `POST` |
| `provider.models` | 先问 `/api/user/models`，空则退回 `/api/pricing`（只取支持 `openai` / `openai-response` 端点的） |

金额一律按 `/api/status` 的 `quota_per_unit` 与 `usd_exchange_rate` 换算；`quota_display_type` 是 CNY 且自定义符号还是占位符 `¤` 时用 `¥`。

签到的 `cents` 是分，除以 100 才是元。里程碑字段是 `days`（不是 `required`）：7 / 14 / 30 天分别 ¥1 / ¥3 / ¥5，已领过的（`awarded_at` 非 0）不重复算。

## 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `baseUrl` | `https://token.stellaisle.com/v1` | 对话接口地址 |
| `siteUrl` | `https://token.stellaisle.com` | 面板地址，同源站点改这个就够 |

## 开发

```sh
node --test "test/*.test.mjs"     # 19 个用例，不需要联网、不碰账号
```

> Node 24 下必须带 glob；写 `node --test test/` 会因为 ESM 解析报错。

`_internal` 里放可单测的纯函数：金额换算、货币符号、打码识别、签到状态归类、文案拼装、北京时间零点重置，以及 `createWorkingKey` / `probeKey`（依赖通过参数注入，测试用假 panel 与假 fetch）。

`browser.mjs` 是一个手写的极简 CDP 客户端（`/json/version` → WebSocket → `Network.getAllCookies` + `Runtime.evaluate`），零第三方依赖。

## 已知限制

- 账号密码 / GitHub / LinuxDO / Passkey 登录都不自动化，全靠浏览器登录那一次
- Cookie 会过期，过期后签到报「登录态已失效」，重新 `magpie plugin login starapi` 即可
- `/api/user/models` 在部分账号下返回 `data: null`，此时模型清单来自公开 `/api/pricing`，**可能比账号实际可用的更宽**——选中不可用的模型会收到 `model_not_found`
- 自动建 key 的分组只能靠「先建再验」，验不过会当场删掉；无法预先判断哪些分组有有效租约

## License

MIT
