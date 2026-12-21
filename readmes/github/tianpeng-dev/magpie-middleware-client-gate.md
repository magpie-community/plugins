# magpie-middleware-client-gate

A lightweight [Magpie](https://usemagpie.ai) gateway middleware that restricts requests by client agent before any upstream provider is selected — **Codex-only out of the box**.

按客户端 Agent 限制 Magpie 网关请求的轻量中间件（**默认仅允许 Codex**），在路由到上游账号之前直接拦截，支持跨跳 `caller` 识别及协议/模型/路径作用域过滤。

## Features / 功能特性

- **Codex-only by default**：安装即生效，默认仅放行 `codex`（不区分大小写），其余客户端直接返回 `403`。
- **Caller-aware multi-hop support**：优先读取 `ctx.caller.agent`，兼容远端另一台 Magpie 转发过来的 Codex 请求，避免误判为 `magpie`。
- **Scoped rules**：可按 `protocols`、`models`（精确 / `*` 通配 / `/regex/`）、`paths` 限制作用域。
- **Allowlist + Denylist**：支持 `allowAgents`、`denyAgents`（黑名单优先）、`allowUnknown`、`allowDirectMagpie`。
- **Zero overhead / byte-preserving**：单文件零依赖，运行在 Magpie 网关进程内（`moejs`）；放行时返回 `undefined`，不修改原始请求体。

## Install / 安装

```sh
magpie plugin add github:tianpeng-dev/magpie-middleware-client-gate
```

Or install from **Magpie › Plugins › Discover** (tagged with `magpie-plugin`, listed under unofficial GitHub repositories).

## Options / 配置项

Edit under **Plugins › Installed › Options**, or via CLI:

```sh
magpie plugin options client-gate '{"allowAgents":["codex"],"models":["codex/*","gpt-*"]}'
```

| Option | Default | Description |
| --- | --- | --- |
| `allowAgents` | `["codex"]` | 允许的客户端 Agent ID 列表（不区分大小写，支持 `*` 通配和 `/regex/`）。设为 `[]` 表示不启用白名单（仅按 `denyAgents` 拦截）。 |
| `denyAgents` | `[]` | 禁止的客户端 Agent ID 列表，优先级高于 `allowAgents`。 |
| `useCaller` | `true` | 是否优先使用 `ctx.caller.agent` 识别多跳转发前的真实客户端。 |
| `allowDirectMagpie` | `false` | 当 `useCaller: true` 且 `ctx.agent === "magpie"` 但没有 `caller` 信息时是否放行。 |
| `allowUnknown` | `false` | 是否放行未识别客户端（空值或 `other`）。 |
| `protocols` | `[]` | 仅对指定协议生效（如 `["responses"]`），为空表示全部协议。 |
| `models` | `[]` | 仅对匹配模型生效（支持精确、`*` 通配、`/regex/`），为空表示全部模型。 |
| `paths` | `[]` | 仅对匹配路径生效（如 `["/v1/responses*"]`），为空表示全部路径。 |
| `status` | `403` | 拒绝时返回的 HTTP 状态码（`400`–`599`）。 |
| `message` | `""` | 自定义错误文案，支持占位符 `{agent}`、`{direct}`、`{caller}`、`{allowed}`、`{protocol}`、`{model}`、`{path}`。 |

## Recipes / 常用配置示例

**1. 仅限制 `codex/*` 与 `gpt-*` 模型只允许 Codex 调用（其他模型不受影响）**

```json
{
  "allowAgents": ["codex"],
  "models": ["codex/*", "gpt-*"]
}
```

**2. 仅限制 `/v1/responses` 协议只允许 Codex 调用**

```json
{
  "allowAgents": ["codex"],
  "protocols": ["responses"]
}
```

**3. 放行多个指定客户端**

```json
{
  "allowAgents": ["codex", "claude-code"]
}
```

**4. 黑名单模式（只封指定客户端）**

```json
{
  "allowAgents": [],
  "denyAgents": ["cursor"]
}
```

## Notes & Limitations / 说明与限制

- **Not a cryptographic lock**: `ctx.agent` / `ctx.caller` are derived by Magpie from client headers (such as `User-Agent`) and key metadata. A determined caller spoofing headers can bypass agent-based gating.
- **Per-Gateway-Key rules**: Magpie's synchronous JS middleware (`ctx.reject`) does not currently expose the caller's Gateway Key ID/name (`ctx.key` is only passed to async Bun hooks, which cannot reject requests). Therefore rules apply gateway-wide (or scoped by protocol/model/path).
- **Safe regex handling**: An invalid `/regex/` pattern is skipped silently instead of throwing and breaking requests.

## Local Test / 本地测试

```sh
npm test
```

## License

MIT
