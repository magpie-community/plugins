# opencode-vercel-token-pass-auth

Magpie and OpenCode provider plugin for **Vercel Token Pass** (`vercel-token-pass`).

## Features

- **Official `/v1/credits` usage tracking**: reads `GET https://ai-gateway.vercel.sh/v1/credits` to display:
  - **5-hour fixed window** (`token_pass.window.used` / `token_pass.window.limit`, reset countdown) on the $5/mo Token Pass plan
  - **Monthly Token Pass allowance** (`token_pass.granted` / `token_pass.remaining`, reset countdown) for both Token Pass ($5/mo) and Token Pass Plus ($20/mo)
  - **AI Gateway credits** balance as an informational aside when present
- **OpenResponses (`/v1/responses`) wire protocol**: routes all 8 official Token Pass featured models via `@ai-sdk/openai` (`POST /v1/responses`) instead of `/v1/chat/completions`, with per-model reasoning effort variants (`low` / `medium` / `high` / `xhigh` / `max`) and live metadata enrichment from `GET /v1/models`.
- **Strict Token Pass routing by default**: injects `providerOptions.gateway.only = ["token-pass"]` so standard AI Gateway keys never silently fall back to paid AI Gateway credit balance on 5h/monthly exhaustion or upstream errors. Toggle **Allow fallback to AI Gateway credits** in Magpie if you want automatic failover.
- **Featured models only** (no `-fast` variants that bill outside Token Pass):
  - `moonshotai/kimi-k3`
  - `moonshotai/kimi-k3.1-pro`
  - `zai/glm-5.3`
  - `zai/glm-5.3-flash`
  - `deepseek/deepseek-v4.1-flash`
  - `deepseek/deepseek-v4.1-flash-1017`
  - `deepseek/deepseek-v4.1-flash-1214`
  - `amazon/ergo-1.0`

## Install in Magpie

```bash
magpie plugin add /path/to/opencode-vercel-token-pass-auth
magpie plugin login vercel-token-pass
magpie quota vercel-token-pass
```

Both **Token Pass-scoped API keys** (`vercel ai-gateway api-keys create --token-pass`) and **standard Vercel AI Gateway API keys** (`vck_…`) are supported.
