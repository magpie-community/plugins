# @magpie-community/opencode-surething-auth

[SureThing](https://surething.io) as a magpie provider. Signs in to the
account and serves its model tiers as an OpenAI-compatible endpoint, so the
credits a plan already carries can be spent from an agent instead of the web
app. Unofficial: SureThing publishes no client API of its own.

| Provider id | Endpoint |
|---|---|
| `surething` | `https://surething.io/api/assistant/v1` |

## What SureThing is, and why this plugin looks the way it does

SureThing sells **tiers, not models**. The account picks Ultra, Smart,
Standard or Lite and the platform routes that to a model of its own choosing
(Claude Fable 5.2, Claude Opus 5.5, Claude Sonnet 5.5, GPT-6 Luna). The tiers
are the models here, priced in credits by a multiplier on Smart — Ultra
spends twice Smart, Lite a twentieth.

There is no public chat-completions API. The web app posts to
`/api/assistant/stream-v2`, which takes a message and a conversation id and
answers `202 Accepted` with an assistant message id; the reply is then read
back from `/api/assistant/messages/<id>/stream-state` until it says
`finished`. That endpoint writes the whole reply in one go when the turn
ends, so this plugin's "stream" is the finished text re-chunked, not tokens
off the wire.

Two consequences worth knowing before installing:

- **The history is replayed into the message.** The platform owns the
  conversation, not the client, so every request's `messages` are folded into
  one text — system prompts as a preamble, then a transcript. A conversation
  of SureThing's own is kept per (account, history) for two hours, so its
  memory and its per-conversation cost stay sensible; a fresh one is never
  wrong, only more expensive.
- **No tool calls and no images.** The endpoint takes text. An agent that
  needs either should route elsewhere for those turns.

## Signing in

- **Account (browser).** SureThing's own RFC 8628 device flow, the one its
  CLI uses: the plugin asks for a code, opens
  `https://surething.io/device?user_code=…`, and polls until you approve.
  Nothing is pasted. The token lives 90 days — but see below, since the chat
  API doesn't take it.
- **Session cookie.** The one credential the chat API reads. Copy the
  `__Secure-better-auth.session_token` cookie from surething.io (DevTools → Application →
  Cookies, or the desktop client's own store) and paste it. The
  `__Secure-better-auth.session_data` cookie beside it helps but isn't required.
- **The desktop client's own sign-in.** Pick this with SureThing desktop
  running and signed in: the plugin reads its session itself, over its
  DevTools endpoint when it was started with `--remote-debugging-port=9222`,
  else from its cookie store on disk. This is the shortest way in on a
  machine that has the client. It is also what recovers a rotated session:
  SureThing replaces the cookies as it runs, so a request refused with 401
  reads them again and retries once before telling you to sign in.

### The CLI token is the narrowest way in

A token from `surething login` (or `~/.surething/config`) works for the CLI's
own routes, and the chat API answers it `401` — the plugin says so in the
error. The plugin prefers a cookie whenever it has one, so a token beside a
cookie never shadows it.

## What magpie shows

The usage card reads `/api/billing/status`: the day's credits used of what
the plan grants, and the balance. The model list comes from
`/api/feature-flags`, so a tier SureThing adds later shows up without a
plugin update.

## Limits

- Credits are the account's, at the tier's multiplier.
- A turn is polled for up to 10 minutes, then given up.
- The session cookie and the kept conversations live in the plugin's own
  file, `magpie-surething-plugin/state.json` under the platform config dir
  (`%APPDATA%` on Windows, `$XDG_CONFIG_HOME` or `~/.config` elsewhere) — not
  in magpie's folder, which a magpie with `XDG_CONFIG_HOME` set or a portable
  one keeps elsewhere. The cookie is kept here because magpie rewrites its
  own auth record from its schema on every start. The file is written 0600.
- `SURETHING_PLUGIN_STATE` names the state file outright;
  `SURETHING_CDP_PORT` moves the DevTools port the client is read from.
- The DevTools endpoint is identified before it is used: 9222 is Chrome's
  default too, so the plugin checks the browser string says SureThing and
  attaches only to one of its own pages. A browser debugging there is left
  alone.

## Not built yet

- Anthropic Messages shape, so Claude Code could point at it directly.
- Streaming the platform's own events (its realtime channel is Centrifugo
  over `wss://ws.surething.io`) instead of polling the finished message.
- Tool calls and attachments.
