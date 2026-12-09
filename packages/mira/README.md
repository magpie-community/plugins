# Mira for Magpie

`@magpie-community/opencode-mira-auth` — a Magpie provider plugin that puts the
models a **Mira** (mira.pro / MIRASIM) account can already call into Magpie: the
relay's own model menu with its context and price numbers, one row per account in
the quota panel, and the vendor's browser sign-in as a way to add an account.

> 中文：把 Mira 账号里的模型接进 Magpie —— 模型清单、额度按账号显示、支持浏览器登录拿号。
> 安装后在 Magpie 的 Providers 里选 Mira 登录即可。

## Requirements

| need | why | required |
| --- | --- | --- |
| Magpie ≥ 0.1.1243 | community plugins install from the `dist` branch | yes |
| Node ≥ 20 | the plugin itself | yes |
| Python ≥ 3.10 + `camoufox` | the **Sign in on mira.pro** method (`tools/login.py`) | no — importing a key works without it |
| Python + `curl_cffi` | Chrome-fingerprinted egress (`tools/egress.py`) | no — `MIRA_EGRESS=node` uses the built-in backend |

## Install

From the Magpie plugin center, or from a terminal:

```powershell
magpie plugin add @magpie-community/opencode-mira-auth
```

Then **Providers → Mira → connect**. Two sign-in methods:

1. **Mira account** — paste an API key, an exported token JSON, or a Mira data
   directory (`setting.json` + `secret.key`); the plugin unseals it, mints a device
   ticket and starts using it. Repeated sign-ins walk the remaining directories.
2. **Sign in on mira.pro** — a Camoufox window opens on the vendor's sign-in page;
   the session it ends up holding becomes an account. No key to copy.

`maxAccounts: 8` — each sign-in claims a slot under `mira`, `mira#xxxxxx`, …

## How it reaches the models

Mira rents upstream models behind one account and exposes them over the Anthropic
Messages protocol. There are two ways in, and the plugin tries them in order:

1. **Live bridge** (optional) — while a Mira agent session is running, Mira starts a
   loopback proxy at `http://127.0.0.1:<port>/g/<prefix>/u/<token>/s/<session>` and
   points its own `claude`/`codex` child at it. If you write that URL and its key to
   `~/.mirasim/mira-endpoint.json` (`{"baseURL": "http://127.0.0.1:…", "apiKey": "…"}`),
   the plugin forwards every request there instead of going to the relay. The file is
   re-read on every call, and the bridge dies with the session — handy while
   debugging a live one, nothing to rely on.
2. **Direct relay** (default) — `https://relay.mirasim.ai/v1`. Needs three things, all
   of which the plugin does itself:
   - the account token, unsealed from `setting.json` with the DPAPI master key in
     `<MIRASIM_HOME>/secret.key`;
   - a **device ticket**: `POST /v1/device/session` signed with the Ed25519 device
     key from `setting.json` → `device.privateKey`, cached for its 15-minute life;
   - a **sealed, signed leg** on every request: `mrs-sig-v2` headers
     (`x-mirasim-device` / `-ts` / `-nonce` / `-sig`) folded into one
     `x-mirasim-enc` blob (`mrs-seal-v1`, AAD `mrs-seal-v1\n<METHOD>\n<PATH>`).

   `crypto.mjs` is the signing core; `crypto-core.wasm` is the module Mira embeds
   in `server-main.cjs`, extracted verbatim. Plaintext signing headers are rejected
   (`401 client_outdated`), so the sealed leg is mandatory.

   The relay is region-gated: from some networks it answers
   `429 shared_quota_unavailable` before any credential check. Route the host
   through a proxy (`HTTPS_PROXY`) and that clears. Once signed correctly the relay
   answers business errors — on the accounts tested here,
   `429 credit_exhausted_shared` ("the platform's shared quota is used up; connect
   your own Claude / Codex account"). That is an account-entitlement limit, not a
   protocol problem: the request reached the model gate.

## Where the credential comes from

Give the plugin a Mira data directory and it does the rest: `setting.json` holds the
DPAPI-wrapped token and the Ed25519 device key, `secret.key` holds the master key
(readable by the same Windows user only). `MIRASIM_HOME` selects the directory
(default `~/.mirasim`); `MIRA_CREDS`, `MIRA_ENDPOINT`, `MIRA_ACCESS_TOKEN` override
the file locations; `MIRA_DATA_ROOT` is where the importer looks for `h1`, `h2`, …
when you hand it a parent directory.

Bridge capture is not shipped: writing `~/.mirasim/mira-endpoint.json` yourself is
the only way in through that path, and the relay path does not need it.

## Importing accounts

`maxAccounts: 8` — each sign-in claims one slot under `mira`, `mira#xxxxxx`, …

Every entry below is accepted as one prompt value (Settings › Accounts › the
`Mira account` method) or as one file in Settings › Accounts › Import files:

| Input | What it does |
| --- | --- |
| `~/mira-client/h1` | unseals that one data directory (`setting.json` + `secret.key`) |
| `~/mira-client` | walks one level down and unseals every `h*/` it can |
| `~/.mirasim/mira-creds.json` | a single-account creds file (`{access, refresh, userId}`) |
| `[{…}, {…}]` | array of creds objects, all imported |
| `{"accounts":[…]}` | same, wrapped under `accounts` / `creds` / `list` / `items` / `tokens` |
| `<access token>` | a bare token string (40+ chars, no spaces) |
| `device-accounts.json` | lists userIds but carries no token — the plugin resolves each id against the data directories on disk and says so when none of their `secret.key` files open |
| `device.json` | not a credential, rejected |

Repeated sign-ins walk the remaining unimported directories, so the CLI can add
one account per run:

```powershell
echo ~/mira-client/h1 | magpie plugin login mira --no-open
echo ~/mira-client/h2 | magpie plugin login mira --no-open
```

State lives in `~/.mirasim/mira-accounts/<userId>.json`; Magpie's own copy is
`~/.config/magpie/plugin-auth.json` (keys `mira`, `mira#xxxxxx`).

### Batch import from exported tokens

When you already hold a token export (`access_token` + `refresh_token`) plus the
data directory the account was used from, import both at once — the token file
supplies the credential, the directory supplies the Ed25519 device key that
`/v1/device/session` signs with:

```powershell
node tools/import.mjs "~/tokens/a@x.com.json" ~/mira-client/h9 `
                      "~/tokens/b@x.com.json" ~/mira-client/h10
```

Arguments come in pairs. Per pair the tool forces a refresh, writes
`~/.mirasim/mira-accounts/<userId>.json`, checks `/v1/limits`, and then adds or
updates the matching `mira` / `mira#<suffix>` entry in `plugin-auth.json` so the
account appears in Magpie. It prints the budget and the already-consumed
credits for every account it touched. `MAGPIE_PLUGIN_AUTH` overrides the config
path; relay calls need the same egress proxy the plugin host uses
(`HTTPS_PROXY=http://127.0.0.1:20808`, `NO_PROXY=127.0.0.1,localhost`).

### Signing in on mira.pro

The second sign-in method, **Sign in on mira.pro**, does the login the vendor's
own page offers: a Camoufox window opens on `https://mira.pro/signin`, you log in
there (mailbox code and all), and the token the page ends up holding is turned
into an account — no API key to copy, no token file to export by hand.

The same flow from a terminal:

```powershell
node tools/login.mjs                      # headed window, then import
node tools/login.mjs --email a@b.com      # names the browser profile
node tools/login.mjs --headless --timeout 300
node tools/login.mjs --no-import          # only write the token JSON
```

`tools/login.py` is the browser half. It keeps one persistent profile per account
under `~/.mirasim/browser-profiles` (`MIRA_PROFILES` overrides it); point
`CAMOUFOX_HOME` at a launcher of your own and it pins a fingerprint per account too.
It waits for `/api/auth/me` to answer `200`, then writes:

```
~/.mirasim/logins/<userId>.json   {email, user_id, name, plan,
                                   access_token, refresh_token, session_cookie,
                                   cookies, invite_bound, onboard_credits, …}
```

Both JWT cookies are picked by decoding their payloads (`sub` is a `usr_…`, the
one that expires first is the access token), so a renamed cookie does not break
the export. `tools/login.mjs` then takes the same path `tools/import.mjs` does:
`saveAccount` → forced refresh → `/v1/limits` → `plugin-auth.json`.

Options that matter:

| flag | why |
| --- | --- |
| `--proxy` | default empty (direct); a proxy URL routes the browser, e.g. `http://127.0.0.1:20808` |
| `--headless` | no window — only useful when the profile is already signed in |
| `--timeout` | seconds to wait for the login (default 900) |
| `--no-register` | import the account but leave `plugin-auth.json` alone (the plugin's own sign-in does this, Magpie keeps the row) |

A profile that is still signed in makes the run take seconds: the page answers
`/api/auth/me` on the first poll. An expired access cookie is fine — the refresh
cookie lets the page renew itself before the export. `MIRA_PYTHON` overrides the
interpreter (`python3`, or `python` on Windows), and `MIRA_SIGNIN_URL` the page.

## Relay quirks

`/v1/messages` is gated in three layers, all handled inside `provider.mjs`:

1. **Signed session** — every request carries `x-mirasim-device` / `-ts` / `-nonce` / `-sig`
   (Ed25519 over `method\0path\0ts\0nonce\0deviceId\0clientVersion\0credential\0body`) plus
   `x-mirasim-enc`, sealed with the relay's X25519 public key. The credential must be a
   `/v1/device/session` ticket, not the raw access token.
2. **Client allow-list** — `user-agent` must look like the Mira client or Claude Code
   (`claude-cli/2.0.1 (external, cli)`); anything else gets `403 permission_denied`.
3. **Body shape for `claude-*`** — `system` must be a plain string. `provider.mjs` flattens a
   text-block array and fills a default; without it the relay answers `400 bad_request`.

`deepseek-*` and `gpt-*` accept the same envelope but do not need `system`.

**Why a loopback proxy.** Magpie reaches a provider two ways: through the loader's
`fetch`, and straight at the loader's `baseURL` — its periodic model probe
(`kind: "provider_test"` in `~/.config/magpie/usage.jsonl`) does the latter. A bare
`baseURL` cannot sign, so the probe hit the relay unsigned, got
`401 this request must be signed`, and Magpie read that as the account's sign-in
having lapsed: `sign-in hook: lapsed Mira API key …` in `app.log`, the login greyed
out in the GUI even though the token was fine. The loader therefore hands out
`http://127.0.0.1:<port>/v1` and signs every request in-process before forwarding it
to the relay, whichever way it arrived. `config()` points the provider's `api` at the
same loopback root, so a probe that skips the loader is signed too. The port is
written to `~/.mirasim/mira-proxy.port`. A request that carries only an API key is
routed by the tenant id inside that key's JWT (`psn-usr_…`), so the probe still
answers as the account it belongs to; a request with no credential at all runs as
the newest account whose token has not aged out.

Access tokens live one hour and every refresh rotates the refresh token, so the
plugin renews 20 minutes early (`REFRESH_LEAD_MS`), re-reads the store before
renewing (two plugin hosts can race for the same refresh token), and falls back to
the token file an account was imported from (`metadata.source`) when the stored
refresh token has been rotated away.

A `429` is not always the account's own credit. `{"code":"plan_required","message":"平台的共享额度已用尽…"}`
means the free pool the relay hands out to accounts without their own Claude / Codex
subscription is empty — the same answer arrives for every model and for a hand-built
request that never touched this plugin, so the fix is on the Mira account (attach a
Claude / Codex sign-in), not here. Rate-limit 429s clear on their own after a few
seconds.

## Wire profile

Three things make a request look like the stock client rather than a proxy, and
`egress.mjs` owns all three.

**1. Header set and order.** Only what the profile lists is sent, in the profile's
order. Edit `~/.mirasim/mira-client-profile.json` (created on first run from
`DEFAULT_PROFILE`):

```json
{"headers": ["authorization: Bearer {auth}", "content-type: application/json", "accept: application/json",
             "accept-encoding: gzip, deflate, br, zstd", "user-agent: {userAgent}",
             "anthropic-version: 2023-06-01", "x-mirasim-client: {clientVersion}"],
 "userAgent": "claude-cli/2.0.1 (external, cli)"}
```

`{auth}` is the ticket (or the access token on the `api` path); `{userAgent}` and
`{clientVersion}` come from the profile and `setting.json`. Empty slots drop the
header. Inbound headers from Magpie are *not* forwarded, so `x-mira-account`,
`x-forwarded-*`, `cookie`, `origin`, `referer`, `accept-language` and `sec-fetch-*`
never reach the relay. `authorization` and `x-api-key` are never both present.

**2. TLS and HTTP/2 fingerprint.** The default backend is a Python sidecar
(`tools/egress.py`, `curl_cffi` with a Chrome impersonation profile), so the
ClientHello and the h2 SETTINGS frame match Chrome instead of Node's OpenSSL:

```
ja4  t13d1516h2_8daaf6152771_d8a2da3f94cd
h2   HEADER_TABLE_SIZE=65536  ENABLE_PUSH=0  INITIAL_WINDOW_SIZE=6291456  MAX_HEADER_LIST_SIZE=262144
```

`MIRA_EGRESS=node` switches to the built-in Node backend (no Python needed, but a
Node TLS fingerprint); it falls back automatically when the sidecar cannot start.
`curl_cffi` is created with `default_headers=False` — its defaults inject
`sec-ch-ua`, `Sec-Fetch-*`, `Accept-Language` and `Priority`, which is exactly the
leak this layer exists to avoid.

**3. Connection shape.** One account is one client: the Node backend keeps a single
keep-alive connection per account (`maxSockets: 1`, `pipelining: 1`, 60 s idle), and
the sidecar keeps one session per (proxy, impersonation) pair. Per-account egress
settings live in `~/.mirasim/mira-egress.json`, keyed by userId:

```json
{"usr_…": {"proxy": "http://127.0.0.1:20808", "impersonate": "chrome"},
 "default": {"proxy": "http://127.0.0.1:20808"}}
```

`proxy` falls back to `MIRA_EGRESS_PROXY`, then `HTTPS_PROXY`. Giving each account
its own exit keeps device key, IP and account aligned.

Check the current shape without touching the relay:

```powershell
node tools\wire-check.mjs          # header order + leak list, against a local echo
node tools\wire-check.mjs --peet   # ja3/ja4 and h2 settings, via tls.peet.ws
```

The echo run prints the loopback hop as well (`connection: Upgrade, HTTP2-Settings`,
`upgrade: h2c`, `host: 127.0.0.1:<port>`); those belong to the sidecar hop and are
replaced by curl_cffi's own set on the relay hop.

## Quota

`GET /v1/limits` — signed like every other relay call — answers the same window the Mira
client shows in its usage panel:

```json
{"subject":"usr_…","suspended":false,"paid":false,"unmetered":false,"degraded":false,
 "windows":[{"name":"30d","used":0.380023,"budget":1500,"reset_at":4950387344}]}
```

`used` / `budget` are absolute credits. The plugin's `usage()` hook converts them into the
percentage Magpie's bar expects and keeps the raw numbers in `amount` / `limit`.

### What a credit is

Measured against real requests (`used` before/after a call, token counts from the
response), the relay bills:

```
credits = (in*p_in + out*p_out + cacheRead*p_cr + cacheWrite5m*p_cw) / 1e6 * 100 * quotaFactor
```

`p_*` is the roster's `pricing` in USD per million tokens, `100` is credits per
dollar (1 credit = $0.01), and `quotaFactor` is the roster's per-model
multiplier — not a discount for us but the model's billing weight:

| factor | models |
| --- | --- |
| 1.00 | gemini-4-*, glm-5.4, minimax-m4 |
| 0.70 | claude-fable-5-1/5-2 |
| 0.50 | claude-opus-5*, claude-sonnet-5-5, claude-haiku-5-5, grok-4.7, kimi-k3.1-pro, deepseek-*, mimo-*, glm-5.3-flash |
| 0.10 | every gpt-6* id |

Verified per model: `delta / (list price x 100)` reproduced the factor to three
decimals on claude-haiku-5-5 (0.500), claude-opus-5-5 (0.500), gpt-6.1-sol
(0.100), grok-4.7 (0.500), minimax-m4 (1.000), glm-5.4 (1.000), kimi-k3.1-pro
(0.500), deepseek-flash (0.500), gemini-4-argon (1.000).

### Capacity per model

```powershell
$env:HTTPS_PROXY="http://127.0.0.1:20808"; $env:NODE_USE_ENV_PROXY="1"
node tools/quota.mjs
```

One block per account, one row per model:

| column | meaning |
| --- | --- |
| `in$/M`, `out$/M` | roster list price |
| `x` | `quotaFactor` |
| `out tokens` | how many output-only tokens the remaining budget buys |
| `in tokens` | same for input only |
| `1k+500 calls` | requests of 1k prompt + 500 output, no cache |

Cache reads/writes are charged at `cacheRead` / `cacheWrite5m`, so a
cache-heavy session lands between the `in tokens` and `out tokens` columns.
Budgets are per account and do not pool: two basic accounts are 2 x 1500
credits per 30d window.

## Models

The menu is the relay's own answer, not a list baked into the plugin:

| source | what it gives |
| --- | --- |
| `GET /v1/models` (signed) | the ids the router actually serves, in its order |
| `GET /v1/model-roster` (signed) | `agents` (id → CLI agent), `models` (label, `contextWindow`, `maxOutput`, `pricing`, `effort`, `inputModalities`), `served`, `withdrawn` |

Both are fetched through the signing proxy, merged, and cached in
`~/.mirasim/mira-catalog.json` with a 30-minute TTL. Served ids keep the
router's order; ids the roster still lists for an agent are appended
(`claude-opus-5` is served but absent from `/v1/models`), and anything in
`withdrawn` is dropped. An id that only exists in the roster has to prove
itself once — a `404 model_unavailable` retires it, which is how
`gpt-5.6-sol|terra|luna` and `kimi-code/k3` stay off the menu.

Each entry carries the roster's numbers instead of the old hardcoded
`200k/32k`:

- `limit.context` / `limit.output` from `contextWindow` / `maxOutput`
- `cost` from `pricing` (`input`, `output`, `cacheRead`, `cacheWrite5m`)
- `capabilities.reasoning` when `effort` is non-empty, `capabilities.attachment`
  when `inputModalities` includes `image`
- `options.agent` from `roster.agents`, else from the id prefix
  (`claude` → claude, `gpt` → codex, `deepseek` → dsh, `kimi` → kimi,
  `gemini` → gemini, `glm` → zcode, `grok` → grok)

Fallback order when the relay cannot be reached: disk cache → the app's own
`modelRosterCache` in `setting.json` → `FALLBACK_MODELS` (the 25 ids above).
`config()` re-reads the catalog on every call, so a roster change shows up on
the next Magpie reload without editing the plugin.

## Files

| file | role |
| --- | --- |
| `index.mjs` | plugin entry, exports `MiraPlugin` |
| `provider.mjs` | provider definition: config, auth, loader, device proof, models |
| `egress.mjs` | header profile, TLS backend, per-account connection and proxy |
| `tools/egress.py` | curl_cffi sidecar: Chrome-fingerprinted HTTP/2 egress |
| `tools/wire-check.mjs` | prints the outgoing header order and the egress ja4/h2 fingerprint |
| `tools/models.mjs` | prints the menu next to the relay's `/v1/models` (`--refresh` forces a round trip) |
| `tools/quota.mjs` | per account, per model: remaining credits and how many tokens they buy |
| `tools/import.mjs` | imports exported token JSONs into Magpie as one account each |
| `tools/login.py` | Camoufox sign-in on mira.pro: opens the page, waits for the session, writes the token JSON |
| `tools/login.mjs` | drives `login.py` and imports what it harvested (`--json` for machines) |
| `tools/call.mjs` | one-off `/v1/messages` call through the loopback proxy |
| `crypto.mjs` | `mrs-sig-v2` signing + `mrs-seal-v1` sealing |
| `crypto-core.wasm` | the crypto core Mira embeds in `server-main.cjs` |

## Troubleshooting

| symptom | cause |
| --- | --- |
| `429 shared_quota_unavailable` before any credential check | the relay is region-gated — route the host through a proxy (`HTTPS_PROXY`) |
| `429 plan_required` ("the platform's shared quota is used up") | the account has no Claude / Codex sign-in attached; the free pool it draws from is empty |
| `403 permission_denied` | the `user-agent` did not look like the Mira client — the wire profile was edited |
| the login row greys out after a while | the model probe reached the relay unsigned; check that the loader hands out the loopback `baseURL` (`~/.mirasim/mira-proxy.port`) |
| `400 bad_request` on `claude-*` | `system` was not a plain string — `provider.mjs` flattens it, so this means something upstream rewrote the body |

## License

MIT — see [LICENSE](LICENSE). Not affiliated with Mira / MIRASIM; the signing core
is a reimplementation of what the vendor's own client sends, kept here so the
plugin can talk to the relay the same way the official app does.
