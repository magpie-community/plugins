# Amazon Quick

An unofficial OpenCode provider plugin for **Amazon Quick** (formerly Amazon Q
Business; now the Quick Suite AI workspace) for
[magpie](https://usemagpie.ai) and OpenCode. It signs in with your own Quick
account through Quick's own browser sign-in and AWS SSO-OIDC, serves the
account's Quick agent modes (`fast`, `balanced`, `smart`, with reasoning
effort) over Quick's desktop WebSocket, and shows the plan's monthly and
session quota windows. It does not change your subscription.

**This is not official software and is not affiliated with, endorsed by, or
supported by Amazon Web Services.** It talks to Quick from a client AWS did
not make, using the desktop client's surface. AWS may treat that as outside
its terms and could suspend or terminate your account or subscription. You
use it at your own risk, with your own account only. Do not use it to share,
rent, resell, pool, or rotate accounts, to get around a quota, or to access
an account you are not entitled to.

## How it differs from `magpie-aws-quick`

Amazon Quick already has a package, `magpie-aws-quick` (provider `aws-quick`),
which is the fuller integration: thread reuse (a client's follow-up requests
continue one Quick thread, keeping its prompt cache warm), small images, and
the desktop app's saved sign-in as an alternative to browser OAuth. This
package is the stateless variant: **every turn is its own Quick thread, and
it deletes the thread when the turn ends** — nothing of the conversation
stays on Quick's side between turns, the package writes no thread-session
state anywhere, and each request carries the whole transcript. It signs in
only through the browser (AWS SSO-OIDC with a per-sign-in registered OIDC
client), serves text only (an image is refused with 400, not silently
dropped), and needs neither the desktop app nor magpie's session-affinity
headers, so it also runs as a plain OpenCode 1.x/2.x plugin. If you want
thread reuse or images, use `magpie-aws-quick`; if you want each turn to
stand alone with no stored or vendor-side conversation state, use this one.


## Install and sign in

```sh
magpie plugin add @magpie-community/opencode-amazon-quick-auth
magpie plugin login amazon-quick
```

Two sign-in methods are offered:

1. **Browser on this computer.** The plugin opens
   `https://quick.aws.com/sn` with a loopback surface. After you sign in,
   Quick returns your account's tenant and Identity Center issuer to
   `127.0.0.1`, and the same browser is sent on to AWS's authorize page. The
   code comes back to the same loopback address. Both steps stay on
   `127.0.0.1`.
2. **Paste a callback URL.** For magpie on another computer: sign in at
   `https://quick.aws.com/sn`, copy the whole `http://127.0.0.1/...` address
   the browser lands on, and paste it when asked. The plugin takes the
   tenant and issuer from it and starts the AWS sign-in.

For OpenCode, add `@magpie-community/opencode-amazon-quick-auth` to `plugin`
in `opencode.json`, then run `opencode auth login`. The provider id is
`amazon-quick`.

The account's tokens are kept by the host's auth store as an OAuth sign-in:
the AWS SSO-OIDC access token, its refresh token, the Quick tenant and
Identity Center issuer, the region, and the OIDC client id and secret. The
plugin writes no credential file and logs no token.

## Models and requests

| Model | Quick agent mode | Default thinking effort |
| --- | --- | --- |
| `quick-fast` | `fast` | off |
| `quick-balanced` | `balanced` | off |
| `quick-balanced-thinking` | `balanced` | high |
| `quick-smart` | `smart` | off |
| `quick-smart-thinking` | `smart` | high |
| `quick-smart-max` | `smart` | max |

`reasoning_effort` (OpenAI), `reasoning.effort` and Anthropic-style
`thinking.budget_tokens` override the default. Model suffixes such as
`quick-smart(medium)`, `quick-smart-thinking`, `-max` and `-off` work too.
Quick's agent modes route to the models the plan serves; the plugin does not
claim a model id beyond the mode.

Quick's public wire is an agent workspace, not a raw chat endpoint. The plugin
turns an OpenAI request into one Quick turn:

- leading system/developer messages become Quick's `custom_prompt`;
- a multi-turn history becomes one plain-text transcript (`[user]`,
  `[assistant]`, `[tool result of …]`), framed as the client application's
  conversation rather than a wrapped document, with tool calls and tool
  results kept in order and paired by id;
- caller tools are declared in the prompt, and the model is told to emit
  `<quick_tool_call>{"name":…,"arguments":…}</quick_tool_call>` blocks. The
  plugin parses those blocks back into OpenAI `tool_calls`, including
  parallel calls, and refuses a tool name the caller did not declare;
- `stop`, `response_format` (`json_object` / `json_schema`), streaming and
  `stream_options.include_usage` are supported;
- Quick's `text_delta` becomes `delta.content`, `thinking_delta` becomes
  `reasoning_content`, and `turn_usage` becomes OpenAI `usage` (with
  `prompt_tokens_details.cached_tokens`).

A prompt larger than Quick's frame limit is staged across several turns on
one Quick thread: each part is measured by the bytes its frame actually
takes once JSON-escaped (never more than 63 KB), earlier parts carry the
conversation, and the last part carries the client's own instructions and
asks for the reply — they are not repeated in the earlier parts. Up to 16
parts fit, about 1 MB of conversation; a larger prompt is refused with 413
rather than cut. **Staging costs agent time:** every part but the last is a
full Quick turn whose reply is discarded, so a 6-part request draws 5 extra
turns.

**Text only.** Images are not uploaded. The model list declares no image
attachment, and a request that still carries one is refused with 400 before
anything is sent to Quick.

**No built-in tools.** Quick's own workspace, file, browser, memory, search
and connector tools are disabled in the prompt, and any approval Quick still
asks for is denied. If Quick starts a built-in tool anyway and returns no
text, the turn fails with `builtin_tool` instead of pretending it answered.

## Quota reporting

magpie calls `auth.usage(getAuth)` independently of model requests. It reads
Quick's `profile/usage` through `POST {tenant}/integration/quick-work/qbs-event`,
the read Quick's own client makes. The monthly and session windows are shown
as Quick reports them, with their reset time and, for a resting session, its
resume time. An amount the answer does not carry is unknown, not zero. Only
an explicit 401/403 marks the sign-in expired; a network failure or a rate
limit keeps it.

Quick's quota endpoint and WebSocket are internal and may change. Nothing here
infers a plan's price or a model's cost, and every model is reported at cost
0.

## Risk controls in this package

- **Origins are allowlisted.** The tenant must be an `https://*.dp.appintegrations.<region>.prod.plato.ai.aws.dev` host with no port, path, query or
  user-info; the issuer must be an AWS Identity Center `ssoins-…` path; the
  OIDC endpoint is `https://oidc.<region>.amazonaws.com`. Nothing else is
  contacted, and every HTTP request uses `redirect: "error"`.
- **Credentials stay with the host.** The plugin reads the selected account
  through `getAuth`, keeps tokens in magpie's/OpenCode's auth store, and
  renews them through AWS SSO-OIDC. It never reads a browser cookie, Keychain
  item, or another app's credential store, and never prints a token.
- **One account, no pool.** The plugin has no account rotation, proxy
  override, or automatic retry loop. A rate-limit or quota answer is passed
  back to the caller as 429 so routing can rest the account; the plugin does
  not hammer Quick.
- **Least privilege.** The OIDC scope is `quicksight:read_write`, the one
  Quick's data plane requires. The sign-in uses PKCE S256 and validates
  `state`; the callback server binds `127.0.0.1` only and times out after 10
  minutes.
- **No silent side effects.** Every turn sets `auto_routing: false` and
  `web_search_enabled: false`, denies built-in tool approvals, deletes the
  Quick session after the turn, and stops generation when the caller
  cancels or the stream goes idle.
- **Bounded work.** One turn has a 10-minute deadline, a 120-second idle
  limit (reset by every frame of the reply, so a slow but steady answer is
  not cut), a 63 KB frame limit with staging, and no background timer
  beyond a per-connection ping while a turn runs.
- **Four turns per tenant.** A tenant runs at most four turns at once
  (`ACTIVE`) — a per-tenant cap, so several people signed in to one team
  tenant share it; a fifth turn is answered 429.
- **Surface.** The WebSocket reports `QUICK_WORK_DESKTOP_MAC` on macOS and
  `QUICK_WORK_DESKTOP_WINDOWS` everywhere else; the data plane's enum has
  no Linux surface.

## Limits

- No images or file attachments.
- Tool calls are prompt-based XML, not Quick's native tool protocol; a model
  that ignores the directive produces text instead of calls.
- Quick's frame and staging limits cap the context this plugin can send
  (about 1 MB, in up to 16 parts), even though a plan's model may advertise
  more. Staged parts each spend a Quick turn: see "Models and requests".
- The built-in Quick tools (web search, files, connectors) stay off; use the
  caller's own tools.

## For maintainers

`quick.mjs` is the wire: allowlists, AWS SSO-OIDC, the Quick WebSocket, AWS
EventStream, message conversion, the tool parser, quota parsing and the
OpenAI translation. `index.mjs` is the plugin's hooks: sign-in methods,
loader, refresh, usage, config and models. `opencode2.mjs` is the shared
OpenCode 2.x adapter. The tests run against local fixtures and local HTTP
servers; they sign in to nothing and contact no vendor.
