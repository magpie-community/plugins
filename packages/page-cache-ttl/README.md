## 中文说明

在 Magpie 窗口里看到**每种模型、每个服务商的 Prompt Cache 实际保留了多久**。

它只读本机的 `usage.jsonl`，不读 prompt 正文、请求体、会话记录或凭据。页面把两件事分开：

1. **观察区间**：从你自己的连续会话里，用命中（`cache_read > 0`）给出下界，用缓存活动后的未命中给出上界；带置信度、会话数和最近证据。
2. **服务商公布的 TTL**：Anthropic、Kimi、OpenAI、DeepSeek、Gemini、xAI、Qwen、智谱等各自文档里写的时长，以及 API 实际报告给账本的 1h / 5m 写入拆分。声明值只作参考，永远不混进观察区间。

任何服务商都能显示观察区间；没有公布 TTL 的服务商只显示观察值。Kiro 这类只报告 credits、不统计缓存 token 的服务商会被单独标出，不会把 0 当成未命中。

```sh
magpie plugin add @magpie-community/page-cache-ttl
```

# @magpie-community/page-cache-ttl

## English

A page in Magpie's window that estimates **how long each provider keeps a prompt
cached**, for every provider in your usage history. The page reads this machine's
`usage.jsonl` only: no prompt text, request bodies, transcripts or credentials. The optional keepalive hook holds a request body in memory for the TTL window, never on disk, and is off by default.

```sh
magpie plugin add @magpie-community/page-cache-ttl
```

## What it shows

For each provider, account and model (and each upstream an aggregator names):

- **Observed retention.** The longest gap between continuous calls in one
  session with `cache_read > 0` is a lower bound: some cached prefix survived
  that long. The shortest gap after cache activity with `cache_read = 0` is an
  upper bound, when the prompt did not shrink like a compaction. A miss under
  five minutes is kept as evidence but does not bound anything: no vendor
  documents a cache that short, so it is a changed prefix or another backend,
  not an expiry. The page shows the range, its hit/miss samples, sessions,
  confidence and recent evidence.
- **Published TTLs.** What the vendor's own documentation says, with a source
  link, plus the writes the API reported. A 1-hour / 5-minute split is reported
  by providers that expose it (Anthropic and Kimi's Messages API); a write with
  no split is only called a default where the vendor's billing guarantees one.
  A relay that keeps its own TTL is never assumed to inherit its vendor's.
- **Magpie's warm window.** How long Magpie's affinity treats a conversation's
  cache as worth staying on this account, from
  [`internal/gateway/affinity.go`](https://github.com/yetone/magpie/blob/main/internal/gateway/affinity.go):
  five minutes by default, one hour for ChatGPT (Codex) accounts, DeepSeek's own
  API and Anthropic's 1-hour writes.

The observed range covers every provider that reports cache reads, including
plans and relays whose provider id is not a vendor name. A provider is matched
by its upstream, then its id, then the model family, so `opencode-go` serving
`deepseek-v4.1-flash` is shown with DeepSeek's published notes while its range
still comes from your own calls. Kiro reports only credits, so its calls are
marked **not counted** rather than read as misses.

## Keeping the cache warm (opt-in)

The same package ships a Magpie gateway hook. After a reply that used a cache,
it replays the same request through the local gateway just before the TTL ends,
with one output token. The replay keeps the prompt prefix byte-identical, so it
is billed as a cache read instead of the next turn writing the whole prompt
again. It is **off by default**; the page's KEEP WARM panel turns it on per
provider.

- **When it pings.** Anthropic and Kimi: 4m45s before the 5-minute cache, or
  59m45s when the request asked for the 1-hour cache. OpenAI: 29m on GPT-5.6 and
  later, 4m45s on older models, and 12h/24h when the request asks for those.
  ChatGPT (Codex) and DeepSeek: 59m45s. Qwen is optional at 4m45s. Gemini, xAI,
  Zhipu GLM and Kiro stay off: either no TTL is published or there is nothing
  to count. The page's observed **upper** bound shortens a vendor default when
  the ledger has seen an earlier miss; a lower bound alone never does, and a
  long TTL the request asked for is kept as asked.
- **When it stops.** The conversation's next real request (its reply starts a
  new timer), a 401, 402 or 429, two pings in a row that read less than half
  their prompt from the cache, the maximum number of pings (6 by default), the
  switch going off, or the plugin host exiting. Pings are timed from when the
  request before them was sent, not from when its reply ended.
- **What it costs.** Each ping reads the whole context from the cache and
  writes one output token. On a subscription it counts against the plan's
  allowance. The page shows the pings and cached tokens the host has sent.
- **What it keeps.** The request bodies held for a ping live in memory only, at
  most 32 conversations, and are never written to disk. The settings file
  (`cache-keepalive.json`), the status file (`cache-keepalive-status.json`) and
  the observed ranges (`cache-ttl-observed.json`) carry no prompt, account, key
  or session.
- **How it replays.** It sends the accepted request back through Magpie's own
  gateway with `metadata.thread_source`/`x-codex-turn-metadata` set to
  `cache_keepalive`, so the request log names the ping *Cache keep-alive* and
  this page's TTL evidence skips it. It relies on Magpie's translation being
  stable for the same request; a middleware that rewrites the body can make a
  ping miss, and two misses stop it.

The pattern follows the devin CLI's `cache_keepalive.rs` (the same request every
285 seconds, `max_tokens` 1), cachebeat's inactivity timer, and Anthropic's own
advice to send a pre-warm request at least every five minutes. OpenAI and Grok
cache automatically; their docs publish no keepalive endpoint, so the hook uses
their TTL as an interval only when the page turns them on.

## Providers with published lifetimes

| Vendor | Cache | Published lifetime |
|---|---|---|
| Anthropic | explicit | 5m default; 1h with `cache_control.ttl` |
| Kimi | explicit | 5m default; 1h with `prompt_cache_options.ttl` or `cache_control.ttl`; each hit renews it |
| OpenAI | automatic | 30m default on GPT-5.6 and later, 12h optional in the Responses API; older models 5-10m in memory, up to 24h with extended retention |
| ChatGPT (Codex) | automatic | one hour, measured on a real Codex thread |
| DeepSeek | automatic | unused prefixes cleared usually within a few hours to a few days; Magpie keeps one for an hour |
| Google Gemini | automatic | implicit cache: best-effort TTL up to 24 hours, evicted earlier by capacity and routing |
| xAI | automatic | no lifetime published; entries can be evicted at any time |
| Qwen | explicit + implicit | explicit cache 5 minutes, reset by each hit; implicit entries cleared periodically |
| Zhipu GLM | automatic | no lifetime published |

The table lives in [`lib/providers.mjs`](lib/providers.mjs), one profile per
vendor with its source URL. The vendor pages were read on 2026-12-02.

## How it works

- `page/index.html` and `page/boot.js` are the launcher Magpie sandboxes. They
  read the theme, the language and the plugin's options, then navigate the
  frame to the local service. They never probe it: a plugin page's CSP is
  `connect-src 'none'`.
- `index.mjs` is the OpenCode v1 plugin Magpie's Bun host loads. Its `server()`
  starts `server.mjs`, a zero-dependency Node 22+ HTTP service on
  `127.0.0.1:3497` by default.
- `lib/analyze.mjs` turns the ledger rows into groups, observed ranges and
  declared TTLs. It has no I/O, so the tests call it directly.
- `app/` is the page the service serves. It draws the groups, the vendor panel
  and the evidence tables in English or Chinese.
- Magpie frames a plugin page as `sandbox="allow-scripts"`, an opaque origin.
  The page's CSP therefore names its own loopback origin, and its static files
  answer `Access-Control-Allow-Origin: *`: without both, WebKit refuses
  `app.js` and every fetch, and the page stays a static shell (the failure
  page-usage-board hit in #1500).

The service binds loopback only and checks `Host`. Every `/api` route except
`/api/health` needs a token generated at each start and injected into the HTML
this instance serves. The token is read from the `x-cache-ttl-token` header
only: never from a URL, so it cannot land in a proxy log or browser history. A
sandboxed frame's `Origin: null` is accepted, since it still needs the token;
a foreign origin is refused.

## Options

| Option | Default | Meaning |
|---|---|---|
| `port` | `3497` | Service port. `magpie.page.service.option: "port"` tells Magpie to pass the user's choice to `server(input, options)`. |
| `usageFile` | resolved | An explicit `usage.jsonl`. Without it the service resolves Magpie's config the way Magpie does: the host's cwd when it carries `usage.jsonl`/`plugins.json`/`providers.json`, else `XDG_CONFIG_HOME/magpie`, else `~/.config/magpie`. `USAGE_JSONL` overrides it. |

## What it does not do

- It does not read Claude Code transcripts, OpenCode sessions, prompts or
  request bodies. The ledger's token counts are enough.
- It cannot estimate a provider whose calls report no cache tokens at all: with
  no hit and no miss there is nothing to bound. That is named as "not counted"
  where the vendor is known to work that way, and "not enough evidence"
  otherwise.
- It does not turn a vendor's published TTL into an estimate. Eviction, routing,
  prompt changes and compaction can all end a cache earlier; the observed range
  is the user's own evidence.

## Tests

```sh
node --test test/*.test.mjs
```

The tests pin the analysis clock, build a temporary `usage.jsonl`, start the
service on port 0 and check the guards (host, origin, token, traversal), the
provider profiles, both languages and the page's launcher.
