# Magpie integration

## Plugin contract

The package is a Magpie page plugin. Its manifest declares `page.file` as
`page/index.html`, a local service on port `3488` (configurable through the
`port` option), and one provider-menu action named `fingerprint`. Magpie sends
the action as `{ id, provider: { id, name } }` to the page frame. The page boot
document captures this event before navigating to the service, so the selected
provider is preserved across the service navigation.

A current Magpie release with `page.service` support is required. The service is bound to loopback. In a
desktop window it is reached at `http://127.0.0.1:<port>`; in `magpie web`,
Magpie supplies `magpie.service`, a tokenized reverse-proxy URL. The service
does not expose the gateway listener. Its authenticated API accepts its local
page and the opaque `Origin: null` used by Magpie's sandbox, and rejects unrelated origins.
The page CSP names the validated local listener and, when proxied, the HTTP(S)
origin supplied by the page launcher in every fetch directive (default, script,
style, image and connect). Opaque sandbox frames cannot reliably match `'self'`:
WebKitGTK, magpie's Linux window, matches nothing to it there, so a policy of
`'self'` alone loads no script and the page stays blank. The launcher origin changes
only the document policy; the API bearer token and Host/Origin checks still apply.

When the bridge supplies no service, the launcher automatically falls back to
loopback only in a Wails desktop URL: the `wails:` scheme
(`wails://localhost` on macOS and Linux) or the reserved
`wails.localhost` host (Windows/WebView2). Plain HTTP(S) launchers are treated
as remote even when their host is `localhost`, `127.0.0.1` or `::1`, because
that can also be `magpie web` reached through SSH port forwarding. The choice
uses the browser-provided scheme and host rather than a query-string hint.

On Windows, a TCP port can be in an excluded range. Check
`netsh interface ipv4 show excludedportrange protocol=tcp` and the Magpie
plugin host log if the service cannot bind. Bun can report a Windows exclusion
as `EADDRINUSE`, `EACCES` or `EPERM`. Check for another listener too. Configure the plugin's `port` option to an available port.
On desktop, a launch that stays on "Connecting" retries the same local address
while the plugin host starts. If it still cannot navigate, the launcher shows
the address and a copy action. Magpie's
plugin iframe currently has no popup or top-level navigation permission, so
opening the system browser requires an upstream native bridge. Magpie's "page
didn't answer" message instead means the page did not complete the initial
host handshake; inspect the host log and
page loading errors to identify its cause.

If the launcher scripts cannot load at all, static HTML shows a clearly
desktop-only manual loopback link and tells remote-browser users to reload the
page or reopen Fingerprint from Magpie. It never navigates automatically. This
path cannot read plugin options: change `3488` in the link if you configured
another port. On an older Wails WebView2 host where both
`_magpie/bridge.js` and `boot.js` are disabled, recovery now takes one manual
click instead of automatic navigation after six seconds. Stock Magpie serves
the same static HTML to desktop and remote browsers, so retaining automatic
no-JS navigation only on desktop would require a host-side distinction.

## UI integration

The service page reconnects to Magpie using the upstream page bridge, vendored
with its MIT notice. Magpie supplies live theme tokens and language through
`hello` and `theme` messages. The interface uses the upstream base control
styles and a small selection of Magpie's list, group and segmented-control CSS.
It adds no sidebar or duplicate application header inside the plugin frame.
The launcher forwards the wallpaper setting so the initial frame can render
transparently. Standalone mode keeps its own theme and language controls.

When a restarted service refuses the page's token, the page reloads once.
A query parameter guards against reload loops even when sandbox storage is
unavailable. A successful request allows recovery from a later restart.

The iframe remains isolated: the bridge exchanges messages with its parent;
it does not access the parent DOM or load private host scripts. The pinned
upstream revision is documented in `THIRD_PARTY_NOTICES.md`.

## Gateway reads

The service reads `GET /v1/models` with `X-Magpie-Drawers: 1` for Magpie's
provider-qualified catalog, including when its client-facing list uses bare IDs
only. It asks under its own name, as it sends the samples, so the picker offers
the models the samples may use. Fingerprint uses the returned IDs for sampling
and filters out routing groups and image-only models. It validates batch targets
against a fresh catalog before sampling.

Magpie tells a caller with a gateway key, or on another computer, neither which
rows are routing groups nor which APIs a model is native to. The service then
reads the list a second time as a peer (`User-Agent: magpie`) and adds those
details by ID; it offers no model from the second list alone. A model only the
plugin may use has no details: its **Auto** protocol is Chat Completions, and an
`auto/…` or `…/group/…` ID counts as a routing group.

It reads `GET /v1/magpie/quotas?kept=1` for cached subscription account labels. The
`kept=1` form does not ask vendors for a fresh quota reading. Account rows are
projected to provider, user id, and display name (the account's alias, else
its user) only; upstream credentials, balances, and raw quota records are never
sent to the browser.

Gateway authentication uses `Authorization: Bearer <key>` when an API key is
configured. Loopback Magpie normally needs no key. A remote gateway must be
shared and requires its enabled gateway key. `X-Magpie-Account` can pin a
gateway request to one account id or signed-in user, but is only meaningful to
Magpie and is never forwarded upstream. A header value is ASCII, so a user that
isn't (`北冥`) is sent percent-encoded (`encodeURIComponent`), which Magpie
v0.1.2658 and later read back; an ASCII user is sent as it is.

Every request the plugin makes — the model catalog, the account read and each
sample — carries `User-Agent: page-fingerprint/<version>`. Magpie otherwise
names a request that carries no User-Agent after the gateway key, and a provider
kept to some agents (**Advanced → Allowed agents**) refuses that name: its models
never reach the picker and every sample comes back 403. Add `page-fingerprint` to
the provider's Allowed agents to let the plugin read the catalog and send the
samples. A custom header, a client preset or the provider's own Magpie
User-Agent setting still replaces this name where it applies.

Since 0.2.18 the plugin no longer goes by the name of its gateway key: a provider
that allowed that name needs `page-fingerprint` instead.

## Custom request headers

Under **Run settings → Advanced settings**, enter one `Name: value` per line.
For example:

```text
User-Agent: my-client/1.0
X-Client-Name: fingerprint
```

These headers apply to every sample in that batch, across Chat Completions,
Responses and Messages, and replace the plugin's own `page-fingerprint/<version>`
name where they name the same header. They are not sent to the model catalog,
account reads,
route metadata or reference downloads. Only header names are recorded in job
history and exports; values remain in memory for the run and are not saved by
the page. A later batch without custom headers uses the normal defaults.

For API-key providers, Magpie normally forwards the client's `User-Agent`.
Provider/model fixed headers or the provider's Magpie User-Agent setting can
override it. To explicitly forward a header, add its name to that provider's
`passHeaders` setting in Magpie; other custom headers such as `X-Client-Name`
require this list. Passed-through headers take precedence over fixed
provider/model headers. Subscription-account integrations may supply their own
headers instead. The plugin does not change provider settings.

Authentication, routing and transport headers remain managed by Magpie:
`Authorization`, `X-API-Key`, cookies, `Host`, `Content-*`, `Proxy-*`, `Sec-*`,
`X-Magpie-*` and connection-framing headers cannot be overridden here.
Use at most 24 headers and 8 KiB total, with printable ASCII values of at most
2048 characters each; duplicate names are rejected case-insensitively.

### Client identity presets

The preset menu fills the same editable header field. Selecting a preset replaces
its contents; editing the text returns the menu to **Custom**. Successful batch
submission clears both. The page also lists the exact header names to put in
the target Magpie provider's `passHeaders` setting, including `User-Agent` when
you need to override a fixed provider/model UA. Presets do not change the
selected API protocol or provider configuration, and loading them makes no
network request.

The following snapshots were checked on **2026-11-17**. Codex and OpenCode use
the product/version prefix of their real UA, omitting machine, terminal and
SDK-generated suffixes.

| Preset                 | Snapshot | Prefilled headers                                                                                         | Evidence and scope                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | -------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Codex CLI              | 0.169.0  | `User-Agent: codex_cli_rs/0.169.0`; `originator: codex_cli_rs`                                            | [Released client defaults and UA](https://github.com/openai/codex/blob/d32063f96c2dff1dc96af839b3952abb6acfeda4/codex-rs/login/src/auth/default_client.rs#L152-L175), release `rust-v0.169.0`. There is no separate stable `version` header.                                                                                                                                                                                                           |
| OpenCode               | 1.19.6   | `User-Agent: opencode/1.19.6`; `originator: opencode`                                                     | [Released OpenAI-provider hook](https://github.com/anomalyco/opencode/blob/f4e363c8295fa90a03dddc451882fffe8fbce357/packages/opencode/src/plugin/openai/codex.ts#L559-L568). Other providers have the UA but do not universally set `originator`.                                                                                                                                                                                                      |
| Cline                  | 4.1.26   | `User-Agent: Cline/4.1.26`; `HTTP-Referer: https://cline.bot`; `X-Title: Cline`                           | [First-party provider header builder](https://github.com/cline/cline/blob/4cdfb19a5e897b9e75827cbb4f280f322e27e44a/sdk/packages/llms/src/providers/request-headers.ts#L78-L101), with the [VS Code host version](https://github.com/cline/cline/blob/4cdfb19a5e897b9e75827cbb4f280f322e27e44a/apps/vscode/src/sdk/cline-session-factory.ts#L177-L185). This profile is for Cline's own API; its direct OpenRouter path does not add this identity set. |
| Roo Code               | 3.53.0   | `User-Agent: RooCode/3.53.0`; `HTTP-Referer: https://github.com/RooVetGit/Roo-Cline`; `X-Title: Roo Code` | [Header constants](https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/src/api/providers/constants.ts#L3-L7), used by its [OpenRouter handler](https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/src/api/providers/openrouter.ts#L151-L155).                                                                                                                                       |

Session/thread/request IDs, account fields, SDK runtime claims and protocol
capability flags are excluded.

There is no Claude Code preset, on purpose: Magpie never makes up Claude Code's
identity. Its gateway keeps the headers of the last Claude Code request it
relayed, and tests a relay "as Claude Code" with them; a made-up identity would
take the place of the real client's.

Gemini CLI was also checked. Its [native UA](https://github.com/google-gemini/gemini-cli/blob/4fa64e71b9b4e1bb65a86cc2863574f561b82340/packages/core/src/core/contentGenerator.ts#L242-L283)
contains version, model, platform and surface data; its SDK supplies
`x-goog-api-client`. Its native GenAI/Vertex/Code Assist transport is outside
this plugin's three supported protocols, so it is not offered as a protocol
profile.

## Job files

Each batch is saved as `jobs/<id>.json` under the data directory. A pinned
target keeps `account` (Magpie's id for the account: its user, an email or a
login, which routing matches and rests it by) and, when the catalog listed it,
`accountName`, in `config.targets[]` and `results[].target`. When every target
is pinned to the same account, `config.account` and `config.accountName` name
it too. Jobs saved before 0.2.2 have none of these fields and load as they were.

## Local development

```sh
bun run rebuild
bun start
```

The default gateway is `http://127.0.0.1:3425`. Set
`MAGPIE_FINGERPRINT_GATEWAY` (or `MAGPIE_ADDR`) when Magpie listens elsewhere.
Set `MAGPIE_FINGERPRINT_API_KEY` only when that gateway requires a key. The
service port is controlled by `MAGPIE_FINGERPRINT_PORT`; data defaults to
`~/.config/magpie/fingerprint`.

The standalone illustrative fixture is opt-in:

```sh
bun src/cli.ts --demo
```

Demo mode never calls a real gateway or model. Numeric first-release detection
uses the pinned `lmfpd-sdk` 0.2.0 request/analyze flow; the SDK has no public
tokenizer API. Each job retains its loaded reference snapshot and records
`builtAt`; remote data is not version-pinned or verified against a locally
pinned hash. Jobs use three common challenges per batch, bounded concurrency,
and explicit cancellation/limits.
The detector reports model-family evidence, not identity authentication.

## Options and persistence

Plugin options accept `port`, `gateway`, `apiKey`, `dataDir`, `bankSource`, `autoCheckBank`
and `maxSampleBytes`. `maxSampleBytes` (or `MAGPIE_FINGERPRINT_MAX_SAMPLE_BYTES`) is
how many raw reply bytes one sample may take, streamed reasoning included: 33554432
(32 MiB) by default, 1 MiB to 1 GiB.
Keep the API key in the service environment when possible. `MAGPIE_FINGERPRINT_DATA_DIR`
overrides persistence; `MAGPIE_FINGERPRINT_BANK_SOURCE` can point to a local bank
directory for fully offline scoring. Each batch retains its loaded detector instance.

The standalone package enables `autoCheckBank` by default. The community
package leaves it off. When enabled, the open page calls `POST /api/bank/check`
on startup and schedules the next check from the service response. Without
background checks, the page only requests remote reference data on a manual
check or a run. `POST /api/bank/check?force=1` checks immediately.
The download button beside it calls `POST /api/bank/download` to replace an
existing snapshot even when its version is unchanged.

A valid run checks for missing or stale data before sampling. A successful
check stays fresh for 24 hours, including across service restarts. The service
compares the detector hash in `bundle.json` with the loaded version, verifies
a new snapshot before replacing the cache and rejects older snapshots.
Concurrent checks share one download. A failed check keeps the loaded detector
available and defers the next background check for 15 minutes.

The default sources are `https://lm.ikale.io/data/` and, as fallback,
`https://cdn.jsdmirror.com/npm/lmfpd-data@latest/`. Checks request only each
source's `bundle.json`; changed data is fetched through the pinned SDK. These
hosts see the client IP but receive no provider credentials, model ids,
prompts or replies. A custom HTTP(S) `bankSource` replaces these defaults. A
local `bankSource` is read from disk on open and can be reloaded from the page. The
bundled SDK's own stale-while-revalidate setting stays disabled so update
checks and detector replacement use one coordinated path.

Jobs are stored as atomic JSON files with owner-only permissions. The current limit
is 200 batches, 24 targets per batch, three concurrent targets and three concurrent
samples per target. The deadline is 10–900 seconds for each target, counted from when
that target starts; waiting for its turn isn't counted. A target that runs out of
time fails, and the rest of the batch goes on. Restarted unfinished jobs
become `interrupted`; already received raw replies remain available.

A sample's `error` is the first reason it ended. When this service ended it, `failure`
is `over_limit` (raw bytes over `maxSampleBytes`, over 100,000 characters of text, or
one SSE frame over 4 MiB) or `deadline`. With `strict` on, a target is scored only
when all three samples are complete, and its `error` quotes the first that isn't.
With it off, the samples that can be used are scored.

The SDK's `requestSample` does not accept a transport or external abort signal.
A second loopback-only listener provides one-shot, authenticated, job-bound sample
URLs. It forwards only the prescribed model/protocol to the configured gateway,
adds session/account headers, records provenance, and binds upstream fetches to
the job and to its target's deadline. It cannot be reached through the page service proxy.

The page's relative asset/API URLs also work under Magpie's remote proxy prefix.
Exports provide JSON text and clipboard/manual-copy fallback because Magpie's
iframe sandbox can block downloads. Standalone browser users can download a file.

## Multiple Magpie hosts

Desktop and `magpie web` can share a listener when their service protocol and
configuration match. The remaining host takes over if the owner exits. Different
configurations or unrelated applications on the port are rejected. The public
health digest uses HMAC-SHA256 with an owner-only, random per-install key; the
gateway API key still participates in matching. If the install cannot persist
that key, processes refuse to share a listener. After upgrading, turn Fingerprint
off and back on once to release an older listener.

For OpenAI-compatible chat streams, a clean EOF after an explicit `stop` is
normalized with `[DONE]` when the gateway omitted that sentinel. The raw response
text is unchanged, and provenance records `streamNormalization: chat-done-after-stop`.
Incomplete finishes, errors, and disconnected streams are never repaired.
