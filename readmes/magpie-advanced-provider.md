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
| `diagnostics` | 记录请求与压缩诊断，默认关闭。日志位于 `stateDir/diagnostics.jsonl`。 |
| `diagnosticsRetentionHours` | 诊断日志保留小时数，默认 `24`，范围 `1`–`8760`。 |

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

配置 `checkin` 后注册 Magpie 原生签到。可用 `magpie accounts checkin` 手动签到；自动签到需在 Magpie 设置中启用。

供应商共用一个签到入口，按当前账号的 `cred` 执行。同一供应商有账号填写 `cred` 时注册签到；未填写 `cred` 的账号不发起请求，返回 `ineligible`。`checkin` 省略或设为 `false` 关闭；供应商设为 `false` 可关闭继承的签到。

内置预设：

| 预设 | `preset` | `cred` 填写 |
| --- | --- | --- |
| Xingchi（星驰） | `xingchi` | 网页 refresh token |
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
| `headers` | 固定请求头及首个密钥的认证信息。 |
| `signal` | 超时或结束时取消的 `AbortSignal`。 |
| `fetch(input, init)` | 发起请求。默认不带认证，需要时传 `headers: ctx.headers`。 |
| `provider` | 供应商描述副本。 |
| `refreshToken` | 可选的 `checkin.refreshToken`，省略为 `""`。 |

- `ctx.fetch` 的相对地址基于首个 API 根路径，`/` 开头基于站点根目录。
- `ctx.fetch` 不跟随重定向，不自动重试；使用全局 `fetch` 时请传入 `ctx.signal`。
- `timeoutMs` 默认 `15000`，最小 `100`，不支持 `0`。超时和异常会返回安全的 `failed` 结果。
- 超时只取消异步等待和 `ctx.fetch`，无法中断同步死循环。
- 多个重叠的签到调用会合并为一次执行。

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

环境要求：Node.js 22.13+ 和 npm。TypeScript 源码位于 `src/`，`npm run build` 编译插件和页面。配置页源码在 `page/index.html`、`page/style.css` 和 `src/page/`。

本地编译并安装：

```powershell
git clone https://github.com/originalFactor/magpie-advanced-provider.git
Set-Location magpie-advanced-provider
npm ci
npm run build
magpie plugin add "$PWD"
```

更新源码后重新运行 `npm run build`；依赖锁文件变化时先运行 `npm ci`。本地路径安装时，Magpie 按目录名识别插件。

常用命令：

```sh
npm ci
npm run build
npm run typecheck
npm test
npm pack
npm run clean
```

- `npm run update:catalog` 更新离线模型目录。
- 集成测试需要已安装 Magpie，运行 `npm run test:integration`。
  - `--images-only`：同一供应商的生图与文本模型。
  - `--fallback-only`：多地址与密钥 fallback。
  - `--checkin-only`：供应商签到。
- 新增签到预设：在 `src/presets/<id>/` 添加 `preset.json` 和 `index.ts`，参考 [OmniAI](src/presets/omniai/index.ts)，再运行 `npm run build`。
- 推送代码时，[Build & Deploy](https://github.com/originalFactor/magpie-advanced-provider/actions/workflows/build-deploy.yml) 会构建并测试。推送与 `package.json` 版本一致的标签后发布到 npm；首次发布使用本地 `npm publish`。

## 参与贡献

欢迎通过 [Issues](https://github.com/originalFactor/magpie-advanced-provider/issues) 报告问题或提出建议，也欢迎提交 Pull Request。本地编译安装与开发命令见[开发](#开发)。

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
