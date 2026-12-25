<p align="center">
  <img src="icon.png" alt="magpie-genspark-web icon" width="96" height="96">
</p>

<h1 align="center">magpie-genspark-web</h1>

<p align="center">Genspark's web chat (<code>ai_chat</code>) as a Magpie / OpenCode provider, driven by a logged-in <code>session_id</code> cookie from www.genspark.ai.</p>

This plugin calls the same private endpoint the Genspark website's chat uses, `POST /api/agent/ask_proxy`, with the session cookie of a Free (or paid) Genspark account. It is not Genspark's developer API: a `gsk-` API key / `llm_proxy` route stays blocked on the Free plan with `free_plan_block`, while web chat works with the account's daily credits.

## Features

- **One model**: `genspark-web/ai_chat`. On a Free account every `ai_chat` turn is answered by `claude-sonnet-5-5` regardless of the model name requested, so the plugin exposes just this row. Tool calls are not requested (`toolcall: false`); system/user/assistant history is forwarded each turn.
- **Streaming**: `ask_proxy` events are translated to OpenAI chat-completion chunks, with optional `stream_options.include_usage` token usage.
- **Image input**: OpenAI `image_url` content parts are forwarded as Genspark `image_url` parts. `data:image/...;base64` URLs pass through; remote http(s) images are fetched by the plugin and inlined as data URLs (8 MiB cap, `GENSPARK_WEB_MAX_IMAGE_BYTES`). Non-image attachments become text placeholders.
- **Credential**: only the `session_id` cookie value is stored. The other cookies in a browser export are not needed. The value does not rotate; authenticated responses re-issue the same cookie with a 20-day Max-Age, so ordinary use keeps it alive. An expired session returns `401` with `X-Magpie-Sign-In: expired`; paste a fresh cookie to reconnect.
- **Quota**: the usage card reads `/api/user` and `/api/payment/get_credit_balance` and shows the plan, account name, `cogen_id`, and a `Credits` balance window.
- **Daily credit touch**: Genspark Free credits are granted automatically (100 credits/day, on the first visit after the previous 24h grant expires; there is no daily claim endpoint). The check-in hook touches `/api/credit_audit/availability`, reports the balance, and only calls the separate `credit_campaign/claim` when its status says `can_claim: true`.
- **Concurrency**: `maxConcurrency: 1` per account; a request is not retried once it may have been accepted (each turn costs credits).
- **Transport**: requests go through the system `curl` with a Chrome User-Agent. Node's and Bun's own `fetch` are Cloudflare-challenged (`403 Just a moment`) on `/api/user`, `/api/credit_audit/*`, `/api/credit_campaign/*` and `/api/agent/ask_proxy`; curl passes. The host needs `curl` on `PATH`.

## Install

```sh
magpie plugin add github:anton1615/magpie-genspark-web
```

Or from a local checkout:

```sh
magpie plugin add /path/to/magpie-genspark-web
```

## Sign in

1. Open www.genspark.ai in a browser and sign in.
2. Copy the `session_id` cookie value: DevTools → Application → Cookies → `https://www.genspark.ai` → `session_id`, or copy the `Cookie` header from any authenticated request and paste it whole (the plugin extracts `session_id`).
3. Run `magpie plugin login genspark-web` and paste the value.

Only the `session_id` value is stored, as the account's API credential (`metadata` keeps `cogen_id`, email, and name).

Multiple Genspark accounts can be added as separate logins; each is routed as its own account with `maxConcurrency: 1`.

## Check quota and test

```sh
magpie quota refresh genspark-web --json   # calls the usage hook; plain `magpie quota genspark-web` does not query plugin providers
magpie provider test genspark-web ai_chat  # spends about one credit
```

## Development

```sh
npm test
npm run check
```

The tests use `node:test`. Message, plugin, and check-in tests stub `fetch`; `tests/curl.test.mjs` runs the real `curl` transport against a loopback HTTP server (GET, POST body, incremental SSE streaming, headers, abort). No test reads real credentials, touches www.genspark.ai, or spends credits.

### Files

- `index.mjs` - plugin hooks (`config`, `auth` methods/loader/usage/checkin, `provider.models`)
- `src/curl.mjs` - curl-backed fetch transport (Cloudflare pass-through, streaming, abort)
- `src/http.mjs` - session parsing, Genspark JSON endpoints, expired-session mapping
- `src/messages.mjs` - OpenAI → Genspark message/image conversion
- `src/sse.mjs` - `ask_proxy` event parsing and usage extraction
- `src/models.mjs` - the single `ai_chat` model row
- `src/checkin.mjs` - daily credit touch and campaign claim
- `opencode.mjs` / `opencode2.mjs` - OpenCode 1.x and 2.x entrypoints
- `GLOSSARY.md` - domain vocabulary (Account, Session, Credits, AI Chat, ...)

## Security and privacy

- The plugin talks only to `www.genspark.ai` (plus remote image URLs passed in a chat request, which the plugin fetches to inline them).
- It stores only the `session_id` cookie value in magpie's auth store. Requests run through a local `curl` subprocess with the cookie in a header; no credential is sent anywhere else.
- Chat content, images, and system prompts are sent to Genspark's web chat endpoint under the signed-in account. Each turn without a `project_id` creates a new project in that Genspark account.
- The session cookie authenticates the full Genspark account (not a scoped API key); keep it private.

## Limitations

- Stateless: the full conversation is sent on each turn; each turn creates a new Genspark project.
- No tool calling; one exposed model because Genspark's Free routing answers every `ai_chat` turn with one standard model.
- Credits are limited by the Genspark account's plan and daily automatic grant (spent per turn, about 1 credit for a simple turn); this plugin does not buy or create credits.

## License

MIT. See [LICENSE](LICENSE).
