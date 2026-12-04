# magpie-meoo-ai-auth

把 [Meoo 秒悟](https://meoo.com) 的两条产品线各做成一个 magpie 供应商。**一个个人 API 密钥**同时接入，按 Meoo 账号积分计费。

| 供应商 | 是什么 | 模型 | 凭证 |
| --- | --- | --- | --- |
| `meoo-ai` **Meoo AI 服务** | OpenAI 兼容网关，裸模型推理，**无副作用** | 网关 `/models` 返回的（文本 9 个 + 视觉 + 图片生成） | 项目服务 AK（由个人 AK 自动签出） |
| `meoo-agent` **Meoo 创作** | Agent Run，**带项目上下文、会调工具、会改文件** | `capabilities` 返回 11 个（含 auto / Kimi / MiniMax / GLM-5.3·5.4） | 个人 AK |

两者的模型集合不同，不能互相替代——这是 Meoo 自己的产品划分，不是插件的限制。

## 登录：一个个人 API 密钥

1. 打开 [meoo.com](https://meoo.com) → 设置 → **API 密钥** → 创建
2. 复制 `meoo_ak_…` 开头的密钥
3. 在 magpie 里给 **两个供应商各登录一次**（都填同一个密钥；magpie 的登录记录是按供应商分开存的）

登录时插件会调 `GET /open/v1/cli-compat/account/identity` 校验密钥并记录账号名。

### 为什么不支持别的凭证

| 凭证 | 前缀 | 能调 | 结论 |
| --- | --- | --- | --- |
| 个人 API 密钥 | `meoo_ak_` | 全部 Open API（含 agent.run）+ 能签出项目 AK | ✅ 唯一推荐 |
| 项目服务 AK | `meoo_project_service_v1.` | 只能调 AI 网关，调 Open API 一律 401 | 只够 `meoo-ai` |
| OAuth（`cli.compat`） | `mat_` | 只有 cli-compat 端点，没有 `agent.run` | 拿不到创作模型 |

`meoo-ai` 需要项目服务 AK，但它在标准 Open API 里没有公开端点能直接拿——只能从 `cli-compat/projects/{id}/cloud/environment` 取。插件用你的个人 AK 自动完成这件事，所以你不必关心。

## meoo-ai（AI 服务）

标准 OpenAI 兼容，请求原样转发到 `https://api.meoo.host/meoo-ai/compatible-mode/v1`，不做任何协议改写。适合「在 magpie 里正常当模型用」。

- 模型列表来自网关自己的 `/models`（**不是** `/api/v1/agent/models`，两者不是一回事）
- 项目 AK 会被缓存 30 分钟；网关返回 401 时自动重签一次再判失效
- 图片生成模型（`qwen-image-2.0`、`wan2.7-image`）标注为 `tool_call: false`
- 视觉模型（`qwen3-vl-plus`）标注为支持附件

**不声明上下文与输出上限**。Meoo 没有给出可信的权威值：`/api/v1/agent/models` 里的 `context_window` / `max_token` 与真实能力不符，网关也不返回这类信息。插件宁可不写（magpie 视为 0 = 未知），也不拿编造的数字去影响上下文截断判断。

## meoo-agent（创作）

`POST /open/v1/projects/{id}/agent/runs` 起一次 Run，订阅 SSE 把 `message.delta` 拼回 chat completions 格式。流式和非流式都支持。

**必须知道的限制**：

- **它会改你的项目**。这不是模型，是 Agent：会写文件、跑命令、建数据库、部署。默认落在账号下第一个项目
- **`messages` 会被摊平成一条文本**。Agent 只接受单个 `message` 字段，system prompt 控制不住（它有自己的角色和工具集）
- **多轮对话不靠 messages**，靠服务端会话；插件每次请求都是新 Run
- **`run.input_required` 会自动应答**「请自行选择最合理的方案并继续」，避免整轮卡死
- **计费按积分**，不是按 token。实测一句「Reply with exactly: OK」约 400 积分
- **响应里的 tool_calls 是 Agent 自己的工具**，跟 OpenAI function calling 无关，不透传
- **不声明上下文与输出上限**：`capabilities` 不返回这类信息，编造的数字会误导上下文截断

速度档位做成模型变体：`<model>@fast` / `@standard` / `@deep`，直接从模型下拉框选。

### 每日签到

两个供应商都实现了 magpie 的 `auth.checkin` 钩子，**带 Cookie 时是真签到**。

Meoo 的签到接口 `/api/mc/entitlement/init` 只认网页会话（个人 AK → `403 API_KEY_ROUTE_FORBIDDEN`，OAuth token → `401 NEED_LOGIN`），所以登录时多了一个可选提问：

```
（可选，自动签到用）meoo.com 的 Cookie
```

填了（登录后随时可重新登录补填），签到就是全自动的：

| 情况 | 行为 |
| --- | --- |
| 今天未领 + 有 Cookie | 调 `/api/mc/entitlement/init` 真领 → `claimed` + `credit` |
| 今天已领 | 从 `activeGrants[sourceType=DAILY_LOGIN].grantDetails[].effectiveDate` 判断（UTC+8），`done` |
| 今天未领 + 没 Cookie | `inactive`，卡片「每日签到」按钮会直接打开 meoo.com（页面启动会触发发放） |

Cookie 从浏览器拿：打开 meoo.com → F12 → Network → 任意请求的 Request Headers → 复制整条 `Cookie:` 的值。Cookie 过期后重新登录填一次即可。

## 账号权益与并发

两个供应商的用量卡片都会读 `GET /open/v1/cli-compat/account/entitlement`：

```json
{
  "planCode": "free",
  "planName": "Free 免费版",
  "benefits": [
    { "typeCode": "visits_count", "quota": 5, "typeName": "每秒并发访问" },
    { "typeCode": "daily_login", "quota": 2000 },
    ...
  ]
}
```

- **套餐档位**：`planCode` → Free / Lite / Pro / Max
- **并发额度**：`benefits[visits_count].quota`（Free 5 / Lite 10 / Pro 20 / Max 50），`-1` 表示不限
- **积分余额**：`GET /cli-compat/account/points`

这些值**全部来自服务端**，不硬编码。权益缓存 10 分钟，卡片上的「刷新权益」可强制更新。

### 积分按类型与走势

积分数据全部来自 `GET /open/v1/cli-compat/account/points`，不做任何估算：

- **顶层余额** `account.availableBalance` → 卡片底部的余额行
- **按类型拆分**：`activeGrants` 里每个 `sourceType` 是一个窗口（登录赠送积分 / 订阅会员积分 / 邀请奖励…），每个窗口给出该类型真实的发放量 `totalInitialAmount` 和剩余量 `totalRemainingAmount`，magpie 自己算已用 = 发放 - 剩余
- 每类附上最早过期的一笔（`grantDetails[].expiresDate`）作为 `runsOutAt`，供路由决定先用哪批
- 某一类全部用完就不在 `activeGrants` 里，卡片上也不再出现——这是 Meoo 自己的下发口径，不补零不编造

**走势**：有窗口时 magpie 按窗口记录曲线（`noteQuotaHistory`），每个积分类型各一条；如果某时刻没有任何活跃批次，卡片退化为只有 `balance`，magpie 会把余额采样进 `balance-history.json` 画余额曲线。两种都能画，不用插件自己存历史。

`balance` 的格式要能被 `BalanceNumber` 解析：纯数字 + 千分位逗号都可以（`6,834 积分` → 6834），百分比或多币种金额不会被记录。

注意：magpie 的 `maxConcurrency` 只能声明静态整数（源码里 `Number.isInteger(v) && v > 0`），函数和 Promise 一律当作 0。所以插件不通过它做套餐限制，只在卡片上如实展示服务端给的额度，实际限制由 Meoo 服务端执行。

## 环境变量（可选）

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `MEOO_BASE` | `https://meoo.com` | 预发/本地调试用 |

## 测试

```bash
node --test test/offline.test.mjs
```

25 项离线测试覆盖：SSE 帧解析、messages 摊平、模型 id 档位拆分、账号权益读取与降级、项目选择、项目 AK 签出（含云服务自动开通）、Agent 事件流转换（delta 累积 / 快照补齐 / 自动应答 / 失败）、两个供应商的 chat completions 改写与直通。

## 与 Meoo 官方无关联

调用消耗你自己账号的积分，不绕过任何计费。插件不落地任何凭证文件。
