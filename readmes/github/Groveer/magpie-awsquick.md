# magpie-awsquick

A [magpie](https://github.com/yetone/magpie) provider plugin (`aws-quick`) for
**your own** Amazon Quick (AWS Quick / QuickWork) account.

It is built from two projects, and it exists because each one had what the
other was missing:

| Taken from | What |
| --- | --- |
| [magpie-aws-quick](https://github.com/…) (MIT) | the **sign-in**: browser OAuth with the desktop app's own OIDC+PKCE flow, the Windows Credential Manager copy of the app's session, token refresh with write-back, a private per-account session store, the stable device id, and the quota read |
| [magpie-AWS-Quick-bridge](https://github.com/DaBinBinah/magpie-AWS-Quick-bridge) (GPL-3.0-only) | the **chat workflow**: the caller's system prompt goes to Amazon Quick whole, the honest text tool protocol, tool-spec degradation, thread reuse with drift re-sends, and the 64 KB frame budget with its fallbacks |

The first has the better sign-in (no outpost binary, no `quickwork-agent`, works
on a machine without the desktop app) but drops the caller's system prompt in
its default tool mode: it parses `system` into a synthetic template that only
understands one agent's dialect, so a pi/OpenCode system prompt arrives empty.
The second passes the system prompt through untouched but signs in through
magpie's built-in OAuth. This plugin takes the sign-in from the first and the
workflow from the second.

Unofficial. Not affiliated with, endorsed by, or supported by Amazon.

## How a turn flows

```
Claude Code / Codex / OpenCode / pi …
        │  Anthropic · Responses · Chat Completions · Gemini
        ▼
 magpie gateway
        │  OpenAI Chat Completions (this plugin's loader)
        ▼
 index.mjs ── lib/session.mjs ── lib/auth/   (session store, refresh, device id)
        │                    └── lib/chat/    (messages → prompt, tools, threads)
        │  bidirectional WebSocket, Amazon Quick's own frames
        ▼
 Amazon Quick chat service
```

1. **The account.** `lib/session.mjs` turns a stored session into the account
   shape `lib/chat/` expects, and picks the store behind it: the plugin's own
   `oauth-sessions.json` for browser sign-ins, Credential Manager for the
   desktop app's session. An ageing token is refreshed before the turn, and
   written back.
2. **The prompt.** Every `system`/`developer` message is joined and sent as
   Amazon Quick's `custom_prompt` — unparsed. What the caller's agent wrote
   about itself (`You are Claude Code, Anthropic's official CLI for Claude.`,
   Codex's or opencode's opening, a model claim) is replaced by what is true
   here: that the conversation comes from a coding agent on the user's machine.
3. **The tools.** Client tools cannot be offered as real tool definitions, so
   the model is told to write calls as text:
   `<client_tool_call>{"name":"read","arguments":{"path":"a.txt"}}</client_tool_call>`.
   The parser streams, tolerates fences and bare JSON, canonicalises names,
   validates arguments shallowly, and only accepts tools the request offered.
4. **The budget.** Quick caps each message at 64 KB. Tool specs step down —
   full JSON schema → typed signatures → description cut → names only — then
   the system prompt is shortened in the middle (head and tail kept), then long
   conversations move to attachments, then the oldest content is cut. The model
   is told what was cut.
5. **The thread.** Quick keeps history per thread, while agents resend the
   whole transcript. A hash chain over the messages finds the continuation
   point; the system prompt is not re-sent on a continuation, so the tool spec
   is repeated every `tool_spec_every` turns and when the model drifts.

## Install

Requires magpie. Node ≥ 22 only for the tests: the plugin is pure ESM with no
dependencies.

```bash
magpie plugin add magpie-awsquick   # from npm, or a local directory / git URL
magpie login aws-quick              # then pick a sign-in method
```

## Sign-in methods

| Method | What it does |
| --- | --- |
| **Browser sign-in (OAuth)** | Replays the desktop app's own OIDC+PKCE login in your browser on a `127.0.0.1` callback. No desktop app needed. |
| **Copy sign-in link** | Same flow without opening a browser: paste the address-bar URL back. A browser on another machine cannot reach the callback, so the first paste saves the discovery fields and asks for a second attempt. |
| **Local credentials (Windows)** | Reads the installed app's session from Credential Manager. No outpost, no `quickwork-agent`; expiry is covered by OIDC refresh with write-back, so the desktop app keeps working. |

Sessions live in `~/.config/magpie-awsquick/oauth-sessions.json` (mode 0600) or
`sessionDir` if set. Re-signing in to the same account keeps its device id.

## Options

All optional, passed as magpie plugin options:

| Option | Default | Meaning |
| --- | --- | --- |
| `default_model` | `smart` | `smart` · `fast` · `balanced` · `auto` (`advanced` when the account has it) |
| `thinking_effort` | — | `low` · `medium` · `high` |
| `request_timeout` | `5m` | whole turn |
| `tool_spec_every` | `6` | re-send the tool spec every N turns of a reused thread |
| `session_dir` | — | where the session store is kept |
| `stable_device_id` | `true` | send the account's device id as `outpostId` |
| `stateful` | `true` | reuse Quick threads |
| `attachments` | `true` | send images and files |
| `max_frame_bytes` | `63000` | message budget (the server refuses above ~65 KB) |
| `build_stage` | `prod` | which Quick build the sign-in talks to: `prod` · `beta` · `integ` |
| `oauth_port` | — | fixed `127.0.0.1` port for the browser sign-in's callback |
| `oauth_timeout_ms` | `600000` | how long the browser sign-in is waited on |

## Limits worth knowing

- **64 KB per message.** Longer prompts are shortened in the middle, with a
  marker saying so; the head, the tail and the tool list survive.
- **Calls are text.** The model writes the marker itself; it occasionally
  forgets, and the plugin then reminds it on the next turn rather than failing.
- **A reused thread does not re-send the system prompt.** A long conversation
  can drift from the caller's rules; `tool_spec_every` re-sends the tool list.
- **Quota is read, not enforced.** Exhausted windows are reported to magpie,
  which decides what to do.

## Tests

```bash
bun test        # or: node --test
```

No account needed: `test/mock-upstream.mjs` speaks Amazon Quick's HTTP routes
and WebSocket frames. The e2e test drives the plugin's real `loader` hook
through a whole turn, checks that a pi-style system prompt reaches `custom_prompt`
verbatim, that a written tool call returns as a tool call, and that a 70 KB
prompt is shortened to fit rather than dropped.

## Licence

GPL-3.0-only, because `lib/chat/` is derived from magpie-AWS-Quick-bridge.
`lib/auth/` is derived from magpie-aws-quick and remains available under the
MIT licence in [LICENSE.mit](LICENSE.mit).

- `lib/auth/{oauth,credman,wincred,usage}.mjs` — magpie-aws-quick, MIT
- `lib/chat/*` — magpie-AWS-Quick-bridge, GPL-3.0-only
- `lib/session.mjs`, `lib/chat/account.mjs`, `index.mjs`, `test/*` — this project

Every file under `lib/chat/` is byte-for-byte the bridge's `plugin/` file except
for one import line each (`settings.mjs`, `upstream.mjs` take the account
vocabulary from `lib/chat/account.mjs` instead of the bridge's `oauth.mjs`), so
upstream fixes can be re-applied by diffing against that directory.
