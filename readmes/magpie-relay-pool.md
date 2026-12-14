# magpie-relay-pool

[English](README.md) | [简体中文](README.zh-CN.md)

One [magpie](https://usemagpie.ai) provider for all your relays: **each account is its own pair of API key + endpoint**, each speaking its own protocol (OpenAI Chat Completions, Anthropic Messages, or Gemini). Models are listed per account, and requests go to the endpoint they belong to — no more one provider entry per line of the same upstream.

## Why

magpie's built-in custom provider is "one endpoint + N keys": all keys share the same base URL. To let different keys hit different endpoints (multiple lines of the same upstream, different domains, different protocol ports), the built-in way is to create several providers.

This plugin turns it around: **one provider, many accounts, each carrying its own endpoint**.

| Built-in provider | Relay Pool plugin |
| --- | --- |
| 1 endpoint × N keys | N accounts × (1 key + 1 endpoint) |
| Model catalog fetched once per endpoint | Model catalog fetched per account |
| Keys rotate, URL shared | Requests routed to each account's own URL |

## Install

```bash
magpie plugin add D:\path\to\magpie-relay-pool   # local folder
# or, once published:
magpie plugin add github:aqiu817/magpie-relay-pool
```

## Use

Add accounts to the **Relay Pool** provider on magpie's Providers page (or `magpie plugin login relay-pool`). Each sign-in asks for:

- **API Key** — the key of this endpoint; leave empty for keyless endpoints (local gateways / free stations)
- **Endpoint base URL** — only the part before `/v1` (e.g. `https://api.example.com`); the plugin appends the suffix per protocol. Full endpoints (`/v1`, `/chat/completions`, `/v1/messages`) are trimmed back to the base automatically
- **Protocol** — `openai` (Chat Completions, default) / `anthropic` (Claude Messages) / `gemini` (Gemini Code Assist); left empty, it is sniffed from the URL (`/v1beta` or googleapis.com → gemini, `/messages` or `/anthropic` → anthropic, otherwise openai). An explicit choice wins
- **Station name** — optional; use the same one for keys of the same station: model display names get the station prefix (e.g. `Station A / gemini-2.5-pro`), different stations keep their own; falls back to the label
- **Label** — optional, shown in the account list

Add as many accounts as you have lines. Each account:

- Fetches its own `/models` (one account failing never blocks the others; gemini stations list `{base}/models`, keeping only `generateContent` models)
- Sends its own key to its own endpoint (credentials only ever go to the host the account configured)
- **Anthropic accounts**: models are declared as `@ai-sdk/anthropic`; Chat-shaped client requests are translated to Messages by magpie's gateway; auth follows the third-party convention of sending both `x-api-key` and `Authorization: Bearer`, retrying single headers one by one when refused (mirrors the built-in `RetryOneAuth`)
- **Gemini accounts**: models are declared as `@ai-sdk/google` (Code Assist); the gateway forwards Gemini contents-shaped requests to `{base}/models/{id}:streamGenerateContent`; auth header `x-goog-api-key`
- **sub2api-shaped upstreams**: reads `GET /v1/usage` automatically; all three modes — quota key (`quota.limit/used/remaining`), rate windows (`rate_limits` 5h/1d/7d), subscription groups (`subscription` day/week/month) and wallet balance (`balance`) — show on the Usage card; non-sub2api stations degrade to no card. **Same station, multiple keys** (same `station`): wallet/subscription modes share a per-station cache (one network call for many keys), `quota_limited` stays per-key (key-level quota)
- Refusals rest/switch by magpie's account routing rules, same as built-in multi-account

When one model appears in several accounts, any serving account can take it.

## How it works

- `auth` hook: an `api` method whose `prompts` collect key + endpoint + protocol + station into the account's `metadata`; sign-in lightly verifies with `GET /models` (only auth refusals block, network jitters pass; an Anthropic account refused on both headers retries single ones)
- `loader`: one instance per account. `fetch` always rebuilds the URL from that account's `metadata.endpoint` (dropping magpie's plugin-shaped host); credentials never go to another host; with a key it adds the auth headers (Anthropic both-header convention / gemini single), keyless endpoints get placeholder auth headers stripped
- `provider.models`: the host asks once per account; the plugin fetches the catalog with that account's endpoint+key and declares, flat on each entry, `api = { id, url, npm }` (the host's convention when assembling `plugin.Model.NPM/URL`; the nested `provider.npm` only works on a config hook's models) — the npm decides the gateway's upstream protocol: `@ai-sdk/anthropic` → Messages, `@ai-sdk/google` → Code Assist envelope, otherwise Chat Completions; per-account model visibility and routing stay with the host (`AccountServes`)
- `usage`: reads sub2api-shaped `GET /v1/usage` (Bearer account key) into usage windows; other shapes degrade to empty windows. The per-station shared cache merges by station/endpoint (wallet/subscription share per station, quota stays per key)

## Dev

```bash
npm test          # node --test test/plugin.test.mjs (41 tests: URL rewrite / account isolation / three protocols / catalog merge / sub2api usage / same-station sharing / sniffing)
node devtools/mock-stations.mjs   # four local mock "stations" (:34901 openai+quota (two keys) / :34902 openai / :34903 anthropic+subscription / :34904 gemini+wallet)
```

Verified on a real magpie (2026-12-12 ~ 12-13, magpie Windows 0.1.6125):

- Multiple accounts (openai :34901 + anthropic :34903 + gemini :34904) each routed to their own port through the gateway, catalogs merged per account
- Anthropic account: Chat client requests translated to Messages and landed on the anthropic station; Anthropic client requests relayed as-is on `/v1/messages`; the mock station refusing both headers saw the plugin retry single ones (both-auth → single header, station log)
- **Gemini account**: `/v1beta/models/relay-pool/mock-g:streamGenerateContent` end-to-end 200; the mock station received the native Gemini path (`POST /v1beta/models/mock-g:streamGenerateContent`), candidates streamed back correctly; the flat `api={id,url,npm}` entry is what makes the host treat the model as Gemini (the nested `provider.npm` is not read from a models hook)
- Station prefix: `station` (falling back to `label`) reaches the model display name, saved as `Station / claude-opus-5-5`
- Usage cards: quota accounts show "balance $7.5 left of $10 · 5h window 25% used", subscription accounts show day/week/month pace + plan until (`magpie quota relay-pool` output); same-station sharing covered by tests in both modes

## License

Apache-2.0
