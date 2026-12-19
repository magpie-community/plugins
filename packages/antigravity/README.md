# @magpie-community/opencode-antigravity-auth

**Withdrawn for new users (0.2.1).** Google suspends accounts it sees
calling Code Assist the way this plugin does (Antigravity's own client,
outside the Antigravity app). magpie keeps it working for whoever has it
already, tells them the risk, and installs it for nobody new. Use
[Antigravity (agy TUI)](../agy-tui/README.md),
`@magpie-community/opencode-agy-tui-auth`, which runs Google's own `agy`
in its interactive mode, signed in with your Google account
(`magpie accounts add antigravity` installs it and signs in).

Signs in to **Antigravity** with a Google account (Google AI Pro, Ultra or
the free tier) and calls the models Antigravity serves: Gemini, and the
Claude and GPT-OSS models Google hosts for it. Requests go through Google's
Code Assist API (`daily-cloudcode-pa.googleapis.com`) the way the
Antigravity app sends them. Provider id: `antigravity`. Ported from
magpie's built-in Antigravity account.

## Sign-in

There are two ways to sign in:

- **Sign in with Google (browser)** is Antigravity's own Google sign-in:
  1. The plugin listens on a port of `127.0.0.1` (and `::1`).
  2. It opens Google's consent page with PKCE and Antigravity's client and
     scopes.
  3. Google sends the browser back to `/oauth-callback` with a code, which
     the plugin trades for a refresh token.
- **Import an account** takes either a refresh token or the JSON an
  account manager exports:
  - one account (`{"email", "token": {"refresh_token", "project_id"}}`);
  - a list of accounts, or an `{"accounts": […]}` object;
  - plain lines of refresh tokens, where `#` starts a comment.

  The import signs in the first account it finds. An export of another
  subscription (a `type` other than Antigravity) is refused.

The sign-in is kept as an `oauth` entry:
- `refresh` is `<refresh token>|<project>`.
- `access` is the access token, minted again from the refresh token when
  less than two minutes of it are left.
- `accountId` is the account's email.

When Google refuses the refresh token (`invalid_grant`), magpie asks you to
sign in again.

## Project and plan

Code Assist serves an account under a project:

- `loadCodeAssist` names the project.
- An account without one is set up for its default tier through
  `onboardUser`, as the app does on first sign-in.
- The tiers are read again hourly while requests are made, so a plan
  bought or lapsed shows up.
- The plan shown is the paid tier's name, else the current tier's.

## Models

`fetchAvailableModels` lists the account's models:

- The plugin names the account's paid and current tiers, as the app does.
- A tier Google refuses with a 400 is left out for a day.
- A request reads the list again after 10 minutes.
- magpie's model list shows the list read last, and asks Google again
  only when you refresh it, so an idle account sends nothing.
- Antigravity's internal and retired models are left out.
- The list keeps the order of the app's picker.

A model Antigravity lists at several levels (`gemini-3.7-flash-low`,
`-medium`, `-high`) is offered as one model, with a variant per level.
A request picks the level in this order:

1. magpie's `x-magpie-effort` header;
2. the variant's `thinkingLevel`;
3. the model's default level, which is high.

Asking for a level the model lacks picks the nearest one, and a tie goes
up.

The reply's `x-magpie-sent-model` header names the id the request went
out under (`gemini-3.7-flash-high`), so magpie can show it beside the
model. OpenCode ignores the header.

## Requests

The plugin sends every request to `v1internal:streamGenerateContent`,
wrapped in the app's envelope, keys in the order the app's language server
sends them (`{project, requestId, request, model, userAgent: "antigravity",
requestType: "agent"}`, captured from 2.32.1):

- The User-Agent is the language server's: `antigravity/hub/<version>
  (aidev_client; os_type=<os>; arch=<arch>; cl=<changelist>)`. The version is
  read from the app's update manifest every 6 hours. Google lists Gemini 4
  only to new enough releases, so a manifest that can't be read is asked
  again after a minute, and the model list is read again when the version
  changes. The changelist is each release's own, from a table in the
  plugin; a release newer than the table goes with the newest one known.
- A conversation is one cascade: `requestId` is
  `agent/<cascade>/<ms>/<trajectory>/<step>`, and `request.labels` carries the
  cascade and trajectory ids, the step, the model's enum from
  `fetchAvailableModels` and whether it is Claude or not Gemini, as the app
  labels its requests.
- `onboardUser` is asked as the language server asks it:
  `{tierId, metadata: {ideType: "ANTIGRAVITY"}}`.
- The session id is a number made from the host's session header when named,
  else the conversation's first real user prompt (skipping injected
  `AGENTS.md` and environment preambles), so unrelated conversations that
  share a preamble don't collide on one session.
- Each reply chunk (`{response: …}`) is unwrapped back into Gemini's own.
- A `generateContent` request gets the stream read whole.

The plugin also changes the request itself, as the built-in did:

- **System prompt:** lines Antigravity turns away with a 429 whatever quota
  is left go reworded with the same meaning, since Google's check reads past
  zero-width spaces (11-14): Claude Code's billing header is left out, the
  Claude Agent SDK's "built on Anthropic's Claude Agent SDK" (Claude
  Desktop's Code tab and its subagents) goes as "built on the Claude Agent
  SDK by Anthropic", Codex's GPT-5 lines say "built on GPT-5", omp's line
  "RFC 2119 key words: …", Hermes Agent's persona, OpenCode's prompt and
  Codex's prompt for a model it has none for go as "You're …" for "You are
  Hermes Agent" / "You are OpenCode" / "You are a coding agent running in
  the Codex CLI", and pi's default prompt as "running within pi" for
  "running inside pi" (the last four turned away since 11-14). Claude
  Code's identity line ("You are Claude Code, Anthropic's official CLI for
  Claude") goes as "You're …" too (#1151). A copy
  someone broke up with invisible characters is reworded the same way.
  DeepSeek Harness's paragraph on `@` paths ("Tokens prefixed with @ are
  paths…") goes reworded with the same meaning: word for word, it got most
  `gemini-4-argon` answers fast, without thinking and shallow (#1028). Its
  first line, "You are an AI agent powered by DeepSeek Harness.", and "The
  browser provides no implicit DOM, route, or screenshot context." in its
  Web GUI paragraph get the 429 as written, so they go as "You're …" and
  "The browser gives …" (#1105).
- **Tool calls:**
  - Tool call ids are reduced to `[A-Za-z0-9_-]`.
  - A tool's `{output}` or `{error}` response becomes `{result}`.
- **Schemas:** a tool's schema is flattened to the subset Antigravity takes.
  - Unions keep their own shape.
  - Every array gets `items`.
  - `null` types become `nullable`.
  - `$ref` is resolved.
  - Blank enum values are dropped.
- **Claude:**
  - A tool's images follow every function response.
  - `AUTO` function calling becomes `VALIDATED`.
  - A model without "thinking" in its name loses `thinkingConfig`.
- **Gemini:**
  - `maxOutputTokens` is dropped.
  - Gemini 3 and later think at a `thinkingLevel`. Earlier models lose a
    level a variant put on them.

## Errors

| What Antigravity answers | What the plugin answers |
|---|---|
| 429 "Resource has been exhausted" to a system prompt with a turned-away line | 400 "turned this request away as from an unapproved channel", with what to change (it isn't a quota, so nothing is rested) |
| 429 from a plan's quota, the account having Google AI credits | with the Use AI credits switch on (off by default), the request is asked again once with `enabled_credit_types: ["GOOGLE_ONE_AI"]`, as the app's Use AI Credits does; with it off, the 429 says the switch would spend them |
| Gemini 4's 400 INVALID_ARGUMENT after it ran (in the stream after thinking, or a slow 400) | asked again, up to twice. A stream's thinking is held back for up to 10 seconds, or until the answer starts, so a retry sends nothing twice; past 10 seconds the thinking streams live, and a 400 after that reaches the client. Code Assist writes the stream's error as a bare JSON line with no `data:`, read as well. A 400 that still comes says the model turned down a call it built, and how many times it was asked, since Google's words alone read as a region or account block |
| 401 | 401, sign-in kept |
| 404 | 404 "model … not found" |
| Refresh refused | 401, `x-magpie-sign-in: expired` |

## Usage

Each model has a window from its `quotaInfo`:

- The window reads 100% used when Antigravity leaves the fraction out.
- It says the model's family (Gemini, Claude, GPT-OSS).
- For a level, it also names the model magpie offers.

Then `retrieveUserQuotaSummary`'s groups give the pools that models share,
each with a 5-hour and a 7-day window (`aside`). Each model is put in the
pool it reads from:

- a group whose versioned name is the model's own (Gemini 4 Argon);
- else the group of its family, when the model reads like one of that
  group's windows;
- else a pool of its own, named for the model, when it reads otherwise.

A read that works says the sign-in works (`signIn: "renewed"`), so a
"sign in again" mark magpie set before, from a request's 401 or a refresh
that failed, goes (0.2.8; before, the account stayed signed out in magpie
while its quota read fine). A read that fails leaves the mark as it is.

## Web Search

The plugin registers a magpie `search` hook (`antigravity:antigravity`)
backed by Antigravity's Google Search grounding (`tools: [{ googleSearch: {} }]`
on an available Flash model with minimal/zero thinking on the signed-in
Antigravity account), returning grounded pages with URLs and snippets.

## Not carried over from the built-in

- Resting an account that Antigravity turned away for 6 hours, and asking
  its other accounts first. The 400 above makes magpie try the next
  account at once.
- Image models (drawing) as an OpenAI images endpoint.
- `countTokens` answers 404, so magpie estimates the count.
- Sending the system prompt as written: the plugin always breaks up the
  turned-away lines.
- Importing many accounts at once: an import signs in one account.
- Model names from models.dev: a model Antigravity leaves unnamed is named
  for its id.
