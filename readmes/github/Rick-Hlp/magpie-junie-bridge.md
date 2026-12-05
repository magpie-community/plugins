# magpie-junie-bridge

[English](README.md) | [简体中文](README.zh-CN.md)

A zero-dependency JetBrains Junie bridge for both **Magpie** and **standalone local multi-protocol HTTP clients**, with full support for the **free tier (`junie-lite`)** and **paid JetBrains AI subscriptions**.

## Free tier and paid plans

| Plan tier | License codes | Available models | Quota display |
|---|---|---|---|
| Free tier (no paid subscription required) | `GZL` (Grazie Lite), `AIF` (AI Free) | `junie-lite` (routed to `gpt-6-luna` via free-tier headers) | Detected automatically as `Grazie Lite` / `Free tier (junie-lite)` |
| Paid plans (AI Pro, AI Ultimate, AI Enterprise, Trial, Junie EAP) | `AIP`, `AIPU`, `AIE`, `TRIAL`, `JUNP` | Dynamically discovered paid models from OpenAI, Anthropic, Google, and xAI Grok, plus `junie-lite` | Real license tier and live `credits` balance |

Unlike bridges that force `X-Forced-License-Free: 2` on every request, `magpie-junie-bridge` separates paid and free headers per model:

- Paid models send `X-Accept-Release-License: true` and `X-Accept-EAP-License: true` to use your active JetBrains AI subscription and credits.
- `junie-lite` always sends free-tier headers (`X-Forced-License-Free: 2`, `X-Accept-Release-License: false`, `X-Accept-EAP-License: false`) and strips unsupported sampling parameters (`temperature`, `top_p`, `stop`).
- Status checks (`/auth/test`) query the paid license first and automatically fall back to a free-tier probe when no paid subscription is active, so both free and paid accounts work without manual switches.

## Usage modes

### 1. Magpie provider plugin

Install directly from GitHub:

```bash
magpie plugin add github:Rick-Hlp/magpie-junie-bridge
```

If you previously installed `magpie-junie-auth`, disable or remove it first because both plugins register the `junie` provider ID:

```bash
magpie plugin off magpie-junie-auth
# or
magpie plugin rm magpie-junie-auth
```

Sign in through Magpie (`magpie plugin login junie` or the Magpie desktop UI) using any of four methods:

1. Import from local Junie CLI Keychain (macOS, read-only).
2. Browser PKCE OAuth with a JetBrains account (cross-platform).
3. Junie API key (`perm-*`).
4. Refresh token (`oW66...` / `fHx...`).

Behavior in Magpie:

- **Dynamic per-request model routing.** Magpie forwards each request strictly according to the requested model ID (`junie/<model-id>`) rather than locking the provider to one model.
- **Native vendor protocols.** Discovered models are registered with their native AI SDK adapter (`@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google`).
- **Live usage and credits.** Paid accounts show the active plan name (`AI Pro`, `AI Ultimate`, `AI Enterprise`, etc.) and real-time remaining credits; free accounts show `Grazie Lite` without false subscription errors.

### 2. Connecting Mira (Mirasim), Claude Code, Codex, and other clients via Magpie

Once `magpie-junie-bridge` is active in Magpie, downstream harnesses can consume every `junie/*` model through Magpie's unified local gateway (default `http://127.0.0.1:3425`):

- **Mira (Mirasim).** With `magpie-mirasim` (`github:SammySnake-d/magpie-mirasim-harness-bridge`) enabled in Magpie, discovered `junie/*` models sync into Mira automatically. Select any model directly in Mira sessions or assistant settings.
- **Claude Code via Magpie.** Use Magpie's Claude integration (`magpie claude <model>`) or point `ANTHROPIC_BASE_URL` to your Magpie gateway. You can pass `--model junie/claude-sonnet-5-5`, `--model junie/gpt-6.2-sol`, `--model junie/gemini-3.8-flash`, `--model junie/grok-4.7`, or `--model junie/junie-lite`, and switch models dynamically inside a session with `/model`.
- **Codex / OpenCode / OpenAI-compatible clients via Magpie.** Point the client's base URL to Magpie's `/v1` endpoint and request `junie/<model-id>`. Magpie routes each request to the matching Junie upstream vendor.

### 3. Standalone local multi-protocol HTTP gateway

Clone the repository and run the CLI directly with Node.js >= 20 or Bun (no `npm install` required because there are zero third-party runtime dependencies):

```bash
git clone https://github.com/Rick-Hlp/magpie-junie-bridge.git
cd magpie-junie-bridge

# Check active JetBrains license tier and live credits balance
node ./bin/junie-bridge.mjs --status

# List all dynamically discovered paid models + junie-lite
node ./bin/junie-bridge.mjs --models

# Start the local multi-protocol HTTP gateway on 127.0.0.1:4141
node ./bin/junie-bridge.mjs --port 4141
```

Optional local API key protection:

```bash
JUNIE_BRIDGE_KEY="your-local-secret" node ./bin/junie-bridge.mjs --port 4141
```

When `JUNIE_BRIDGE_KEY` (or `--key`) is set, all endpoints except `GET /health` require the key via `Authorization: Bearer <key>`, `x-api-key`, `x-goog-api-key`, or `?key=<key>`.

#### CLI options

```text
--host <host>      Listen address (default: 127.0.0.1, env: HOST)
--port <port>      Listen port (default: 4141, env: PORT)
--proxy <url|off>  Upstream HTTP proxy URL or "off" for direct connection
--key <secret>     Optional gateway access key (env: JUNIE_BRIDGE_KEY)
--status           Print current license tier and remaining credits, then exit
--models           Fetch dynamic model list across all vendors + junie-lite, then exit
-h, --help         Show help message
```

#### Exposed endpoints

| Endpoint | Purpose |
|---|---|
| `GET /health` | Health check without leaking credentials |
| `GET /status` | Account summary, license tier, and live credits balance |
| `GET /v1/models` (alias `/models`) | OpenAI-format model list (append `?refresh=1` to bypass the 10-minute cache) |
| `POST /v1/chat/completions` (alias `/chat/completions`) | Unified OpenAI Chat Completions bridged across OpenAI, Anthropic, Google, Grok, and `junie-lite` (SSE streaming, tool calls, reasoning, images) |
| `POST /v1/responses` (alias `/responses`) | Native OpenAI Responses API for OpenAI, Grok, and `junie-lite` |
| `POST /v1/messages` (alias `/messages`) | Native Anthropic Messages passthrough (also supports `/v1/messages/count_tokens` and `/messages/count_tokens`) |
| `POST /v1beta/models/:model:generateContent` | Native Gemini passthrough (also supports `:streamGenerateContent`, `:countTokens`, and `/v1beta1/...` paths) |

#### Direct client examples (standalone gateway)

```bash
# 1. Claude Code via Anthropic Messages protocol
ANTHROPIC_BASE_URL="http://127.0.0.1:4141" \
ANTHROPIC_AUTH_TOKEN="local" \
claude --model claude-sonnet-5-5

# 2. Codex / OpenAI SDK via Responses or Chat Completions
OPENAI_BASE_URL="http://127.0.0.1:4141/v1" \
OPENAI_API_KEY="local" \
codex -m gpt-6.1-terra

# 3. Quick verification with curl (paid model or free junie-lite)
curl -s http://127.0.0.1:4141/status
curl -s http://127.0.0.1:4141/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"junie-lite","messages":[{"role":"user","content":"ping"}],"max_tokens":32}'
```

## Prerequisites and configuration

### Runtime

- Node.js >= 20.0.0 (Node.js 22+ recommended) or Bun.
- Zero external runtime dependencies.

### Credentials

- **Magpie plugin mode.** Works on macOS, Linux, and Windows via Browser PKCE OAuth, `perm-*` API keys, or Refresh tokens. On macOS, you can also import an existing local `junie` CLI sign-in directly from macOS Keychain (`junie-cli` service, read-only).
- **Standalone CLI / gateway mode.** Reads local `junie` CLI credentials from macOS Keychain (`security find-generic-password -s junie-cli`) and handles automatic single-flight OAuth token refresh. Sign in once with the official `junie` CLI before starting the standalone gateway.

### Proxy configuration

Connections go **direct by default** when no proxy variable is set. If your network requires an upstream HTTP/HTTPS proxy (for example in regions where JetBrains AI endpoints return HTTP 403 on direct access), proxy resolution follows this precedence order:

1. Explicit CLI flag (`--proxy http://127.0.0.1:8080`) or Magpie plugin option (`options.proxy`).
2. `JUNIE_BRIDGE_PROXY`
3. `JUNIE_REQUEST_PROXY`
4. `JUNIE_PROXY`
5. `MAGPIE_HTTPS_PROXY` / `MAGPIE_HTTP_PROXY` / `MAGPIE_ALL_PROXY` (uppercase or lowercase, passed automatically by Magpie from your system proxy).
6. `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` (uppercase or lowercase).
7. Direct connection.

Pass `--proxy off` or set `JUNIE_BRIDGE_PROXY=off` (also accepts `none`, `direct`, or `false`) to force direct connections even when shell proxy variables exist. Loopback targets (`localhost`, `127.0.0.1`, `::1`) always bypass proxies.

## Testing

```bash
npm test
```

## FAQ

**Upstream returns HTTP 403.**
JetBrains AI endpoints enforce regional restrictions. Set `HTTPS_PROXY` or `JUNIE_BRIDGE_PROXY` to an HTTP proxy in a supported region, or enable system proxy in Magpie.

**I am on a free account and paid models fail with 402 or 403.**
Free accounts without a paid JetBrains AI subscription can call `junie-lite`. Paid models (`claude-*`, `gpt-*`, `gemini-*`, `grok-*`) require an active JetBrains AI Pro, AI Ultimate, AI Enterprise, Trial, or Junie EAP license with remaining credits.

**Token refresh fails with `invalid_grant` or HTTP 401.**
Your JetBrains OAuth refresh token has expired or been revoked. Re-authenticate via `magpie plugin login junie` (plugin mode) or re-run `junie` CLI login (standalone mode).

**Plugin conflicts with `magpie-junie-auth`.**
Both plugins register provider ID `junie`. Keep only one enabled in Magpie (`magpie plugin off magpie-junie-auth`).

## Disclaimer

This is an unofficial community bridge and is not affiliated with, endorsed by, or supported by JetBrains. Use of JetBrains AI / Junie services is subject to JetBrains Terms of Service, license entitlements, and regional availability.

## License

[MIT](LICENSE)
