# @yezi794/magpie-qianfan-token-plan

非官方 [Magpie](https://usemagpie.ai) / OpenCode 供应商插件：**百度千帆 Token Plan（个人版）**。  
Unofficial Magpie / OpenCode provider plugin for **Baidu Qianfan Token Plan (personal edition)**.

> 提供方：`qianfan-token-plan` ｜ 余额卡片（Magpie）｜ OpenAI 兼容对话 ｜ 实时模型列表  
> 许可证：MIT ｜ 无任何运行时依赖

---

## 这个插件解决什么

百度千帆的 **Token Plan 个人版** 和普通的千帆 API Key 不一样：它发的是一把「专属 API Key」（`bce-v3/ALTAK...`），走独立入口 `https://qianfan.baidubce.com/v2/tokenplan/personal`，按套餐积分扣费；而「还剩多少积分」只体现在千帆控制台页面（`console.bce.baidu.com/qianfan/resource/token-plan`）里，没有公开的 API Key 余额查询接口。

Magpie 可以把 OpenAI 兼容的千帆直接当自定义供应商接进来，但那样既看不到套餐余量，模型列表、上下文长度和推理档位也得自己手写。

这个插件把两件事接在了一起：

1. **对话与模型**：用 Token Plan 专属 API Key 走它的 OpenAI 兼容接口，实时列出 `/models` 里的可用模型；
2. **套餐余额卡片**：用你在浏览器里登录千帆控制台时的那份 Cookie，调控制台自己的 `resource` 接口，把「套餐类型 / 到期时间 / 已用 / 总量 / 剩余积分 / 自动续费 / 下次重置」渲染成 Magpie 的用量卡片（`magpie accounts` 与供应商页面都能看到）。

而控制台 `resource` 接口的返回里**本身就带该套餐的专属 `apiKey`**，所以登录时**粘贴一次 Cookie 就够了**：插件会自动校验、取出 API Key、保存 Cookie 并显示账号名。

## 功能特性

- **粘贴控制台 Cookie 登录（推荐）**：自动验证、自动提取套餐专属 API Key，同时解锁模型列表 + 余额卡片。
- **只粘贴专属 API Key 登录**：仅解锁模型与对话；不提供余额卡片（并如实提示）。
- **实时模型列表**：`GET /v2/tokenplan/personal/models`，不把模型硬编码死；每个模型的上下文上限、最大输出、是否支持推理 / 工具调用 / 图片输入按 models.dev 对应模型 id 的公开资料填充，未知新模型按纯文本默认展示。
- **余额卡片**：套餐名 + 到期时间（非 `Running` 会显示状态）、账号显示名、`已用 x / 总量 y 积分`（带进度条百分比与重置时间）、`剩 z 积分`、`renew: auto | off`。
- **诚实降级**：
  - 控制台会话过期后，余额卡片如实报「登录态已失效 / 请重新粘贴 Cookie」，不会编造或保留旧数字冒充最新值；
  - 模型调用不受影响，仍走已保存的专属 API Key；
  - 只填 API Key 时，余额卡片明确提示需要 Cookie。
- **OpenAI 兼容对话**：`@ai-sdk/openai-compatible` 直连，流式（SSE）输出可用（含 `reasoning_content` 推理段）；插件不代理、不改写、不额外收费。
- **零遥测**：插件只向 `console.bce.baidu.com` 与 `qianfan.baidubce.com` 发请求，不向作者或任何第三方上报数据。
- **无运行时依赖**：纯 ESM，单文件核心逻辑；Node 22 / Bun 均可运行，带 `node --test` 单元测试（全部用 mock，不访问网络）。

## 安装

### Magpie 应用内

1. 打开 **插件 → 添加插件**，填入 `@yezi794/magpie-qianfan-token-plan`（npm 已发布时）或 `github:yezi794/magpie-qianfan-token-plan`，或直接填本文件夹路径；
2. 打开 **插件 → 已安装**，找到「百度千帆 Token Plan」，在供应商那一行点 **登录**；
3. 选择登录方式并粘贴内容（见下一节）。

### 命令行

```bash
magpie plugin add @yezi794/magpie-qianfan-token-plan   # npm 包（或 github:yezi794/magpie-qianfan-token-plan / 本地文件夹路径）
magpie plugin login qianfan-token-plan             # 会列出登录方式，按提示输入 1 或 2
magpie accounts                                    # 看余额卡片
magpie provider test qianfan-token-plan-plugin glm-5.1   # 端到端测一条消息
```

> 也可以通过插件详情页分享链接安装：`https://usemagpie.ai/p/@yezi794/magpie-qianfan-token-plan`（发布 npm 后生效）。

### OpenCode

该模块同时是一个 OpenCode v1 供应商插件（只导出插件函数），`config` 钩子会声明 `qianfan-token-plan` 供应商。`auth.usage` 用量卡片是 Magpie 专有钩子，OpenCode 会忽略它。

## 登录方式详解

登录面板里有两个选项：

### 1) 粘贴控制台 Cookie（推荐，同时解锁余额卡片与模型）

1. 在浏览器登录百度智能云，打开 <https://console.bce.baidu.com/qianfan/resource/token-plan>，确认页面上能看到套餐余量和「专属 API Key」；
2. 按 `F12` → **Network（网络）** → 刷新页面 → 点任意一个 `console.bce.baidu.com` 的请求（`resource`、`model/list`、`pack/list` 都行）；
3. 在 **Request Headers** 里找到 `Cookie`，复制整段值（`name=value; name2=value2; ...`）；或者直接右键该请求 → **Copy → Copy as cURL**，把其中 `-b '...'` 的内容整段贴进来也可以（插件会自动清洗 `Cookie:` 前缀、引号与 cURL 包装）；
4. 粘贴到输入框提交。

插件随后会：

- 解析 Cookie 字段（`bce-session` / `bce-sessionid` / `BDUSS` 至少要有一个，否则直接拒绝并说明缺什么）；
- 带 `X-Requested-With: XMLHttpRequest` 与 `Referer` 调 `resource` 接口验证登录态；
- 成功则从返回里取出 `apiKey`、`planType`、`resourceStatus`、`resourceId`，并从 Cookie 的 `bce-login-display-name` 解码出显示名作为账号名；
- 保存凭据并返回成功，若接口返回 0 条套餐 / 没有 `apiKey` / 被重定向到登录页，则返回明确失败原因（不会假装成功）。

### 2) 只粘贴专属 API Key（仅解锁模型）

在同一个 Token Plan 页面复制「专属 API Key」（形如 `bce-v3/ALTAK...`）粘贴即可。插件会用 `GET /models` 校验这把 Key 是否可用。  
此方式**不保存 Cookie**，余额卡片会显示：「余额卡片需要百度智能云控制台 Cookie：请用『粘贴控制台 Cookie』重新登录（模型调用不受影响）」。

### ⚠️ 关于控制台会话时效（请务必读）

- 千帆控制台网页的登录态由 Cookie `bce-login-expire-time` 决定，**通常只有约 30 分钟**；调 `resource` 接口不会下发续期 Cookie。
- 过期之后：
  - **模型列表与对话照常可用**（走已保存的专属 API Key）；
  - 余额卡片会如实显示「控制台登录态已过期（被重定向到登录页）…重新粘贴 Cookie」之类的错误，直到你重新粘贴一份新的 Cookie；
  - Magpie 会自动定期读取用量；只要在过期前更新过 Cookie，就能持续刷新。插件不会保存你的百度账号密码，也不会用 `BDUSS` 去自动续期控制台会话。
- 重新登录时再次选择方式 1，粘贴最新 Cookie 即可覆盖旧值。

## 余额卡片显示内容与字段映射

控制台 `GET https://console.bce.baidu.com/api/qianfan/charge/tokenPlanPersonal/resource` 返回（字段说明用示例值）：

```json
{
  "success": true,
  "result": {
    "totalCount": 1,
    "items": [{
      "resourceId": "tpp-XXXXXXXX",
      "apiKey": "bce-v3/ALTAK...",
      "planType": "lite",
      "resourceStatus": "Running",
      "effectiveAt": "2026-12-01T10:00:00+08:00",
      "expiresAt": "2027-01-01T10:00:00+08:00",
      "autoRenew": false,
      "billingMode": "credit",
      "totalCredits": "10000.00",
      "usedCredits": "2500.50",
      "nextResetTime": "2027-01-01T10:00:00+08:00"
    }]
  }
}
```

插件映射为 Magpie 用量卡片：

| 卡片字段 | 来源 | 示例 |
| --- | --- | --- |
| `plan` | `planType`（Lite/Pro/…）+ `到期 expiresAt`，非 `Running` 时追加 `状态 resourceStatus` | `Token Plan Lite · 到期 2027-01-01 10:00` |
| `user` | Cookie `bce-login-display-name`（URL 解码）或登录保存的 `name` | `测试用户` |
| `until` | `expiresAt` | ISO 时间 |
| `renew` | `autoRenew` → `"auto"` / `"off"` | `off` |
| `balance`（卡片主数字） | `totalCredits - usedCredits` | `7,499.50 积分` |
| `windows[0].name` | 固定 | `套餐余量` |
| `windows[0].used` | `usedCredits / totalCredits × 100`（百分比，供进度条） | `25.005` |
| `windows[0].display` | `已用 / 总量` | `2,500.50 / 10,000.00 积分` |
| `windows[0].amount` / `.limit` | `usedCredits` / `totalCredits` | `2500.5` / `10000` |
| `windows[0].unit` | 固定 `credits` | `credits` |
| `windows[0].balance` / `.balanceText` | 剩余积分及文案 | `7499.5` / `剩 7,499.50 积分` |
| `windows[0].resetsAt` | `nextResetTime`，缺省回退 `expiresAt` | ISO 时间 |

在 `magpie accounts` 里大致长这样：

```
● qianfan-token-plan-plugin  <账号名>   · Token Plan Lite · 到期 2027-01-01 10:00
  套餐余量 剩 7,499.50 积分 ↻… Jan 01 10:00   7,499.50 积分 left
```

## 模型

模型列表来自 `GET https://qianfan.baidubce.com/v2/tokenplan/personal/models`（`Authorization: Bearer <专属 API Key>`），实时拉取、缓存 10 分钟。当前渠道返回 14 个：

| 模型 id | 显示名 | 上下文 | 最大输出 | 输入模态 | 推理 | 工具调用 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `glm-5.4` | GLM-5.4 | 1,000,000 | 131,072 | 文本 / 图片 / 视频 | ✔ | ✔ | |
| `glm-5.3` | GLM-5.3 | 1,000,000 | 131,072 | 文本 | ✔ | ✔ | |
| `glm-5.3-flash` | GLM-5.3-Flash | 1,000,000 | 131,072 | 文本 / 图片 / 视频 | ✔ | ✔ | 多模态低成本 |
| `glm-5.2` | GLM-5.2 | 1,000,000 | 131,072 | 文本 | ✔ | ✔ | |
| `glm-5.1` | GLM-5.1 | 202,752 | 131,072 | 文本 | ✔ | ✔ | |
| `deepseek-v4.1-flash-1214` | DeepSeek-V4.1-Flash-1214 | 1,000,000 | 384,000 | 文本 / 图片 | ✔ | ✔ | |
| `deepseek-v4.1-flash-1017` | DeepSeek-V4.1-Flash-1017 | 1,000,000 | 384,000 | 文本 / 图片 | ✔ | ✔ | |
| `deepseek-v4.1-flash` | DeepSeek-V4.1-Flash | 1,000,000 | 384,000 | 文本 / 图片 | ✔ | ✔ | |
| `deepseek-v4-pro` | DeepSeek-V4-Pro | 1,000,000 | 384,000 | 文本 | ✔ | ✔ | |
| `deepseek-v4-pro-0813` | DeepSeek-V4-Pro-0813 | 1,000,000 | 384,000 | 文本 | ✔ | ✔ | 控制台标注 1.8x 抵扣系数（标签 `1.8x`） |
| `deepseek-v4-flash-0731` | DeepSeek-V4-Flash-0731 | 1,000,000 | 384,000 | 文本 | ✔ | ✔ | |
| `ernie-5.5-flash-preview` | ERNIE-5.5-Flash-Preview | 1,048,576 | 1,024,000 | 文本 | ✔ | ✔ | |
| `ernie-light-dt-1.0` | ERNIE-Light-DT-1.0 | 1,048,576 | 131,072 | 文本 | ✔ | ✔ | |
| `unlimited-ocr-2` | Unlimited-OCR-2 | 未知（0） | 未知（0） | 文本 / 图片 / PDF | ✘ | ✘ | 文档解析模型 |

说明：

- **「Auto（智能调度）」没有放进模型列表**：它只出现在控制台界面的可选模型里，Token Plan 个人版对话接口会直接拒绝它（`403 token_plan_person_model_not_supported`），所以列表只保留 `/models` 实际返回、可用的模型；
- 上下文 / 输出上限与模态来自 models.dev 对这些模型 id 的公开资料（各供应商多数值），不代表百度官方承诺；
- `/models` 里出现的新模型会自动出现在列表里：显示名回退为模型 id，按纯文本、支持工具与推理、上下文 0（未知）展示；
- Magpie 也会把 models.dev 里的推理强度档位（如 `low/high/max`）套到同名模型上，所以 `magpie models` 里能看到档位提示。

## 数据与隐私

- 所有凭据只保存在**本机 Magpie 的配置目录** `~/.config/magpie/plugin-auth.json`（权限 600，键为 `qianfan-token-plan`），字段包括：`apiKey`、`cookies`（`{name, value, domain: ".bce.baidu.com"}` 数组）、`name`、`accountId`、`planType`、`resourceId`、`resourceStatus`、`cookieExpiresAt` 等；这是 Magpie 的标准登录存储位置，不会写进仓库、日志或任何磁盘外的地方。
- 插件代码与 npm/GitHub 仓库中**不包含任何账号、Cookie 或 API Key**，所有使用者都用自己的账号登录。
- 插件的出站请求只有两个目标：
  - `https://console.bce.baidu.com/api/qianfan/charge/tokenPlanPersonal/resource`（读套餐余量与专属 Key）
  - `https://qianfan.baidubce.com/v2/tokenplan/personal/models` 以及对话时由 `@ai-sdk/openai-compatible` 发往同前缀的 `/chat/completions`
- Cookie 等同于你的百度智能云网页登录态，**不要**把它粘贴给别人或提交进 issue；分享日志/截图前请先打码。

## 已知限制

- 千帆控制台网页会话约 30 分钟即过期，且接口不下发续期 Cookie；插件不保存密码、不做 `BDUSS` 自动重登，因此余额卡片需要在过期后重新粘贴一次 Cookie（模型对话不受影响）。
- 仅支持 **Token Plan 个人版**接口（`tokenPlanPersonal`）；企业版 / 其他套餐的接口路径不同，未适配。
- 暂未展示 `pack/list`（加油包 / 加购包）：当前该接口对个人版常返回空；如后续需要用可扩展成第二个 `windows`。
- 模型能力元数据为静态表 + models.dev 公开条目，非官方；`unlimited-ocr-2` 的上下文未知记 0。
- 控制台接口为网页内部接口，可能随百度改版而变动；如失效请提 issue 并附上报错（不要带 Cookie）。

## 开发与测试

```bash
npm test        # node --test，全部使用 mock fetch，不联网、不需要任何真实账号
```

文件结构：

```
index.mjs            插件入口：只导出 QianfanTokenPlanPlugin（Magpie / OpenCode v1 插件函数）
src/qianfan.mjs      核心：config / provider.models / auth.loader / auth.usage / auth.methods(2 个登录方式)
test/plugin.test.mjs 单元测试（Cookie 解析、两种登录、模型映射、余额卡片、过期降级）
```

插件返回的钩子一览：

| 钩子 | 作用 |
| --- | --- |
| `config(cfg)` | 声明 `provider["qianfan-token-plan"]`：`npm: @ai-sdk/openai-compatible`，`api: https://qianfan.baidubce.com/v2/tokenplan/personal` |
| `provider.models(info, ctx)` | 用账号 API Key 拉 `/models`，映射为 Magpie 模型条目；401/403 时抛 `signIn: "expired"`，其它失败回退已有列表 |
| `auth.loader(getAuth)` | 返回 `{ baseURL, apiKey }`，由 host 交给 `@ai-sdk/openai-compatible` |
| `auth.usage(getAuth)` | 读 `resource` 接口，生成上面的余额卡片；错误时如实返回 `error` 且 `signIn: "kept"`（不把仍可用的 API Key 标记为失效） |
| `auth.methods` | `oauth` + `method: "code"`：① 粘贴控制台 Cookie；② 只粘贴专属 API Key |

## 常见问题（FAQ）

**Q：为什么粘贴了 Cookie，余额卡片还是提示过期？**  
A：`bce-login-expire-time` 到期了，或者复制的是旧请求的 Cookie。重新登录控制台后在 Network 里点一个**最新**的 `console.bce.baidu.com` 请求再复制一次。

**Q：能用 `document.cookie` 复制吗？**  
A：大概率不行，关键登录字段（如 `bce-session`、`BDUSS`）是 `HttpOnly`，`document.cookie` 拿不到。请从 DevTools → Network → Request Headers → Cookie 里复制。

**Q：只填专属 API Key 可以对话吗？**  
A：可以，模型与流式对话都正常；只是余额卡片读不到。

**Q：为什么列表里没有 Auto？**  
A：Token Plan 个人版 API 拒绝 `auto` 模型（403），所以不展示不可用的选项。

**Q：插件会把 Cookie 或 Key 发给作者吗？**  
A：不会。插件只向百度两个域名发请求，凭据只落本机 Magpie 的 `plugin-auth.json`。

**Q：提示 `Token Plan 专属 API Key 被拒绝` / `invalid_iam_token`？**  
A：Key 失效或换了套餐。重新用控制台 Cookie 登录一次（会自动取当前最新的专属 Key）。

## 免责声明

本项目为非官方插件，与百度、千帆、Magpie、OpenCode 均无关联。使用的是网页控制台自身调用的内部接口与套餐专用 API Key，可能随上游改动而失效或被风控。仅供个人自用，账号风险自负；请自行遵守百度智能云的服务条款。不使用任何企业数据、不绕付费、不伪造数据。

## English (brief)

`@yezi794/magpie-qianfan-token-plan` is an unofficial Magpie / OpenCode provider plugin for Baidu Qianfan **Token Plan (personal)**. Sign in by pasting your `console.bce.baidu.com` cookie: the plugin calls the console `resource` API to validate the session, pick up the plan's dedicated API key, and build a credit balance card (`plan`, `until`, `renew`, `balance`, one `套餐余量` window with `used/limit` credits and reset time). An API-key-only sign-in unlocks the live OpenAI-compatible model list and chat without the balance card. The console session cookie lives ~30 minutes; after it expires, model calls keep working on the saved key and the card honestly reports that a fresh cookie is needed (no auto-renew, no password storage, no telemetry). No credentials are shipped in this repository; every user signs in with their own account. MIT licensed, not affiliated with Baidu, Qianfan, Magpie or OpenCode.