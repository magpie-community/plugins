<div align="center">
  <a href="https://github.com/originalFactor/magpie-advanced-provider">
    <img src="logo.svg" alt="高级供应商 Logo" width="96" height="96">
  </a>
  <h1>Magpie 高级供应商</h1>
  <p>面向 Magpie 的多供应商 Provider 插件，提供自动上下文压缩、余额查询和供应商签到。</p>
  <p>
    <a href="https://github.com/originalFactor/magpie-advanced-provider/issues">报告问题</a>
    ·
    <a href="https://github.com/originalFactor/magpie-advanced-provider/pulls">提交改进</a>
    ·
    <a href="LICENSE">MIT License</a>
  </p>
</div>

<div align="center">
  <a href="https://github.com/originalFactor/magpie-advanced-provider/stargazers"><img src="https://img.shields.io/github/stars/originalFactor/magpie-advanced-provider?style=flat-square" alt="GitHub stars"></a>
  <a href="https://github.com/originalFactor/magpie-advanced-provider/issues"><img src="https://img.shields.io/github/issues/originalFactor/magpie-advanced-provider?style=flat-square" alt="GitHub issues"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/originalFactor/magpie-advanced-provider?style=flat-square" alt="License"></a>
</div>

Magpie 的多供应商插件。对话超过设定条数时自动压缩上下文，让长对话继续进行。支持 OpenAI Responses、Chat Completions 和 Anthropic Messages。

> 仓库与包名：`magpie-advanced-provider`（原 `magpie-autocompact`）。默认状态目录仍为 `magpie-autocompact`，已有会话和签到状态会保留。

<details>
  <summary>目录</summary>

- [功能](#功能)
- [安装](#安装)
  - [环境要求](#环境要求)
  - [快速开始](#快速开始)
  - [从旧版本升级](#从旧版本升级)
- [使用](#使用)
  - [图形化配置](#图形化配置)
- [配置](#配置)
  - [常用选项](#常用选项)
  - [余额显示](#余额显示)
  - [供应商签到](#供应商签到)
  - [同供应商多地址与密钥 fallback](#同供应商多地址与密钥-fallback)
  - [会话密钥粘性](#会话密钥粘性)
  - [响应和上下文行为](#响应和上下文行为)
- [开发](#开发)
- [参与贡献](#参与贡献)
- [许可证](#许可证)
- [致谢](#致谢)

</details>

## 功能

- 支持 OpenAI Responses、Chat Completions 和 Anthropic Messages。
- 多供应商管理，支持配置模板、备用 Base URL 和备用密钥。
- 自动执行原生压缩、摘要和打包，延长长对话。
- 支持余额显示、签到预设和自定义签到代码。
- 提供图形化配置页，也支持 JSON 配置。

## 安装

### 环境要求

- 已安装 Magpie，且 `magpie` 命令可用。
- 导入带注释的配置需要 PowerShell 7 或更高版本。

### 快速开始

从 npm 安装 [`magpie-advanced-provider`](https://www.npmjs.com/package/magpie-advanced-provider)：

```powershell
magpie plugin add magpie-advanced-provider
```

也可在 Magpie 的插件页面中安装。安装后按[使用](#使用)导入配置。

### 从旧版本升级

升级后如报错，按以下步骤处理：

1. 备份 options JSON：在配置页“JSON 源码”复制内容，或运行 `magpie plugin options <旧插件名>` 保存输出。
2. 查看并卸载旧插件：运行 `magpie plugin list`，再用 `magpie plugin rm <旧插件名>` 卸载。
3. 用 npm 包重新安装：运行 `magpie plugin add magpie-advanced-provider`。
4. 导入备份的 JSON：在配置页“JSON 源码”粘贴并保存，或按[使用](#使用)中的命令导入。

旧版插件名可能是 `magpie-autocompact`。默认状态目录仍为 `magpie-autocompact`，已有会话和签到状态会保留。

## 使用

1. 编辑 [`examples/options.jsonc`](examples/options.jsonc)，填写接口地址、API 密钥和模型 ID。
2. 在 PowerShell 7 或更高版本中导入配置。
3. 在 Magpie 中选择模型，例如 `responses-main/coder`。

自用配置见 [`examples/selfuse.jsonc`](examples/selfuse.jsonc)，替换命令中的路径即可。

```powershell
$options = Get-Content -Raw -Encoding utf8 examples/options.jsonc |
  ConvertFrom-Json -ErrorAction Stop |
  ConvertTo-Json -Depth 100 -Compress
magpie plugin options magpie-advanced-provider $options
magpie models
```

修改配置后重新运行导入命令。本地插件目录尚未改名时，可在该目录运行 `magpie plugin options "$PWD" $options`。

### 图形化配置

在 Magpie 插件页打开“高级供应商”，可直接用表单编辑：

- 左侧分全局设置、模板、供应商三类，支持新建、复制、重命名和删除。重命名会同步更新引用。
- 字段显示继承值或默认值，可点“重置”恢复继承。密钥默认隐藏，可切换显示。
- API 密钥按账号管理，可填账号 ID、显示名、签到凭据 `cred`、余额查询密钥 `balance_key`，支持密钥池。
- 模型支持自动获取、指定 ID 列表和手动声明，可使用离线模型目录补全元数据。
- 校验规则与插件加载时一致，存在错误时无法保存。
- “JSON 源码”页可编辑完整配置（严格 JSON，不支持注释）。
- 保存后写入插件 options，需要重新加载插件生效。`Ctrl+S` 也可保存。

编辑器由插件宿主提供，只监听 `127.0.0.1:37461`；桌面版直连，Magpie Web 通过自己的页面服务代理访问。配置仍由 Magpie 保存。端口冲突时，在宿主的插件选项中保留其他内容，增加顶层 `"pagePort": 37462`，重新加载插件并从 Magpie 重开配置页。也可按上面的 CLI 命令导入修改后的完整 JSON。接受 1–65535 的整数或十进制整数字符串；无效值使用 37461。端口被占用时请先解决冲突再打开页面，插件仍可注册供应商。

## 配置

供应商配置写在 `providers`。`global` 设置所有供应商共用的选项，`templates` 定义可复用模板，provider 通过 `templates: ["模板 ID", ...]` 引用。

合并顺序：默认值 < `global` < 模板 < provider。对象字段递归合并，数组和其他值整项替换。密钥等敏感字段建议只写在 provider 中。

Pi 模型目录默认缓存 24 小时，可用 `catalogCacheHours` 调整，范围 `0`–`8760`。

### 常用选项

| 选项 | 说明 |
| --- | --- |
| `protocol` | 接口类型：`responses`、`chat` 或 `anthropic`。 |
| `baseURL` | API 根地址。支持单个字符串或地址数组。 |
| `key` | API 密钥或账号对象。支持多账号和密钥池；`apiKey` 为兼容别名。 |
| `balance` | 余额查询方式：`openai`（默认）、`sub2api`、`newapi`、`anyrouter`、`none`。 |
| `balance_key` | 账号级余额查询凭据。OpenAI / Sub2API 留空时使用账号 API key。 |
| `checkin` | 供应商签到配置。省略或 `false` 关闭；凭据写在账号的 `cred`。 |
| `advancedAutoCheckin` | 默认 `false`，使用 Magpie 原生签到。设为 `true` 改由插件后台签到。 |
| `checkinCron` | 高级模式的五段 Cron，默认 `5 0 * * *`（宿主本地时间每天 00:05）。 |
| `models` | 模型列表与别名。省略时从上游获取；模型对象可用 `keys` 指定可用账号。 |
| `maxMessages` | 消息数超过该值时压缩。`0` 或省略关闭。 |
| `contextWindowPrompt` | 节约上下文提示词。`true` 使用内置文本，也可填自定义字符串；`{n}` 替换为 `maxMessages`。仅在 `maxMessages > 0` 时生效。 |
| `compactionTargetRatio` | 压缩后保留消息的比例，`0`–`1`，默认 `0.5`。 |
| `maxRetainedRatio` | 允许强制压缩到该比例；省略则关闭。 |
| `compactionNotice` | 按压缩方式和保留消息数显示提示，默认关闭。 |
| `responses.enabled` | 启用 Responses 原生压缩，默认 `true`。 |
| `summary.enabled` | 启用摘要阶段，默认 `true`。 |
| `enablePack` | 启用打包阶段，默认 `true`。 |
| `enableSearch` | 启用联网搜索，默认 `false`；支持 Responses 和 Anthropic。 |
| `enableAlphaSearch` | 启用 Codex 原生 `/alpha/search`，默认 `false`；仅 Responses。 |
| `enableWebSocket` | 注册 WebSocket 传输，默认 `false`；仅 Responses。 |
| `http1Only` | 强制上游使用 HTTP/1.1，默认 `false`。 |
| `rejectUnauthorized` | HTTPS 证书校验，默认 `true`。仅自签名证书的开发环境设为 `false`。 |
| `icon` | 供应商图标 URL 或路径。省略时自动探测站点图标。 |
| `timeoutMs` | 请求级静默超时，默认 `120000` 毫秒；`0` 关闭。 |
| `diagnostics` | 默认关闭。开启后在 Magpie 日志中搜索 `[magpie-advanced-provider]` 查看请求结构、缓存命中、压缩结果、耗时和失败类别。日志由 Magpie 统一清理，不记录正文或凭据。 |

- 默认 `stateDir` 为 `~/.local/state/magpie-autocompact/<供应商 ID>`，也可用 `XDG_STATE_HOME` 或 `stateDir` 指定。
- `responses` 和 `chat` 供应商可提供生图模型。将模型输出模态设为 `image`（`modalities.output` 设为 `["image"]`），再在 Magpie「设置 → 模型 → 生图模型」中选择。
- 更多选项见[配置示例中的注释](examples/options.jsonc)。

### 余额显示

通过 Magpie 原生 `auth.usage` 在侧栏按账号显示余额。余额仅用于展示，不影响路由或推理。

| `balance` | 行为 |
| --- | --- |
| `openai` | 查询 OpenAI 兼容 billing 接口；未填 `balance_key` 时使用账号 API key。 |
| `sub2api` | 查询 `GET usage`，读取 `remaining`；未填 `balance_key` 时使用账号 API key。 |
| `newapi` | 用 `balance_key` 中的系统访问令牌查询 `/api/user/self`，余额为 `quota / 500000` 美元。 |
| `anyrouter` | 先获取动态 Cookie，再查询 `/api/user/self`。 |
| `none` | 不查询余额。 |

- 兼容旧配置：`true` 等同 `"openai"`，`false` 等同 `"none"`。
- NewAPI / AnyRouter 必须填写 `balance_key`，不回退到模型 API key。
- 需要用户 ID 时，将令牌和 ID 写成 JSON 字符串：

```json
{
  "balance": "newapi",
  "key": {
    "key": "模型 API key",
    "cred": "签到凭据",
    "balance_key": "{\"key\":\"系统访问令牌\",\"user_id\":12345}"
  }
}
```

- JSON 中的 `user_id` 可省略。原先写在 `headers.New-Api-User` 的 ID 请移入 `user_id`。
- 余额查询只使用首个 `baseURL`，不尝试备用地址；超时 8 秒。
- 池账号配置池级 `balance_key` 时只查询一次。否则按池内凭据去重查询并求和，最多 4 个并发。
- 池内部分查询成功时显示部分余额；全部失败时不显示余额。
- 不同凭据可能指向同一钱包并重复累加，请确保池内额度可相加且单位相同。

### 供应商签到

配置 `checkin` 并为至少一个账号填写 `cred` 后，默认注册 Magpie 原生签到。可用 `magpie accounts checkin` 手动签到；自动签到需在 Magpie 设置中启用。当前账号未填写 `cred` 时返回 `ineligible`。`checkin: false` 关闭两种签到方式。

设 `advancedAutoCheckin: true` 后，插件后台按账号执行签到，Magpie 的手动和自动签到入口均关闭。仅处理有 `cred` 的账号，密钥池使用池级 `cred`，每池执行一次。`advancedAutoCheckin` 和 `checkinCron` 分别按全局、引用顺序中的模板、供应商继承；设为 `false` 恢复原生模式，只填 Cron 不会开启高级模式。

配置页仅在当前层开启或继承开启高级自动签到时显示「签到 Cron」。点击分钟、小时、日期、月份或星期可多选时间，也可直接编辑表达式。清空表达式恢复继承值或默认值。关闭高级自动签到会保留已有表达式。

`checkinCron` 按宿主本地时间填写分、时、日、月、周（周日为 0 或 7），支持数字、`*`、列表、范围和步长（如 `*/15`、`1-5/2`）。日和周都不以 `*` 开头时任一匹配即可，否则两者都要匹配。默认每天 00:05；`5 0,12 * * *` 每天 00:05 和 12:05 各执行一次。仅在插件宿主运行期间检查当前分钟，错过不补，失败不重试，返回的 `until` 不改变计划。不同宿主共享 `stateDir/checkin-schedule/` 中的分钟记录，先记录再签到；中断后该分钟也会跳过。

内置预设：

| 预设 | `preset` | `cred` 填写 |
| --- | --- | --- |
| Xingchi（星驰） | `xingchi` | 网页 refresh token |
| Keyruo | `keyruo` | 网页 refresh token；同级 `telegramAccount` 选已登录账号 |
| AgentRouter | `agentrouter-account` | JSON `{"username":"…","secret":"…"}` |
| AnyRouter | `anyrouter` | JSON `{"username":"…","secret":"…"}` |
| apikey.casa | `apikey-casa` | 网页 refresh token |
| OmniAI | `omniai` | 网页 refresh token |
| ChatflowsAI | `chatflowsai` | 网页 refresh token |
| Zenshi | `zenshi` | `zenshi_session` 网页 Cookie |

示例：

```json
"checkin": {
  "type": "preset",
  "preset": "xingchi",
  "timeoutMs": 15000
}
```

- 网页 refresh token 预设会在首次签到时自动换取并续期 access token。轮换后的令牌保存在 `stateDir/checkin/`，不回写配置；该目录含明文令牌，请限制访问权限。
- refresh token 失效后，需重新登录站点并更新对应账号的 `cred`。
- AgentRouter 与 AnyRouter 使用站点账号和口令登录。AnyRouter 固定使用 `anyrouter.top`。口令明文保存在配置中，请勿提交到版本库。
- Zenshi 每次最多开启 20 次免费宝箱，不购买额外机会。
- 旧版 `checkin.credential` / `checkin.credentials` 会自动迁移到账号的 `cred`。配置页检测到旧字段时会显示“迁移签到并保存”按钮。

#### Keyruo 签到兑换

在账号或密钥池外层选择已登录的 Telegram 账号，另填 Keyruo 网页 refresh token。例如：

```json
{
  "baseURL": "https://keyruo.com/v1",
  "key": { "key": "replace-with-api-key", "telegramAccount": "personal", "cred": "replace-with-refresh-token" },
  "checkin": { "type": "preset", "preset": "keyruo", "timeoutMs": 30000 }
}
```

预设核对 `@keyruobot` 的机器人 ID `9043183295`，发送 `/checkin`，只从新回复提取单个兑换码，固定向 `https://keyruo.com` 兑换。已签到但未返回兑换码时，请核对网页兑换记录。兑换结果不明时不重发，请从机器人对话取码并核对后手动兑换。

#### Telegram Accounts

Keyruo 和自定义签到可使用个人 Telegram 账号。所有账号共用一套应用凭据，不支持机器人登录。仅在 `global` 配置以下对象，不使用时省略整项：

```json
{
  "telegramAccounts": {
    "apiId": 12345,
    "apiHash": "0123456789abcdef0123456789abcdef",
    "accounts": ["personal", "work"]
  }
}
```

1. 在 [my.telegram.org](https://my.telegram.org) 创建应用，将 API ID（1–2147483647 的整数）和 API Hash（32 个十六进制字符）填入「全局设置 → Telegram Accounts」。添加至少一个不重复的账号 ID；用小写字母、数字、`_` 和 `-`，以字母或数字开头。ID 是引用名，不是手机号。
2. 保存配置并重新加载插件。若页面已失效，请从 Magpie 重开。点击「扫码登录」，用手机 Telegram → 设置 → 设备 → 连接桌面设备扫描，按需输入两步验证密码。每轮限时 180 秒；失败后重新扫码。「本机已保存」只表示本机有会话，实际使用时才联网验证。
3. 在供应商的单个账号或密钥池外层选择账号。Keyruo 用 `telegramAccount: "personal"` 引用账号，`cred` 保留给网页 refresh token。`code`、`module`、`upload` 按去除首尾空白的 `cred` 精确匹配账号 ID；池内 `keys[j].cred` 不参与。未匹配时不默认选取首个账号。其他预设不使用 Telegram。

扫码登录和 Telegram 签到自动使用 Magpie 传给插件的全局代理（HTTP、HTTPS 或 SOCKS5）。请在 Magpie 的全局代理设置中配置，而非插件下载代理 `pluginProxy`。宿主未提供代理时直连；代理配置无效或连接失败时不会改为直连。

**请保护宿主及访问链路。** API Hash 在配置和 JSON 源码中可见。远程明文 HTTP 会暴露配置、二维码及两步验证密码，请仅在可信网络使用并优先启用 HTTPS。只在自己控制的宿主扫码。登录会话以明文私有文件保存在宿主的 `$XDG_STATE_HOME/magpie-autocompact/_telegram/`（默认 `~/.local/state/magpie-autocompact/_telegram/`），独立于供应商 `stateDir`。迁移机器后重新扫码，勿将会话或密码写入配置。

会话按应用凭据与账号 ID 的组合隔离。改名、删除或更换应用只切断引用，恢复原组合可复用会话；请自行更新对应的 `telegramAccount` 或自定义签到的 `cred`。如需删除文件，先点击「清除本机登录」。要撤销远端授权，请在 Telegram 的设备管理中终止会话。

#### 自定义签到代码

支持上传模块或直接填写函数体。代码在 Magpie 的 Bun 宿主内以宿主权限运行，**不是沙箱**。仅使用自己编写或审查过的代码。

上传模块（`type: "upload"`）：

```json
"checkin": {
  "type": "upload",
  "source": "export default async function(ctx) { return { outcome: 'inactive' }; }",
  "timeoutMs": 15000
}
```

- 上传 UTF-8 `.js` / `.mjs` 文件，或直接编辑模块代码；内容保存在配置中。
- 模块需默认导出异步函数。不支持相对路径导入，可使用 `node:` 内置模块。
- 示例见 [`examples/checkin.mjs`](examples/checkin.mjs)。
- 旧 `type: "module"` 本地路径配置仍兼容，但配置页不再提供路径编辑；请上传文件或改用代码方式。

直接填写函数体（`type: "code"`）：

```json
"checkin": {
  "type": "code",
  "source": "return { outcome: 'inactive', message: '请按站点接口实现签到' };",
  "timeoutMs": 15000
}
```

`ctx` 字段：

| 字段 | 内容 |
| --- | --- |
| `id` / `protocol` | 供应商 ID 和协议类型。 |
| `baseURL` / `baseURLs` | 首个 API 地址和全部地址。 |
| `key` / `keys` | 首个推理密钥和密钥池。 |
| `credential` | 当前账号绑定的 `cred`，省略为 `""`。 |
| `telegram` | 仅匹配全局账号时提供，包含下列四个异步方法；`credential` 保留原文。 |
| `headers` | 固定请求头及首个密钥的认证信息。 |
| `signal` | 超时或结束时取消的 `AbortSignal`。 |
| `fetch(input, init)` | 发起请求。默认不带认证，需要时传 `headers: ctx.headers`。 |
| `provider` | 供应商描述副本。 |
| `refreshToken` | 可选的 `checkin.refreshToken`，省略为 `""`。 |

- `ctx.fetch` 的相对地址基于首个 API 根路径，`/` 开头基于站点根目录。
- `ctx.fetch` 不跟随重定向，不自动重试；使用全局 `fetch` 时请传入 `ctx.signal`。
- `timeoutMs` 默认 `15000`，最小 `100`，不支持 `0`。超时和异常会返回安全的 `failed` 结果。
- 总超时包括同账号排队、连接、等待回复和脚本执行。超时取消异步等待、`ctx.fetch` 和 Telegram 操作，无法中断同步死循环。不同 Telegram 账号可并行。
- 多个重叠的签到调用会合并为一次执行。

`ctx.telegram` 只提供以下操作；不会把客户端、授权或回调数据交给脚本。**脚本仍有宿主进程权限**，可以访问本机文件和网络。消息格式为 `{ id, text, out, buttons }`，`out` 表示本人发送，`buttons` 只含按行分组的回调按钮文字。

- `sendMessage(peer, text)` 发送非空纯文本并返回消息，不解析格式或展开链接。
- `getMessages(peer, limit = 10)` 从新到旧读取 1–100 条消息。
- `waitForReply(peer, afterId)` 从正整数消息 ID 之后立即查找，再每秒轮询，返回该对话第一条非本人消息，无需对方引用原消息。
- `clickButton(peer, messageId, text)` 重新读取指定消息，只点击唯一精确匹配的回调按钮，返回应答文字或空字符串。链接、分享、密码验证或无应答均失败。发送和点击不自动重试。

例如账号使用 `"key": { "key": "example-key", "cred": "personal" }`。以下为 `code` 函数体；请按实际站点替换对话名和明确的成功文本。不要把消息正文返回给宿主。

```js
if (!ctx.telegram) return { outcome: "failed", message: "未绑定 Telegram 账号" };
const peer = "@example_checkin_bot";
const sent = await ctx.telegram.sendMessage(peer, "/checkin");
const reply = await ctx.telegram.waitForReply(peer, sent.id);
return reply.text === "今日签到成功" ? { outcome: "claimed" } : { outcome: "failed" };
```

返回 `{ outcome, credit?, streak?, message?, until? }`：

- `outcome` 必填：`claimed`（签到成功）、`done`（今日已签）、`ineligible`（不可参与）、`inactive`（无签到活动）、`captcha`（需站点验证）、`failed`（失败）。
- `credit` / `streak` 为非负数值，表示奖励额度和连续天数。
- `until` 为下次签到时间，可使用 RFC 3339 字符串或 epoch 毫秒。
- `message` 为给用户的提示，不要包含上游正文或凭据。

### 同供应商多地址与密钥 fallback

`baseURL` 可填多个地址。`key` 数组会在同一供应商下注册多个独立账号，由 Magpie 路由。需要在单次请求内轮换密钥时，使用池账号：

```json
{
  "baseURL": ["https://primary.example/v1", "https://backup.example/v1"],
  "key": { "id": "pool", "keys": ["replace-with-key-1", "replace-with-key-2"] },
  "models": ["your-model-id"]
}
```

- 先试完当前 key 下的所有 URL，再切换下一个 key。失败项移到队尾，成功不轮换。
- 网络异常或非 2xx 响应触发 fallback；每个 URL 与 key 的组合最多尝试一次。
- 收到 2xx 后不再重试，避免重复输出。全部失败时返回最后的错误。
- 地址和密钥须属于可互换的同一服务。网络断开或 5xx 时上游可能已执行请求，注意重复执行和计费风险。
- fallback 顺序只保存在内存中，插件重载后按配置顺序重新开始。

### 会话密钥粘性

默认开启。同一会话优先使用上次成功响应的密钥，不受其他请求影响。

- 通过请求头 `session-id` / `session_id` / `x-session-id`、请求体 `session_id` / `metadata.session_id` 或现有的 thread / conversation / `prompt_cache_key` 标识识别会话，并按模型隔离。
- 绑定的密钥不可用时，先尝试它的全部 URL，再切换到其他密钥。成功后更新绑定。
- 切换密钥时自动生成新的上游 sessionId，客户端会话标识不变。
- 绑定只保存密钥摘要，不保存密钥原文；地址或密钥池变更后旧绑定失效。
- 不固定 URL，也不阻止失败回退。

### 响应和上下文行为

- 压缩或摘要期间，流式请求会发送保活。上游有进度时立即发送，静默时每 15 秒发送一次。
- 连续的空文本消息会在计数和转发前移除。
- 压缩顺序为 Responses 原生压缩 → Summary → Pack。非 Responses 协议只尝试后两者。
- 所有压缩方式都失败且尚未开流时，返回 HTTP 422 和 `compaction_failed`。已开流时通过对应协议的 SSE 错误帧报告。
- 正常推理响应不做完整性校验，上游错误和不完整响应会继续透传。只有足以恢复会话的响应才写入会话状态。
- 摘要和打包支持复用已压缩的历史前缀，缓存位于各账号的 `stateDir`。

例如，在供应商配置中添加：

```json
"maxMessages": 80,
"contextWindowPrompt": "当前自动压缩窗口为 {n} 条消息（工具调用和结果也计数）。超过窗口后历史会自动压缩，请减少工具调用轮次，尽量批量调用工具。"
```

`contextWindowPrompt` 会追加到正常推理的系统提示中，保留原有内容。它不占 `maxMessages` 预算，不写入历史或缓存，也不用于压缩、摘要或搜索请求。

配置文件带有注释，请用上面的命令解析后导入。不要将真实密钥提交到版本库。

## 开发

开发环境要求：Node.js 22.13+ 和 npm。Magpie 的 Bun 宿主直接加载 `src/autocompact.provider.ts`，配置页服务按需将 `src/page/` 下的脚本转换为浏览器可执行的 JavaScript。静态启动页和离线模型目录位于 `page/`。

本地安装：

```powershell
git clone https://github.com/originalFactor/magpie-advanced-provider.git
Set-Location magpie-advanced-provider
npm ci
magpie plugin add "$PWD"
```

更新源码后重启插件宿主；依赖锁文件变化时先运行 `npm ci`。本地路径安装时，Magpie 按目录名识别插件。

常用命令：

```sh
npm ci
npm run typecheck
npm test
npm pack
```

- `npm run update:catalog` 更新离线模型目录。
- 集成测试需要已安装 Magpie，运行 `npm run test:integration`。
  - `--images-only`：同一供应商的生图与文本模型。
  - `--fallback-only`：多地址与密钥 fallback。
  - `--checkin-only`：供应商签到。
- 推送代码时，[Build & Deploy](https://github.com/originalFactor/magpie-advanced-provider/actions/workflows/build-deploy.yml) 会检查类型、测试并打包源码。推送与 `package.json` 版本一致的标签后发布到 npm；首次发布使用本地 `npm publish`。

### 安装和更新签到预设

在插件安装目录的 `presets/<id>/` 放入 `preset.json` 和入口文件 `index.ts`，参考 [OmniAI](presets/omniai/)。增删或修改后重启插件宿主，重新打开配置页即可，无需重新编译。只安装可信来源的预设：入口以宿主权限运行。

- 宿主启动时读取声明，配置页使用同一份清单。目录名与 `id` 必须一致，使用小写字母、数字和单个连字符分段。声明无效或缺少入口的预设会被跳过并记录警告。未安装的 ID 会报配置错误。
- 按 `order`、`id` 升序排列，优先选第一个 `default: true` 的预设，否则选列表首项。没有可用预设时仍可使用自定义签到。
- `name`、`description`、`ui.hint` 和 `credential` 控制页面说明与输入方式。`credential.mode` 为 `token` 或 `login`，`credential.scope: "account"` 将密钥池的输入框放在池外层。`login` 可设 `credential.validateLogin: true` 在保存时检查用户名和口令。`telegram: true` 启用独立的 Telegram 账号选择，`baseURLs` 可限定首个 API 根地址。
- 入口默认导出带 `run(ctx)` 的对象，仅在签到时加载。可使用 [签到 SDK](src/lib/checkin/sdk.ts) 的 `definePreset` 或 `definePanelPreset`。TypeScript 入口使用可擦除的类型语法；`npm run typecheck` 同时检查主体和预设，不生成文件。

## 参与贡献

欢迎通过 [Issues](https://github.com/originalFactor/magpie-advanced-provider/issues) 报告问题或提出建议，也欢迎提交 Pull Request。本地安装与开发命令见[开发](#开发)。

1. Fork 本仓库并创建功能分支。
2. 修改代码，为行为变化补充测试，并同步配置示例和文档。
3. 运行 `npm test`；涉及宿主注册或传输行为时，再运行对应的集成测试。
4. 提交 Pull Request，说明变更内容和验证结果。

报告问题时请提供 Magpie 版本、复现步骤和已脱敏的配置。不要附带真实密钥、签到令牌或对话正文。

## 许可证

本项目使用 MIT License，详见 [`LICENSE`](LICENSE)。

## 致谢

- 感谢 Magpie 项目及所有为本项目提供反馈和贡献的使用者与维护者。
- README 结构参考 [Best-README-Template](https://github.com/othneildrew/Best-README-Template)。
