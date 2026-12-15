# monk

[Monk](https://monk.party) with your API key, in [OpenCode](https://opencode.ai)
and [magpie](https://usemagpie.ai). Monk fuses several upstream models behind
one gateway and sells them as monthly combos; it serves OpenAI's chat
completions at `https://monk.party/v1`, so this plugin signs every request with
your key and agents reach its models like any other provider — multi-account,
fallback, quotas and all.

**Provider id:** `monk`

## Sign-in

The key in the purchase email of a Monk plan (or a Monk Pro key), pasted in the
app or with `magpie plugin login monk`. It is stored as
`{ "type": "api", "key": "…" }` in OpenCode's `auth.json` and magpie's
`plugin-auth.json` (permissions 600).

An expired subscription's key is answered `401` by `POST /v1/chat/completions`
and `GET /v1/models`; the plugin passes that through and lets the account be
marked for sign-in again, so smart routing stops choosing a key that cannot
answer. `GET /v1/me` still answers for such a key, which is why the card keeps
saying when the plan ended.

If your magpie already has a provider of your own called `monk` (for example
`magpie provider add monk …`), the id is taken and this plugin is loaded as
`monk-plugin`, with models as `monk-plugin/monk-coding`. Remove the older one
first:

```sh
magpie provider rm monk
magpie plugin add @magpie-community/opencode-monk-auth
magpie plugin login monk
```

## Models

The subscription's four combos, and the three pay-as-you-go Monk Pro models for
a key with a Pro wallet. `GET /v1/models` is read per account, so the picker
offers what the key actually has; when that call fails, the declared list stays
so the picker keeps working offline.

| Model | What Monk serves | Context / output |
| --- | --- | --- |
| `monk` | the balanced combo | 128K / 32K |
| `monk-fast` | the fast combo | 128K / 32K |
| `monk-coding` | the coding combo | 128K / 32K |
| `monk-free` | the free tier, and where traffic over the daily cap is routed | 128K / 32K |
| `monk-opus` | Claude Opus, billed from the Pro wallet (`Pro`) | 200K / 32K |
| `monk-astra` | ChatGPT Astra, billed from the Pro wallet (`Pro`) | 200K / 32K |
| `monk-neon` | Gemini Neon, billed from the Pro wallet (`Pro`) | 200K / 32K |

Monk fuses several Flash-class upstreams behind each combo and publishes no
per-combo window, so the sizes here are conservative: every hop that fits is
tried, and the smallest window is the one that always works. Only the ids above
are accepted — a key that calls `gpt-4o`, `claude-*` or any other upstream name
is refused with `model_not_found`.

All seven take tools and images. Reasoning is declared off: Monk's
OpenAI-compatible route has no `reasoning_effort` field to set, and a model that
thinks on its own does so inside `content`.

## Usage

The card reads `GET /v1/me`, which Monk keeps answering for an expired or
limited key:

| Window | What it counts | Reset |
| --- | --- | --- |
| 1 hour | requests (`480`) | rolling |
| 6 hours | requests (`1,600`) | rolling |
| Today | prompt tokens (`300M`) | 00:00 Beijing |
| Daily cost | CNY spent (`¥300.00`) | 00:00 Beijing |
| Monk Pro | what is left in the wallet | — |
| Monk Pro · today | CNY spent from the wallet, of its daily limit | 00:00 Beijing |

The plan line says "Subscription expired", "Subscription · N days left" or
"Monk Pro"; the date under it is `plan.expires_at`. When Monk is holding the
key back (`limits.limited`), the card says so in Monk's words. Three buttons
open the account's pages on monk.party: **Renew** (`/me/#keys`), **Monk Pro**
(`/me/#pro`) and **Dashboard** (`/me/`); they appear only in a magpie new enough
to show card actions.

`magpie quota --json` carries the same windows, so routing sees how much is
left instead of guessing. The daily cap is not a wall: over it Monk routes the
request to `monk-free` itself, which is why `monk-free` is declared too.

## Each agent's own bucket

Monk keeps usage, budgets and loop pauses per agent, keyed by the
`X-Monk-Agent` header (1–64 characters of `A–Z a–z 0–9 . _ : -`). magpie names
the calling agent, so the plugin passes that name on — `pi` stays `pi`, a
percent-encoded `claude%2Fcode` becomes `magpie` because Monk would refuse the
slash, and a request with no caller is `magpie`. Without this every agent would
share one bucket, and one agent's budget or loop pause would stop the others.

## Concurrency

Monk keeps four requests in flight per key (`limits.concurrency.limit` in
`GET /v1/me`) and answers a fifth with `429 concurrency_limit`, so the plugin
declares `maxConcurrency: 4` (and `auth.maxConcurrency`, the same, on the
account). Reading the limit per account is not possible in the hook, so it is a
constant; a plan that changes it is adjusted in `package.json`.

## Notes

- OpenAI's chat completions only. Monk also serves Anthropic's `/v1/messages`
  and OpenAI's `/v1/responses`; this plugin does not use them, so an Anthropic
  body never reaches Monk through it.
- No `cost` is declared: Monk prices in CNY and magpie counts in USD, so a
  converted number would be invented. The card shows the real CNY spend.
- No check-in: Monk has none.
- No `Idempotency-Key`: magpie never retries a request it did not send, and a
  key that is regenerated would outlive its purpose.
- `X-Magpie-Sign-In: kept` is deliberately not sent on a `401`: an expired
  subscription must mark the account, or routing would keep choosing it.

## Development

```sh
bun test
bun scripts/check.mjs monk
```

MIT. Not affiliated with Monk.
