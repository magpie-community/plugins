# @gray-ai/magpie

The official Gray provider plugin for [Magpie](https://usemagpie.ai) and OpenCode (1.x and 2.x). It connects to Gray's confidential multi-model API at `https://api.gray.ai`; the console is at `https://gray.ai`.

## Sign in

Magpie shows two sign-in buttons:

- **API Key**: paste a Gray API key (`gray_key_...`). The plugin checks it with `GET /v1/key` and sends requests to Gray with it.
- **Local Client**: sign in through the Gray app running on this machine, which holds your Gray key. The plugin stores no key for this account: every request goes through the Gray app's local proxy with the app's local token, and the Gray app forwards it with its own key. Sign-in fails with a message that says what to do when the Gray app is not installed, not running, or has no Gray API key yet.

Magpie can also import a key from `~/.config/gray/api-key`, and when no account is stored the plugin reads `GRAY_API_KEY` from the environment. A Local Client account never uses `GRAY_API_KEY`. Set `GRAY_BASE_URL` (or `origin` / `baseURL` in plugin options) to point at another Gray origin such as staging; an account or config that already names an origin keeps it.

## Model discovery and protocol routing

The plugin reads the key's catalog from `GET /v1/models`, reads USD-per-million pricing directly from `pricing_per_million` when present (falling back to per-token `pricing` multiplied by 1,000,000, including prompt cache read and write rates), and maps each model's limits, modalities, reasoning, and tool-calling capabilities.

Gray's entry translation can advertise all four text generation protocols (`open_ai_chat`, `open_ai_responses`, `anthropic_messages`, `gemini`) in `endpoints` even when a model natively speaks only one or two. The plugin exposes only a model's native protocol(s) to Magpie (`api.npm` plus any additional native protocol in `also`). When a client speaks another protocol (for example, Codex sending OpenAI Responses requests to a Chat-native model), omitting server-translated protocols from `also` lets Magpie translate the request locally to the model's native protocol before sending it to Gray, avoiding server-side rejection of client-specific fields.

Native protocol selection follows two rules:

- **Server-marked `translated` endpoints**: When any entry in `endpoints` carries a boolean `translated` field, entries with `translated: true` are excluded from the native set and the remaining native endpoints are ordered by vendor family (`api.npm` + `also`). If every generation endpoint on a model is marked `translated: true` (and the model is not `system_one`), the plugin falls back to all advertised generation protocols so the model stays reachable.
- **Unmarked catalogs (pre-`translated` flag)**: When no entry in `endpoints` carries a boolean `translated` field and all four text generation protocols are advertised, the plugin narrows the model to its vendor family's native protocol(s):
  - `anthropic/*` and `claude-*` -> `@ai-sdk/anthropic` (`/v1/messages`, `x-api-key`)
  - `openai/*` (excluding open-weight `openai/gpt-oss*`) -> `@ai-sdk/openai` (`/v1/responses`, `Authorization: Bearer`), with `@ai-sdk/openai-compatible` in `also`
  - `google/*` and `gemini-*` -> `@ai-sdk/google` (`/v1beta/models/...`, `x-goog-api-key`)
  - Other vendors and `openai/gpt-oss*` (`deepseek/*`, `tencent/hy3`, `qwen/*`, `moonshotai/*`, `x-ai/*`, etc.) -> `@ai-sdk/openai-compatible` (`/v1/chat/completions`, `Authorization: Bearer`)

When an unmarked model advertises fewer than all four text generation protocols, the plugin keeps every advertised generation protocol in vendor priority order. Models with only non-generation endpoints (such as embeddings) are skipped, and `system_one` models are kept with `decides: true`.

On each request, the fetch wrapper normalizes the authentication header and `/v1` vs `/v1beta` path prefix according to the request path so secondary `also` protocols work without body edits.

The plugin sets `passthrough: true` on the `gray` provider so Magpie hands over requests relayed in the agent's own API as sent: the agent's body bytes (with only `model` renamed), its query string, and its headers. That lets Claude Code's, Codex's and OpenCode's requests reach Gray, or the Gray app, as the agent wrote them, with the ids that name the agent's session and its subagents. The plugin still puts the account's Gray key or the Gray app's local token in the auth header; what else a request loses on its way out is in [What a request carries out](#what-a-request-carries-out). This needs Magpie builds after 2026-12-04; older builds ignore the field, and a `passthrough` you set yourself on the `gray` provider wins. A request that Magpie's masking, a hook, a middleware, or a held conversation changed still goes the usual way (set `magpie provider set gray unmasked=yes` if you do not want Magpie masking to rewrite requests).

## What a request carries out

Where a request goes decides what it loses on its way out. The rule is the same for an account with a Gray key and for one whose stored key the plugin cannot read; a Local Client account's requests only ever go through the Gray app.

| Where the request goes | Headers taken off | Query parameters taken off | A redirect |
|---|---|---|---|
| Gray, directly | all of Magpie's `x-magpie-*`; Gray's local-only ids; every foreign credential | every credential parameter | never followed: the request ends with `502 gray_api_redirected` |
| Gray, through the Gray app | all of Magpie's `x-magpie-*` but the four the app reads, which go only to an app whose routing takes them off; every foreign credential; Gray's local-only ids, but for an app that takes them off itself | every credential parameter | never followed: the request ends with `502 gray_api_redirected` |
| A model's own address | all of Magpie's `x-magpie-*`; Gray's local-only ids; the names Magpie never sets itself; any auth or credential header that holds the Gray key | a credential parameter that holds the Gray key | followed as Magpie asked |

- **Gray's local-only ids**: `x-pi-agent-id`, `x-pi-parent-id`, `x-dsh-agent-id`, `x-dsh-parent-id` and `x-dsh-fork`, which Gray's Pi package and the DeepSeek Harness plugin that `gray dsh` switches on add for the Gray app. They go to a Gray app that says whether its routing is on, which reads them and takes them off before it forwards; an older Gray app would send them on, and gets none.
- **A foreign credential**: a name Magpie never sets itself, or a header named as a credential. The names Magpie never sets itself are other vendors' account, organisation and workspace selectors and tokens (`chatgpt-account-id`, `x-oai-attestation`, `openai-organization`, `openai-project`, `anthropic-organization-id`, `x-goog-user-project`, `x-opencode-org-id`, `x-dashscope-workspace`, `ocp-apim-subscription-key`, `x-auth-token`, `x-amz-security-token`, `x-github-token`, `copilot-session-token`, `x-xai-token-auth`) and `cf-access-jwt-assertion`, which Cloudflare Access adds on the way into Magpie. A header named as a credential has a name that contains `authorization`, ends in `-api-key`, `-token` or `-secret`, starts with `cf-access-`, or is `cookie`, `api-key` or `apikey`. The protocol's own auth header (`Authorization`, `x-api-key` or `x-goog-api-key`) is not a foreign credential: the plugin puts the Gray key or the Gray app's token there, and an account with no key sends it as Magpie set it.
- **A credential parameter**: `key`, `api_key` or `access_token`, in any case. It is cut out of the query as written; every other byte of the query stays as it was sent.
- **A model's own address**: Magpie may have set that address's own credential there, in a header or in the query, and nothing tells it from one the agent's request carried. So only the names Magpie never sets itself, and the Gray key, are taken off there.

The credential filter is a list of names: a credential under a name it does not know goes through.

## Usage

`auth.usage` reads `GET /v1/key` (through the Gray app for a Local Client account) to report remaining USD credits, optional spend-limit windows (daily, weekly, monthly, or lifetime), 30-day spend, and quick links to the credits and activity pages in Gray Console.

## Routing

The plugin sets no routing of its own: no routing mode, no routing switches, and no `x-gray-routing` header. The Gray app sets routing per session when it runs (see below); without it, the defaults set on the Gray key in Gray Console apply. A request that carries its own `x-gray-routing` header (routing parameters and provider preference in one JSON object) sends it on as it came. Request bodies are never modified.

## Local Client accounts

A Local Client account sends nothing straight to Gray, and its stand-in credential (`gray-local-client`) never leaves the plugin: each request goes to the Gray app's proxy with the app's local token in its place, and a Gray key never goes to the Gray app's ports. The model list (`GET /v1/models`) and the balance card (`GET /v1/key`) are read through the Gray app the same way, so the live USD balance shows in this mode too.

When the Gray app is not running or has no Gray API key, requests are refused with `503 gray_local_unavailable` and nothing is sent, whatever the two switches below say: the account has no key to fall back to. The model list keeps the last one read, and the balance card says what is wrong without signing the account out. When Gray refuses the Gray app's own key, the card says to update the key in the Gray app.

## The Gray app for API Key accounts

When the Gray app (data directory `~/.gray-client`, or existing `~/.gray-local`) runs on this machine and has a Gray key, each request aimed at the account's Gray origin goes to its local proxy instead, with the client's local token in place of the key. The client sets routing per session (it names the session from Magpie's `x-magpie-session`). When the client is not running, requests go straight to Gray as above. An account set to a Gray address (Gray's default included) goes through the client only when the client forwards to the same address, its path compared as the client's proxy joins it to a request's; otherwise its requests go straight there, and the plugin says why once, naming addresses by origin only. An account with no address set goes through the client wherever it forwards.

The plugin first asks the client's console for its page, with no credential, and goes on only when the page carries the console token found in `tokens.json`; then, with that token and on the connection the page came on only, `/api/overview` must say the proxy is listening and name the proxy token in `tokens.json`. Requests to the client go over a direct loopback connection, past Magpie's per-account proxy and any environment proxy, and a redirect from it ends the request with `502 gray_api_redirected`. Of Magpie's own `x-magpie-*` headers (working directory, Git repository, session and the rest), which Magpie's host takes off every request it carries, only the four the client reads go to it, and only to a client whose routing takes them off before it forwards: the session's two (`x-magpie-session` and `x-magpie-subagent`), the parent of a nested subagent (`x-magpie-parent-subagent`, which Magpie 0.1.5823 and later sends for a subagent that another subagent started) and the agent that sent the request (`x-magpie-caller-agent`, which tells the client how to read the others). See [What a request carries out](#what-a-request-carries-out).

The Gray key never goes to one of the client's own addresses, which are this machine (`localhost`, `127.0.0.0/8`, `::1`, `::ffff:127.0.0.1` and the rest of its forms) on one of the client's ports: the defaults, those `config.toml` and `daemon.pid` name now, and every port the client was confirmed on, which the plugin keeps in `$XDG_STATE_HOME/gray-magpie/local-ports` (else `~/.local/state/gray-magpie/local-ports`) after the client exits or moves its data directory. When the plugin cannot write that record, every port of this machine counts as the client's. An account or model set to one goes through the client with its token, or is refused, and the key is checked and the model list read at the account's address at Gray. A Gray gateway run locally on another port keeps its own address.

For an API Key account, two switches decide it, in the plugin options (`preferLocal`, `strictLocal`) or Magpie's panel (`prefer_local`, `strict_local`): **Use Gray app** (on by default) and **Require Gray app** (off by default), which refuses a request with `503 gray_local_unavailable` and sends nothing when the client cannot take it, including a request a model aims at another address and every request of an account whose stored sign-in the plugin cannot read. `localDataDir` (or `GRAY_CLIENT_DATA_DIR` / `GRAY_LOCAL_DATA_DIR`) points at another data directory.

When the Gray app is installed on this machine, the plugin also exposes the `gray_request_reveal` tool under Magpie so agents can ask the local user to reveal a redacted placeholder, and periodically pushes a memory-only loopback status heartbeat (`pluginVersion`, sign-in state/mode, and whether double-masking placeholders were observed — never prompts, keys, or Magpie config files) to the Gray app's console API using the same single-connection console-bootstrap check. Enable **Send requests unmasked** on Gray (`magpie provider set gray unmasked=yes`) when using the Gray app so Magpie does not mask requests twice.

## Gray Privacy Model (Magpie Privacy)

The plugin registers `magpie.privacyModels` (`src/model-serve.mjs`) and a lightweight **Settings → Plugins** panel (`panel/index.html`, served on `127.0.0.1:5328`, configurable via `modelPort` or `0` to disable). The default model is [Graphite](https://huggingface.co/gray-ai/graphite). Its ONNX weights, tokenizer and configuration are public and require no Hugging Face token. Model identity, on-disk layout, and default Hugging Face source are configured in `model.config.json`.

1. Open **Magpie → Settings → Plugins** and click **Install** next to **Gray Privacy Model** (reuses `~/.gray-client/model` or `~/.gray-local/model` if present, otherwise downloads and verifies the configured ONNX model from Hugging Face with `hf-mirror.com` fallback).
2. Switch to **Settings → Privacy → Local model** and pick the registered Gray privacy model.

When the Gray app is actively running with privacy enabled, Magpie-side local model registration is deferred automatically to avoid running two local models at once.

## Install locally

From the root of a clone of this repository:

```sh
magpie plugin add .
magpie plugin login gray
```

## Optional plugin JSON config

Override the Gray origin:

```sh
magpie plugin options gray '{"origin":"https://staging.gray.example"}'
```

## Zero-install deep link (Magpie custom provider)

To add Gray in Magpie without installing the plugin, open:

```text
https://usemagpie.ai/import#name=Gray&id=gray&chat=https://api.gray.ai/v1&responses=https://api.gray.ai/v1&anthropic=https://api.gray.ai&gemini=https://api.gray.ai/v1beta&balance=https://api.gray.ai/v1/key&balance_path=$%20data.balance&website=https://gray.ai&keys=https://gray.ai/app/keys
```

## Run tests

```sh
npm test
```

## License

MIT
