# magpie-kakouai

[卡扣AI](https://api.kakouai.com)（kakouai）的 Magpie / OpenCode 供应商插件。

用卡扣AI 的**账号（邮箱 + 密码）**登录，选一个模型分组，就能在 Magpie 里用这个分组的模型
（DeepSeek、GLM、GPT、Claude、Gemini、MiniMax），和 Magpie 里的其它供应商一样多账号、可路由。

- 供应商 id：`kakouai`，模型写作 `kakouai/<模型 id>`，例如 `kakouai/deepseek-v4.1-flash`
- 当前版本：0.2.1（2026-12-23，在 magpie 0.1.6782 上实测）

## 它做什么

| 能力 | 说明 |
| --- | --- |
| 账号登录 | 邮箱 → 密码 → 选分组。每个「邮箱 + 分组」是一个独立的 Magpie 账号（uid 带 groupId），同一账号可再登别的分组 |
| 自动准备 API Key | 在所选分组下找本插件建的 `magpie` Key 并复用；没有才用账号 JWT 调 `POST /api/v1/keys` 新建一把。**不动**用户已有的其它 Key |
| 模型列表 | 用这把 Key 调 `GET /v1/models`，得到该分组**实际可用**的对话模型（不是模型广场的大全）；`gpt-image-*` 生图模型会被过滤 |
| 协议自动选 | GPT/Codex → OpenAI Responses（`@ai-sdk/openai`）；DeepSeek/GLM/MiniMax → Chat Completions（`@ai-sdk/openai-compatible`）；Claude → Anthropic Messages（`@ai-sdk/anthropic`）；Gemini → Gemini native（`@ai-sdk/google`） |
| 用量卡片 | `auth.usage`：账户余额（USD，预付钱包 / 参与路由）、今日实际消费、今日请求数、今日 token 数 |
| 自动续期 | 站点 `access_token` 24h，`refresh_token` **一次性轮换**。插件声明 `rotating: true` + `refreshLead` 10 分钟，`auth.refresh` 交给 Magpie 单飞续期，新值合并回账号；刷新失败只在确实被拒（401）时标「需重新登录」 |
| 每日签到 | `auth.checkin`：Magpie 每个北京日按 `checkinAt`（当前 09:00）替账号签到，成功/已签/设备验证/失败都有明确结果；不再需要外部 `checkin.ps1` |
| 备用登录 | `卡扣AI API Key`：直接贴 `sk-…`，只列模型（不读余额）。适合开了 2FA 的账号 |
| 每账号设备指纹 | 每个账号从邮箱派生稳定的 `deviceId` / `fingerprint`；checkin、usage、refresh、模型列表以及 AI 模型请求都带各自的 `user-agent` 与 `x-device-*` 头 |
| 并发 | 20（站点账号的 concurrency） |

## 安装 / 登录

插件源码就在本仓库根目录。

```bash
git clone https://github.com/catcatvar/magpie-kakouai.git
cd magpie-kakouai
magpie plugin add .
magpie plugin login kakouai oauth
# 依次输入：邮箱、密码，然后按数字选分组
# 1 国模-标准版 · 0.2× · OpenAI（deepseek-v4.1-flash, glm-5.3-flash, glm-5.4）
# 2 GPT-标准版 … 7 Claude-旗舰版
```

在 Magpie 窗口 / Web 里就是：插件 → 已安装 → 卡扣AI → 登录 → 选
「卡扣AI 账号登录（邮箱 + 密码）」。

登录成功后：

```bash
magpie provider models kakouai   # 刷新并看该账号的模型（国模-标准版是 3 个）
magpie quota                     # 看余额与今日消费
magpie provider test kakouai deepseek-v4.1-flash
magpie provider test kakouai glm-5.3-flash
```

给 agent 用：照常把模型设成 `kakouai/deepseek-v4.1-flash`（例如 `magpie dsh kakouai/deepseek-v4.1-flash`）。

切换分组：再执行一次 `magpie plugin login kakouai oauth`，在分组列表选另一项 —— 会多出一个
「同一邮箱 · 另一分组」的 Magpie 账号，原来的账号保留；每个账号的模型只来自它那把 Key 的分组。
`magpie plugin logout kakouai` 会清掉该供应商的全部登录；只想删其中一个账号，请在 Web 的
供应商编辑页按账号操作（或改 `plugin-auth.json` 前先备份）。

## 每日签到

插件实现了 Magpie 的 `auth.checkin` 钩子；打开对应开关后，Magpie 的签到调度器会按
`checkinAt`（目前 `09:00`，北京时间）每天为每个已登录账号调用一次，失败当晚会重试。

- 先 `GET /api/v1/client/checkin/reward?versionId=web&timezone=Asia%2FShanghai`，
  `checked_in_today: true` → 返回 `done`，不会重复 POST。
- 未签 → `POST /api/v1/client/checkin`；成功返回 `claimed`，`credit` 是本日奖励（当前 `$0.15`），
  同时显示在账号的用量卡片 / Settings。
- 站点要求设备验证、安装证明或验证码时返回 `captcha`，**不自动解**，只在 message 里提示去
  <https://api.kakouai.com/> 登录后手动完成。
- 失败会在当天稍后重试；`ineligible` / `inactive` 等按站点原因显示。

开关位置：

- `settings.json` 的 `pluginCheckins`：`{"kakouai": true}`（已开启）
- 或 Magpie Web → Settings 里「卡扣AI · Daily check-in」的 On/Off，以及账号卡片上的「立即签到」
- 签到记录：`~/.config/magpie/plugin-checkin.json`，键名 `kakouai|<账号 key>`（当前是 `kakouai|kakouai`）

2026-12-21 首次接入实测：Magpie 在 `10:29:52` 自动调用插件签到，写入
`outcome: "done"`、`msg: "今日已签到"`（当天上午已经用 `checkin.ps1` 签过）；次日 09:00 起会正常
走 `claimed` 分支。

## API 入口（重要）

站点公开设置 `/api/v1/settings/public` 里的 `api_base_url` 就是 **`https://api.ccmax.lol`**，
和 `https://api.kakouai.com` 同一套后端。插件所有请求（`/api/v1/*`、`/v1/*`、`/v1beta/*`）默认走
`https://api.ccmax.lol`：

- 部分网络环境（包括作者的测试机）会把 `api.kakouai.com` 解析成 `31.13.87.9`（TCP 443 不通）；
  `api.ccmax.lol` 正常解析到 `23.106.156.157 / 104.224.163.182 / 144.34.134.160`，实测可登录、可列模型、可对话。
- 供应商卡片上的 `website` 入口指向邀请注册链接
  `https://api.kakouai.com/register?aff=BUQRCKRMFY7H`（只给浏览器打开，插件不请求它）；
  `keysUrl` 仍是控制台的 API Key 页面，API 请求走 `https://api.ccmax.lol`。
- 需要换主机名：设环境变量 `MAGPIE_KAKOUAI_HOST=https://api.kakouai.com`（只填 scheme+host，不带 `/api/v1`），
  或在 `src/context.mjs` 改 `API_HOST` 后重载插件。

如果所在网络的 `api.kakouai.com` 正常，改这一个环境变量即可切回。

## 文件

```
magpie-kakouai/
  package.json            magpie 字段：name/icon/maxConcurrency；keywords: magpie-plugin
  index.mjs               入口：KakouaiPlugin（导出函数）+ _internal（测试用对象）
  src/
    context.mjs           常量、模型规格表（上下文/输出/是否收图/官方基准价）
    kakouai.mjs           卡扣AI HTTP 接口封装（登录/续期/keys/模型广场/用量，错误翻译）
    auth.mjs              auth 钩子：登录方式、refresh、loader、usage、checkin
    models.mjs            config 钩子（静态模型表）与 provider.models（按 Key 实时列表）
    device.mjs            每账号稳定的设备指纹与请求头
  README.md
```

模型规格（上下文、最大输出、收图、官方基准价）对照各厂商公开文档整理，站点 API 没给这些字段。
实际每百万 token 美元价 = 官方基准价 × 分组 `rate_multiplier`（实测账单 `today_actual_cost`
≈ `today_cost` × 0.2，对应分组 43）。未收录的新模型按家族给默认值、价格记 0。

## 测试 / 沙箱

```bash
# 隔离 HOME，不碰线上 Magpie 的账号与配置
SB=/tmp/kakouai-sb; mkdir -p $SB/.config/magpie $SB/.cache
ln -s /root/.config/magpie/runtimes $SB/.config/magpie/runtimes
export HOME=$SB XDG_CONFIG_HOME=$SB/.config XDG_CACHE_HOME=$SB/.cache MAGPIE_ADDR=127.0.0.1:3499
magpie plugin add /path/to/magpie-kakouai
printf '%s\n%s\n1\n' '<email>' '<password>' | magpie plugin login kakouai oauth
magpie provider models kakouai
magpie provider test kakouai deepseek-v4.1-flash
```

实测过（2026-12-21）：

- `magpie plugin add` 成功；`plugin login oauth` 成功，账号写入 `plugin-auth.json`（oauth，带 `key`、`accountId`、`uid`、`metadata`）
- `provider models` → 3 个模型（deepseek-v4.1-flash / glm-5.3-flash / glm-5.4）
- `provider test` → DeepSeek、GLM 各一次 ✓
- 经网关 `:3426` 的 `/v1/chat/completions` 非流式与流式（SSE，含 `[DONE]`）都通，`kakouai/*` 3 个模型可见
- `quota` / `/v1/magpie/quotas` 显示余额 + 今日消费
- 把沙箱账号 `expires` 改成 1 分钟后运行 `quota`：Magpie 自动续期，access/refresh 都换了新值，`key`/`accountId`/`uid` 保留
- 备用 `卡扣AI API Key` 方式登录也能成功并列出模型
- `auth.checkin`：直接调用返回 `done`（当天已签），`plugin-checkin.json` 在 10:29:52 出现
  `kakouai|kakouai` 的 `done` 记录，证明 Magpie 的自动签到调度已经接管

## 每账号设备指纹

`src/device.mjs` 从账号的 `metadata.email`（没有邮箱时退回 uid/accountId/API Key）派生
`sha256` 指纹：三个账号的 `deviceId`、`user-agent`、`x-device-id`、
`x-device-fingerprint` 均不同，并在以下请求里带上：

- `auth.checkin` 的 reward / claim
- `auth.usage` 的 `/auth/me` 与用量
- `auth.refresh` 的刷新请求
- `provider.models` 的 `/v1/models`
- `auth.loader` 返回的 `headers`，因此 AI 模型调用也带

注意：卡扣AI 的 `device_claimed_today` 用的是它自己的 PrismID 安装设备风控，
不是普通 HTTP header；实测只改 UA / X-Device-* 头不会改变这个服务端判定。

## 已知边界

- 签到遇到站点要求设备验证/验证码时不会自动过：按 `captcha` 返回，需要用户打开网页或客户端完成。
- 站点的模型广场与 `/v1/models` 并不完全一致（如 Claude 广场写 `claude-sonnet-5.5`，实际接口是
  `claude-sonnet-5-5`；Gemini 广场有 argon 但分组 77 的 `/v1/models` 没有它；GPT 分组还返回 `gpt-image-*`）。
  因此**模型列表以 Key 的 `/v1/models` 为准**；广场只用于登录时的分组选项。
- 上游个别模型会临时 `503 GROUP_MODEL_UNAVAILABLE`（测过 `claude-sonnet-5.5`、`claude-opus-5.5`），
  这是站点侧状态，不是插件错误；可用 `magpie provider test kakouai <model>` 单测。
- 模型能力/上下文/价格是静态数据；站点改价或换模型后需更新 `src/context.mjs` 的 `MODEL_SPECS`。
- 不是官方插件。站点接口无公开兼容承诺，接口变了要跟着改 `src/kakouai.mjs`。

## 安全

- 密码只在登录请求里用一次，**不落盘**。落盘的是 `plugin-auth.json` 里该账号的 access/refresh JWT
  和插件在卡扣AI 建的 `magpie` API Key（权限 600，Magpie 自己管理）。
- 插件日志不打印 token / key；`metadata` 只存 email、userId、groupId、platform、rate、keyId 等非密钥信息。
- 任意时间可在卡扣AI 控制台 → API 密钥 吊销那把叫 `magpie` 的 Key；再登录会新建。
