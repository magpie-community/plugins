# magpie-t3code-hub

把 [Magpie](https://usemagpie.ai) 的额度数据以 CLIProxyAPI Hub 的形式提供给 T3 Code，让 T3 Code 的额度页显示 Magpie 里所有账号的用量。

## 中文说明

**用法**

1. 安装插件：`magpie plugin add /插件所在的绝对路径`，装好后在 Magpie 里打开它。插件启动后会在 `127.0.0.1:4319` 监听，并**自动写入本机 T3 Code 配置**（`~/.t3/userdata/settings.json`，兼容 `$T3CODE_HOME`），T3 Code 会自动热加载，无需手动配置。
2. 如需远程接入或手动配置：打开 Magpie **设置 → 插件 → T3 Code Hub** 面板（或运行 `bun run token`）复制地址与 key，在 T3 Code **Settings → Providers → Usage providers** 中选择：
   - **`+ Add hub`（默认，原生进度条风格）**：Hub URL 填 `http://127.0.0.1:4319`，Management key 填面板里的 key。
   - **`+ Add HTTP source`（通用 JSON 列表）**：Endpoint URL 填 `http://127.0.0.1:4319/v1/hub/quotas`，Bearer token 填同一个 key。

**显示效果**

- Claude Code、Codex 账号按 T3 原生方式显示：Session、Weekly 进度条。
- Cursor、Qoder、WorkBuddy 等其他供应商，放在 Claude 组里单独一列 “Magpie”。普通账号一行 `Weekly · <供应商>`，显示用量最高的窗口；Antigravity 这类同时有 5 小时 / 7 天额度的账号会按池分别显示，例如 `Weekly · Antigravity · <账号> · Gemini · 5 hours` 和 `... · Gemini · 7 days`。T3 只认 Claude、Codex 两类账号，`Weekly ·` 前缀是 T3 自己加的。
- Claude 的 Weekly 还会在 “Magpie” 列多一条 `Weekly · Claude Code` 兜底：T3 按 `driver + email` 合并账号时可能整份覆盖 hub 的窗口，这条不参与合并的行保证周额度始终可见。
- 在 Magpie 里显示为“中间件 + 请求 Hook + 面板”，不改动任何请求。

**排查**：`bun run verify` 会按 T3 的请求顺序把 hub 跑一遍；完整文档从 [docs/index.md](docs/index.md) 开始（中文）。

## English

A Magpie gateway-middleware plugin that exposes [Magpie](https://usemagpie.ai)'s quota data as a
CLIProxyAPI-compatible usage hub for T3 Code.

```
Magpie gateway (:3425) ──GET /v1/magpie/quotas──▶ Magpie plugin host (Bun)
                                                      │
                                                      ▼
                                              T3 Code Hub (:4319)
                                                      ▲
                         GET  v0/management/auth-files │
                         POST v0/management/api-call  │
                                                      │
                                                  T3 Code
```

## Quick start

```bash
# 1. Run the tests
bun test

# 2. Run the hub without Magpie (reads the local Magpie gateway)
bun run dev

# 3. Print the management key T3 Code asks for
bun run token

# 4. Replay T3 Code's exact requests against the hub
bun run verify
```

If `bun` is not on your PATH, add it (`export PATH="$HOME/.real/.bin:$PATH"`)
or call the files directly with your Bun binary.

Then install the package as a Magpie plugin:

```bash
magpie plugin add /absolute/path/to/magpie-t3code-hub
```

Local T3 Code (`~/.t3/userdata/settings.json`, or `$T3CODE_HOME/userdata/settings.json`) is **auto-configured on startup** (`kind: "cliproxy"`), so T3 Code picks up the hub via hot reload without manual setup.

For remote T3 Code or manual setup (**Settings → Providers → Usage providers**):
- **CLIProxyAPI hub (default, native progress-bar UI)**: click **+ Add hub**, enter `http://127.0.0.1:4319` and the management key from Magpie's **Settings → Plugins → T3 Code Hub** panel (or `bun run token`).
- **HTTP source (generic JSON list)**: click **+ Add HTTP source**, enter `http://127.0.0.1:4319/v1/hub/quotas` and the same Bearer token.

The full knowledge base starts at [docs/index.md](docs/index.md).

## Layout

| Path | Purpose |
|---|---|
| `src/hooks.ts` | Magpie entry (`magpie.hooks`, no `main`, so no Provider chip); starts the Bun HTTP listener |
| `src/hub.middleware.js` | No-op gateway middleware so Magpie lists the plugin as middleware |
| `ui/key.*` | Magpie Settings panel showing the hub address and management key (from the plugin's options) |
| `src/hub/server.ts` | CLIProxyAPI management API consumed by T3 Code |
| `src/hub/mapping.ts` | Magpie quotas → CLIProxyAPI accounts and provider-native usage |
| `src/hub/magpie.ts` | Magpie `/v1/magpie/quotas` client with a short cache |
| `src/standalone.ts` | Development/standalone entry |
| `src/cli/` | `token` and `verify` helpers |
| `tests/` | Mapping and HTTP contract tests |
| `docs/` | Architecture, protocols, operations and decisions |
| `.mcp.json` | CodeGraph MCP server configuration |

## Status

Version `1.0.0`. Read [docs/index.md](docs/index.md) for limitations: T3 Code's
CLIProxyAPI adapter only understands `codex` and `claude` accounts, so other
Magpie providers ride on a separate "Magpie" account in the Claude group. A
provider with 5-hour and weekly pools (Antigravity) keeps both windows as
separate rows; the rest keep their tightest window. The account has no email, so
T3 never merges it with its own Claude sign-in (a merge keeps only the newer
copy and would drop the rows).
