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

Magpie 的高级 Provider 插件，支持多供应商管理、自动上下文压缩、余额查询和供应商签到。对话历史超过设定条数时，自动压缩上下文，让长对话继续进行。

仓库与包名：`magpie-advanced-provider`（原 `magpie-autocompact`）。从旧版本升级时，请备份原插件的 options，以新名称重新注册插件并导入配置；插件改名不自动迁移宿主保存的 options。默认状态目录仍沿用 `magpie-autocompact`，保留已有会话和签到状态。

支持 OpenAI Responses、Chat Completions 和 Anthropic Messages。

<details>
  <summary>目录</summary>

- [功能](#功能)
- [安装](#安装)
- [使用](#使用)
  - [图形化配置](#图形化配置)
- [配置](#配置)
  - [余额显示](#余额显示)
  - [供应商签到：内置预设与自定义](#供应商签到内置预设与自定义)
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
- 支持多供应商、配置模板、备用 Base URL 和备用密钥。
- 自动执行原生压缩、摘要和打包，帮助长对话继续进行。
- 支持供应商余额显示、签到预设和可信自定义签到代码。
- 提供图形化配置页和严格 JSON 配置方式。

## 安装

### 环境要求

- 已安装 Magpie，且 `magpie` 命令可用；插件运行在 Magpie 的 Bun 宿主内。
- 使用下方命令导入带注释的配置时，需要 PowerShell 7 或更高版本。
- 仅开发和测试需要 Node.js 22.13 或更高版本；插件没有 npm 运行时依赖，无需构建。

### 快速开始

克隆仓库并注册插件：

```powershell
git clone https://github.com/originalFactor/magpie-advanced-provider.git
Set-Location magpie-advanced-provider
magpie plugin add "$PWD"
```

若已下载源码，直接在插件目录运行 `magpie plugin add "$PWD"` 即可。本地路径安装时，Magpie 按目录名识别插件。插件图标使用随包发布的 [`logo.svg`](logo.svg)，并在 `package.json` 的 `magpie.icon` 中内嵌为 SVG data URI，无需外部图床。

## 使用

1. 编辑 [`examples/options.jsonc`](examples/options.jsonc)，填入接口地址、API 密钥和模型 ID。
2. 在 PowerShell 7 或更高版本中，运行下面的命令导入配置。
3. 在 Magpie 中选择模型，例如 `responses-main/coder`。

自用配置见 [`examples/selfuse.jsonc`](examples/selfuse.jsonc)。使用时，将命令中的配置路径换成该文件。

```powershell
$options = Get-Content -Raw -Encoding utf8 examples/options.jsonc |
  ConvertFrom-Json -ErrorAction Stop |
  ConvertTo-Json -Depth 100 -Compress
magpie plugin options magpie-advanced-provider $options
magpie models
```

修改配置后，重新运行导入命令。若本地插件目录尚未改名，可在该目录使用 `magpie plugin options "$PWD" $options`，以完整路径定位插件。

### 图形化配置

也可以在 Magpie 的插件页面中打开“高级供应商”，直接用表单编辑，无需手写 JSON：

- 左侧导航分为全局设置、模板、供应商三类，可新建、复制、重命名和删除；重命名模板或供应商时，会同步更新引用它们的 `templates` 和 `summary.provider`。
- 每个字段会显示继承值或默认值，已设置的字段可点“重置”恢复继承。`baseURL` 支持多个备用地址；API key 以账号表单编辑，支持账号 ID、显示名称、签到凭据 `cred`、余额查询密钥 `balance_key`，账号池支持逐把密钥绑定凭据。签到凭据可选择令牌 / Cookie 或账号登录（用户名和口令），无需手写 JSON。密钥默认隐藏，可切换显示；兼容读取 `apiKey`，编辑后写入 `key`。继承的账号可复制为当前层配置再编辑，重置恢复继承。
- 卡片按依赖排序：基本、连接、余额查询、供应商签到、账号与密钥、模型、压缩策略；摘要、Responses 原生压缩、搜索与传输、诊断与存储默认折叠（有已填值或校验问题时自动展开），页顶的页内导航可跳转到各卡片。
- 账号卡片中的 `cred` 与 `balance_key` 随所选签到预设和余额方式自动切换：令牌类预设（Xingchi、OmniAI、apikey.casa、AgentRouter GitHub、Zenshi）显示对应的 token / Cookie 输入；AgentRouter 账号登录预设直接显示用户名和口令；自定义签到可在令牌与账号登录间选择；未启用签到时不显示 `cred`。余额为 NewAPI style 时 `balance_key` 必填系统访问令牌并显示可选用户 ID；OpenAI / Sub2API style 的 `balance_key` 可选，留空使用账号 API key；不获取时仅在已有值时显示以便清除。
- 模型支持三种方式：自动从上游获取、指定 ID 列表、手动声明别名和元数据。
- 手动声明提供完整表单：别名、上游 ID、显示名称、可用密钥池、工具调用/推理/temperature/附件、上下文与输出上限、输入输出模态、四项价格、推理档位（variants）、模型请求头和 options。`options` 与各推理档位的内容支持嵌套对象、列表、文本、数值、布尔和空值，可增删、重命名和切换类型；“完整 JSON”仍作为高级入口保留。
- 点击“补全”或“补全全部”，按 pi catalog 补全模型元数据；也可在底部输入 catalog 模型 ID 直接添加。页面沙箱不能联网，所以数据来自随包发布的离线快照 `page/catalog.js`，需要更新时运行 `npm run update:catalog`。匹配规则与插件运行时一致：先看 `供应商/模型 ID` 前缀，再优先同源 `baseURL` 和官方供应商。默认只补全空白字段，勾选“覆盖已有值”才会改写已有内容；推理档位已有的内容始终保留。
- 校验规则与插件加载时一致；有问题的项会在导航中显示红色计数，存在未解决问题时无法保存。
- “JSON 源码”页可直接编辑完整配置（严格 JSON，不支持注释）。
- 顶栏随页面滚动，不悬浮遮挡内容；保存和还原按钮位于页面顶部。保存后写入插件自己的 options，需要 Magpie 重新加载插件后生效。`Ctrl+S` 同样可以保存。

## 配置

示例默认启用 `responses-main`，其他供应商按需启用。供应商配置放在 `providers` 中；可选的顶层 `global` 对象设置所有供应商共用选项，`templates` 对象定义可复用的配置模板。provider 可通过 `templates: ["模板 ID", ...]` 按顺序引用模板。合并优先级为插件默认值 < `global` < `templates[0]` < `templates[1]` < ... < provider 自身；对象字段递归合并，数组和其他值由高优先级整项替换。`global` 和模板适合放置压缩策略、超时及传输等共用设置；密钥等敏感字段建议只配置在 provider 自身。Pi catalog 默认缓存 24 小时，可通过 `global.catalogCacheHours`、模板或 provider 的 `catalogCacheHours` 调整（整数 0–8760；0 表示不缓存成功结果，失败结果仍缓存 1 分钟）。

常用选项：

- `protocol`：接口类型，可选 `responses`、`chat`、`anthropic`。
- `baseURL`：API 根地址，支持字符串或非空字符串数组；数组用于同供应商多地址 fallback。
- `key`：API key 账号配置。接受单个字符串、单个 `{ "id": "account", "name": "Account", "key": "…", "cred": "…" }`，或数组；数组中的每项注册为独立 Magpie 账号。池项格式为 `{ "id": "keypool1", "name": "KeyPool 1", "keys": ["…", { "key": "…", "cred": "…" }] }`，池整体注册为一个账号，池内密钥按顺序 fallback，余额汇总池内密钥。`id` 是稳定 key/pool 标识，`name` 是账号显示名，`cred` 与对应 key 绑定。省略 `models` 时，各 key/pool 分别请求 `/models` 并只注册其可用模型。
- `apiKey`：`key` 的兼容别名；同时填写时内容必须一致。推荐迁移为 `key`，不再支持独立 `keyPools` 或模型级 `keyPools`。
- API key 的 `balance_key`：与 `cred` 同级的余额查询专用凭据，值为非空字符串。普通令牌直接填写；NewAPI 需要用户 ID 时，填写 JSON 字符串 `"{\"key\":\"系统访问令牌\",\"user_id\":12345}"`。JSON 内 `user_id` 可省略，填写时为正安全整数或对应的数字字符串。支持 `key` / `apiKey` 账号对象、池对象和池内逐密钥对象；池对象的 `balance_key` 优先于池内绑定。供应商、全局和模板的独立 `balance_key` 已移除，请迁入对应账号。OpenAI / Sub2API 未配置时沿用模型 key；NewAPI 缺失系统令牌时不查询，不回退模型 key。余额凭据不影响推理认证。
- `http1Only`：设为 `true` 时强制该供应商的上游请求使用 HTTP/1.1，包括模型发现、推理、原生压缩和搜索；默认 `false`，沿用运行时的协议选择。跨供应商摘要遵循目标供应商自己的配置；此项不改变 `protocol` 指定的接口类型，也不影响公共模型目录请求。
- `rejectUnauthorized`：设为 `false` 时跳过 HTTPS 证书校验；默认 `true` 验证证书。仅用于自签名证书的开发环境，生产环境应始终验证证书。
- `icon`：可选的非空供应商图标 URL 或路径，用于 Magpie 界面显示。省略时从 `baseURL` 的站点根目录（不含 `/v1` 等 API 路径；数组取首个地址）获取 `/favicon.ico`，若不是图片则读取首页声明的图标（如 `/logo.svg`）。只缓存验证为图片的成功结果，失败可在重新加载时重试；公开图标探测不携带 API 密钥或自定义请求头。图标最终由 Magpie 客户端加载，客户端也须能访问该 URL。
- `enableWebSocket`：设为 `true` 时向 Magpie 注册 WebSocket 传输支持；默认 `false`，仅支持 Responses 协议。实际传输协议由 Magpie 客户端和上游协商；启用此项不影响现有的 HTTP/SSE 传输。
- `balance`：余额获取方式，`"openai"`（OpenAI style，默认）、`"sub2api"`（Sub2API style）、`"newapi"`（NewAPI style）或 `"none"`（不获取）；通过 Magpie 原生 `auth.usage` 在侧栏显示余额。兼容旧配置：`true` 等同 `"openai"`，`false` 等同 `"none"`。仅用于展示，不参与路由或推理决策，详见下方“余额显示”。
- `checkin`：可选，省略或 `false` 禁用；注册 Magpie 原生 `auth.checkin`，支持内置预设、上传 JavaScript 模块和配置内代码；签到凭据填写在每个 API key 配置的 `cred` 字段，每个账户独立注册签到，详见下方“供应商签到：内置预设与自定义”。
- `enableAlphaSearch`：设为 `true` 时启用 Codex 原生的 `/alpha/search` 端点；默认 `false`，仅支持 Responses 协议。上游须实现原生接口。
- `enableSearch`：设为 `true` 时启用联网搜索支持；默认 `false`，支持 Responses 和 Anthropic Messages 协议。对于 Responses，与 `enableAlphaSearch` 效果相同；对于 Anthropic，声明搜索能力，实际搜索通过工具调用实现。
- `models`：模型列表和别名。省略时每个 key/pool 分别从上游获取。手动模型对象可设置 `keys: "alpha"` 或 `keys: ["alpha", "pool1"]`，只在指定 key/pool 账号显示；省略 `keys` 则所有账号可用。
- 生图模型：`responses` 和 `chat` 供应商可同时提供文本模型和 OpenAI Images API。自动发现读取 `/models` 的 `kind: "image"`、`type: "image"` 或输出模态；只提供 ID 时按 `gpt-image-*`、`dall-e-*` 等常见名称识别。自定义模型可在配置页“输出模态”只选 `image`，或设置 `"modalities": { "output": ["image"] }`。重新加载插件，在 Magpie「设置 → 模型 → 生图模型」中选择。`POST /images/generations` 和 `POST /images/edits` 沿用供应商的认证、回退和 `timeoutMs`，不参与会话压缩和计数。
- `responses.enabled`：默认 `true`；设为 `false` 时跳过 Responses 原生 trigger 和 `/responses/compact` 两种压缩方法。仅适用于 Responses 协议。
- `summary.enabled`：默认 `true`；设为 `false` 时跳过摘要阶段。
- `enablePack`：默认 `true`；设为 `false` 时跳过打包阶段。压缩链按 Responses 原生压缩 → Summary → Pack 顺序尝试；所有阶段都禁用或不可用/失败时，请求以 `compaction_failed` 错误结束。
- `maxMessages`：历史超过多少条时压缩。省略或设为 `0` 时不压缩。
- `contextWindowPrompt`：可选的节约上下文提示词，默认关闭。设为 `true` 使用内置提示词，也可填写非空字符串自定义内容，其中所有 `{n}` 会替换为当前供应商的 `maxMessages`。仅在 `maxMessages > 0` 时生效。
- `compactionTargetRatio`：压缩后希望保留的消息数占 `maxMessages` 的比例，大于 `0` 且不超过 `1`，默认 `0.5`。安全边界或必须保留的内容可能使实际结果高于目标。
- `maxRetainedRatio`：可选，大于 `0` 且不超过 `1`。安全切分无法将保留项数降到 `maxMessages` 的此比例时，允许强制压缩、摘要或打包到最后一项，包括当前输入和未完成的工具调用。强制摘要与打包附加继续执行的提示；打包保留加密项，可能压不到此比例。省略此项则不启用强制压缩。
- `compactionNotice`：设为 `true` 时按实际使用的压缩方式及保留消息数显示提示；默认关闭。
- `diagnostics`：设为 `true` 时记录请求结构和压缩诊断，默认关闭。日志写入该供应商的 `stateDir/diagnostics.jsonl`；默认 `stateDir` 为 `~/.local/state/magpie-autocompact/<供应商 ID>`，也可由 `XDG_STATE_HOME` 或 `stateDir` 指定。
- `diagnosticsRetentionHours`：诊断日志保留时长，默认 `24` 小时，可设为 `1`–`8760` 的整数。仅在启用 `diagnostics` 时生效。
- `timeoutMs`：请求级静默超时，默认 `120000` 毫秒（2 分钟）。原生 trigger、`/responses/compact`、摘要和推理各自从发起请求时重新计时，同一阶段切换 URL 或密钥不重置计时。收到完整 SSE 事件或非流式正文数据后重新计时。`0` 关闭这一层超时。原生压缩和摘要还受各自的 `timeoutMs` 限制，阶段超时可继续下一种压缩方式，请求级超时或客户端取消则立即停止。

### 余额显示

通过 Magpie 的原生 `auth.usage` 查询余额，每个 API key 账号单独显示为侧栏的“余额”窗口（`aside: true`）；池账号汇总池内余额查询凭据的结果。图形化配置“能力”中的“余额显示”可选择以下方式，也支持全局设置和模板继承：

| `balance` | UI 选项 | 行为 |
| --- | --- | --- |
| `"openai"` | OpenAI style | 默认方式，查询 OpenAI 兼容 billing 接口 |
| `"sub2api"` | Sub2API style | 查询 API 根地址下的 `GET usage`（通常为 `/v1/usage`），读取 `remaining`，不做分币换算 |
| `"newapi"` | NewAPI style | 使用 `balance_key` 中的系统访问令牌，只读站点 `GET /api/user/self`，余额为 `data.quota / 500000`（美元） |
| `"none"` | 不获取 | 不注册 `auth.usage`，不发送余额查询请求 |

省略时仍使用 `"openai"`；兼容旧的 `true` / `false`，分别等同 `"openai"` / `"none"`。各查询方式不互相探测或回退，请按站点实际接口选择。

**OpenAI style** 查询常见 One API / New API 类中转站的 `/v1/dashboard/billing/subscription` 与 `/v1/dashboard/billing/usage` 兼容接口，并兼容站点根路径 `/dashboard/billing/...`（其他 API 子路径相对于 `baseURL` 解析）。余额按 `hard_limit_usd - total_usage / 100` 计算；usage 查询覆盖自 1970-01-01 起的累计用量，不适用于仅提供月度限额或限制查询日期范围的接口。余额单位与范围由上游 billing 接口决定，窗口不标注币种。部分上游会将无限额度映射为固定大数，插件按接口报告值显示。

**Sub2API style** 使用推理 API key 的 Bearer 认证，不需要网页 access/refresh token。仅查询首个 API 根地址下的 `usage`，保留部署路径前缀（例如 `https://site.example/proxy/v1` → `/proxy/v1/usage`），不探测站点根路径。`remaining` 可能是钱包余额、密钥剩余额度或订阅剩余额度；不会把 `usage` 中的已用金额当成余额。缺少有限数值、返回错误或 `isValid: false` 时视为查询失败；订阅的负数无限额度标记不会当成余额显示。

**NewAPI style** 仅使用对应 API key 账号的 `balance_key` 系统访问令牌，不使用模型 API key，缺失令牌时不查询。令牌原样放入 `Authorization`，不自动添加 `Bearer`。站点要求用户 ID 时，将令牌和该账号的数字 ID 编码成 JSON 字符串，与签到凭据 `cred` 并列配置：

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

`apiKey` 兼容别名采用相同结构。多个系统令牌分别绑定到对应账号或池内密钥，不放在一个 `balance_key` 数组里。图形化配置在每个账号的 `balance_key` 中提供普通令牌 / NewAPI JSON 格式选择，编辑后仍保存为字符串。原先放在 `headers.New-Api-User` 的 ID 请移入该 JSON 字符串的 `user_id`；余额查询不沿用共享用户 ID 请求头。401 用户 ID 错误会提示检查该字段，不猜测 ID。只读站点 `GET /api/user/self`：去掉 `baseURL` 末尾的 `/v1`，保留部署路径前缀，例如 `https://site.example/proxy/v1` → `https://site.example/proxy/api/user/self`。余额固定按 `data.quota / 500000` 换算为美元，不探测其他换算比例，不执行登录、签到或消耗额度的回退请求。

余额查询使用配置中的**首个 `baseURL`**，每个 key 账号单独查询；池账号分别查询规范化、去重后的余额查询凭据并求和，NewAPI 有多少显式系统访问令牌就查询多少，不为未配置令牌的模型 key 发起请求。不尝试备用地址，也不读取或修改推理的 fallback 队列。最多同时查询 4 个凭据，所有查询共享 8 秒超时。池内全部查询成功时显示完整余额，部分成功时标记部分余额；全部失败时不提供余额窗口。它只用于显示，不影响推理或路由，也不会向界面暴露密钥等凭据。

池内余额按**不同余额查询凭据**计算，按规范化后的令牌与用户 ID 组合去重；多个凭据可能指向同一钱包，余额会重复累加。请确保池内额度可以相加且使用相同单位。

### 供应商签到：内置预设与自定义

可在供应商、全局或模板中配置 `checkin`。配置后注册 Magpie 原生 `auth.checkin`，由宿主提供签到入口与调度；可运行 `magpie accounts checkin` 手动签到，自动签到须在 Magpie 设置中启用。本插件不额外创建定时任务，不在加载配置、模型发现或推理时执行签到。供应商设置 `"checkin": false` 可以关闭继承的签到能力。

配置页可选择「预设」或「自定义」。签到凭据从各 API key 条目的 `cred` 字段读取，并随该 key 账号分别注册 Magpie 原生 `auth.checkin`。Xingchi、OmniAI 和 apikey.casa 预设将对应账号的 `cred` 作为网页 refresh token，首次签到时自动换取 access token；AgentRouter 支持 GitHub OAuth Cookie 和账号登录两种凭据，均由登录响应的 `checked_in` 标记确认签到；Zenshi 预设使用 `cred` 中的 `zenshi_session` 网页 Cookie，先校验已连接账户及签到状态，最多提交一次并回读确认；随后开启最多 20 次免费点数宝箱机会，不购买额外机会。纯 API Key 不支持 Zenshi 签到。自定义代码通过 `ctx.credential` 读取当前账号的 `cred`。升级时旧版 `checkin.credential` 会自动迁移到所有尚未配置 `cred` 的 API key 账号；旧版 `checkin.credentials` 单项会迁移到所有账号，多项须与账号数一致并按顺序对应。已配置的 key 对象 `cred` 优先保留。多项数量不匹配时停止启动并提示迁移错误。配置页检测到旧字段时会显示「迁移签到并保存」按钮，按账号绑定凭据、删除旧字段并立即保存；运行时自动迁移仍不改写原始 options。

#### 内置预设：星驰（Xingchi）

签到、转盘抽奖和盲盒流程提取自 `magpie-plugin-xingchi`，无需编写代码：

```json
"checkin": {
  "type": "preset",
  "preset": "xingchi",
  "timeoutMs": 15000
}
```

- 对应 API key 对象中的 `cred` 必须填写网页 refresh token，**不是推理 API key**；预设不接受 access token 作为初始凭据。每个 key 账号使用自己的绑定凭据。不迁移浏览器登录或验证码处理。
- 首次签到先用 `POST /api/v1/auth/refresh`（JSON `{ "refresh_token": "..." }`）获取 access/refresh token 对；收到明确的 HTTP 401 时刷新并重试原请求一次。每次签到最多刷新一次；403、网络异常和未知 POST 失败不会触发刷新或重放。refresh token 失效后仍需重新登录站点并手动更新。
- 服务端轮换后的 access/refresh token 在继续签到前原子写入供应商 `stateDir/checkin/`，重载后复用；**不改写原配置**。该目录存放明文令牌，使用私有文件权限（Windows 依赖目录 ACL），请保护它。状态按供应商 ID、面板地址和原始配置凭据隔离；更换凭据会使用新状态。同一面板/供应商的并发调用通过文件锁串行处理。请勿在不同供应商或其他客户端复用单次轮换的 refresh token。
- 持久化失败会停止执行，状态损坏不会退回旧 refresh token 重试。刷新请求若已被服务端处理但响应丢失，或进程在轮换后落盘前崩溃，仍可能需要重新登录。
- 从首个 `baseURL` 移除末尾 `/v1`，保留部署前缀后访问 `/api/v1` 面板接口。例如 `https://site.example/v1` → `https://site.example/api/v1`。不访问备用地址，不遍历推理密钥。
- 每次宿主签到先查询每日签到状态，未领取时领取；已签到或签到活动关闭时，仍检查转盘和盲盒。优先开现有盲盒，再抽转盘，抽中的新盲盒也会继续开启；受站点每日次数限制约束。
- 相邻活动动作间隔 400 ms，单次最多执行 20 次抽奖/开盒，并共享 `timeoutMs`。只对明确的 `LOTTERY_BUSY` 拒绝退避重试（最多 3 次），不会重试网络错误或未知 POST 失败。达到上限或部分失败会提示稍后重试，已完成的签到奖励仍会保留在结果中。
- 返回签到、抽奖及盲盒的汇总；`credit` 只累计签到奖励和普通余额奖励，专属额度单独在提示中显示。令牌仅发往配置的面板，不携带推理认证、Cookie 或跟随重定向；不输出上游错误正文。无独立后台轮询，活动只随 Magpie 签到入口执行。

#### 内置预设：AgentRouter

AgentRouter 在登录时发放每日奖励，没有独立的签到接口。预设通过 GitHub OAuth 重新登录，根据站点返回的 `checked_in` 判断是否发放奖励；不校验返回账号 ID：

```json
"checkin": {
  "type": "preset",
  "preset": "agentrouter",
  "timeoutMs": 15000
}
```

- 对应 API key 对象的 `cred` 是 GitHub 网站 Cookie（需包含 `user_session` 或 `__Host-user_session_same_site`），不是 AgentRouter 站点 Cookie、API Key 或站点访问令牌。此流程不匹配 GitHub 登录账号与当前 AgentRouter 账号；请自行确认 Cookie 对应账号。
- 使用 `baseURL` 的 HTTPS 根站点（去除末尾 `/v1`）请求站点 OAuth 配置和 state，再将 GitHub Cookie 仅发送到 `github.com`。只接受预期站点的 OAuth 回调；`checked_in: true` 返回 claimed，`checked_in: false` 返回 done。
- GitHub 登录态失效、需授权或二次验证时，需先在浏览器完成操作并更新 Cookie。流程不读取宿主已保存登录态，不转发站点 Cookie，不自动跟随重定向，也不会访问 `/api/user/checkin`（该路径不是签到接口）。

账号凭据也可使用独立的 `agentrouter-account` 预设：

```json
"checkin": {
  "type": "preset",
  "preset": "agentrouter-account",
  "timeoutMs": 15000
}
```

- 对应 API key 对象的 `cred` 必须是 JSON 字符串，包含非空的 `username` 与 `secret`（站点登录口令），不是推理 API key。
- 登录前读取 `/api/status`；若站点启用了 Turnstile，则不尝试绕过验证码，返回 ineligible。否则向同源 `/api/user/login?turnstile=` POST 用户名和口令字段，根据响应 `checked_in` 判断已发放或未新增奖励。
- 账号凭据只发往配置的 HTTPS AgentRouter 站点，不跟随重定向、不保存登录返回的访问令牌、不输出服务端错误正文。秘密仍以明文写入配置；请按秘密管理并限制文件权限。
- 站点登录成功会创建/更新网页登录会话。若凭据无效、账号被禁用或站点要求验证码，签到失败；不会回退到 GitHub OAuth。

#### 内置预设：apikey.casa

apikey.casa 使用每个 API key 对象绑定的网页 refresh token 作为签到凭据；它不是推理 API key：

```json
"checkin": {
  "type": "preset",
  "preset": "apikey-casa",
  "timeoutMs": 15000
}
```

- 首次签到向同源 `POST /api/v1/auth/refresh` 发送 `{ "refresh_token": "..." }` 获取 access/refresh token；轮换的令牌对写入私有 `stateDir/checkin/`，不回写配置。收到明确 HTTP 401 时最多刷新并重试一次；不会因 403、网络异常或不明确的 POST 失败重放请求。
- 查询 `GET /api/v1/redeem/checkin`，仅当站点显示尚未签到且有正奖励时发送 `POST /api/v1/redeem/checkin`。签到奖励作为 `credit`；站点未开启签到时返回 inactive。
- 仅访问首个 `baseURL` 的同源面板，不携带推理认证、Cookie 或跟随重定向；不自动登录。refresh token 失效后需重新登录并更新对应 API key 对象的 `cred`。

#### 内置预设：OmniAI

配置一个 OmniAI 供应商（首个 `baseURL` 指向同一 OmniAI 面板）后，在对应 API key 对象的 `cred` 中填写 refresh token：

```json
"checkin": {
  "type": "preset",
  "preset": "omniai",
  "timeoutMs": 15000
}
```

- 每个 API key 对象的 `cred` 必须是 OmniAI 网页的 refresh token，不是 access token 或推理 API key；此预设不使用独立的 `refreshToken` 配置字段，也不执行网页登录。
- 首次签到时向同源 `POST /api/v1/auth/refresh` 发送 `{ "refresh_token": "..." }` 获取 access/refresh token 对和 `expires_in`。access token 将在到期前 30 秒续期；明确的 HTTP 401 也会触发至多一次刷新和原请求重试。刷新接口须返回 `code: 0`、两个非空令牌及正数 `expires_in`。
- 更新后的令牌对和 access 到期时间写入私有 `stateDir/checkin/`，落盘成功后才进行后续面板请求；后续签到复用未过期的 access token。不会回写配置中的原始 refresh token。请保护状态目录，令牌以明文保存在私有文件中；更换 API key 对象的 `cred` 会切换到新的隔离状态。
- 查询 `GET /api/checkin/status`，仅当站点明确允许时才发送空 body 的 `POST /api/checkin`。成功金额作为 `credit`；HTTP 409 视为今日已签到。不会在签到 POST 遇到网络错误时重放；请求不携带推理认证、Cookie，不跟随重定向，也不输出上游响应正文。

#### 自定义代码

**仅运行自己编写或审查过的代码。两种自定义方式都在 Magpie 的 Bun 宿主内执行，拥有宿主进程权限，不是沙箱。** 配置页不会导入或执行代码，只提供 JavaScript 语法高亮。

方式一：在配置页上传 UTF-8 `.js` / `.mjs` 文件，或直接编辑模块代码。文件需默认导出一个异步函数（参考 [`examples/checkin.mjs`](examples/checkin.mjs)）。上传会替换当前 `source` 并切换为模块模式；文件内容随配置保存，不保存浏览器文件路径，也不写入宿主本地脚本文件。检查代码并保存配置后，由宿主重载生效：

```json
"checkin": {
  "type": "upload",
  "source": "export default async function(ctx) { return { outcome: 'inactive' }; }",
  "timeoutMs": 15000
}
```

```js
export default async function checkin(ctx) {
  // 路径和认证必须按供应商实际接口修改；ctx.credential 是当前 API key 对象绑定的 cred。
  const response = await ctx.fetch("/api/user/checkin", {
    method: "POST",
    headers: { authorization: `Bearer ${ctx.credential}` },
  });
  if (!response.ok) return { outcome: "failed", message: "站点签到请求失败" };
  // 还须按响应业务字段判断是否成功、今天已签、不可参与或需要验证码。
  return { outcome: "inactive", message: "请根据站点响应实现结果判断" };
}
```

上传模块通过内存中的 data URL 加载，不支持 `./` 或 `../` 相对路径导入；请将脚本写为单文件，内置模块可用 `node:` 导入。模块及函数仅在实际签到时加载，模块状态按签到实例隔离，同一实例复用默认导出。

旧 `type: "module"` 本地路径配置仍兼容：相对路径以**插件包根目录**为基准，也支持绝对路径，但不支持 URL。配置页不再提供本地路径编辑入口，也不会读取旧路径；请上传文件替换，或切换到代码方式。未编辑时保留旧配置。

方式二：直接填写异步函数体，可使用 `await` / `return`，不要添加 `export default` 或函数外壳：

```json
"checkin": {
  "type": "code",
  "source": "return { outcome: 'inactive', message: '请按站点接口实现签到' };",
  "timeoutMs": 15000
}
```

代码参数 `ctx`：

| 字段 | 内容 |
| --- | --- |
| `id` / `protocol` | 当前配置供应商 ID 和 API 协议 |
| `baseURL` / `baseURLs` | 首个 API 根地址（不带末尾斜杠）及规范化后的全部地址（带末尾斜杠） |
| `key` / `keys` | 当前配置首个推理密钥及去重后的密钥池，不读取宿主保存的旧密钥 |
| `credential` | 当前 API key 对象绑定的 `cred` 字符串；省略为 `""`，不自动放入 `headers` 或请求 |
| `refreshToken` | 可选的 `checkin.refreshToken` 字符串；省略为 `""`，自定义代码自行处理刷新，不读取预设的持久会话 |
| `headers` | `Headers` 对象，包含固定请求头及首个 key 对应的认证；Anthropic 用 `x-api-key`，其他协议用 Bearer |
| `provider` | Magpie 传入的供应商描述副本，手动直接调用钩子时可能为空 |
| `signal` | 签到超时或结束时取消的 `AbortSignal` |
| `fetch(input, init)` | 相对地址基于首个 API 根路径解析，`/` 开头基于站点根目录；也支持绝对 URL 和 `Request` |

`ctx.fetch` **默认不携带任何认证**，需要时显式传 `headers: ctx.headers`，避免向其他站点意外泄露密钥。它合并调用方取消信号、遵循本供应商的 HTTP/1.1 与 TLS 选项、禁止跟随重定向；没有 fallback 或自动重试。每个 API key 账号的签到钩子只接收该账号绑定的 `cred`，不会扫描或串用其他账号凭据。网站登录态与 API key 通常不同，请通过 key 对象的 `cred` 单独配置，勿提交到版本库。

返回 `{ outcome, credit?, streak?, message?, until? }`：

- `outcome` 必填：`claimed`（本次签到成功）、`done`（今天已签）、`ineligible`（不可参与）、`inactive`（无签到活动）、`captcha`（需用户在站点完成验证，不自动解验证码）、`failed`（失败）。
- `credit` / `streak` 为非负有限数值，分别表示奖励额度和连续天数；单位由站点决定。
- `until` 为 RFC 3339 时间字符串或 epoch 毫秒，表示站点下一次签到时间；宿主负责调度。
- `message` 为用户提示，不要原样返回上游正文或凭据。插件只透传这些已知字段，遮盖提示中与配置密钥、`credential`（含 Bearer 去前缀后的令牌）、`refreshToken` 及固定请求头值完全匹配的原文，并限制提示长度；代码自行输出的日志、编码后的凭据等不在遮盖范围内。

`timeoutMs` 默认 15000，必须为至少 100 的整数，不支持 0。超时、导入失败、语法错误或执行异常返回不含原始路径、堆栈或正文的安全 `failed` 结果，不影响注册或正常推理。重叠签到调用合并为一次执行。**超时仅限制异步等待并取消 `ctx.fetch`，无法中断同步死循环或强行终止不配合取消的自定义任务**；自行使用全局 `fetch` 时须传入 `ctx.signal`，且应自行避免超时后的重复副作用。

### 同供应商多地址与密钥 fallback

原有单字符串配置保持兼容，也可在同一 provider 中配置数组：

```json
{
  "baseURL": ["https://primary.example/v1", "https://backup.example/v1"],
  "apiKey": ["replace-with-key-1", "replace-with-key-2"],
  "models": ["your-model-id"]
}
```

- 初始顺序为 `primary + key-1` → `backup + key-1` → `primary + key-2` → `backup + key-2`。始终先耗尽当前 key 下的 URL，再切换 key。
- 每次 URL 失败，将该 URL 移到队尾；当前 key 下所有 URL 都失败，才将 key 移到队尾。成功时不轮换。例如首次在 `backup + key-2` 成功，下一次直接从这一组合开始，而不是重试原来的第一项。
- 队列按供应商隔离，模型发现、正常推理、原生压缩、摘要及原生 alpha 搜索共享该供应商的队列。跨供应商摘要使用目标供应商的队列；客户端通过本插件 HTTP fetch 转发的请求才适用，不额外实现 WebSocket 连接重试。
- 网络异常或非 2xx HTTP 响应触发 fallback；单个 HTTP 请求最多尝试去重后的 URL 数 × key 数，每个组合最多一次。全部失败时透传最后的 HTTP 错误；最后一次为网络异常时，返回现有的安全传输错误。客户端取消或请求级静默超时终止整个请求，不继续切换。
- 收到 2xx 响应后不检查正文来决定 fallback，不因 JSON 错误字段、SSE 错误事件、流中断或不完整响应而重发请求，避免重复输出。
- 全局 fallback 队列只保存在内存中，插件重载后按配置顺序重新开始；已建立的会话密钥绑定另行持久化，见下节。Magpie 的模型地址及账号密钥仍使用配置第一项，不随 fallback 改写。会话和压缩缓存以整个地址/密钥池的摘要隔离，调整池配置会使用新的状态命名空间；密钥原文不写入会话状态或诊断日志。

数组中的地址和密钥应属于可互换的同一服务，能够访问相同模型、服务端响应/会话及加密上下文；不要将不同租户拼成一个池。网络断开或 5xx 时上游可能已执行请求，fallback 可能导致重复执行或计费；对会产生副作用的会话管理接口尤其谨慎。

### 会话密钥粘性

默认启用，无需额外配置。识别为同一会话的请求优先使用该会话上次收到成功 HTTP 响应的密钥，不会因为其他会话、模型发现等请求改变了共享密钥队列而换 key。绑定 key 不可用时，仍先尝试其全部 URL，再切换到其他 key；新的组合返回成功 HTTP 响应后更新会话绑定。不做按会话轮询分配，新会话仍从供应商当前 fallback 顺序开始。

- 绑定以现有会话标识或已跟踪的 Responses 响应链为范围。可传请求头 `session-id` / `session_id` / `x-session-id`，或请求体 `session_id` / `metadata.session_id`；现有 thread / conversation / `prompt_cache_key` 标识也参与会话识别，并按模型隔离。没有可靠标识的独立请求不会因内容相似而共享绑定。
- 同一供应商的会话推理及内部压缩使用同一绑定；跨供应商摘要不会继承来源供应商的 key 绑定。多密钥池的压缩前缀缓存同时隔离会话及绑定密钥；无会话标识、无可跟踪响应链的独立请求不会跨请求复用这类缓存，单密钥行为不变。
- **切换 key 时自动更换上游 sessionId**：在向新 key 发送第一次请求前生成新的随机 ID；同一 key 仅切换 URL 时不更换。请求头和请求体中的现有 session / thread / `prompt_cache_key` 标识统一映射到新 ID，并移除旧的 `x-codex-turn-state`，客户端会话标识不变。
- 新 key 返回成功 HTTP 响应后，密钥摘要与新 sessionId 一起持久化，后续请求及重启后继续沿用；全部候选失败不覆盖之前成功的绑定。收到 HTTP 2xx 即视为路由成功，不要求 SSE 推理最终完成。已有 `stateful.maxRequests` 的会话轮换仍生效，换 key 后按新会话重新计数。
- 绑定不保存密钥原文；地址/密钥池配置变更会隔离旧绑定。没有会话上下文的模型发现等请求不会添加生成的会话 ID，跨供应商摘要不继承来源会话 ID。
- 粘性不固定 URL，也不阻止失败回退。新 sessionId 只改变标识，不会重写旧 `previous_response_id`、Responses `conversation` 引用或加密内容；若它们不支持跨 key 使用，上游仍可能拒绝请求。

### 响应和上下文行为

流式请求在压缩或摘要期间收到空 delta 保活。上游有进度时立即发送，静默时每 15 秒发送一次，包括等待首个响应头的时间。保活不延长上游超时。内部 Responses 流收到有效的 `response.completed` 即结束读取，无需等待上游关闭连接。连续的空文本消息会在计数和转发前移除，不占用 `maxMessages`。

所有压缩方式失败且尚未开流时，插件返回 HTTP 422 和 `compaction_failed`。已发送保活或压缩提示时，HTTP 状态已确定，插件用对应协议的 SSE 错误帧报告压缩失败、推理连接建立失败或上游返回的非流式错误，不把错误 JSON 直接拼进事件流。

正常推理响应不由插件校验完整性：HTTP fallback 耗尽后的上游错误、缺字段响应和未带终止事件的正常流结束会继续透传；无需改写会话引用或附加提示的内容保持原样。只有足以恢复会话的响应才写入会话状态；内部压缩与摘要结果仍须通过校验，避免用不完整结果替换历史。已开始读取响应正文后的真实连接异常和静默超时仍会中断请求。

例如，在供应商配置中添加：

```json
"maxMessages": 80,
"contextWindowPrompt": "当前自动压缩窗口为 {n} 条消息（工具调用和结果也计数）。超过窗口后历史会自动压缩，请减少工具调用轮次，尽量批量调用工具。"
```

提示词追加到正常推理请求的系统提示中，保留原有内容：Responses 使用 `instructions`，Chat Completions 使用 `system` 消息，Anthropic 使用 `system` 字段。注入在消息计数和压缩之后进行，不占 `maxMessages` 预算，不写入本地历史或压缩缓存，也不注入内部压缩、摘要或搜索请求；重放历史和恢复会话不会累计重复提示。

更多选项见[配置示例中的注释](examples/options.jsonc)。

压缩依次尝试原生 trigger、`/responses/compact`、`summary` 和 `pack`；非 Responses 协议只尝试后两者。

- `summary`：未指定 `summary.provider` 或引用自身时，加密历史（包括已有压缩前缀）以原生输入发送给同一供应商，不把密文塞进 JSON 文本。摘要模型仍须支持这些输入；其他供应商不能解读绑定在原供应商上的加密内容。跨供应商摘要命中加密缓存时，可使用客户端重放的原始明文历史。
- `pack`：只合并历史中相邻的明文内容；加密、签名及其他不透明项原样保留，位置不变，不跨越它们合并。跨越不透明项的工具调用批次也保持原样。支持的媒体仍作为原生内容块传递；打包可能减少不了 token 或降不到消息数上限，此时返回压缩失败。

两者均支持复用已压缩的历史前缀；同供应商摘要和打包无需为了加密前缀重新处理原始历史。前缀缓存持久化于 `stateDir`，并按供应商、凭据、模型及相关配置隔离。

诊断日志按 JSON Lines 记录请求 ID、会话标识的哈希、输入项类型、角色、文本长度和是否为空、缓存命中的前缀长度、压缩前后项数及推理结果状态。`elapsedMs` 表示请求开始后的累计耗时，`compaction_attempt_failed` 另记失败方法、该次耗时 `durationMs` 和失败类别 `reason`，用于区分阶段超时、请求超时、取消和网络异常。日志不记录消息正文、工具参数、媒体内容、请求头或密钥。每个输入列表最多记录前 2000 项，其余数量写在 `omitted`。启用后，首次写入及后续写入时会清理超过保留时长的记录；同一日志写入器的两次清理至少间隔 5 分钟。没有新日志时不执行清理。关闭 `diagnostics` 会停止写入和清理，已有日志可按需手动删除。

配置文件带有注释，请用上面的命令解析后导入。不要将真实密钥提交到版本库。

## 开发

需要 Node.js 22.13 或更高版本。

```sh
npm test
```

安装 Magpie 后，可运行集成测试：

```sh
npm run test:integration
# 仅验证同一供应商的生图和文本模型（真实 Magpie + Bun）
npm run test:integration -- --images-only
# 仅验证同供应商多地址/密钥 fallback（真实 Magpie + Bun）
npm run test:integration -- --fallback-only
# 仅验证供应商签到（星驰预设 / 独立 credential / 自定义代码 / 安全错误）
npm run test:integration -- --checkin-only
```

## 参与贡献

欢迎通过 [Issues](https://github.com/originalFactor/magpie-advanced-provider/issues) 报告问题或提出建议，也欢迎提交 Pull Request。

1. Fork 本仓库并创建功能分支。
2. 修改代码，为行为变化补充测试，并同步配置示例和文档。
3. 运行 `npm test`；涉及宿主注册或传输行为时，再运行相应集成测试。
4. 提交 Pull Request，说明变更内容及验证结果。

报告问题时请提供 Magpie 版本、复现步骤和已脱敏的配置；不要附带真实密钥、签到令牌或对话正文。

## 许可证

本项目使用 MIT License，详见 [`LICENSE`](LICENSE)。

## 致谢

- 感谢 Magpie 项目及所有为本项目提供反馈和贡献的使用者与维护者。
- README 结构参考 [Best-README-Template](https://github.com/othneildrew/Best-README-Template)。
