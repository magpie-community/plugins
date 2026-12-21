# magpie-ashna

AshnaAI's free-plan models as a [magpie](https://github.com/yetone/magpie) /
OpenCode provider, built on the web app's own chat API. Provider id: `ashna`.

Use it from an agent as `ashna/<model>` (for example `ashna/ashna-x1`,
`ashna/kimi-k2.7-code`, `ashna/glm-5.3`) without a separate API key.

## Features

- **Live model catalog** — reads Ashna's public catalog and cuts it down to
  what the account's plan actually grants (about 36 models on a free account).
- **Sign-in with the `ashna-web` cookie** — no API key; the cookie is verified
  at sign-in and rotated automatically when possible.
- **Image input** — models with `imageQueryAllowed` accept OpenAI-style
  `image_url` parts, Anthropic-style `image` parts, or Responses `input_image`
  parts; the plugin uploads the image to Ashna's chat-upload store and sends
  `file` parts to the chat endpoint. Image-only messages work too.
- **Conversation history** — each magpie conversation maps to one stable
  Ashna chat id, so follow-up turns use Ashna's server-side history.
- **Optional emulated tool calls** — the upstream API ignores caller-supplied
  tools, so the plugin injects a `tool_calls` text format and parses calls
  back, for a measured subset of models. See the limitations below.
- **Optional web search** — turn on Ashna's own web search per provider.
- **Streaming and non-streaming** completions through the magpie gateway.

## Requirements

- A magpie host with plugin support (or an OpenCode host that loads magpie
  plugins).
- Node.js 20+ for the included tests and scripts.
- An AshnaAI account on the free plan (https://app.ashna.ai).

## Installation

Clone the repository and add it to magpie:

```sh
git clone https://github.com/anton1615/magpie-ashna.git
cd magpie-ashna
magpie plugin add .
magpie plugin login ashna          # paste the ashna-web cookie
magpie provider test ashna ashna-x1
```

The repository is the install source; no npm package is required.

## Sign in

There is no API key. The plugin uses the `ashna-web` session cookie
(`.ashna.ai`, authjs JWE, roughly a year):

1. Sign in at https://app.ashna.ai.
2. Open DevTools → Application → Cookies → `https://app.ashna.ai`.
3. Copy the value of `ashna-web` and paste it into `magpie plugin login ashna`.
   You can also paste the whole `Cookie` header; the plugin keeps only
   `ashna-web`.

The cookie is checked against Ashna's session endpoint at sign-in, so a stale
cookie is refused immediately instead of failing at the first chat request.

## Models

The model list is live: Ashna's public catalog (`/api/model-catalog`) filtered
by the account's plan (`/api/plan-foundation-models`). A model outside the
plan answers HTTP 403 from Ashna. Free accounts typically get about 36 models,
including Claude, Grok, Kimi, GLM, DeepSeek, GPT, and Gemini variants.

Each model keeps its own `api.id` so requests do not collapse onto
`ashna-x1`. Model entries carry the catalog's context window and reasoning
flag; `toolcall` follows the measured allowlist described below.

magpie shows only the first 24 models until one is pinned. To pin models:

```sh
magpie provider models ashna +claude-opus-5 +glm-5.3 +kimi-k2.7-code
```

## Images

Models whose catalog entry has `imageQueryAllowed: true` advertise image input
(`capabilities.attachment` and `capabilities.input.image`). On the free plan
this currently covers 22 of the 38 granted models, including `ashna-x1` and
`gpt-4.1-mini`; other models remain text-only.

For the last user message, the plugin accepts:

- OpenAI-style `image_url` content parts (`data:` URLs or `http(s)` URLs),
- Responses-style `input_image` parts,
- Anthropic-style `image` parts.

Each image is decoded or fetched, uploaded through Ashna's
`/api/files/upload/client` flow, and sent as a `file` part together with the
message text. Image-only messages are supported. Limits: 8 MB per image in the
plugin; Ashna's free web plan additionally allows 5 MB per file and 5 files per
chat. Images from earlier turns rely on Ashna's server-side chat history, like
earlier text turns.

The upload protocol and request shapes are documented in
[PROTOCOL.md](PROTOCOL.md).

## What Ashna's endpoint does and does not support

Measured against the live API (see [PROTOCOL.md](PROTOCOL.md) for details):

- **Only the last user message is read.** System and developer messages are
  ignored by the upstream endpoint, so the plugin folds them into the last
  user message before the user's text.
- **History is server-side per chat id.** The plugin maps each magpie
  conversation (session id) to one stable chat id. One-shot calls without a
  conversation id receive earlier turns as a transcript instead.
- **Client tool calls are emulated in prompt text, with limits.** The endpoint
  ignores `tools`/`toolChoice`, so the plugin injects the tool list and a
  `tool_calls` block format, parses the block back into OpenAI `tool_calls`,
  and sends `role: "tool"` results as the next user text. In 189 live trials,
  61–67% of tool requests on allowlisted models produced a usable call.
  Because the endpoint is a wrapper agent with its own tools, familiar names
  such as `read_file`, `bash`, `grep`, and `webfetch` may be refused or
  executed by the platform rather than returned as client calls; neutral names
  such as `get_record` work better. Tasks the platform agent cannot perform
  (filesystem, shell, git) are refused regardless of the tool name.
  `capabilities.toolcall` is enabled only for `ashna-x1`,
  `kimi-k2.7-code`, and `deepseek-v4.1-flash`. Re-run the included benchmark
  to re-measure; see [scripts/tool-bench-results/bench-report.md](scripts/tool-bench-results/bench-report.md).
- **Upstream web search always exists.** Even with the plugin's `webSearch`
  option off, Ashna's endpoint may answer factual questions from its own
  search instead of calling a client tool.
- **Tool schemas and results are sent to Ashna** and stored in its chat
  history, like every other message this provider sends.
- **No token counts are reported.** Streamed and non-streamed answers both
  work with zero usage.

## Keeping the sign-in alive

The `ashna-web` cookie is a 90-day window, and every session check slides it
forward. magpie does not call a plugin's `auth.refresh` for cookie sign-ins,
so run the helper on a timer:

```sh
MAGPIE_CONFIG_DIR="$HOME/.config/magpie" \
MAGPIE_BIN="$HOME/.local/bin/magpie" \
ASHNA_PLUGIN_PATH="$PWD" \
scripts/renew.sh
```

The script reads the stored cookie from magpie's `plugin-auth.json`, rotates
it, writes it back, and tells magpie to reload the plugin. When the cookie
does expire, chat answers HTTP 401 and magpie marks the sign-in expired: copy
a fresh `ashna-web` value and paste it into `magpie plugin login ashna` again.

## Options

Turn on Ashna's own web search for every request (answers then include
sources):

```sh
magpie plugin options ashna '{"webSearch":true}'
```

It is off by default; magpie has its own search.

## Free plan

The plugin reports the account as `plan: "Free"` with no quota windows,
because the web app exposes no counter for it. Ashna's allowance and model
list are controlled by Ashna and may change without notice.

## Test

```sh
npm test                                      # offline suite, no network
ASHNA_COOKIE='<ashna-web value>' node scripts/probe.mjs glm-5.3
```

`scripts/probe.mjs` runs the full live path: authorize, load models, and make
one streamed chat request. It never prints the cookie.

## Notes

- magpie and OpenCode both run this plugin unchanged; OpenCode ignores the
  `magpie` block in `package.json`.
- A `401` from Ashna marks the account with `X-Magpie-Sign-In: expired`
  instead of failing over to another account as if the model were at fault;
  a `403` means the plan refuses that model.
- The provider talks to `https://api.ashna.ai/api/chat`, not
  `https://app.ashna.ai/api/chat` (the latter is a dead Next.js route that
  answers 500 to every chat POST).

## Limitations and disclaimer

This is an unofficial, community-built provider that uses the same web API as
the AshnaAI web app. It is not affiliated with or endorsed by AshnaAI. Usage
may be subject to AshnaAI's terms and limits, and the private web API can
change at any time.

## License

MIT — see [LICENSE](LICENSE).
