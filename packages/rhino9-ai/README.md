# Magpie-Rhino 1.0.0

Official Magpie Marketplace bridge to **MikiRhino for Rhino 8.20+ and Rhino 9**. The retained package name is `@magpie-community/agent-rhino9-ai` and Agent ID is `rhino9-ai`.

**MikiRhino（Rhino 8.20+ 与 Rhino 9）的官方 Magpie 插件市场桥接包。** 市场包名 `@magpie-community/agent-rhino9-ai` 与 Agent ID `rhino9-ai` 保持不变。

Version 1.0.0 contains only a Magpie Agent descriptor, a secure native MCP client and a Stdio proxy. The old Rhino plugin, RhinoAI adapter, Agent loop, OpenBIM copy and offline IFC runtime have been removed. Requires **Node.js >=20**; zero third-party runtime dependencies and zero install lifecycle hooks. MIT licensed.

1.0.0 仅包含 Magpie Agent 描述、MCP 客户端与 Stdio 代理；原有 Rhino 插件、RhinoAI 适配、Agent 循环、OpenBIM 副本与离线 IFC 运行时已移除。需要 **Node.js 20 或更高版本**，无第三方运行时依赖，无安装生命周期钩子，采用 MIT 许可证。

## Two-step installation / 两步安装

1. In Rhino **PackageManager**, install the Yak package **miki-rhino**, then restart Rhino. Alternatively, install the matching package from [MikiRhino Releases](https://github.com/mikidaren/MikiRhino/releases). Open a `.3dm` document.

   在 Rhino **PackageManager** 搜索并安装 **miki-rhino**，或从上述 Releases 安装对应 `.yak`，重启 Rhino 并打开文档。

2. Install **Magpie-Rhino** from Magpie's plugin marketplace, or run `magpie plugin add ./Magpie-Rhino` from the repository root. Connect a model or custom route group on Magpie's Agents page, then open the **MikiRhino** panel in Rhino.

   从 Magpie 插件市场安装 **Magpie-Rhino**，或在仓库根目录执行上述本地安装命令。在 Agents 页面连接模型或自定义路由组，再打开 Rhino 的 **MikiRhino** 面板。

The former `RhinoAI` panel and `_MCPStart` command are no longer needed. To use MikiRhino's 70 native MCP tools from an external client, start the bridge with **MikiRhinoMcpStart** or enable **Auto-start MCP bridge** in MikiRhino Settings. Use the running server's `tools/list` response for the current tool inventory and exact input schemas.

无需旧版 `RhinoAI` 面板或 `_MCPStart`。如需从外部 MCP 客户端调用 MikiRhino 的 70 个原生工具，请运行 **MikiRhinoMcpStart**，或在设置中开启**自动启动 MCP 桥接**。实际工具清单及输入格式以当前服务端的 `tools/list` 为准。

## Gateway configuration / 网关配置

Magpie writes the connection to `~/.config/miki-rhino/magpie-connection.json`. The Agent's model field is `model`. Model and custom group IDs, including `provider/model/x`, `group/smart-split` and `auto/balanced`, are passed through unchanged.

`connect({ gateway, model })` validates nonempty string URL, key and model ID. It returns `{ baseUrl, gatewayUrl, apiKey }`; Magpie persists the exact selected model ID using the Agent's `model` mapping. An explicit `gateway.v1` takes precedence. Otherwise the normalized gateway root gets `/v1` appended, preserving an existing `/v1` suffix and custom path prefix. Trailing slashes are removed. Gateway base URLs must be HTTP(S), with no user information, query, fragment, backslash or control character.

Magpie 将连接写入 `~/.config/miki-rhino/magpie-connection.json`，并按 Agent 的 `model` 字段映射原样保存所选模型或组 ID。`connect()` 优先使用明确提供的 `gateway.v1`；否则在规范化网关地址后补齐 `/v1`，保留已有后缀与路径前缀。地址仅接受不含用户信息、查询、片段、反斜杠和控制字符的 HTTP(S) 基础 URL。返回值保留规范化的 `gatewayUrl` 及原始 `apiKey`。

## CLI and doctor / 命令行与自检

After installing this package with npm, the executable is `miki-rhino-mcp`. From a checkout, run the script through Node:

通过 npm 安装本包后可使用 `miki-rhino-mcp`；在源码目录中也可直接运行：

```sh
node ./Magpie-Rhino/mcp-stdio-proxy.mjs --doctor
node ./Magpie-Rhino/mcp-stdio-proxy.mjs --doctor --en --json
node ./Magpie-Rhino/mcp-stdio-proxy.mjs --doctor --zh
```

With no arguments the executable is an MCP Stdio server using newline-delimited JSON-RPC. It forwards initialization, tool schemas, calls and cancellation to the local MikiRhino MCP bridge. Standard output carries protocol messages only. EOF, SIGINT and SIGTERM close the HTTP session.

`--doctor [--en|--zh] [--json]` performs one read-only diagnostic: secure discovery, initialize, initialized notification, all tool-list pages, then DELETE. It reports Rhino version, active document and total tool count. Exit status is zero for a successful diagnosis and nonzero for a failed diagnosis or invalid invocation.

不带参数时，程序作为逐行 JSON-RPC 的 MCP Stdio 服务端，转发握手、工具清单、调用与取消请求。标准输出只用于协议消息；输入关闭或收到 SIGINT/SIGTERM 时会关闭 HTTP 会话。自检只读取连接状态并枚举工具，随后发送 DELETE，输出 Rhino 版本、当前文档和工具总数。自检成功退出码为零，失败或参数错误为非零。

The explicit advanced option `--discovery-path /absolute/local/path/mcp-bridge.json` selects a local descriptor file. It never accepts a remote URL and never weakens validation. Normal usage needs no path override.

高级选项 `--discovery-path /绝对本地路径/mcp-bridge.json` 可显式指定发现文件，仍执行全部安全检查，不接受外部 URL。正常使用无需覆盖路径。

## Library API / 库接口

```js
import { MikiRhinoBridgeClient } from '@magpie-community/agent-rhino9-ai/bridge';

const client = new MikiRhinoBridgeClient({ timeoutMs: 10_000, locale: 'en' });
try {
  await client.initialize(); // Also sends notifications/initialized.
  const { tools, nextCursor } = await client.listTools();
  // Follow nextCursor with client.listTools({ cursor: nextCursor }) when present.
  // Read the advertised schema before calling a tool.
  const result = await client.callTool('get_scene_summary', {});
  // Respect result.isError and the native approval outcome.
} finally {
  await client.close();
}
```

| Export / 导出 | Behavior / 用途 |
| --- | --- |
| `discoverMikiRhinoBridge(options)` | Synchronously validates the descriptor, permissions, endpoint and PID. / 同步验证发现文件、权限、端点与 PID。 |
| `MikiRhinoBridgeClient` | Native Streamable HTTP MCP client for protocol `2025-03-26`. / 原生 Streamable HTTP MCP 客户端。 |
| `diagnoseBridgeStatus(options)` | Returns a sanitized bilingual diagnostic report and closes its session. / 返回脱敏的双语诊断，并关闭诊断会话。 |
| `MikiBridgeError` | Structured, sanitized error with an actionable diagnosis. / 结构化脱敏错误及修复建议。 |
| `redactBridgeSecrets(text, tokenOrTokens)` | Removes bearer values and Authorization credentials from text. / 清除文本中的令牌与认证信息。 |

Public connection options include `discoveryPath`, `timeoutMs` and `locale` (`en` or `zh-CN`). Discovery's platform/path and ACL/PID checker injection points are intended for native integrations and tests. The CLI always uses the production validators. A call can receive `{ signal }` as its third argument; abort sends `notifications/cancelled` with the corresponding native request ID.

常用连接选项为 `discoveryPath`、`timeoutMs` 和 `locale`（`en` / `zh-CN`）。平台、路径以及 ACL/PID 检查器注入接口用于本机集成和测试，CLI 始终使用正式校验器。工具调用的第三个参数可传入 `{ signal }`；取消时会向原生服务发送包含对应请求 ID 的 MCP 取消通知。

## Discovery and recovery / 发现与恢复

| Platform / 平台 | Discovery file / 发现文件 |
| --- | --- |
| Windows | `%APPDATA%\MikiRhino\mcp-bridge.json` |
| macOS / Linux | `~/.config/miki-rhino/mcp-bridge.json` |

These are client discovery paths; native MikiRhino distributions follow [Releases](https://github.com/mikidaren/MikiRhino/releases). The Magpie model-connection file is separate from the MCP descriptor. Only the native bridge client reads the descriptor's token.

以上为客户端发现路径，原生 MikiRhino 的发布平台以 Releases 为准。Magpie 模型连接文件与 MCP 发现文件独立；发现文件中的令牌仅由本机桥接客户端读取。

| Code | English action | 中文操作 |
| --- | --- | --- |
| `MIKIRHINO_NOT_INSTALLED` | Install `miki-rhino` via Rhino PackageManager or Releases and restart Rhino. | 安装 MikiRhino 并重启 Rhino。 |
| `RHINO_NOT_RUNNING_OR_NO_DOCUMENT` | Start Rhino 8.20+ / Rhino 9 and open a `.3dm` document. | 启动 Rhino 并打开文档。 |
| `BRIDGE_NOT_STARTED` | Run `MikiRhinoMcpStart` or enable auto-start in MikiRhino Settings. | 运行桥接启动命令或开启自动启动。 |
| `BRIDGE_SECURITY_OR_HANDSHAKE_ERROR` | Stop and restart the MikiRhino MCP bridge, then diagnose again. | 在 Rhino 停止并重启 MCP 桥接，再次自检。 |

Directory absence is an installation hint; a configuration directory alone does not prove that Rhino is running. A stale PID or no-document descriptor yields the launch/open-document action. If a descriptor is missing but the configuration directory exists, start the bridge.

未发现目录时提示安装；仅有配置目录不足以判断 Rhino 是否运行。过期 PID 或无文档的发现信息会触发启动/打开文档提示；目录存在但缺少发现文件时，提示启动桥接。

On HTTP 401/403/404, read operations rediscover and reinitialize at most once. **A failed tool call is never automatically replayed**, including after a transport timeout or disconnect. Its structured error asks for an explicit decision and reports whether a replacement session was prepared. Inspect the active document and actual geometry before retrying. The newly prepared session may belong to a different document.

HTTP 401/403/404 发生时，读取操作最多重新发现并握手一次。**工具调用在认证错误、超时或断线后均不自动重发**，结构化错误会要求明确判断，并报告新会话是否已准备好。请先核对活动文档和实际几何结果；新会话可能已绑定另一个文档。

## Security boundary / 安全边界

All path components are checked; symlinks, junctions and reparse points are rejected. The descriptor is capped at 64 KiB, has a closed Schema v1 with no duplicate keys, and must belong to the current account. Unix denies group/other access; Windows validates a protected ACL limited to the current user and optionally SYSTEM. Unverifiable ACLs fail closed.

Requests use Node's direct HTTP transport to an exact literal loopback endpoint, with bounded response size and deadline. Proxy environment variables, cookies and redirects are ignored or rejected. The client verifies the negotiated protocol and server name before forwarding tools. Tokens are excluded from errors, diagnostic output, JSON serialization and Stdio messages.

MikiRhino remains responsible for its **SafetyGate**, modeless approval, explicit document identity and Undo transactions. This package cannot bypass those checks and does not carry its own geometry engine. Stop and restart the native bridge to repair discovery permissions; never paste a Bearer Token into Magpie, chat or a model prompt.

逐级路径检查会拒绝符号链接、Junction 与 Reparse Point。发现文件上限为 64 KiB，采用禁止未知键和重复键的 Schema v1；Unix 检查当前用户所有权及组/其他用户权限，Windows 检查仅当前用户及可选 SYSTEM 可访问的受保护 ACL，无法核验即拒绝连接。

请求直接连接精确的本机环回端点，并限制响应大小与耗时；不跟随重定向，不使用代理环境变量或 Cookie。客户端验证协议版本与服务名称后才转发工具，错误、诊断、JSON 序列化和 Stdio 输出均执行令牌脱敏。

原生 **SafetyGate**、非模态审批、文档身份与撤销事务继续由 MikiRhino 执行。本包不提供绕过路径，也不内置几何引擎。权限异常时在 Rhino 重启桥接即可，无需把 Bearer Token 粘贴到 Magpie、聊天或模型提示中。

## Verification / 验证

From the repository root / 在仓库根目录：

```sh
node --test tests/*.test.mjs
npm pack ./Magpie-Rhino --dry-run
```

CI uses Node 22 on Ubuntu and Windows; the Windows job executes actual ACL checks. Native Rhino 8/9 startup, document switching during pending approval and live Magpie Gateway model selection require a real Rhino smoke test before release.

CI 在 Ubuntu 与 Windows 使用 Node 22，并在 Windows 执行真实 ACL 校验。发布前需在 Rhino 8/9 真机联调启动、待审批时切换文档，以及实际 Magpie Gateway 模型选择。

Contract / 契约：[MAGPIE-BRIDGE.md](https://github.com/mikidaren/MikiRhino/blob/main/docs/architecture/MAGPIE-BRIDGE.md). License / 许可证：[MIT](LICENSE).
