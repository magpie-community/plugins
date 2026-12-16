# magpie-bohrium-gateway

把 **Bohrium 模型网关（[coding-plan.dp.tech](https://coding-plan.dp.tech/)）** 接入 [magpie](https://usemagpie.ai)。供应商 ID 为 `bohrium`。

本插件走 Bohrium 官方模型网关，不硬编码模型清单：

- 模型目录、显示名、协议和人民币价格实时来自门户与网关；
- 每个账号只展示该账号实际可用的模型；
- 支持浏览器登录、直接粘贴 Cookie、API Key 三种方式；
- 支持多账号，由 magpie 原生做账号路由与故障切换；
- 用量页展示套餐余量、光子、人民币余额，并可跳转到门户的用量明细、模型价格、购买/续费页面。

## 安装

```bash
magpie plugin add ./Bohrium
# 或发布后：
magpie plugin add magpie-bohrium-gateway
```

在应用里打开 插件 → 添加插件，填入本目录路径也可以。

## 登录方式

### 1. 浏览器登录 Bohrium（获取 Cookie）

```bash
magpie plugin login bohrium
# 选择「浏览器登录 Bohrium（获取 Cookie）」
```

magpie 会打开一个本机 `127.0.0.1` 说明页：

1. 在页面里打开 [coding-plan.dp.tech](https://coding-plan.dp.tech/) 并登录；
2. 在该页面按 `F12` → Console，执行 `copy(document.cookie)`；
3. 回到说明页粘贴并提交。

登录成功后，插件会读取当前有效套餐的**现有** Key，用于在本机 magpie 里直接发起模型请求。不会创建、重置或删除 Key。

### 2. 粘贴 Cookie / brmToken

适合已经有 `brmToken` 的场景。支持：

- 裸 JWT：`eyJ...`
- Cookie 对：`brmToken=eyJ...`
- 整行 Cookie 请求头：`foo=bar; brmToken=eyJ...; ...`

同样会自动读取当前有效套餐的现有 Key。

### 3. Bohrium API Key（AccessKey）

在 [coding-plan.dp.tech](https://coding-plan.dp.tech/) 的「API 接入」里创建 AccessKey 后填入。适合只需要推理、或想用多个 Key 做账号池的场景。

API Key 账号可以：

- 通过网关 `/models` 获取该 Key 可用的模型；
- 通过 `open.bohrium.com/openapi/v1/billing/balance` 查看光子和账户余额；
- 直接用于对话。

API Key 账号看不到门户里的套餐窗口；需要套餐余量和完整用量卡片时，请再添加一个 Cookie 账号。

## 多账号

- Cookie 账号以 Bohrium `user_id` 作为账号身份；同一用户重新登录会替换原账号。
- API Key 账号按 Key 区分；同一个 Key 重登替换，不同 Key 各自成为账号。
- 同一用户的 Cookie 账号和 API Key 账号是独立账号：Cookie 账号有套餐/余额信息，API Key 账号可独立用于推理。
- 登录信息保存在 magpie 自己的 `plugin-auth.json`，插件不额外落盘 Cookie 或 Key。

## 用量与余额

Cookie 账号的用量页显示：

- 每个有效套餐的已用/总量（信用值）、剩余百分比和到期时间；
- 光子钱包；
- 账户余额、组织余额（人民币）；
- 「用量明细」「模型与价格」「购买/续费」按钮（打开门户对应页面）。

API Key 账号显示光子与账户余额；余额接口不可用时只显示错误说明，不影响该账号继续对话。

## 模型目录与价格

- Cookie 账号：门户 `/portal-api/models` 提供完整目录、显示名、协议、人民币价格；有套餐 Key 时再合并网关 `/models` 的可用集合与上下文/输出上限。
- API Key 账号：网关 `/models` 提供该 Key 可用的全部模型。
- 只展示支持 `chat`、`responses`、`messages` 的文本模型；图片、视频、音频、排序、向量模型不作为对话模型列出。
- 协议映射：`chat` → `@ai-sdk/openai-compatible`，否则 `responses` → `@ai-sdk/openai`，否则 `messages` → `@ai-sdk/anthropic`。
- 门户价格是**人民币/百万 token**。magpie 的 `cost` 字段按美元解释，因此插件不把人民币写进 `cost`，而是放在模型标签和描述里。

## 上游与鉴权

- 门户配置：`GET https://coding-plan.dp.tech/portal-config`
- 门户接口：`/portal-api/*`，请求头 `X-Bohrium-Token: <brmToken>`
- 推理网关：`https://open.bohrium.com/openapi/model-gateway/v1`，请求头 `Authorization: Bearer <AccessKey 或套餐 Key>`
- AccessKey 余额：`GET https://open.bohrium.com/openapi/v1/billing/balance`

所有发往网关的请求都由插件强制使用 Bearer 鉴权，包括走 Anthropic Messages 协议的模型。

## 安全说明

- 浏览器登录说明页只绑定 `127.0.0.1` 随机端口，校验 `Origin`，限制请求体大小，5 分钟超时，登录完成或取消后关闭。
- Cookie 只发送给 Bohrium 官方 HTTPS 域名；配置中的 URL 必须通过 HTTPS 与允许主机校验。
- 不记录 Cookie、AccessKey、套餐 Key 到日志。
- 不实现购买、创建 Key、重置 Key、删除 Key、签到等写操作。

## 已知限制

- **浏览器登录需要手动复制一次 Cookie**：Bohrium 登录页通过 iframe `postMessage` 把登录态交给 `coding-plan.dp.tech`，没有面向第三方 localhost 的回调协议，所以本地说明页引导你执行 `copy(document.cookie)` 后粘贴。
- **直接粘贴 Cookie 的账号在 magpie 里以 API Key 类型保存**：账号名会显示为 Key 尾号；同一用户如果拿到新的 `brmToken` 再粘贴，可能被 magpie 当成新账号。需要按 `user_id` 稳定替换账号时，请使用「浏览器登录 Bohrium」。
- **API Key 账号看不到套餐窗口**：只能读取光子与账户余额；完整套餐余量需要 Cookie 账号。
- **上下文上限**：门户模型目录没有上下文长度字段时使用保守默认值，并在模型描述中标注；网关 `/models` 可用时以网关返回值为准。

## 开发与测试

```bash
node --test test/*.test.mjs
```

沙箱加载：

```bash
sb=$(mktemp -d)
m() { env HOME="$sb" XDG_CONFIG_HOME="$sb/.config" XDG_CACHE_HOME="$sb/.cache" MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./Bohrium
m plugin --json
m plugin login bohrium
m quota
```

真实账号的登录和对话需要你自己的 Bohrium Cookie 或 AccessKey；仓库内的测试使用 mock 上游，不包含真实凭据。

## 免责声明

本插件与 Bohrium / DP Technology 无关联，使用用户自己账号在官方平台的登录态或 API Key。上游接口可能变化，如遇字段或路径调整请提 issue。
