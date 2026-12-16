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
  - [接管路由](#接管路由)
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
- 已安装独立的 [Bun](https://bun.sh/)，且 `bun` 命令可用；后台服务使用 Bun 运行。
- 导入带注释的配置需要 PowerShell 7 或更高版本。

### 快速开始

从 npm 安装 [`magpie-advanced-provider`](https://www.npmjs.com/package/magpie-advanced-provider)：

```powershell
magpie plugin add magpie-advanced-provider
```

也可在 Magpie 的插件页面中安装。安装后按[使用](#使用)导入配置。

### 从旧版本升级

供应商配置现在由独立服务保存，插件 options 只保存可选的 `pagePort`。升级前先备份旧配置，再迁移：

1. 在旧配置页“JSON 源码”复制完整 JSON，或运行 `magpie plugin options <旧插件名>` 保存输出。备份含明文凭据，请存放在私有目录。
2. 更新插件，打开配置页，把备份粘贴到“JSON 源码”并保存。也可直接访问 `http://127.0.0.1:37461/`。
3. 将 Magpie 插件 options 清理为 `{}`，或仅保留 `{"pagePort":37462}`；重新加载插件、刷新模型，当前账号凭据会被本地账号引用替换。
4. 删除不再使用的旧 Magpie 账号及含密钥的导出文件。旧版插件名可能是 `magpie-autocompact`，可用 `magpie plugin list` 核对后卸载重复安装。

默认会话和签到状态目录仍为 `magpie-autocompact`。服务不从 Magpie options 读取业务配置。

## 使用

仅使用独立服务时，安装 Bun 后下载本仓库，在目录运行 `npm install` 和 `npm run service`，再访问 `http://127.0.0.1:37461/`。此路径无需启动 Magpie。

作为 Magpie 插件使用：

1. 打开插件配置页，或访问 `http://127.0.0.1:37461/`。插件加载时自动启动本机服务；空配置也能打开编辑器。
2. 用表单添加供应商，或编辑 [`examples/options.jsonc`](examples/options.jsonc)，转为严格 JSON 后粘贴到“JSON 源码”保存。
3. 在 Magpie 内保存注册结构变化时，当前配置页会自动同步宿主；独立页面保存则手动重新加载 Magpie。刷新模型后选择模型，例如 `responses-main/coder`。

自用配置见 [`examples/selfuse.jsonc`](examples/selfuse.jsonc)。PowerShell 7 可把 JSONC 转为严格 JSON：

```powershell
Get-Content -Raw -Encoding utf8 examples/options.jsonc |
  ConvertFrom-Json -ErrorAction Stop |
  ConvertTo-Json -Depth 100
```

输出含密钥，只粘贴到自己的配置页；不要通过 `magpie plugin options` 导入业务配置。

### 图形化配置

在 Magpie 插件页打开“高级供应商”，可直接用表单编辑：

- 左侧分全局设置、模板、供应商三类，支持新建、复制、重命名和删除。重命名会同步更新引用。
- 字段显示继承值或默认值，可点“重置”恢复继承。密钥默认隐藏，可切换显示。
- API 密钥按账号管理，可填账号 ID、显示名、签到凭据 `cred`、余额查询密钥 `balance_key`，支持密钥池。
- 模型支持自动获取、指定 ID 列表和手动声明，可使用离线模型目录补全元数据。
- 校验规则与插件加载时一致，存在错误时无法保存。
- “JSON 源码”页可编辑完整配置（严格 JSON，不支持注释）。
- 保存后，运行策略、上游地址、稳定 ID 账号的凭据、后台签到和 Telegram 绑定立即生效，已有宿主请求直接使用新配置；`Ctrl+S` 也可保存。
- 供应商、模型、账号的注册结构变化需要宿主重新加载。在 Magpie 内保存时，页面通过当前 iframe 自动同步整个插件 options，重启当前 Magpie 实例的插件宿主；其他 Magpie 实例需手动重新加载。独立页面保存后会提示手动重新加载 Magpie。
- 宿主同步失败时服务配置已经保存；点击“重试宿主同步”只重试宿主操作，保留后续草稿，不重复保存。只有同步成功后才恢复普通保存。
- 多页面同时编辑时，后保存的旧版本返回冲突，草稿保留。先复制草稿再刷新合并。

编辑器与内部 API 由独立进程提供，默认只监听 `127.0.0.1:37461`。直接访问页面无需 Magpie；Magpie Web 经宿主临时页面端口转发到同一个服务，临时端口不改变 `pagePort`。页面令牌和内部服务令牌分离，禁止跨站访问内部 API。

配置位于 `$XDG_CONFIG_HOME/advanced-provider/options.json`，未设置时为 `~/.config/advanced-provider/options.json`。目录和文件仅允许当前用户访问，服务会收紧过宽权限；外来所有者、链接和无效配置会阻止启动。文件仍含明文密钥，请保护本机账号和备份。连接信息 `service.json` 含端口和私有令牌，关闭服务时清理。

**编辑器是可信管理入口，无独立登录密码。** 能打开本机页面或 Magpie Web 代理页面的用户，可以读取配置中的密钥，并配置以服务用户权限运行的签到代码。请限制宿主与代理页面的访问权限；私有文件权限只保护磁盘访问。模型的 `options`、`variants` 和其他 SDK 元数据对 Magpie 可见，秘密只放账号凭据或专用请求头字段。

Magpie 的部分模型调用会丢弃模型标记，服务会按请求中的模型名恢复该账号的私有请求头。多个别名使用同一上游模型 ID 且请求头不同，无法唯一匹配时返回 400“无法确定模型请求头，请检查模型别名”，不向上游发送请求。此时请拆分供应商，或为这些别名使用相同请求头。

自动启动的服务由插件宿主管理：最后一个持有连接租约的宿主退出后自动关闭。停用插件后，若旧宿主仍在处理其他工作，关闭会延后到宿主实际退出。每个新宿主加载（包括重载、另一 Magpie 实例或短期 CLI 命令）都会强制替换已有受管服务，中断旧推理流和签到；旧客户端需重新加载插件，不会自动重连。配置保存在磁盘，替换服务后保留。

需要跨宿主持续运行或在关闭 Magpie 后继续后台签到时，先手动运行 `npm run service`。手动启动的是独立服务，插件重载、停用及宿主退出都保持它运行；停止或重启机器后不补签。Windows 自动启动通过系统 PowerShell/CIM 创建受管 Bun 进程，需要本机 WMI 服务可用；其他系统使用 detached Bun 子进程。启动失败可在插件安装目录前台运行服务查看错误。服务控制命令在插件安装目录运行：

```sh
npm run service                    # 前台启动，默认 37461
npm run service -- --port=37462     # 指定端口
npm run service -- --stop           # 停止当前用户服务
```

端口冲突时，先停止原服务，再在 Magpie 插件 options 中仅设置 `{"pagePort":37462}`，重新加载插件并重开配置页。手动启动端口需与 `pagePort` 一致。接受 1–65535 的整数或十进制整数字符串；无效 options 使用 37461。服务已在其他端口运行时会报错，不会启动第二个服务。导入 JSON 中的顶层 `pagePort` 会被移除，不写入私有业务配置。其他程序占用端口、服务版本不匹配或启动失败会明确报错，插件不会退回进程内供应商。

本次内部服务协议升级为 v3。升级前已运行的 v2 服务需先使用更新前的停止命令或原服务终端停止，再加载新版插件；新版不会接管旧协议服务。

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
| `checkinCron` | 服务自动签到的五段 Cron，默认 `5 0 * * *`（服务本地时间每天 00:05）。 |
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
| `enableWebSocket` | 保留并校验旧字段，仅 Responses；本机服务桥只提供 HTTP/SSE，不注册 WebSocket。 |
| `http1Only` | 强制上游使用 HTTP/1.1，默认 `false`。 |
| `rejectUnauthorized` | HTTPS 证书校验，默认 `true`。仅自签名证书的开发环境设为 `false`。 |
| `timeoutMs` | 请求级静默超时，默认 `120000` 毫秒；`0` 关闭。 |
| `retry` | 上游瞬时失败重试：`maxRetries`（单账号）、`pool.sameKeyRetries` / `pool.switchKeyRetries`（账号池）、`initialDelayMs`（默认 `500`）、`maxDelayMs`（默认 `30000`）。 |
| `diagnostics` | 默认关闭。开启后服务标准错误输出 `[magpie-advanced-provider]` 请求结构、缓存命中、压缩结果、耗时和失败类别，不记录正文或凭据。需要查看时先停止自动启动的服务，再在终端前台启动。 |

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

配置 `checkin` 并为账号填写非空 `cred` 后，服务按 Cron 自动签到；手动启动的独立服务在关闭 Magpie 后继续执行，自动受管服务随最后一个宿主退出关闭。密钥池使用池级 `cred`，每池执行一次，成员凭据不参与外层池签到资格。`checkin: false` 关闭签到。

配置页账号卡或密钥池卡上的“立即签到”使用已保存配置，显示执行结果、奖励和错误。存在未保存草稿、正在保存或正在执行时禁止手动签到；禁用供应商、无有效签到方式或自身 `cred` 为空的账号也禁止执行。字符串账号使用继承的 `cred`；对象账号使用自身 `cred`。手动签到请求绑定当前页面配置版本，旧页面返回冲突，需复制草稿后刷新合并。

「签到 Cron」始终显示，按全局、引用顺序中的模板、供应商继承。点击分钟、小时、日期、月份或星期可多选时间，也可直接编辑表达式。清空表达式恢复继承值或默认值。导入旧配置时自动移除已废弃的高级自动签到开关，调度统一由 `checkin` 和账号凭据决定。

`checkinCron` 按服务本地时间填写分、时、日、月、周（周日为 0 或 7），支持数字、`*`、列表、范围和步长（如 `*/15`、`1-5/2`）。日和周都不以 `*` 开头时任一匹配即可，否则两者都要匹配。默认每天 00:05；`5 0,12 * * *` 每天 00:05 和 12:05 各执行一次。仅在独立服务运行期间检查当前分钟，错过不补，失败不重试，返回的 `until` 不改变计划。不同宿主共享 `stateDir/checkin-schedule/` 中的分钟记录，先记录再签到；中断后该分钟也会跳过。

内置预设：

| 预设 | `preset` | `cred` 填写 |
| --- | --- | --- |
| Xingchi（星驰） | `xingchi` | 网页 refresh token |
| Keyruo | `keyruo` | 网页 refresh token；同级 `telegramAccount` 选已登录账号 |
| iOSAI | `iosai` | 网页 refresh token；同级 `telegramAccount` 选已登录账号 |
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

#### iOSAI 签到兑换

在账号或密钥池外层选择已登录的 Telegram 账号，另填 iOSAI 网页 refresh token。例如：

```json
{
  "baseURL": "https://api.duduplus.cv/v1",
  "key": { "key": "replace-with-api-key", "telegramAccount": "personal", "cred": "replace-with-refresh-token" },
  "checkin": { "type": "preset", "preset": "iosai", "timeoutMs": 30000 }
}
```

预设核对 `@iosiosai_bot` 的机器人 ID `9206466789`，发送 `/checkin`，只从新回复提取单个兑换码，固定向 `https://api.duduplus.cv` 兑换。已签到但未返回兑换码时，请核对网页兑换记录。兑换结果不明时不重发，请从机器人对话取码并核对后手动兑换。

#### Telegram Accounts

Keyruo、iOSAI 和自定义签到可使用个人 Telegram 账号。所有账号共用一套应用凭据，不支持机器人登录。仅在 `global` 配置以下对象，不使用时省略整项：

```json
{
  "telegramAccounts": {
    "apiId": 12345,
    "apiHash": "0123456789abcdef0123456789abcdef",
    "accounts": ["personal", "work"]
  }
}
```

1. 在 [my.telegram.org](https://my.telegram.org) 创建应用，将 API ID（1–2147483647 的整数）和 API Hash（32 个十六进制字符）填入侧栏「Telegram Accounts」页面。添加至少一个不重复的账号 ID；用小写字母、数字、`_` 和 `-`，以字母或数字开头。ID 是引用名，不是手机号。
2. 保存配置后即可登录；插件需重新加载以同步模型。若页面已失效，请刷新。点击「扫码登录」，用手机 Telegram → 设置 → 设备 → 连接桌面设备扫描，按需输入两步验证密码。每轮限时 180 秒；失败后重新扫码。「本机已保存」只表示本机有会话，实际使用时才联网验证。
3. 在供应商的单个账号或密钥池外层选择账号。Keyruo 和 iOSAI 用 `telegramAccount: "personal"` 引用账号，`cred` 保留给网页 refresh token。`code`、`module`、`upload` 按去除首尾空白的 `cred` 精确匹配账号 ID；池内 `keys[j].cred` 不参与。未匹配时不默认选取首个账号。其他预设不使用 Telegram。

扫码登录和 Telegram 签到使用服务启动环境中的 `ALL_PROXY` / `all_proxy`、`HTTPS_PROXY` / `https_proxy`、`HTTP_PROXY` / `http_proxy`，按此顺序取首个非空值，支持 HTTP、HTTPS 和 SOCKS5。未设置时直连；无效代理或连接失败会报错。Magpie 内部的 `MAGPIE_*` 代理和 IPC 环境不传给独立服务。修改代理后重启服务及插件。本机内部 API 始终直连 `127.0.0.1`，不使用代理。

**请保护宿主及访问链路。** API Hash 在配置和 JSON 源码中可见。远程明文 HTTP 会暴露配置、二维码及两步验证密码，请仅在可信网络使用并优先启用 HTTPS。只在自己控制的宿主扫码。登录会话以明文私有文件保存在宿主的 `$XDG_STATE_HOME/magpie-autocompact/_telegram/`（默认 `~/.local/state/magpie-autocompact/_telegram/`），独立于供应商 `stateDir`。迁移机器后重新扫码，勿将会话或密码写入配置。

会话按应用凭据与账号 ID 的组合隔离。改名、删除或更换应用只切断引用，恢复原组合可复用会话；请自行更新对应的 `telegramAccount` 或自定义签到的 `cred`。如需删除文件，先点击「清除本机登录」。要撤销远端授权，请在 Telegram 的设备管理中终止会话。

#### 自定义签到代码

支持上传模块或直接填写函数体。代码在独立服务的 Bun 进程内以当前用户权限运行，**不是沙箱**。仅使用自己编写或审查过的代码。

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

`ctx.telegram` 只提供以下操作；不会把客户端、授权或回调数据交给脚本。**脚本仍有服务进程权限**，可以访问本机文件和网络。消息格式为 `{ id, text, out, buttons }`，`out` 表示本人发送，`buttons` 只含按行分组的回调按钮文字。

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

`retry` 可选配置（默认关闭，可继承自 `global` 或模板）：

```jsonc
"retry": {
  "maxRetries": 2,
  "initialDelayMs": 500,
  "maxDelayMs": 30000,
  "pool": { "sameKeyRetries": 1, "switchKeyRetries": 2 }
}
```

- 作用于所有经过供应商路由的上游请求：推理、压缩/摘要、模型发现、图片/搜索和管理路由。
- 网络异常、单次尝试超时、HTTP `408`、`429`、`5xx` 触发指数退避；其他 `4xx` 不原地重试。同一供应商内仍按现有 fallback 规则立即换 `baseURL` 或 key；收到 `2xx` 后不再重试，正文/SSE 中途错误也不重试。
- 单账号（`key` 为单个密钥字符串或单密钥对象）使用 `maxRetries`（默认 `0`）：每次按当前 `baseURL` 顺序试完该 key 的全部地址，仍失败后等待并重新尝试该 key，最多额外重试指定次数。
- 账号池使用 `pool.sameKeyRetries`（默认 `0`，每个被尝试的 key 原地重试次数）和 `pool.switchKeyRetries`（换到不同 key 的次数上限）。每个 key 最多尝试一次，换 key 次数受池内可用 key 数限制；`switchKeyRetries` 省略时保持尝试全部 key，设为 `0` 时只使用当前 key。非重试 `4xx` 不等待，仍立即换下一个 key，也计入换 key 次数。
- 第 `n` 次重试前等待 `min(maxDelayMs, initialDelayMs × 2^(n-1))`；失败响应带有效 `Retry-After`（秒数或 HTTP-date）时优先使用该值，并受 `maxDelayMs` 约束。等待可被请求取消或静默超时中断，且不重置静默超时。
- 同一 key 原地重试复用上游 session ID；换 key 沿用现有规则生成新 session ID；只有最终 `2xx` 才更新会话 key 绑定。
- 重试与 fallback 都可能重复执行已到达上游的请求（如网络断开或 `5xx`），注意重复执行和计费风险。

### 会话密钥粘性

默认开启。同一会话优先使用上次成功响应的密钥，不受其他请求影响。

- 通过请求头 `session-id` / `session_id` / `x-session-id`、请求体 `session_id` / `metadata.session_id` 或现有的 thread / conversation / `prompt_cache_key` 标识识别会话，并按模型隔离。
- 绑定的密钥不可用时，先尝试它的全部 URL，再切换到其他密钥。成功后更新绑定。
- 切换密钥时自动生成新的上游 sessionId，客户端会话标识不变。
- 绑定只保存密钥摘要，不保存密钥原文；地址或密钥池变更后旧绑定失效。
- 不固定 URL，也不阻止失败回退。

### 接管路由

`global.takeoverRouting.enabled` 为 `true` 时，插件只向 Magpie 注册固定 ID 为 `advanced-provider` 的一个供应商和一个合成账号，由独立服务选择上游。配置只允许位于 `global`，不会被模板或供应商继承；关闭后恢复每个供应商独立注册。`providers` 中不能使用 `advanced-provider` 作为 ID。

```jsonc
"global": {
  "takeoverRouting": {
    "enabled": true,
    "provider": { "name": "高级供应商" },
    "order": ["main", "backup"],
    "metadata": {
      "coder": { "protocol": "chat", "name": "统一编程模型", "tool_call": true }
    }
  }
}
```

- 公开模型清单从所有启用供应商当前可用的模型别名取并集，不单独配置。省略 `models` 的供应商只贡献成功发现到的模型；某个供应商发现失败不影响其他供应商。账号的 `models.keys` 只限制该账号能否接模型，不改变公开清单。
- `order` 只排序整个供应商；未列出的启用供应商按 `providers` 中的定义顺序追加，未知或重复条目忽略。配置页始终显示“路由管理”，顶部开关控制是否启用接管路由；可拖动、按钮或键盘调整顺序，并单独编辑公开供应商名称及按公开模型别名的元数据覆盖，关闭时这些设置保留但不接管。`metadata` 不决定模型是否存在；没有候选的覆盖保留但暂不生效。
- 同一别名可以由协议不同、实际上游模型 ID 也不同的供应商提供。未覆盖的协议、名称、能力、模态、限额等取当前顺序最高候选的声明；覆盖按字段替换。每个公开模型用声明的协议和每模型 SDK 暴露给 Magpie。
- 服务展开候选的顺序是：`order` 中的供应商、供应商账号配置顺序、账号池中的 key 顺序。一把具体 key 是一次尝试；同一把 key 内继续按现有规则尝试多个地址和重试。接管模式由路由层选择 key，账号池不再自行换 key。
- 会话优先固定到上次成功终态响应的具体 key（供应商、账号、key 摘要和目标模型身份）。即使拖拽调整顺序，下次仍先试这把 key；它失败后继续按优先级尝试其他候选，成功后改绑。全部失败不改绑；删除 key、账号、供应商或改变目标模型身份会使旧绑定失效。无会话标识的请求不绑定。
- 每次尝试都从规范会话重新生成目标请求并改写为目标模型 ID；公开协议和候选协议不同时，再转换请求、响应和流式事件。转换覆盖常见文本、图像输入、函数工具调用/结果、工具选择和生成参数。原生压缩端点、`alpha/search`、生图与文件管理以及无法无损表示的内置/托管工具、加密内容等不会跨协议模拟：在发出请求前可拒绝并尝试下一候选；已经返回 2xx 后按公开协议报错。上游自己的压缩、摘要和会话仍在目标协议里执行。
- 接管会话层保存公开协议侧的历史和响应引用，因此 `previous_response_id` 等后续请求可以换供应商甚至换协议继续同一会话；非流式响应中的加密或仅原上游可理解的内容只允许同一来源、协议和目标使用，切换时不兼容的候选会被跳过。流式输出中的提供方专有加密签名不写入会话历史，依赖这些签名续接工具调用的模型在换路由后可能被上游拒绝。

任一候选返回网络错误、非 2xx 或请求无法转换时，在尚未开始公开响应前尝试下一候选；一旦返回 2xx 或打开包括保活在内的流就停止切换，随后错误直接在流内返回。每个候选使用目标供应商自己的超时、重试和地址 fallback。失败尝试可能已在上游产生副作用，切换可能导致重复执行或计费；与地址/key fallback 的风险相同。公开模型、元数据覆盖、候选或注册形状变化会同步当前 Magpie；纯调度顺序调整在保存后即时生效。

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

更新源码后重新加载插件，自动受管服务会替换为新实例；手动独立服务需先停止再重新启动。依赖锁文件变化时先运行 `npm ci`。本地路径安装时，Magpie 按目录名识别插件。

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

在插件安装目录的 `presets/<id>/` 放入 `preset.json` 和入口文件 `index.ts`，参考 [OmniAI](presets/omniai/)。增删或修改后重启独立服务，重新打开配置页即可，无需重新编译。只安装可信来源的预设：入口以服务用户权限运行。

- 服务启动时读取声明，配置页使用同一份清单。目录名与 `id` 必须一致，使用小写字母、数字和单个连字符分段。声明无效或缺少入口的预设会被跳过并记录警告。未安装的 ID 会报配置错误。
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
