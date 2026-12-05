# @magpie-community/opencode-mimo-desktop-auth

Signs in to **Xiaomi MiMo Desktop** with a Xiaomi account and serves its
China mainland free chat route to magpie and OpenCode. Provider id:
`mimo-desktop`.

MiMo's existing `mimo-app` provider talks to the international server
(`mimo-server-sgp`, `mimo-server-ru`, `mimo-server-in`) and expects an app
membership or a Token Plan. This plugin uses the desktop build's mainland
route (`mimo-server-cn`) and its free `mimocode-cli-free` source, so an
account that only has the free desktop quota can drive a coding agent.

## Sign-in

One way, **Xiaomi account**. The plugin opens Xiaomi's long-poll sign-in
page; sign in there or scan its QR code with the Xiaomi phone app. The
plugin polls the ticket until Xiaomi says the account is in and returns the
session by itself, so there is nothing to paste back.

Xiaomi's `passToken` signs the account on at the MiMo server. The redirect
chain through `account.xiaomi.com` and the server's `/sts` sets the session
cookies (`serviceToken`, `userId`, `cUserId`). The session is renewed a day
after it was issued, ten minutes ahead of time through `auth.refresh` when
magpie calls it, and before a request when the stored session is close to
expiring. A 401 from the chat route renews once and retries once; a
`passToken` Xiaomi no longer accepts marks the account as expired so magpie
asks for a new sign-in.

Only the China mainland server is used. Accounts that the mainland server
does not serve (403 or code `46109`) are reported as unsupported rather
than silently moved to another region.

## Requests

Chat completions go to
`https://mimo-server-cn.xiaomimimo.com/api/route/chat/completions`
through `@ai-sdk/openai-compatible`. Each request carries the session
cookies, no `Authorization` header, `X-Mimo-Source: mimocode-cli-free`, the
MiMo desktop User-Agent and `X-Client-Version`, and `Content-Type` plus an
`Accept: text/event-stream`. The upstream only answers streaming requests,
so even a client that asked for JSON is served from the SSE.

When re-wrapping an upstream response, the plugin removes its
`Content-Encoding` and `Content-Length`, so a client does not try to decode
plain bytes a second time.

The upstream only streams. The plugin always asks for
`stream: true` and `stream_options.include_usage`, so usage arrives in the
last SSE event. When the client asked for a non-streaming answer, the
plugin collects the SSE events into a standard `chat.completion`: text,
`reasoning_content`, tool calls merged by index, `finish_reason`, and the
final `usage` object with cached and reasoning token details.
`finish_reason` is copied from the upstream; when the stream never sends
one, the aggregated completion reports `null`.

Fields the desktop route does not accept (`service_tier`, `metadata`,
`modalities`, `n`, `logprobs`, and similar) are removed before the request
is sent. `mimo-auto` is requested as `mimo-pro`.

## Usage

magpie's Usage card reads `GET /user/usage` with the session `Cookie`,
`X-Mimo-Source`, `X-Client-Version` and the desktop User-Agent, and shows
the week's remaining allowance as a seven-day window. The upstream reports the percentage
already consumed; the card shows `100 - percent` as used. The reset time
comes from a positive `resetAt` when present, otherwise from `resetDate`
interpreted as Beijing midnight.

## Models

| Model | Name | Context | Output | Input |
|---|---|---|---|---|
| `mimo-v2.6-pro` | MiMo V2.6 Pro | 1,000,000 | 128,000 | text, image |
| `mimo-v2.6-flash` | MiMo V2.6 Flash | 1,000,000 | 128,000 | text, image |
| `mimo-v2.6-pro-ultraspeed` | MiMo V2.6 Pro UltraSpeed | 1,000,000 | 128,000 | text, image |
| `mimo-x-pro-preview` | MiMo X Pro | 1,000,000 | 128,000 | text, image |
| `mimo-x-flash-preview` | MiMo X Flash | 1,000,000 | 128,000 | text, image |
| `mimo-pro` | MiMo Pro | 1,000,000 | 128,000 | text, image |
| `mimo-flash` | MiMo Flash | 1,000,000 | 128,000 | text, image |

`mimo-auto` is accepted as an alias for `mimo-pro`.

## Where the sign-in is kept

In OpenCode's `auth.json`, or magpie's `plugin-auth.json`, as an OAuth
sign-in:

- `refresh`: the Xiaomi account as JSON (`userId`, `cUserId`, `passToken`,
  `deviceId`, and the server base)
- `access`: the session cookies as JSON
- `expires`: when the session is renewed
- `accountId`: the Xiaomi user id

## Install

From this folder:

```sh
magpie plugin add ./
```

After the package is published, `magpie plugin add
@magpie-community/opencode-mimo-desktop-auth` installs the same plugin.

The package has both entry points the ecosystem expects: `opencode.mjs`
for magpie and OpenCode 1.x, and `opencode2.mjs` for OpenCode 2.x.

## Tests

```sh
bun test
```

The tests cover the provider and auth shape, the HTTP boundary against a
local stand-in for the MiMo server (headers, body rewriting, streaming
passthrough, compressed response headers, non-streaming aggregation, a
missing finish reason, one re-sign-in after a 401, a region refusal, a
rejected sign-in surfacing as expired, and a retried save), the usage
mapping, and session renewal. They do not scan a real QR code or call the
real server.

Xiaomi MiMo Desktop and its free route are unofficial and can change
without notice. This plugin is not affiliated with Xiaomi.
