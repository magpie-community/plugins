# dl.new Magpie provider plugin

版本 `0.2.0` 为第二阶段开发版本，适配 Magpie provider plugin API、OpenCode v1 与 OpenCode v2，并提供可离线测试的 dl.new MCP Streamable HTTP 客户端。

插件默认 provider id 是 `dl-new`，Magpie 中的显示名是 `dl.new`。模型请求使用 `https://api.dl.new/v1`，MCP 管理端点是 `https://api.dl.new/mcp`。

## 安装和 Magpie 中的显示效果

开发目录或已打包目录都可以由 Magpie 载入。生产安装不属于本仓库的离线验收步骤。

```sh
magpie plugin add /path/to/magpie-dl-new
magpie plugin login dl-new
```

Provider 卡片显示以下信息。

- Provider 名称是 `dl.new`
- 描述是 OpenAI-compatible 模型和 Streamable HTTP MCP 能力
- 官网链接是 `https://dl.new`
- API key 页面是 `https://dl.new/keys`
- 模型名称优先采用 `/v1/models` 返回的 `name`，没有名称时使用模型 id
- 模型含有 family、上下文和输出上限、文本模态、tool call 与 reasoning 元数据

图标使用仓库中的 `assets/dl-new-icon.svg`，并以 `data:image/svg+xml` 放入 `package.json` 的 `magpie.icon`。它是本项目制作的几何矢量图形，不冒充 dl.new 官方商标。该图标随 MIT 项目许可发布，未使用外部商标资产。

## MCP transport 和真实隔离核验

已授权的隔离核验访问过 `https://api.dl.new/mcp`，没有调用模型，也没有调用任何管理工具。结果如下。

- Transport 是 Streamable HTTP，客户端使用 HTTP POST
- 请求是 JSON-RPC 2.0
- `initialize` 协商版本 `2025-06-18`
- 客户端发送 `notifications/initialized`，随后发送 `tools/list`
- 请求带 `Authorization: Bearer <key>`、`Content-Type: application/json`、`Accept: application/json, text/event-stream` 和 `MCP-Protocol-Version`
- 该次响应没有返回 `Mcp-Session-Id`，客户端仍支持服务端返回该 header 的情况
- `tools/list` 返回了以下工具名称和 schema 摘要

| 工具 | 参数摘要 | 本版本的调用策略 |
| --- | --- | --- |
| `create_key` | `name` 必填，`weeklyLimit` 可选 | 禁止自动调用 |
| `list_keys` | 无参数 | 只读能力，代码会先重新发现并确认该名称 |
| `revoke_key` | `id` 必填 | 禁止自动调用 |
| `update_key_limit` | `id` 和 `weeklyLimit` 必填 | 禁止自动调用 |

隔离凭据在核验结束后已经删除，删除后的文件状态是 `ENOENT`。本次只完成了 `initialize` 和 `tools/list`。`list_keys` 的真实响应没有在本次凭据生命周期内调用，因此代码不会假定它返回的 key 字段或选择规则。离线 mock 覆盖了 `list_keys` 调用路径。

MCP 客户端的边界如下。

- 单次请求超时是 10 秒
- 网络错误、408、425、429 和 5xx 最多重试一次
- 401、403、其他 4xx、JSON-RPC 错误和协议错误不重试
- 每个请求都重新带 Bearer header
- SSE 响应和 JSON 响应都能解析
- 工具调用必须使用 `tools/list` 已返回的完整名称，未发现的名称直接返回 `unsupported`

## Key 管理和认证优先级

Magpie 的 host 负责把 provider/plugin secret 保存在 `plugin-auth.json`，该文件由 Magpie 以 0600 方式管理。插件不写自己的 key 文件，不把 key 写入日志、README、测试响应、错误消息或 URL。

插件支持两个逻辑 secret 槽位。

| 槽位 | 保存标记 | 用途 |
| --- | --- | --- |
| API key | `credentialKind: "api"`，或 v0.1.0 的普通 `auth.key` | `/v1/models`、模型请求和额度接口 |
| M key | `credentialKind: "mcp-management"` | MCP `initialize`、`tools/list` 和已核实的只读 `list_keys` |

认证优先级固定为以下顺序。

1. 同时存在 M key 和显式 API key 时，模型请求只使用显式 API key
2. 只有 API key 时，跳过 MCP 管理路径
3. 只有 M key 时，插件可以测试 MCP 并读取已核实的只读 inventory。模型刷新不会把未知响应字段猜成 API key，也不会自动把管理 key 发送到 `/v1`。需要模型请求时，必须由用户明确选择 inventory 中的 API key

Magpie API 没有通用的插件账户删除函数。删除由 Magpie 的账户界面或 CLI 完成。重复登录同一 secret 会按 Magpie 账户规则替换同一账户。插件导出了 `maskApiKey`、`credentialSources` 和 `maskedCredentialSources` 供测试或 UI adapter 生成掩码，真实 key 只在内存中的请求和 Magpie secret store 中存在。

远端 key 管理必须走 MCP 工具发现。`manageRemoteKey` 只接受调用方明确传入的、且已由 `tools/list` 返回的工具名称。它不会把 `create`、`rotate`、`revoke` 或 `delete` 映射成猜测的远端接口。当前已核实的 mutating 工具会被保留为能力信息，插件不会自动调用它们。

`selectApiKeyFromMcp` 需要调用方提供选择函数，因为 `list_keys` 的真实响应 schema 尚未经过只读实调用核验。它先读取只读 inventory，选择成功后才调用 Magpie 保存回调。保存失败时旧本地值保持不变。远端只读调用不改变远端状态。`applyManagedKey` 同样先完成远端调用，再保存本地 key。若本地保存失败，它不会伪造远端回滚，因为远端回滚工具的参数和语义没有经过确认。

## OpenCode v1、v2 和包元数据

- `opencode.mjs` 是 Magpie 与 OpenCode v1 入口
- `opencode2.mjs` 是 `exports["."]` 的 OpenCode v2 adapter
- `exports["./server"]` 明确指向 v1 入口，避免 Magpie 选择错误入口
- v2 adapter 保留 provider、model family、能力元数据和 API key 优先级
- Magpie 专用的 usage、MCP inventory 和 card action 在 OpenCode 中会被忽略

Magpie 端提供 `Test MCP connection` card action 时，它只运行 `initialize`、`tools/list` 并返回工具数量。它不会创建、轮换、撤销、删除或更新远端 key。

## 从 v0.1.0 和 `dl-new` custom provider 迁移

v0.1.0 的 provider id、base URL 和普通 `auth.key` 形状保持兼容。配置 hook 使用 `??=`，所以已有 `dl-new` custom provider 不会被插件覆盖。

建议迁移流程如下。

1. 备份现有 Magpie 配置、模型选择、路由和 fallback
2. 安装 `0.2.0` 到隔离 Magpie 配置目录
3. 保留现有 `dl-new` custom provider 作为回滚路径
4. 使用显式 API key 登录插件并核对模型列表
5. 确认 MCP card action 只读连通性测试符合预期
6. 验收通过后再停用旧 custom provider

旧 custom provider 中的额外 headers、网页 session、私有额度接口和手工模型元数据不会被迁移。只读 MCP inventory 也不会隐式替换 API key。

## 离线测试

仓库测试只使用 Node mock，不连接真实 dl.new，不执行模型请求。覆盖内容包括 MCP initialize、initialized notification、tools/list、JSON/SSE transport、Bearer header、超时和错误边界、只读管理工具、未发现工具拒绝、M key/API key 三种配置矩阵、优先级、掩码、替换失败回滚、模型元数据和图标存在性。

```sh
npm test
npm pack --dry-run
```

如果开发机安装了 Bun，可以再运行 `bun test`。本仓库没有运行时依赖，也没有生产安装脚本。Magpie package checker 应在隔离 Magpie 目录中运行，核对 `main`、`exports["."]`、`exports["./server"]`、`files`、`magpie.icon` 和 `magpie.providers`。

## 回滚和权限边界

回滚时恢复 Magpie 配置备份，停用插件并恢复旧 custom provider。删除 plugin account 由 Magpie 完成。撤销测试 key 应在 dl.new 自己的 key 页面或经过明确授权的远端管理流程中完成。

插件拥有 Magpie host 赋予它的网络和用户权限。它只能把模型请求、MCP 管理请求和工具结果发送到用户配置的上游。MCP 工具结果可能含有敏感数据，调用方需要按 dl.new 和 Magpie 的权限策略管理 MCP server。当前版本不会自动调用 mutating MCP 工具，也不会把 M key 当作模型 API key 使用。

## 生产验收前置条件和未实现能力

进入真实端到端验收前，需要隔离的测试 Magpie 配置、可撤销的专用 API key、可撤销的专用 M key、明确的 key inventory 选择规则、Magpie package checker 和人工确认的远端权限范围。验收时应先验证 `initialize`、`tools/list`、`list_keys`，再验证模型请求。不要把 key 放入 issue、日志、截图或 README。

未实现或刻意保留限制的能力包括以下内容。

- 没有自动创建、轮换、撤销、删除或更新远端 key
- 没有在未知 `list_keys` 响应 schema 下自动选择 API key
- 没有绕过 Magpie 的 secret store 写入 key 文件
- 没有 OAuth、网页 session、Anthropic-compatible provider、自动 check-in 或真实端到端模型验收
- Magpie provider plugin API 没有通用的远端 MCP Library server 注册 hook，插件不伪造这个 hook。用户需要按 Magpie MCP Library 的配置能力管理远端服务器

## 公开来源

- [Magpie plugin documentation](https://usemagpie.ai/docs/plugins)
- [Magpie provider plugin contract](https://github.com/yetone/magpie/blob/main/docs/subsystems/provider-plugins.md)
- [Magpie MCP router](https://github.com/yetone/magpie/blob/main/docs/subsystems/mcp-router.md)
- [MCP Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
- [MCP authorization](https://modelcontextprotocol.io/specification/2025-03-26/basic/authorization)
- [dl.new Keys](https://dl.new/keys)
- [dl.new Free API example](https://dl.new/free)
- [dl.new Zed setup](https://dl.new/zed)
- [directionally-local/installer](https://github.com/directionally-local/installer)
