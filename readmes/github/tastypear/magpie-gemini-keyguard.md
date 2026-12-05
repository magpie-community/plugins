# magpie-gemini-keyguard

magpie / OpenCode provider plugin for **Gemini AI Studio API keys**, with one
job: when Gemini rejects a *key*, hand magpie a failure it can fail over on.

## The problem

magpie never retries a generic `400` (`docs/reference.md`: "Any other 400 is
never asked again"). Gemini answers a dead key with exactly that:

```
HTTP 400  INVALID_ARGUMENT  reason: API_KEY_INVALID  "API key expired."
```

So a retired key in a routing group or a key pool sticks: magpie surfaces the
400 to the agent and never asks the next account or the group's next member.

## What this plugin does

A provider plugin's `loader` returns its own `fetch`, so this plugin sees every
response before magpie does. It re-emits **only key-level 400s** as `401`:

| Gemini answers | plugin returns | magpie then |
|---|---|---|
| `400` key invalid / expired / not found / malformed (`Invalid Auth key.`) | **`401`** | marks that account refused and moves on at once — next key, next group member |
| `400` anything else (shape, modality, safety) | `400` as-is | unchanged (never asked again, same as before) |
| any other status | as-is | unchanged |

The body is passed through untouched, so the agent still shows Gemini's own
message.

Set `status=429` instead if you prefer the key to rest for a while rather than
be marked until it is signed in again:

```sh
magpie plugin options gemini-keyguard '{"status": 429}'
```

## Thought tags

magpie strips a Chat reply's leading `<thought>…</thought>` for its built-in
providers, but deliberately not for a plugin's ("a plugin's Chat text is read
as OpenCode reads it, as it came" — `decoderOf` builds the plugin's decoder
with `past: true`). Google's OpenAI-compatible API still sends the tags: asked
for its thoughts (`thinking_config.include_thoughts`), Gemini wraps them in
`<thought>…</thought>` in the text, marks the chunks carrying the opening tag
with `extra_content.google.thought`, and lets the closing tag ride the first
unmarked text chunk. Left as they come, the tags reach the agent as literal
text — Codex printed `</thought>` before every answer.

The native Google Gemini provider strips them; this plugin does the same work
on the wire, so its replies are shaped as the native path's:

- marked thought chunks go out as `reasoning_content`, without the tags;
- a whole (non-streamed) reply's thought goes to `reasoning_content`, and the
  text after its close stays `content`;
- tool calls and their `thought_signature`s, usage, `[DONE]`, error frames —
  everything else passes as it came;
- a close tag written inside Markdown code (an example in the answer, not a
  boundary) is left alone, as the native decoder's own reader is.

Model entries also carry `reasoning: true` now, so magpie lists them with
`supports_reasoning` and the effort levels the built-in Google Gemini shows.

## Install

```sh
magpie plugin add D:/program/magpie-gemini-keyguard
# or, once this repo is on GitHub:
magpie plugin add github:tastypear/magpie-gemini-keyguard
```

Then add one **account per API key** (the plugin's “Gemini API key (AI Studio)”
sign-in): `magpie plugin login gemini-keyguard`, or *Add account* in the app.
Every key becomes its own account, so a dead one is skipped and the next one
answers.

Network: the plugin's fetch is the plugin host's `globalThis.fetch`, so it
follows the host's `HTTPS_PROXY` / `HTTP_PROXY` environment (and magpie's MITM
CA). Set a provider proxy if you need one for the app too:

```sh
magpie provider set gemini-keyguard proxy=socks5://127.0.0.1:4220
```

## Models

The account's own catalog is live: `provider.models()` asks Gemini's
`/v1beta/models` with that account's key, keeps everything that supports
`generateContent`, drops non-chat modalities (tts, live, embedding, transcribe,
robotics, lyria, genie, aqa), and takes names and context/output limits from the
API. A model the vendor adds shows up on the next refresh with no plugin update.
Every key's project lists 67 models today; 39 of them are chat-capable.

A static list of 19 (including `gemini-4-hydrogen/carbon/neon/argon`, the
`3.6/3.7/3.8-flash` line, `gemma-4`) is a fallback only: before sign-in, or if
the catalog request fails, so the provider row never shows "0 models".

**magpie's 24-model default.** With no model picked for the provider, magpie
exposes only the first 24 of its catalog (`none picked, so only the first 24`).
Expose the rest with:

```sh
magpie provider models gemini-keyguard +gemini-4-hydrogen
```

or tick them in Providers › Gemini (KeyGuard). `magpie provider models
gemini-keyguard` shows the exposed count and what is held back.

## Verify

```sh
node --test test/guard.test.mjs
```

End to end: a routing group whose first member is this provider with one expired
key and one good key, followed by another provider as the last member. The log
shows `on gemini-keyguard failed: 401`, then the next candidate answers — the
group no longer surfaces the 400.

## Limits

- Only `400` is reclassified. A revoked key that Gemini answers with `403` already
  fails over natively.
- Accounts marked by a 401 stay marked until you sign the key in again (add the
  same key as a new account after renewing it). `status: 429` avoids the mark at
  the cost of periodic re-probing.
- Depends on the plugin contract as documented in magpie's
  `docs/subsystems/provider-plugins.md`; the `fetch` in `loader` is the hook that
  makes the reclassification possible. There is no gateway-module alternative:
  middleware never sees a provider's non-2xx response.

## License

MIT © tastypear