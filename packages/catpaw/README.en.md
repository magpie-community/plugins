# @magpie-community/opencode-catpaw-auth

[中文](README.md) | English

[OpenCode](https://opencode.ai) / [magpie](https://usemagpie.ai) provider plugin for **妙手 (CatPaw, Meituan `ai.catpaw.meituan.com`)**: sign-in, model catalog, chat forwarding and credit balance.

The request shapes are ported from a real capture of the CatPaw desktop client on 2026-10-09 (the simplified `round → event(running) → turn(SSE)` chain, without cross-request conversation reuse): the request headers and `permissionMode` are taken verbatim from the client. The redacted captures live in `testdata/captured-*.json`, and the tests compare every key.

## Install

```
magpie plugin add @magpie-community/opencode-catpaw-auth
magpie plugin login catpaw     # choose 网页登录 / 妙手桌面端登录态 / 手动粘贴 token
```

## Capabilities

- **Sign-in**:
  - `网页登录` (web sign-in): the plugin asks `login-config` for the official login page; once the browser has signed in, the plugin polls `?sid` every second through the same **poll-token channel** as the official client to obtain the token directly — server to server, with no listening port and unaffected by Private Network Access (PNA); it then asks `current-user` once for uid/nickname (failure does not affect sign-in).
  - `妙手桌面端登录态` (CatPaw desktop login): reads `~/.meituan-catpaw/auth.json` right before every request (mtime-cached for 5 minutes; reopening CatPaw refreshes it automatically).
  - `手动粘贴 token` (paste a token manually): after pasting, asks `current-user` once for uid/nickname (same as web sign-in; failure does not affect sign-in, falling back to a hash fingerprint of the token and keeping no fragment of the token itself) — every pasted account gets its own identity, so multiple pasted accounts do not overwrite each other.
- **Where credentials are stored**: after `magpie plugin login catpaw` succeeds, magpie saves the login result in `plugin-auth.json` in its config directory (permissions 600; same format as OpenCode's `auth.json`); under OpenCode it is stored in OpenCode's own `auth.json`. With `妙手桌面端登录态`, the plugin does not copy the token: it reads `~/.meituan-catpaw/auth.json` before every request (overridable with `CATPAW_AUTH_PATH`; mtime-cached for 5 minutes; reopening CatPaw refreshes it automatically).
- **No renewal API**: when the token expires the API returns 401; start web sign-in once more, or sign in again in CatPaw for the desktop login (the next request reads the new token automatically).
- **Chat**: a three-step `round → event → turn` session machine; upstream SSE frames are cumulative, and the plugin diffs them into OpenAI deltas (`content` + `reasoning_content`); both streaming and non-streaming are supported.
- **Models**: the 9 models of the CatPaw desktop client: `longcat-2.0` (LongCat-2.0, limited-time free), `glm-5.3-flashx`, `glm-5.3-flash`, `glm-5.3`, `deepseek-v4-flash`, `deepseek-v4-pro`, `minimax-m3`, `kimi-k3`, `auto` (Auto selection). A static table is the base; like the CatPaw desktop client, the plugin also asks the gateway for the account's model catalog (`POST /api/agent/maas/model-types`, cached for 5 minutes), so models the vendor adds later (such as LongCat 2.5) appear without a release; if the catalog cannot be fetched, the static table is used. The plugin does not declare context/output windows for the models (the client publishes none, and no numbers are invented), and every model declares text-only input/output (`modalities: { input: ["text"], output: ["text"] }`, even for models the client marks as image-capable; see images below) — without that declaration magpie would follow models.dev and assume models such as kimi-k3 accept images, sending images to this plugin.
- **Tools and images**: the default tool/chat path accepts only one flat text prompt, so images cannot be delivered — requests with images are explicitly rejected with **400**. Default tools are supported through a **JSON protocol adapter**: tool definitions are injected into the system instruction, the model replies with strict JSON `{"tool_calls":[…]}` and the plugin parses it back into OpenAI `tool_calls`. Only a reply that is entirely tool-call JSON (a bare object or a single fenced block) counts as a call — examples quoted in prose are not misread; tool names with case drift or prefix/suffix drift (`read_file` → `read`) still match a declared name, but if two declared names match equally the call is abandoned (better none than the wrong one); undeclared tool names and calls missing required arguments are dropped. Two known failure modes are covered too: a model occasionally **sends native `tool_use` frames instead of JSON** (observed with kimi-k3.1-pro), and the plugin collects those into `tool_calls` as well (native first, JSON reply as fallback; the same drop rules apply: undeclared tool names, tools not named by `tool_choice`, missing required arguments; a call sent after some prose is still handed to the agent); when **literal newlines/tabs** inside JSON string values break strict parsing, only control characters inside string literals are escaped and parsing is retried. Streaming: ordinary replies **stream as they arrive**, with only a short hold-back while the reply begins with JSON; with `tool_choice=required`/a named tool the whole reply is held (SSE keep-alive heartbeats), ensuring that if no call arrives the turn can be retried once with context; `tool_choice=none` passes through unchanged. Native tool transport is off by default and can be enabled explicitly; see "Optional: native tool-call transport".
- **Balance (usage)**: `GET https://catx.nocode.cn/api/gateway/credit/balance`, authenticated with **`X-Auth-Token: <accessToken>`**.
  - ⚠️ This endpoint does **not** use the chat gateway's auth header: it accepts only `X-Auth-Token`; sending the chat `Cookie: X-Passport-Token` here consistently returns 401 (body `code 4010`). magpie treats a usage 401 as an expired sign-in, so the two auth headers must be kept separate.
  - A successful read **carries no `signIn` field**: that absence is how magpie clears the "signed out" mark.
  - The "可用积分" window: the vendor provides only the balance (`availableCredits`), not a total or cumulative usage — a positive balance is a wallet window (`balance`/`balanceText`/`unit: "credit"`, with no invented used percentage); a balance ≤ 0 explicitly reports `used: 100` (the card and routing show 0% remaining), with the free models, which cost no credits, named in `notModels` so they stay usable; when no numeric value is readable only `display` text is given, with no `used`. `userPlan.nextRefreshTime` (a millisecond timestamp) becomes the window's `resetsAt`, which magpie's Smart routing uses to spend the account whose credits refresh first (plugins#867); when the field is missing or unparseable the window stays `aside` and does not take part in ranking.
- **No check-in**: CatPaw has no daily check-in activity.

## Protocol details

- Request headers (verbatim from the client capture): `m-appkey: com.sankuai.mcopilot.cli`, `m-debug: true`, `User-Agent: axios/1.19.0`, random `m-traceid`/`x-request-id`/`x-trace-id` on every request, `x-agent-version: 1.2.0-beta.6`, `Cookie: X-Passport-Token=...` (chat gateway `ai.catpaw.meituan.com`); `m-host` in the capture is the client machine's LAN IP, and the plugin does not send it.
- Request body: `source: CatX`, `mode: CATX_APP` (the same for round and turn), `permissionMode: "unsafeBypassPermissions"`, `toolVersion: 2.0.2`. The `CatPawCLI` / `CLI` values from the 2026-10-09 capture were turned off by the gateway (it answers `code=400 msg=source 不存在或未启用: CatPawCLI`, plugins#605), so since 0.1.1 the plugin uses `CatX` / `CATX_APP`; the headers are unchanged.
- **Note**: the list above is for the **chat gateway**; the **balance endpoint** (`catx.nocode.cn`) uses `X-Auth-Token` instead (see above).
- The turn SSE overall timeout is 15 minutes (long answers with tool loops keep streaming throughout; a shorter timeout would cut them off).

## Optional: native tool-call transport (off by default)

By default the hardened text/JSON tool adapter described above is still used. Clients that want CatPaw's native `toolConfigs` + `tool_use` / `tool_result` directly can explicitly enable the plugin option:

```
magpie plugin options catpaw '{"nativeTools":true}'
```

- Native transport is attempted only when `tool_choice` is the default `auto`, with non-empty `tools`, all messages text-only, message JSON ≤700 KB and tool definitions ≤120 KB. **Building the native request body performs the full validation again**: shapes that cannot be represented natively — `strict:true`, over-long tool descriptions, duplicate/invalid tool names, empty system/developer, empty user, empty string tool arguments, a native request body over 1 MB, and so on — fall back to the default text path without side effects instead of returning 502.
- The plugin is stateless across HTTP requests: every client request creates a new `conversationId` and sends `round → event → turn`, with `toolConfigs` / `availableTools` on `turn`. Assistant `tool_calls` in the history become native `tool_use`, and tool results become native `tool_result` blocks sent with the new `round`; if the history ends with a `tool` message, a short user continuation prompt is appended as the last message of this turn. **`conversationId` is not reused across requests, and `round` is never skipped.**
- A streaming call waits until `round` / `event` are accepted and `turn` returns HTTP 200 response headers before committing HTTP 200 SSE; errors such as 401 expired sign-in, 402 insufficient balance, 429 rate limiting and `Retry-After` keep the same classification as the default path. Protocol/read errors after the response has started can only be reported as an SSE error chunk.
- `tool_use` `toolParams` inside streaming snapshots may be only a JSON prefix; only deltas are forwarded to the client, and the accumulated reasoning/text/arguments must only grow and never be rewritten; the final snapshot must be complete, the message must be finished, and the SSE must end with `[DONE]` and a normal EOF, otherwise an explicit error is raised.
- Leading/trailing whitespace around a model-written tool name is trimmed (0.2.16, plugins#3002), including in existing history; a whitespace-only name is not a call, its arguments are dropped, and if the whole turn contains only such calls an explicit error is raised. Names that are still invalid after trimming (inner spaces, over 128 characters, etc.) are handled as-is: when they appear in history the request falls back to the default text path, and when they appear in a reply an explicit error is raised. This naming rule is the plugin's own; no upstream specification was found.
- Native transport does not automatically retry or replay a committed turn, avoiding duplicate tool execution; errors are returned to the caller.
- Images still go through the text rejection path and are outside this option; whether a given model supports native tool calls is up to the vendor.

## Environment variables (runtime / tests / mirrors)

| Variable | Default |
|---|---|
| `CATPAW_AUTH_PATH` | `~/.meituan-catpaw/auth.json` (CatPaw desktop login) |
| `CATPAW_BALANCE_URL` | `https://catx.nocode.cn/api/gateway/credit/balance` (balance endpoint; for tests) |
| `CATPAW_PASSPORT_BASE` | `https://catx.nocode.cn` (passport domain for web sign-in; for tests) |
| `CATPAW_UPSTREAM_BODY_BUDGET` | `1000000` (UTF-8 byte budget for a single round/turn JSON; above it only the history view sent upstream is compressed, while the full conversation stays in the client) |

## Tests

```
bun test packages/catpaw
```

The tests talk to a local fake upstream (`fake.mjs`), never the network and never a real token.

## License

MIT.
