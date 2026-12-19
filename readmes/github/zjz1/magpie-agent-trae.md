# Magpie Agent for Trae CN

[English](README.en.md)

在 Trae CN 的模型菜单中使用 Magpie 配置的模型和路由组。自动同步的条目带有“· Magpie”后缀。本文适用于插件 0.5.4，涵盖流式终止保护、用量分页、凭据轮换判定、批量写入退避和遗留条目清理。

本项目基于 [`lmy414/magpie-agent-trae`](https://github.com/lmy414/magpie-agent-trae) v0.4.1（commit `52c9f5b`）修改。用量统计、会话归因、诊断命令、版本适配和文档改动由本项目维护；原项目作者、贡献者和第三方说明见 [`NOTICE.md`](NOTICE.md)。

## 兼容性

自动同步适用于下表中已核验或处于候选验证通道的 Trae CN 构建。同步器在写入模型前会校验原生库的 SHA-256 和布局；候选构建还必须先用账户现有目录中的凭据通过解密验证，否则不会写入。

| 平台与 Trae CN 版本 | 接入方式 | 验证范围 |
| --- | --- | --- |
| Windows 3.4.18 | 已核验安装支持自动同步 | 目录同步和 DeepSeek 对话已验证。 |
| Windows 3.4.20 | 已核验安装支持自动同步 | 模型新增、修改、删除和回读已验证。 |
| Windows 3.4.24 | 已核验安装支持自动同步 | 凭据和登录会话已验证；测试创建的临时模型已清理。 |
| Windows 3.4.25（构建 2.3.108162） | 已核验安装支持自动同步 | 4 个现有模型的后台同步和 Trae 账户目录回读已验证。 |
| Windows 3.4.28 | 已核验构建支持自动同步 | 原生布局与凭据扫描单元测试通过；未进行该版本客户端实测。 |
| Windows 3.4.33 | 单 `harness.dll` 自动同步 | 安装发现、原生库哈希与只读凭据适配已验证；模型目录写入回归尚未完成。 |
| Windows 3.4.36 | 单 `harness.dll` 自动同步 | 真实目录凭据验证、8 模型写入回读、临时模型增改删烟测和供应商增删同步测试已通过。 |
| macOS 3.4.20 | 标准安装支持自动同步 | 已验证模型新增和移除，确认客户端文件未改动且应用代码签名有效。 |
| macOS 3.4.28、3.4.32 | 标准安装支持自动同步 | 仅通过布局单元测试；未进行 macOS 真机验证。 |
| 其他版本或构建（包括 macOS 3.4.24 和 3.4.25） | 手动接入 | 自动同步未经验证。 |
| Linux | 桌面端适配未经验证 | 可移植代码的单元测试可在 Linux 运行。 |

Windows 标准安装位于 `%LOCALAPPDATA%\Programs\Trae CN`。插件也能从注册表发现安装到其他目录的 Trae CN。对于移动过的安装，可以用 `TRAE_APP` 指向包含 `product.json` 的应用资源目录。感谢 CN-P5 分享 Windows 多盘安装的发现方法。[Magpie Trae Evergreen](https://github.com/CN-P5/magpie-trae-evergreen)

macOS 标准安装为 `/Applications/Trae CN.app` 或 `~/Applications/Trae CN.app`。其他位置的 macOS 安装请手动接入。

## 安装

先安装并登录 Trae CN，再在 Magpie 配置可用的模型。然后运行以下命令安装插件。

```sh
magpie plugin add "github:zjz1/magpie-agent-trae"
```

也可以从发布页面下载当前版本的 `magpie-agent-trae-<version>.tgz`，校验 SHA-256 后解压，在 `package` 目录运行 `magpie plugin add .`。[发布页](https://github.com/zjz1/magpie-agent-trae/releases)

上面的 GitHub 安装命令不带 `#tag`，会跟随仓库默认分支。`#vX.Y.Z` 这类固定 tag 适合需要精确复现的安装，但会一直停留在该 tag，即使仓库已有新提交也不会发现更新。GitHub 插件默认不会静默自动更新；如希望 Magpie 自行更新，可运行：

```sh
magpie plugin autoupdate magpie-agent-trae on
```

在 Magpie 的 Agent 页面打开 Trae 接入开关。如果列表中看不到 Trae，展开底部的“显示其余”。插件在 Windows 和 macOS 上都使用 `dir: '~/.trae-cn'` 发现 Trae。`~/.trae-cn` 是 Trae 的跨平台产品数据目录。

### 从旧版本或固定 tag 升级

先确认当前安装是否被固定 tag 钉住：

```sh
magpie plugin list --json
```

如果 spec 中含任意 `#vX.Y.Z` 固定 tag，它不会发现后续提交。用不带 tag 的 spec 重装，并开启 Magpie 的自动更新：

```sh
magpie plugin add "github:zjz1/magpie-agent-trae"
magpie plugin autoupdate magpie-agent-trae on
```

不希望自动更新时，也建议先执行上面的重装命令，之后用 `magpie plugin update` 手动更新。该命令会更新所有已安装插件，不只是本插件。

### 自动同步

初次同步完成后，打开 Trae 的模型菜单，选择带“· Magpie”后缀的条目。安装后无需重启 Trae。

**已打开的模型菜单会保留原列表。** 在 Magpie 新增或移除模型后，等同步完成，再关闭并重新打开模型菜单。切换项目或重启 Trae 也会让 Trae 重新读取目录。Windows 和 macOS 的行为相同。

修改 Magpie 供应商后，如果对 Agent 暴露的模型 ID、名称或能力发生变化，插件会监听 `connection.json` 并更新 Trae 目录。请先用 `magpie-trae status` 确认 `sync.state` 为 `synced`，再重新打开模型菜单或重启 Trae。若只修改上游 API Key、账号或实际地址而模型 ID 不变，Trae 无需修改：所有请求仍先到本地桥接，再由 Magpie 路由到新供应商。

`sync.state=manual` 表示当前 Trae 版本不能安全自动同步，状态中会给出原因和期望模型数；此时需要在 Trae 中手动增删模型。

### 手动接入

运行 `magpie-trae setup` 查看本地桥接 URL 和访问令牌，再运行 `magpie-trae models` 查看可用的模型 ID。如果在源码目录操作，可以用 `node cli.mjs setup` 和 `node cli.mjs models`。

在 Trae 的“设置 → 模型”中添加 OpenAI Chat Completions 自定义模型，打开“完整 URL”，填入桥接 URL、本地令牌和模型 ID。此后增删或修改模型时，也在 Trae 的设置中管理这些条目。[Trae 模型设置](https://docs.trae.cn/work_models)

使用时保持 Magpie 运行、Trae 登录。更换安装位置或升级 Trae 后，重启 Magpie，让插件重新识别客户端。只安装本项目发布包或社区包中的一个版本，避免两个运行时管理同一套配置。

## 能力

模型目录和能力的同步，以及移除和断开时的清理，仅适用于支持自动同步的构建。手动接入的模型也能使用本地桥接。

| 功能 | 行为 |
| --- | --- |
| 模型目录 | 同步 Magpie 提供的模型和路由组，在 Trae 内切换 |
| 模型能力 | 同步图片能力、上下文长度、输出长度和思考档位 |
| 请求转发 | 保留流式输出、图片、工具调用和思考参数 |
| 目录更新 | 同步器写入 Trae 账户模型目录并回读。Trae 在重新打开模型菜单、切换项目或重启时读取目录 |
| 移除与断开 | 删除插件新建且未手动修改的条目，恢复接管前已有条目的配置 |
| 资源库 | 在 Magpie Library 中选择要同步的规则、技能和 MCP 服务器。macOS 上仅规则和技能可自动同步 |

图片、工具和思考能力取决于所选上游。上游的套餐到期、限流和余额不足仍会原样报错。

### macOS 资源库限制

macOS 上的 `$APPDATA` 为空。`$APPDATA/Trae CN/User/mcp.json` 因此展开为绝对路径 `/Trae CN/User/mcp.json`。Magpie 尝试创建 `/Trae CN` 时会遇到只读文件系统错误，所以无法自动写入 MCP 配置。规则和技能使用 `~/.trae-cn`，可以正常同步。

## 工作原理

下图展示插件的聊天请求、模型目录同步和凭据用途。Trae 在重新打开模型菜单、切换项目或重启时读取同步后的目录。

![Magpie 与 Trae 的聊天请求、模型目录同步和凭据用途](assets/architecture.zh-CN.svg)

### 模型怎样进入 Trae

`connect()` 返回 Magpie 网关地址、密钥和所选模型的能力信息。Magpie 宿主将这些信息写入 `~/.config/magpie-trae/connection.json`。Trae 的发现目录与连接配置分开，清空所选模型不会删除发现目录。[`trae.agent.js`](trae.agent.js)

同步器将选中的模型转换为 Trae 的自定义模型配置，写入 Trae 账户服务。模型地址统一指向本地桥接，上游供应商的密钥和实际地址留在 Magpie。插件使用当前系统已登录的 Trae 会话调用模型管理接口，不直接写入 Trae 的 SQLite 模型缓存。[`sync.mjs`](sync.mjs)、[`trae-api.mjs`](trae-api.mjs)

Trae 要求按原生格式编码本地令牌和空 SK（Secret Key，秘密密钥）。插件以只读方式检查两个已安装的原生库（Windows 的 DLL 或 macOS 的动态库）的 SHA-256，再读取凭据编码所需的信息。安装包不包含这些库或内置密钥。[`trae-local-token.mjs`](trae-local-token.mjs)

### 聊天请求怎样转发

TraeWork 仍由 Trae 云端编排会话。模型请求通过 Trae 原生反向隧道到达本地桥接，再由 Magpie 按供应商和路由配置调用上游。

桥接默认监听 `127.0.0.1:3498`，只接受来自回环地址的请求。它拒绝带浏览器 `Origin` 的请求，并检查本地 `Host`、本地令牌和所选模型 ID。转发时使用 Magpie 网关密钥，保留消息体和响应流。流式请求会补上 `stream_options.include_usage: true`，让上游返回 token 用量。正常 SSE 分片按原字节转发；只有成功流缺少标准结束帧时，桥接才根据明确的结束证据补齐 `finish_reason` 或 `[DONE]`。下游连接提前关闭时，桥接会关闭对应的上游请求。[`bridge.mjs`](bridge.mjs)

### 同步与撤回

下图展示插件怎样同步模型、Trae 何时读取目录，以及移除模型或断开时如何撤回变更。

![模型同步、Trae 读取目录的时机与断开恢复](assets/lifecycle.zh-CN.svg)

同步器监听连接配置变化，并保留每 5 秒检查和每 60 秒核对作为回退。目录变化会立即进入串行对账；接口响应和回读确认也需要时间。没有变化时不重写 Trae。手动模式也会持续更新状态，但不会调用 Trae 云端写接口。[`sync.mjs`](sync.mjs)

每次写入前，插件先记录待完成操作，调用接口后再回读确认。若响应丢失，下次同步会先查询目录，再决定是否重试。移除模型或断开时，插件只处理日志记录的模型。用户在 Trae 中改过的条目会保留，并显示 `model_edited_in_trae`。账号变化后，插件会停止使用旧账号的日志。

批量新增或更新模型时，写入之间默认间隔约 250ms。遇到 429、5xx 或明确的临时网络错误时，插件会进行有限退避；但新增模型若无法回读确认，会保留 pending 状态交由下次同步处理，不会在当前批次盲目重试并创建重复条目。

如果端口或旧安装留下了不再使用的“· Magpie”条目，可先运行 `magpie-trae cleanup` 预览。命令只考虑未纳入恢复日志、未在当前选中目录中、指向回环地址且桥接不应答的条目；只有显式运行 `magpie-trae cleanup --apply` 才会删除。

## 恢复与卸载

- 手动接入时，在 Magpie 关闭 Trae 接入，再到 Trae 的“设置 → 模型”中移除不再使用的手动条目，然后卸载插件。
- 使用自动同步时，在 Magpie 关闭 Trae 接入，等待同步状态变为 `disconnected` 后再卸载插件。撤回完成前请保留 `managed-models.json`。

### 旧版客户端清理

插件仅在执行 0.3.x 遗留清理命令时修改 Trae 客户端文件。

旧版 Windows 安装可能在 `out/main.js` 末尾留下加载语句。对于 Windows 标准安装，在源码目录运行 `node cli.mjs restore-client`。命令只移除与旧版完全匹配的加载语句，并删除 `out/magpie-model-refresh.cjs`。在 macOS 上，该命令返回 `not_needed`。

## 会话与用量

Magpie 将桥接请求记到 `trae-local`。「概览」汇总所有请求；「会话」只汇总 `session` 非空的记录。桥接会自动归因：

- 优先使用请求中的显式会话头；
- 其次使用请求体中的 `initial_user_message_id` 或 `conversation_id`（如果 Trae 提供）；
- 有请求级关联 ID 时，从 Trae 渲染日志只读提取真实 `sessionId`，不猜测当前活跃窗口；
- 否则使用多组历史消息指纹续接。压缩后仍共享历史消息时可续接，单条历史消息唯一匹配时也可续接；如果请求只剩一条全新的摘要且没有请求级关联 ID，会保守创建新会话，不按时间窗口猜测。

桥接只保存会话 ID、哈希、时间和调用次数，不保存提示词、回复或图片正文。自动状态文件是同目录的 `session-state.json`（v2，兼容 v1），默认不按天数或会话数量截断；每个会话最多保留 12 组指纹快照，每组最多 32 个近期哈希。`"sessionAttribution": false` 关闭全部自动归因，`"traeSessionSource": false` 仅关闭日志关联。桥接不修改 Trae 数据，也不改写历史用量；会话正文和标题仍由 Magpie 的设置决定。

根因、边界和验收记录见 [`docs/session-attribution.md`](docs/session-attribution.md)。

### Token 用量

Trae 使用原生 `/v1/chat/completions`。OpenAI 兼容的流式接口只有在请求带 `stream_options.include_usage: true` 时才返回 token usage；Trae 默认不带。如果请求缺少该字段，调用仍可能出现在 Magpie 的 Requests 中，但 `in`、`out` 和费用会显示为 0。

桥接会在转发前补上该字段，由 Magpie 自己的 usage sniffer 计入 `trae-local`。这里不需要 `POST /v1/magpie/usage/requests`：该接口是给没有经过 Magpie 的外部调用补账用的，本插件的请求已经经过 Magpie，再次上报会重复计数。

升级后重启 Magpie，让新桥接加载。历史零 token 行不会被重写；只有升级后的新请求会带 token。用以下命令检查最近 7 天：

```sh
magpie-trae usage 7d
magpie-trae usage 30d --json
magpie-trae usage 7d --check
magpie-trae usage 30d --all
```

用量命令先读取总数，再以每页不超过 500 条读取明细。默认最多汇总 5,000 条，`--all` 最多读取 100,000 条；达到安全上限或读取期间总数变化时，结果会标记为不完整。`--check` 在没有记录、出现零 token 行或结果不完整时返回退出码 2，避免对抽样结果给出假通过。桥接同时把最近一次请求的 token 统计放在 `/health` 的 `usage` 和 `lastRequest.usage` 中。

如果某个供应商拒绝 `stream_options`，可在插件选项中设 `"includeUsage": false`。这样桥接不再补字段，但该供应商的 token 可能继续显示为 0。详细根因和验证记录见 [`docs/usage-accounting.md`](docs/usage-accounting.md)。

请求完成后，可用 `node cli.mjs status` 查看最近一次请求的 `lastRequest.sessionHeader`、`lastRequest.sessionSource` 和 `lastRequest.usage`。`sessionHeader` 显示识别到的请求头名称，自动归因时为 `null`；`sessionSource` 为 `header`、`body`、`first-user`、`continuation` 或 `none`。

`/health` 还提供 `streamRepair` 汇总和 `lastRequest.streamRepair`。后者只包含状态、布尔值和计数，不含响应正文。它用于判断 Trae 的流结束错误是否与上游缺少 `finish_reason` 或 `[DONE]` 同时出现。

## 诊断

运行 `magpie-trae status` 查看桥接与同步状态，运行 `magpie-trae sync` 立即对账，运行 `magpie-trae cleanup` 预览遗留回环条目，运行 `magpie-trae models` 查看桥接提供的模型，运行 `magpie-trae usage 30d` 查看 Magpie 用量页中的 Trae 记录。在源码目录可改用对应的 `node cli.mjs` 子命令。

| 文件 | 位置 |
| --- | --- |
| 连接信息 | `~/.config/magpie-trae/connection.json` |
| 模型恢复日志 | 同目录的 `managed-models.json` |
| 同步状态 | 同目录的 `sync-status.json` |
| 会话归因状态 | 同目录的 `session-state.json` |

`~` 指当前用户的主目录。在 Windows 上对应 `%USERPROFILE%`。`node cli.mjs restore-client` 仅用于单独清理 0.3.x 的 Windows 遗留文件，不能用来恢复模型配置。

连接信息和恢复日志可能包含凭据，请勿上传到 Issue。报告问题时，提供插件和 Trae 的版本、错误代码以及已移除凭据的状态信息。

## 开发与验证

运行测试需要 Node.js 20 或更高版本，无需安装 npm 依赖。用 `npm test` 运行测试，用 `npm pack` 检查安装包。`magpie-trae sessions list` 和 `magpie-trae sessions explain <session-id>` 提供只读会话诊断。

`npm run acceptance` 需要已安装的 Magpie 与 Bun 宿主。脚本使用临时用户目录和本地测试服务，检查 Agent 注册、目录变化、转发、显式与会话自动归集、流式 token 用量、缺失 SSE 终止帧修复、用量分页和资源库恢复。测试夹具只在收到 `include_usage` 时返回 usage，因此能验证桥接补字段是否真的让 Magpie 记账；测试不调用真实模型账户。

`3003` 对应 Trae 的 `MODEL_FAIL`，`SSE finish` 表示流结束失败。桥接现在会修复成功 Chat SSE 流中缺失的标准结束帧，并通过真实 Magpie 隔离验收覆盖完整工具调用后的断尾场景。该修复针对的是上游缺少结束帧这一类问题；Trae 云端返回 HTTP 500、工具结果续接失败以及真实 Trae 长会话中的剩余根因仍未完全确认。

## 许可与来源

项目使用 MIT 许可证。安装包不附带 Trae 客户端文件。登录信息解码代码来自社区实现，图标的归属另有说明。[LICENSE](LICENSE)、[NOTICE.md](NOTICE.md)、[THIRD_PARTY.md](THIRD_PARTY.md)、[ASSET_NOTICE.md](ASSET_NOTICE.md)

项目使用 Magpie 的 Agent 接口，实现参考了社区插件。[Magpie Agent 文档](https://usemagpie.ai/docs/plugins#agents)、[Magpie 社区插件](https://github.com/magpie-community/plugins)
