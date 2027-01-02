# chatgpt-tunnel-mcp-bridge

magpie 插件：把 **magpie 的 MCP 路由**（`/mcp/magpie/hub`）通过 **OpenAI 官方 ChatGPT 隧道**（`tunnel-client`）暴露给 ChatGPT。

在 magpie 内只需填写 `tunnelId` 和 `openaiApiKey`：magpie 的 MCP 服务器、hub 地址与工具过滤全部自动发现，无需网关密钥，也不需要再手工维护另一份 `local-stdio.yaml`。

## 工作原理

```
ChatGPT ──(OpenAI tunnel)── tunnel-client ──┬── stdio ── bridge.mjs ──────┐
                                  ▲         └── HTTP ── http-mcp.mjs ─────┤──HTTP── magpie /mcp/magpie/hub
                                  │ init / run / doctor                    │ 2025-03-26，本机调用无密钥
                          index.mjs（magpie Bun 插件宿主）                 ▲
                                  │                           可选 PRMD / OAuth challenge
                  magpie.options ←── page/index.html（_magpie/bridge.js）
                                  │                          discoveredServers / bridgeStatus（自动发现与实时连接状态）
                  magpie.page.service → 本地控制台（状态 / 启停 / 日志 / 服务器 / 工具）
```

- 插件入口 `index.mjs` 在 magpie 的 Bun 插件宿主中运行，启动 `127.0.0.1:<port>` 控制台（`magpie.page.service`）。
- 启动隧道时自动写 `tunnel-client` profile：默认 `sample_mcp_stdio_local` + `--mcp-command` 指向 `bridge.mjs`；启用 OAuth 时切到 HTTP 主通道（`sample_mcp_with_dcr`）。
- `bridge.mjs` 是零依赖 stdio MCP server，转发 `tools/list` / `tools/call` 到 magpie hub，保留原始 schema、工具结果与图片内容；支持 `2025-03-26` 协议握手、`Mcp-Session-Id`、`text/event-stream`、工具缓存与断线重连。
- **自动发现**：hub 地址从 `~/.config/magpie/gateway.json` 读取；`initialize.instructions` 给出 magpie「资料库 → MCP」中全部服务器名与简介，`tools/list` 的 `<server>__<tool>` 命名用于统计工具数与按服务器筛选。因为 `bridge.mjs` 在本机调用 hub（`HubVisitor.Away = false`），magpie 不会裁剪任何服务器，**不需要网关密钥**。
- `tunnel-client` 二进制若本机没有，自动从 `openai/tunnel-client` 官方 release 下载（含 `cloudflared`）到 `~/.config/magpie/chatgpt-tunnel-mcp-bridge/bin`。

## 安装与发布

**已发布**：

- npm：`chatgpt-tunnel-mcp-bridge@0.3.8`（`latest`），`https://www.npmjs.com/package/chatgpt-tunnel-mcp-bridge`
- GitHub：`https://github.com/lin-qingying/chatgpt-tunnel-mcp-bridge`（已打 `magpie-plugin` topic）
- 分享链接：`https://usemagpie.ai/p/github/lin-qingying/chatgpt-tunnel-mcp-bridge`、`https://usemagpie.ai/p/chatgpt-tunnel-mcp-bridge`

```bash
magpie plugin add chatgpt-tunnel-mcp-bridge
# 或按仓库代码安装：magpie plugin add github:lin-qingying/chatgpt-tunnel-mcp-bridge
```

magpie 的两个入口条件不同（均**不需要 GitHub Release / tag**；版本判断只看 npm `version` 或默认分支 HEAD commit）：

| 入口 | 判据 | 当前状态 |
|---|---|---|
| 插件页**搜索框** / 「npm 上的插件」 | 搜索 npm：包名/keywords/description 含 `magpie`（旧规则还要求含 `opencode` + `plugin`/`auth`/`provider`）；`keywords` 已含 `magpie`、`magpie-plugin`、`opencode`、`opencode-plugin` | 已发 npm；能否立刻搜到取决于 npm 搜索索引延迟（新包通常几分钟到数小时） |
| 插件 → 发现 → 非官方插件 · GitHub | 公开、非 fork、非 archived 仓库 + `magpie-plugin` topic + 根目录 `package.json` 与可加载入口 | 已打 topic；聚合目录约每半小时刷新，客户端另有约 10 分钟缓存。npm 已发布且 `repository` 指向本仓库后，magpie 会把卡片 spec 改为 npm 包名并从 npm 安装 |

GitHub Release 只在需要按固定 tag（`github:owner/repo#vX.Y.Z`）分发时才有用，不是上架条件。

## 在 magpie 中配置

打开侧边栏 **ChatGPT 隧道桥接**，或「插件 → 已安装 → Options」直接编辑 JSON。字段（全部来自 `magpie.options`）：

| 字段 | 必填 | 说明 |
|---|---|---|
| `tunnelId` | 是 | `tunnel_xxx`，在 [Tunnels 管理页](https://platform.openai.com/settings/organization/tunnels)创建 |
| `openaiApiKey` | 是 | 在 [Runtime API keys](https://platform.openai.com/settings/organization/api-keys) 创建，需 Tunnels Read + Use 权限；启动时作为 `CONTROL_PLANE_API_KEY` 注入 |
| `selectedServers` | 否 | 勾选要暴露的 magpie MCP 服务器名；留空 = 全部自动暴露 |
| `discoveredServers` | 只读 | 控制服务从 hub 自动发现的服务器清单缓存（名称/简介/工具数），供侧边栏页面展示，勿手工编辑 |
| `bridgeStatus` / `bridgeProbeNonce` | 只读 | 控制服务每 5 秒探测并写入的连接状态（hub 连通性、服务器/工具数、隧道运行状态、客户端就绪、检测时间）；侧边栏「重新检测」通过 nonce 触发即时探测 |
| `bridgeControlAction` / `bridgeControlNonce` / `bridgeControlResult` | 只读 | 侧边栏「启动隧道 / 停止隧道」经选项 nonce 通知控制服务执行，并回写执行结果；沙盒页面无需 fetch |
| `onDemand` | 否 | 追加 `?tools=on-demand`，工具多时按需发现 |
| `autoStart` | 否 | 插件加载时自动启动隧道 |
| `port` | 否 | 控制服务端口，默认 `3430` |
| `clientPath` | 否 | 指定 `tunnel-client` 路径；留空自动发现或下载 |
| `runtimePath` | 否 | 运行 `bridge.mjs` 的 `node`/`bun` 路径；留空自动发现（magpie 的 `process.execPath` 是 `magpie.exe`，不能用来执行脚本） |
| `profile` / `controlPlaneBaseUrl` | 否 | `magpie-tunnel` / `https://api.openai.com` |
| `mcpMode` | 否 | `stdio`（默认）或 `http`；只有 HTTP 主通道才支持 ChatGPT MCP 连接器的 OAuth |
| `httpMcpPort` | 否 | HTTP 模式本地 MCP 监听端口，默认 `3431`（仅 `127.0.0.1`） |
| `oauthEnabled` | 否 | 启用 OAuth 发现 / PRMD 元数据，默认 `false` |
| `oauthDiscovery` | 否 | `auto` / `disabled`，透传 `MCP_OAUTH_DISCOVERY` |
| `oauthAuthorizationServer` | OAuth 时填 | PRMD 的 `authorization_servers[0]`；填了才发布 `/mcp/magpie` 风格的 PRMD 与 `WWW-Authenticate` challenge |
| `oauthResource` | 否 | PRMD 的 `resource`，留空用本地 HTTP MCP URL |
| `oauthTrustedOrigins` | 否 | 额外信任的 OAuth 发现来源，透传 `MCP_OAUTH_TRUSTED_ORIGINS`（换行分隔） |
| `oauthForwardOrigins` | 否 | 允许 Harpoon 转发的 HTTPS OAuth 来源，透传 `HARPOON_OAUTH_FORWARD_ORIGINS` |
| `forwardRequestId` | 否 | `mcp` / `mcp,harpoon,oauth` / `none`，透传 `FORWARD_REQUEST_ID` |

侧边栏配置页顶部显示实时**连接状态**（magpie hub 已连接/失败+原因、ChatGPT 隧道运行中/未启动、服务器与工具数、检测时间），支持「重新检测」；服务器清单与连接状态每 3～5 秒自动刷新。填写 Tunnel ID 与 OpenAI Runtime API Key 后直接点底部 **启动隧道 / 停止隧道**（自动保存配置），随后在 ChatGPT → Settings → Connectors 中启用该隧道。勾选要暴露的服务器后点 **保存**，变更会在工具缓存过期后自动生效，无需重启隧道。**日志与诊断**入口才打开本地控制台，提供 `doctor`、日志与当前暴露工具清单。

高级覆盖（一般无需设置）：环境变量 `MAGPIE_TUNNEL_HUB`、`MAGPIE_TUNNEL_SERVERS`、`MAGPIE_TUNNEL_PREFIX`、`MAGPIE_TUNNEL_ALLOW`、`MAGPIE_TUNNEL_DENY`、`MAGPIE_GATEWAY_KEY`。

密钥保存在 magpie `plugins.json` 中本插件条目的 `options` 内（与社区 `notify` 插件的 webhook token 同样的机制）；控制台页面只回显末 4 位，且仅监听 `127.0.0.1` 并校验 Host/Origin。不要把含密钥的配置分享给他人。

## 可选 OAuth（ChatGPT MCP 连接器）

ChatGPT 的 MCP 连接器 OAuth（PRMD → DCR → 浏览器授权 → token 交换）依赖 **Streamable HTTP 主 MCP 通道**；官方 `tunnel-client` 对 stdio 通道明确跳过 HTTP OAuth discovery，也不传递带签名的逐请求 OAuth 身份。因此：

- 默认 `mcpMode: "stdio"`：无需 OAuth，本机直连 magpie hub，无网关密钥。
- 需要 ChatGPT 配置界面走 OAuth 时，设 `mcpMode: "http"` + `oauthEnabled: true` + `oauthAuthorizationServer: "https://<your-idp>"`：插件在本机起 `http-mcp.mjs`，暴露 `/.well-known/oauth-protected-resource/mcp` 与 `401 WWW-Authenticate: Bearer resource_metadata=...`，隧道改用 `sample_mcp_with_dcr`；`oauthTrustedOrigins` / `oauthForwardOrigins` / `forwardRequestId` 透传给 `tunnel-client`。
- 授权服务器（`/.well-known/oauth-authorization-server`、DCR/token 端点）必须由你配置的外部 IdP 提供，本插件不伪造授权端点；到 magpie hub 的上游调用仍为本机无密钥请求。

详见 [tunnel-client OAuth 文档](https://github.com/openai/tunnel-client/blob/main/docs/configuration.md#oauth-discovery-mode)。

## 仓库结构

```
index.mjs              magpie 插件入口（OpenCode v1 工具钩子 + 启动控制服务）
bridge.mjs             tunnel-client 启动的 stdio MCP 桥接命令
src/config.mjs         plugins.json 选项读写、hub 地址发现、--mcp-command 构造
src/hub-client.mjs     Streamable HTTP MCP 客户端与 magpie MCP 服务器自动发现
src/stdio-server.mjs   stdio MCP server，按服务器筛选工具与透传
src/http-mcp.mjs       可选 HTTP MCP 通道，PRMD / OAuth challenge
src/tunnel.mjs         tunnel-client 下载、init/doctor/run/stop、OAuth 透传、日志
src/service.mjs        Bun.serve 控制服务 API
src/ui.mjs             控制台 HTML
page/index.html        magpie 侧边栏配置页（_magpie/bridge.js + magpie.options）
page/app.js            经典脚本，读写插件选项、通过 nonce 启停隧道并跳转控制台
tests/bridge.test.mjs  单元与集成测试
```

## 本地验证

```bash
npm test                 # 13/13：SSE 解析、自动发现、连接状态发布、服务器筛选、OAuth env/PRMD、服务 API、stdio/HTTP 全链路
node bridge.mjs check    # 连通本机 magpie hub 并列出自动发现的服务器与工具数
```
