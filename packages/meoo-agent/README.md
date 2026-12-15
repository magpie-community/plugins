# Meoo Agent (秒悟 Meoo Agent) for magpie and OpenCode

Unofficial provider for **Meoo (秒悟, meoo.com)** that uses a pasted **Meoo API key** (`meoo_ak_…`) and Meoo's **Agent OpenAPI** (not the OpenAI-compatible gateway).

- Provider id: `meoo-agent`
- Magpie model ids: `meoo-agent/<model>` (for example `meoo-agent/qwen3.8-flash`)
- Display name: 秒悟 Meoo Agent
- Sign-in: an API key from meoo.com → 设置 → API 密钥

## How it differs from 秒悟 Meoo (`@magpie-community/opencode-meoo-auth`)

Both packages use one Meoo account's own allowance. This package is the API-key-only, Agent-OpenAPI alternative to the existing 秒悟 Meoo plugin, which signs in with a Meoo account, uses project service AKs and talks to Meoo's OpenAI-compatible gateway.

- **Sign-in**: only a pasted `meoo_ak_…` personal API key. No OAuth, device flow or browser sign-in is needed. A web `Cookie` header can optionally be bound once so Magpie can press the daily login gift.
- **Endpoint**: `POST /open/v1/projects/{id}/agent/runs` on Meoo's Agent OpenAPI (SSE), not Meoo's OpenAI-compatible gateway.
- **Chat is text-only**: the app-building Agent is placed in a private project with a "通用对话模型" role and flattened chat messages. **No tool calls** are returned; it suits questions and writing, not an agent that needs function calling. Model metadata is `tool_call: false`.
- **Dedicated project**: on first use the plugin creates (or reuses, via its own state file) a project named `Magpie Agent 网关` for the account. Meoo may rename it after a chat; the plugin tracks its `url_id` in `meoo-agent-state.json` in Magpie's config folder, never by name. It never touches your other Meoo projects.
- **Free plan filter**: Meoo's `capabilities` lists 11 models but Free accounts get `403 当前模型不可用` on six paid ones. The plugin reads `planCode` from Meoo's entitlement API and on Free shows only `auto`, `qwen3.8-flash`, `deepseek-v4.1-flash-1017`, `MiniMax/MiniMax-M3.1-Flash` and `bigmodel/glm-5.3-flash`.
- **Run queue**: one Meoo project allows one active Run at a time. Requests for one account are queued (FIFO), with a short retry on `409 run_conflict`, so competitor requests such as Magpie's "test models" do not collide.
- **Check-in**: daily login credits are granted by `GET /api/mc/entitlement/init`, which accepts only a web session Cookie. Bind the Cookie once with the second login method; Magpie's `auth.checkin` then calls it once a day (and reports `claimed`/`done` honestly). The Cookie is good for about a month; when it expires, sign in to meoo.com again and rebind.

## Install

```sh
magpie plugin add @magpie-community/opencode-meoo-agent-auth
magpie plugin login meoo-agent
```

`plugin login meoo-agent` asks for a **Meoo API key** (`meoo_ak_…`). Create one at meoo.com → 设置 → API 密钥; the recommended scopes are `project.read`, `project.write`, `agent.run`, `agent.read`. The key is stored by Magpie in `plugin-auth.json`; this plugin keeps no separate copy of it.

Then pick a `meoo-agent/<model>` in Magpie's Agents page, or call the gateway with that model id.

After sign-in:

```sh
magpie plugin                            # list plugins and model counts
magpie provider test meoo-agent          # one small chat request
magpie quota meoo-agent                  # points card and daily-login status
```

## Points, limits and storage

- **Points**: `auth.usage` reads `GET /open/v1/cli-compat/account/points` and `.../entitlement` with the API key: balance, the subscription and login-points grants, and the daily-login quota. Requests consume the account's own points; this plugin sets no prices and cannot buy points.
- **Daily login gift (500 points)**: optional. Run `magpie plugin login meoo-agent`, choose **绑定网页 Cookie（每日签到）**, and paste the whole `Cookie` header of a request to meoo.com (it must contain `oneday_sid` and `login_oneday_ticket`). The Cookie is saved in that account's metadata. With it, `auth.checkin` calls `GET /api/mc/entitlement/init` using the Cookie (never a Bearer key) and returns `claimed` with the credited amount, `done` when already granted today, or `failed` when the session expired. Without a Cookie it returns `ineligible` and says how to bind. The daily gift also arrives on its own when you open meoo.com in a browser; using the browser may rotate the web session so the bound Cookie can stop working.
- **State**: `meoo-agent-state.json` in Magpie's config folder maps a SHA-256 prefix of the API key to the dedicated project's `url_id`. Keep it and the project; deleting the project makes the plugin create a new one. It never stores the key there.
- **Limits**: the whole `messages` list is flattened into one Agent message (100,000 characters max; excess is trimmed in the middle). Images/files become a text placeholder. A Run that asks for human input (`run.input_required`) is reported as an error rather than guessed. Streaming and non-streaming Chat Completions are both supported.

## Development

```sh
node --test test/*.test.mjs
```

`index.mjs` is the implementation (no runtime dependencies, Bun-compatible). `opencode.mjs` is the OpenCode 1.x / Magpie entry; `opencode2.mjs` is the shared OpenCode 2.x adapter (identical to `scripts/opencode2.mjs` in the repository).

## License

MIT
