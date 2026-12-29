<div align="center">
  <a href="https://github.com/originalFactor/magpie-advanced-provider">
    <img src="logo.svg" alt="高级供应商 Logo" width="96" height="96">
  </a>
  <h1>Magpie 高级供应商</h1>
  <p>多供应商 · 自动压缩上下文 · 余额查询 · 供应商签到</p>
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

Magpie 的多供应商插件。长对话自动压缩，多个供应商统一配置。

## 功能

| | |
| --- | --- |
| 多协议 | OpenAI Responses、Chat Completions、Anthropic Messages |
| 自动压缩 | 消息数超过上限时压缩上下文，长对话继续 |
| 多供应商 | 模板复用、备用地址、密钥池、接管路由 |
| 余额查询 | 按账号显示余额 |
| 供应商签到 | 内置预设定时签到，也支持自定义代码与 WAF 验证处理 |
| 配置方式 | 图形化配置页，或编辑 JSON |

```mermaid
flowchart LR
    M["Magpie"] --> P["高级供应商"]
    P --> R["OpenAI Responses"]
    P --> C["Chat Completions"]
    P --> A["Anthropic Messages"]
```

> 仓库与包名：`magpie-advanced-provider`（原 `magpie-autocompact`）。状态目录仍为 `magpie-autocompact`，已有会话与签到状态保留。

<details>
  <summary>目录</summary>

- [功能](#功能)
- [安装](#安装)
  - [快速开始](#快速开始)
  - [从旧版本升级](#从旧版本升级)
- [使用](#使用)
  - [常见配置](#常见配置)
  - [余额](#余额)
  - [多地址与密钥池](#多地址与密钥池)
  - [接管路由](#接管路由)
  - [压缩](#压缩)
- [文档](#文档)
- [贡献](#贡献)
- [许可证](#许可证)
- [致谢](#致谢)

</details>

## 安装

### 快速开始

需要已安装 Magpie，且 `magpie` 命令可用。

```powershell
magpie plugin add magpie-advanced-provider
```

也可在 Magpie 的插件页面安装。安装后按[使用](#使用)导入配置。

### 从旧版本升级

升级前先备份旧配置，再迁移：

1. 复制旧配置页“JSON 源码”的完整 JSON，或运行 `magpie plugin options <旧插件名>`，输出保存到私有目录。
2. 更新插件，打开配置页，在“导入/导出”页选择备份 JSON 文件，再使用“保存”提交。
3. 将 Magpie 插件 options 清理为 `{}`，重新加载插件、刷新模型。
4. 删除不再使用的旧 Magpie 账号及导出文件。

旧版插件名可能是 `magpie-autocompact`，可用 `magpie plugin list` 核对。

## 使用

1. 打开插件配置页，或访问 `http://127.0.0.1:37461/`。
2. 用表单添加供应商，或编辑 [`examples/options.jsonc`](examples/options.jsonc)，转为严格 JSON 后，在“导入/导出”页选择文件并保存。Telegram 账号的 API ID、API Hash 和账号 ID 也随配置导入/导出。
3. 需要保护 API key、Telegram API Hash 等配置凭据时，在“导入/导出”页填写 AES-256 密码；导出文件会使用 AES-256-GCM 加密，导入同类文件时使用相同密码。
4. 刷新模型后选择模型，例如 `responses-main/coder`。

PowerShell 7 可将 JSONC 转为严格 JSON：

```powershell
Get-Content -Raw -Encoding utf8 examples/options.jsonc |
  ConvertFrom-Json -ErrorAction Stop |
  ConvertTo-Json -Depth 100
```

输出含密钥，只粘贴到自己的配置页。自用配置见 [`examples/selfuse.jsonc`](examples/selfuse.jsonc)。

“供应商”和“模板”页支持列表、卡片两种布局。服务端分别自动保存两页的布局选择，刷新页面或重启服务后沿用。拖动条目左侧的手柄，或聚焦手柄后使用方向键调整顺序，点击“保存”提交。供应商定义顺序会影响未指定优先级的路由顺序。模板的应用顺序由各供应商的“引用模板”决定。整数型名称的显示顺序由配置页按需写入 `pageEntryOrder`。

不启动 Magpie 时，安装 Bun 后运行 `npm install && npm run service`，再访问同一地址。

**页面是可信管理入口，无独立密码。** 能访问页面即可看到密钥并配置签到代码。配置文件含明文密钥，请保护本机账号与备份。

## 常见配置

| 选项 | 说明 |
| --- | --- |
| `protocol` | `responses`、`chat` 或 `anthropic` |
| `baseURL` | API 根地址，可为单个或数组 |
| `key` | 密钥、多账号或密钥池 |
| `headers` | 按默认模板、引用模板声明顺序、供应商依次覆盖同名请求头，名称忽略大小写。经过 wafer-ts 时忽略此配置 |
| `models` | 模型列表与别名；省略时从上游获取 |
| `modelCacheHours` | 上游模型列表缓存及后台刷新间隔，默认 24 小时 |
| `catalogCacheHours` | Pi 模型目录缓存及后台刷新间隔，默认 24 小时 |
| `balanceCacheMinutes` | 余额缓存及后台刷新间隔，默认 30 分钟 |
| `enableImageReadTool` | 将用户粘贴或上传的图片作为 `view_image` 工具结果发送，默认关闭。上游需支持在工具结果中接收图片 |
| `maxMessages` | 消息数上限，`0` 或省略时关闭 |
| `compactionMode` | 消息超限后使用 Responses 原生压缩（`responses`）、模型压缩（`model`）或本地打包（`pack`）。省略时按顺序尝试，`off` 关闭消息超限压缩 |
| `maxRequests` | 每个上游会话 ID 的调用次数上限，`0` 或省略时关闭轮换 |
| `sessionRotationFormat` | 调用次数用完后，仅轮换会话 ID（`off`，默认）、重建短对话（`dialogue`）或总结后开启新会话（`newSession`） |
| `compactionTargetRatio` | 压缩目标比例，默认 `0.5` |
| `maxRetainedRatio` | 强制压缩阈值，保留比例超过此值时触发强制压缩。省略时关闭 |
| `compactionNotice` | 向客户端显示压缩方式和保留的消息条数，默认关闭 |
| `sessionRotationNotice` | 轮换时向客户端显示「会话 ID 已轮换。」，默认关闭 |
| `postCompactionInput` | 设为 `true` 发送「继续」，或填写自定义文本。默认关闭 |
| `postCompactionEvents` | 追加时机，可选压缩后 `compaction`、轮换后 `sessionRotation` 或两者，默认仅压缩后 |
| `contextWindowPrompt` | 节约上下文提示词，`{n}` 替换为 `maxMessages` |
| `balance` | 余额查询方式，见[余额](#余额) |
| `balanceUseWafer` | 通过 wafer-ts 查询余额，默认关闭 |
| `checkin` | 签到配置，见[签到文档](docs/checkin.md) |
| `checkinCron` | 服务自动签到时间，默认每天 00:05 |
| `enablePack` | 省略 `compactionMode` 时启用最后的打包阶段，默认 `true` |

支持轮换的签到预设会把最新的 refresh token 写回对应账号的 `cred`，配置导出会包含新值。

“模板”页首项是固定的默认模板（`defaultTemplate`），所有供应商自动继承。随后按 `providers.<id>.templates` 的顺序应用命名模板，最后应用供应商自身配置。

配置文件顶层的 `version` 当前为 `1`。服务启动时将无版本配置视为版本 0，把 `global` 中的 `telegramAccounts` 和 `takeoverRouting` 移到顶层，其余设置移入 `defaultTemplate`。校验通过后自动写回。导入旧文件时先迁移为草稿，点击“保存”后生效。完整选项见[配置示例](examples/options.jsonc)与[开发文档](docs/development.md)。

在默认模板、命名模板或供应商的“缓存”区域调整刷新间隔。填 0 可关闭对应缓存和定时刷新。服务在内存中保存最近成功的结果，刷新期间继续提供旧值。Magpie 主动刷新模型列表时直接查询上游，接管路由页刷新还会更新 Pi 目录。

## 余额

通过 Magpie 侧栏按账号显示余额。余额仅用于展示。概览先显示本地统计、签到状态和已有余额，再逐账号更新。打开或回到概览、页面可见时每 30 秒、手动刷新余额时均直接查询上游。概览默认显示近 30 天。24h 显示截至当前时段的最近 48 个半小时统计点，7 天和 30 天按本地自然日汇总，含今天。切换范围时服务端自动保存选择，无需重新查询余额。

在配置页的“余额查询”中开启“通过 wafer-ts 查询余额”，或在默认模板、引用模板、供应商配置中设置 `balanceUseWafer: true`。开启后，AnyRouter 会先访问首页获取动态 Cookie。签到脚本和预设的 `ctx.fetch` 默认使用 wafer-ts，忽略 `headers` 和 `checkin.headers`，保留脚本显式传入的请求头。模型列表和推理请求始终跳过 wafer-ts。

| `balance` | 说明 |
| --- | --- |
| `openai` | OpenAI 兼容 billing 接口 |
| `deepseek` | [DeepSeek 查询余额](https://api-docs.deepseek.com/zh-cn/api/get-user-balance/) 的 `GET /user/balance`，仅显示 USD 的 `total_balance` |
| `sub2api` | `GET usage` 的 `remaining` |
| `newapi` | `balance_key` 查 `/api/user/self` |
| `anyrouter` | 动态 Cookie 查 `/api/user/self` |
| `none` | 不查询 |

插件启动时从 `balance_presets/<id>/` 和 `checkin_presets/<id>/` 分别读取余额与签到预设。旧版自行安装的签到预设请从 `presets/` 迁入 `checkin_presets/`，配置中的 ID 保持不变。详见[添加余额预设](docs/development.md#添加余额预设)。

在“余额显示”中选择“预设”后指定接口，例如 `"balance": { "type": "preset", "preset": "sub2api" }`。旧版字符串和布尔值仍可使用。选择“自定义”可填写异步函数体、上传 JS 模块或指定本地模块路径。脚本使用账号的 `balance_key`，返回有限数值。详见[自定义余额查询](docs/development.md#自定义余额查询)。

NewAPI / AnyRouter 必须填写 `balance_key`。填用户 ID 时写成 JSON：

```json
"balance_key": "{\"key\":\"系统访问令牌\",\"user_id\":12345}"
```

## 多地址与密钥池

`baseURL` 填数组，`key` 用池账号，同一请求内轮换：

```json
{
  "baseURL": ["https://primary.example/v1", "https://backup.example/v1"],
  "key": { "id": "pool", "keys": ["key-1", "key-2"] },
  "models": ["your-model-id"]
}
```

- 先试完当前 key 的全部地址，再切换到下一个 key。
- 失败项移到队尾，成功后不再轮换。
- 地址与密钥须属于同一服务，切换可能重复计费。
- 每次请求只尝试每个“地址 × 密钥”一次。

`retry` 可选，默认关闭：

```jsonc
"retry": { "maxRetries": 2, "initialDelayMs": 500, "maxDelayMs": 30000 }
```

## 接管路由

开启后只向 Magpie 注册一个供应商 `advanced-provider`，默认按优先级调度上游。

```jsonc
{
  "version": 1,
  "takeoverRouting": {
    "enabled": true,
    "perProvider": false,
    "order": ["main", "backup"]
  }
}
```

- 默认合并同名模型。开启「路由管理 → 分供应商路由」（`perProvider: true`）后，分别提供 `main/coder`、`backup/coder` 等模型，只在指定供应商内尝试账号和 key。页面隐藏路由优先级，关闭后恢复原顺序。
- `metadata` 按完整公开模型 ID 匹配，例如 `main/coder`。
- 同一会话优先使用上次成功的 key。
- 协议不同时会转换请求，常见文本、图像与函数工具调用支持。
- 失败时按顺序尝试下一候选。
- 上游返回 2xx 后若流在终态前报错，把已经生成的内容作为 assistant 输入继续重试补全；重试预算沿用每个上游的 `retry` 配置（单账号 `maxRetries`，池 `pool.sameKeyRetries`），没有配置时按顺序切换候选。
- 无法恢复时返回最后一次错误的详情（优先上游 `error.message`，否则 HTTP 状态码或连接错误码）。
- 接管模式下的网络、HTTP、mid-response 和最终失败都会写入失败记录。
- 切换可能重复执行上游请求，注意计费。

## 压缩

在配置页的「压缩策略」中分别设置两种上限。客户端保留原始对话和会话 ID。匹配已压缩的历史时，插件复用压缩结果并接上新增消息。

- **消息超限后**，可选 Responses 原生压缩、使用模型压缩或本地打包。原生压缩需要上游支持，结果为加密上下文。本地打包保留原文、加密项和系统指令，减少消息条数，可能增加 token 数。省略策略时按上述顺序尝试，Chat 和 Anthropic 从模型压缩开始。
- **调用次数超限后**，默认只轮换上游会话 ID，保留全部有效历史。「压缩并重建短对话」把早期历史整理为一轮用户和助手对话。「总结后开启新会话」用多行摘要记录任务、进度、工具结果和未完成事项，再由新的上游会话继续。两种方式都优先保留近期原文、当前指令和相关工具结果。
- **会话重建失败**时，如果消息数仍在上限内，插件保留完整有效历史，换用新的上游会话继续。
- **同时超限**时，优先使用选定的会话重建方式。重建失败或选择「仅轮换会话 ID」时，插件按消息超限策略继续，跳过已失败的摘要。可选择「按顺序尝试」并开启「启用 pack」，让本地打包作为最后一步。

压缩目标比例和强制压缩阈值均大于 0 且不超过 1。下面的配置在消息超过 80 条时，目标是保留 40 条。若预计保留超过 64 条，插件会强制压缩历史，保留当前用户指令。仅调用次数超限时，两项设置按当前有效历史条数计算。完整工具调用和必须保留的指令可能使结果高于目标。

```json
{
  "compactionMode": "model",
  "summary": { "useCurrentModel": true },
  "maxMessages": 80,
  "compactionTargetRatio": 0.5,
  "maxRetainedRatio": 0.8,
  "maxRequests": 40,
  "sessionRotationFormat": "dialogue",
  "compactionNotice": true,
  "sessionRotationNotice": true
}
```

两种会话重建方式和「使用模型压缩」共用「压缩模型」设置，可使用本次请求的模型，也可指定其他供应商和模型。只有同供应商的压缩调用会计入 `maxRequests`。

客户端重发完整历史时，插件按会话和已压缩的前 N 条消息匹配缓存。编辑或回退到压缩边界之后仍可复用结果。每个会话只保留最近一次压缩结果，写入 24 小时后过期。未命中且历史超限时自动重建，单次压缩装不下时分批处理，每批接续上一批结果。

使用模型压缩 Responses 历史时，如果中途插入的系统或开发者指令阻碍了整段摘要，插件会保留指令，在完整的工具调用批次之间分段。每段单独受 `summary.maxInputChars` 限制，同一供应商的每次摘要调用都计入 `maxRequests`。

在配置页的「压缩策略」中，将「追加用户输入」设为「内置提示词」或「自定义」，再选择「追加时机」。以下配置在压缩或轮换后发送一条内容为「继续」的用户消息。

```json
{
  "maxMessages": 80,
  "maxRequests": 80,
  "postCompactionInput": "继续",
  "postCompactionEvents": ["compaction", "sessionRotation"],
  "contextWindowPrompt": true
}
```

- 用户新指令触发压缩时，插件保留原指令，跳过自动追加。强制压缩、压缩时同时轮换 session ID 也遵守此规则。
- 工具结果全部返回后触发压缩，或单独轮换 session ID 时，按所选时机追加。同一次请求最多追加一次。
- 消息窗口已满时，插件会把追加内容合并到末条用户消息。末条消息无法合并，或仍有工具结果待返回时，跳过本次追加。
- 轮换和压缩提示仅向客户端显示。转发历史前会清理提示和空文本消息，保留空的工具结果。
- 开启「节约上下文提示词」且消息数限制生效时，插件将提示词加入正常推理的系统提示，并把 `{n}` 替换为消息数上限。
- 压缩期间流式请求会发送保活。
- 压缩详情见[开发文档](docs/development.md)。

## 文档

- [自定义签到](docs/checkin.md)：自定义签到代码、Telegram 账号与预设。
- [开发文档](docs/development.md)：本地开发、服务启动、配置参考与路由细节。

## 贡献

欢迎通过 [Issues](https://github.com/originalFactor/magpie-advanced-provider/issues) 报告问题，或提交 Pull Request。

1. Fork 本仓库并创建分支。
2. 修改代码，补充测试，同步示例与文档。
3. 运行 `npm test`；涉及宿主注册或传输时再运行集成测试。
4. 提交 Pull Request，说明变更与验证结果。

报告问题时请提供 Magpie 版本、复现步骤和已脱敏的配置。不要附带真实密钥、签到令牌或对话正文。

## 许可证

MIT License，详见 [`LICENSE`](LICENSE)。

## 致谢

- 感谢 Magpie 项目与所有反馈、贡献者。
- README 结构参考 [Best-README-Template](https://github.com/othneildrew/Best-README-Template)。
