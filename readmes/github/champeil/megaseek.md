# MegaSeek

A [magpie](https://usemagpie.ai) provider plugin for
[MegaSeek](https://megaseek.dev) — the relay that gives every account a free
**DeepSeek V4.1 Flash** allowance of 100 million tokens a day.

Modelled on the [100milionseek plugin](https://github.com/zZ783/100milionseek)
(MIT), adapted to MegaSeek's own API. What the plugin adds beyond a plain
`providers.json` entry:

> **声明 / Note on usage figures.** MegaSeek 没有开放远程获取用量的接口
> （无 usage/quota 端点，`GET /v1/models` 也不带配额头），用量只能本地
> 统计：插件把每次聊天响应头里的官方快照记到本地账本。因此新添加的
> key 在保存时、以及每个新的一天（UTC）第一次打开用量窗口时，插件会
> 自动发一条最小聊天（`max_tokens: 1`，含 MegaSeek 自身开销约几百
> token）来取得官方快照、显示真实用量；之后当天不再重复发。介意的话
> 可设插件选项 `seedUsage: false` 关闭，代价是新 key 要等第一次真实
> 请求后才显示用量。
>
> MegaSeek exposes no API for fetching usage remotely (no usage/quota
> endpoint, and `GET /v1/models` carries no quota headers), so usage can
> only be counted locally: the plugin records the official snapshot from
> each chat response's headers into a local ledger. A newly added key
> therefore sends one minimal chat (`max_tokens: 1`, a few hundred tokens
> with MegaSeek's own overhead) when it is saved, and again the first
> time the usage window is opened on a new UTC day, so the real figures
> show immediately; it does not repeat that day. Set the plugin option
> `seedUsage: false` to turn the probe off, at the cost of a new key
> showing no figures until its first real request.

- **The daily allowance, counted locally.** MegaSeek has no usage
  endpoint, and its `x-quota-*` headers ride on chat responses only —
  `GET /v1/models` carries none (verified with a real key, 2026-12-22) —
  so fetching usage remotely can never read the spend. Instead every
  response is recorded to a local ledger
  (`~/.config/magpie/megaseek-usage.json`, one entry per account keyed by
  a hash of the key, never the key itself): the header snapshot plus that
  request's own `usage.total_tokens`, or a plain local accumulation when
  a response carries no headers (streams report usage in a final chunk).
  `usage` reads only that file — the web page, the CLI and a restart all
  show the same figures, with no remote read to time out. A freshly added
  key has no ledger entry yet, so at sign-in (and when the window is
  first opened on a new day) the plugin seeds it with one minimal chat
  (`max_tokens: 1`, a few hundred tokens with MegaSeek's prompt overhead)
  whose response headers carry the official snapshot; the real figures
  show immediately instead of a made-up 0%. Set the plugin option
  `seedUsage: false` to turn that probe off.
- **A working reset time.** When the day is spent, MegaSeek answers 429
  `insufficient_quota` with no `Retry-After`; the plugin writes one from
  `x-quota-reset` (Unix seconds) so the account sits out until 00:00 UTC
  and magpie rotates to the next account. The other 429,
  `rate_limit_error` (10 RPM / concurrency), keeps its own short
  `Retry-After` untouched.
- **Per-account concurrency.** The Free plan admits 3 requests at once per
  account; the plugin declares `maxConcurrency: 3`, so magpie queues rather
  than collects 429s. A pass raises the cap — set the plugin option
  `maxConcurrency` to match.

## Install

```sh
magpie plugin add github:champeil/megaseek
# or from a local checkout: magpie plugin add ./megaseek
magpie plugin login megaseek
```

Then pick `megaseek/deepseek-v4.1-flash` as an agent's model.

## Sign-in

One API key, from <https://megaseek.dev/dashboard> (the docs say it starts
with `msk-`). The key is checked with `GET /v1/models` before it is saved:
rejected by the service → the sign-in fails with the service's own words;
service unreachable → the key is kept anyway.

The entered key is saved, not just used once: `authorize` returns
`{type: "success", key}` and magpie persists it in `plugin-auth.json`
(mode 600) under `megaseek`, so it survives restarts and is read back by
`loader`/`usage` on every request — no re-entering it. The plugin itself
never writes the key to its own files or logs. `magpie plugin logout
megaseek` forgets it.

One key is one account: sign in again with a second key and it is kept as
`megaseek#xxxxxx`, each saved the same way, with its own daily allowance,
usage window and concurrency slots — that is what magpie's account routing
(usage / rotate / smart) rotates between in real time. Signing in again
with the same key replaces that account instead of duplicating it.

> MegaSeek's terms say one account per person, and that opening accounts to
> get around the daily allowance ends all of them. Multi-account rotation
> is magpie's generic mechanism; whether to use it here is your call and
> your risk.

## Models

| Model | What it is |
| --- | --- |
| `deepseek-v4.1-flash` | The chat model. 200K context, streaming, tool calls, OpenAI-compatible. Counts against the daily allowance. |

Limits on the Free plan (public catalog, 2026-12-22): 100M tokens per UTC
day, resetting 00:00 UTC; 10 RPM; 3 concurrent. Passes and prepaid credits
exist in the docs but were switched off in the catalog at that date, so no
credit model is declared yet.

Note `x-quota-used` counts tokens used *before* the request that carried
it; the ledger adds that request's own usage on top, so the displayed
spend is current, not one request behind.

## What it does not do

No check-in: the allowance resets on its own at 00:00 UTC, there is no
daily-claim endpoint. No live-load report: MegaSeek exposes no
`/api/status` queue figure. No sign-in state to refresh — an API key does
not expire; a revoked key surfaces as a 401 on the next request. Spend
made outside this magpie (another client with the same key) is not in the
local ledger until the next chat response's header snapshot corrects it.

## Layout

```
index.mjs          the entry magpie loads
opencode.mjs       the OpenCode 1.x face
opencode2.mjs      the OpenCode 2.x face (byte-identical to the community copy)
src/index.mjs      the plugin: config, auth, provider.models
src/models.mjs     the model table, in both the small and the full shape
src/quota.mjs      x-quota-* headers → a usage window
src/ledger.mjs     the local usage ledger every response is recorded to
test/              the tests, run by `npm test`
```

## Development

```sh
npm test          # every test, no network
npm run check     # syntax check + tests
```

The tests use a `fetch` double; nothing talks to the service. To try the
real thing without touching your own magpie:

```sh
sb=$(mktemp -d)
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache \
      MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./megaseek
m plugin --json
m plugin login megaseek
m provider test megaseek
m quota
```

## Licence

MIT. Adapted from the 100milionseek plugin by zZ783; see LICENSE.
