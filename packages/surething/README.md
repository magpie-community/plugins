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
  conversation, not the client, so a request's `messages` are folded into
  text. A conversation of SureThing's own is opened once per exchange — named
  by its system preamble and its first question — and reused for two hours;
  a conversation that already holds the earlier turns is sent only the new
  one, so N turns make one project, not N. A fresh conversation is never
  wrong, only more expensive.
- **No tool calls and no images.** The endpoint takes text. A request that
  carries an image with no words is refused with an error that says so.

## Signing in

Both methods can chat. In order:

- **The desktop client's own sign-in.** Pick this with SureThing desktop
  running and signed in: the plugin reads its session itself, over its
  DevTools endpoint when it was started with `--remote-debugging-port=9222`,
  else from its cookie store on disk. It is the shortest way in on a machine
  that has the client, and the one that keeps working — SureThing replaces
  the cookies as it runs, so a request refused with 401 reads them again and
  retries once before telling you to sign in.
- **Session cookie.** Copy the `__Secure-better-auth.session_token` cookie from surething.io
  (DevTools → Application → Cookies, or the desktop client's own store) and
  paste it. The `__Secure-better-auth.session_data` cookie beside it is welcome and not
  required. Use this where the client isn't installed; note that a copied
  session ends when that account signs in or out anywhere, since SureThing's
  sign-out is account-wide.

A CLI token from `surething login` is **not** offered: it works for the CLI's
own routes and the chat API answers it `401`, so it would only make an
account that cannot chat.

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
