# WorkBuddy

Hardened fork of the WorkBuddy provider plugin for magpie. Provider ids are unchanged: `workbuddy` (CN) and `workbuddy-ai` (global). No MCP tools.

Install (authoritative spec):

```powershell
magpie plugin rm github:nircikt/magpie-workbuddy#v0.1.14
magpie plugin add github:nircikt/magpie-workbuddy#v0.1.15
magpie provider on workbuddy
magpie provider on workbuddy-ai
```

Back up `plugin-auth.json`, `providers.json`, `plugins.json`, `limit-notices.json` before switching. Verify with `magpie plugin list`, `magpie providers`, `magpie provider test workbuddy`, `magpie provider test workbuddy-ai`, `magpie models`. Model counts are account/config dependent (CN typically 25, global 34).

Development: `node scripts/check.mjs && node --test`. Release gate: `node scripts/verify-release.mjs . v0.1.15`.

## Rate limits and how 0.1.9 answers them

A WorkBuddy `429` (`code` 6004, "usage exceeds frequency limit" / "您的使用量已超出频率限制") is a **model-specific 24-hour token window**, not a general account block and not a local QPS limit:

- It is counted per **account × model**, including `cache_read` (`in + cache_read + out`). The window starts at the first answered request after the previous one ended and runs 24h; only the vendor's own refusal reports it, as a reset time.
- Nothing in WorkBuddy's `/v3/config` or billing meter endpoints reports that window's remaining tokens, and no endpoint resets it. Header, User-Agent, IP or endpoint tricks do not lift it (the plugin already sends the official client's shape).
- What does work, and what 0.1.9 does automatically:
  1. **Paid switch (`allowPaidSwitch`)** — on by default. When a free model is refused for its spent window (`6004`/`6003`), the plugin reads `ModelRateLimitCap` from `/v3/config` (cached 10 min) and sends the same chat once more as the paid id the vendor names for it, which is charged in credits at its live rate. Measured 2026-12-24 on `www.workbuddy.ai` with every free window spent on the account: `hy4flash-free` 429 → `hy4flash` 200 (`x0.03`), `kimi-k3.2-flash` 429 → `kimi-k3.2-flash-paid` 200 (`x0.10`), `deepseek-v4.1-flash` 429 → `deepseek-v4.1-flash-sg` 200 (`x0.11`). Busy-model (`14003`), queue (`6020`/`6021`) and credit (`14018`) refusals are never switched.
  2. **Window cards don't stop routing while the fallback is on** — a spent window's card is drawn beside the account (`aside: true`) showing the paid id it goes on as and the reset, instead of holding the model until the reset. Turn the fallback off to get the old hold-until-reset behaviour back.
  3. **Exact reset on the 429 itself** — WorkBuddy's refusal body carries the instant twice (`msg` and a numeric `resetAt`, unix seconds), and sends no `Retry-After` header of its own. The plugin now prefers `resetAt` when reading windows and adds `Retry-After` (seconds), `X-WorkBuddy-Reset-At` (ISO) and `error.reset_at` to a 429 it passes on.
  4. **Corrected AI free-window estimate** — `deepseek-v4.1-flash`'s estimate on WorkBuddy AI is `5e7` tokens per 24h, not the stale `1e8` from upstream 0.2.70 (upstream `plugins#2877`, 26 windows measured at 48.7M–50.5M between 2026-12-15 and 12-23). It is still an estimate and only a real refusal marks a window spent.

Other ways to keep going when you would rather not spend credits (outside the plugin, in magpie itself): switch to a different model (`6003`/`6004` are model-specific — `hy4std`, `glm-5.3-flash`, `quick-answer` etc. answered 200 on the same account that was 429 on the free ones), switch between the CN and AI builds (`workbuddy` vs `workbuddy-ai` — separate windows; note CN's DeepSeek is charged `x0.11`), or rotate across accounts (`workbuddy-ai` accounts each have their own window; spacing requests avoids rapid cross-account correlation). Lowering `cache_read` burn (shorter contexts, fewer re-reads) stretches any window.

Provider options:
- `free_only` (Free models only): lists and sends only models whose live price is 0; when the price list is unavailable, the request is refused with 503 and never sent. Also disables `paid_fallback`.
- `paid_fallback` (Go on as the paid model when a free one is rate limited, **default on**): retries a free model's spent-window 429 once as the config's `paidId`, charged in credits. Off: the 429 is returned as it came.
- `hide_dsh` (Hide DeepSeek Harness's name, default on): strips harness identity from system/developer messages, tool descriptions and explicit DSH runtime-context messages; paths, commands, `DSH_HOME`, `~/.dsh`, tool results and users' own words stay as they are.
- `cn_flash_estimate` (China build only, off by default): counts `deepseek-v4.1-flash` daily tokens from this machine's ledger and routes on that estimate.

## Device token (China build)

The China build's desktop app has sent an `X-Device-Token` header since its 5.13 line: a token its own Turing Shield module mints for that machine, good for about five minutes, on a chat, the product config, the usage/check-in calls and speech. Whether the gateway refuses a request that goes without it depends on the account and the route, and it isn't uniform: on 2026-12-28 chats from a free China-build account were answered `200` without the header, under a `WorkBuddy/5.12.3` and a `WorkBuddy/5.13.2` user agent alike. What a refusal costs is why this layer exists: a `401` sends WorkBuddy's own client down its re-sign path, every re-sign spends the account's one-shot refresh token, and an account that keeps taking `401`s ends with the sign-in revoked (`12153`). Sending the header when the app can mint one costs nothing and removes that failure where it does apply.

0.1.10 does not reimplement the header. The Turing Shield module the app itself ships (`native/turing-sdk`, `turing_sdk.node` under the app's `build/Release`) is located on this computer, loaded and called once in a short-lived child process, and the answer is attached to the chat request (including the retry sent after a spent-window switch), the `/v3/config` model list, the usage/check-in meter and the speech routes (TTS/ASR). Adding the header also drops `X-Machine-ID` and `X-Session-ID`, which the app stopped sending once it sent a token.

Prerequisite, on the machine running magpie: the **China build** of the WorkBuddy desktop app, in a version that ships `native/turing-sdk` (the 5.13.x line does). When it is absent the layer stays off: nothing is attached, and requests are byte for byte what 0.1.9 sends. A module from the international build is treated like a missing one. `workbuddy-ai` and API-key sign-ins never carry the header.

Nothing here is allowed to cost a sign-in. If a chat or speech request that carried the token is answered `401`, the same request goes once more without it before any sign-in is renewed, and when the config or meter calls meet a `401` they drop it there; the refusing route goes without one for ten minutes and the other routes pause for two. A token this gateway won't take can therefore never be what renews the account into `12153` — at worst the first request is answered a moment later.

0.1.11 hardens that contract: the config and meter calls also send the request once without the header before blaming the token, so a genuine sign-in refusal is never misread as the token's fault. A missing app is re-checked every 60 seconds rather than cached forever, several installs prefer the China build's module, a module that fails to load or changes ABI is re-resolved, and the worker forwards read-only system variables (for the native module's device fingerprint) while still never forwarding token or proxy variables. Its default `WORKBUDDY_DEVICE_TOKEN_VERSION` is `5.13.2`, matching the CN desktop line that ships `native/turing-sdk`.

0.1.12 closes the remaining discovery and routing gaps: a found module is re-resolved every ten minutes and every structural refusal (including a foreign or unreadable build) invalidates its path, so installing or updating the desktop app while magpie runs takes effect without a reload. The cache ceiling drops from four to three minutes because the module may hand back an already cached token. Login and refresh endpoints still carry no header by default — a refresh token is one-shot, so guessing can revoke the sign-in (`12153`); if a route is measured to require the header, list it in `WORKBUDDY_DEVICE_TOKEN_AUTH_PATHS` (`/v2/plugin/auth/token/refresh` by default empty). A `14018` "Credits exhausted" refusal drops the cached credits read so routing re-checks live package state instead of spending calls on stale credit. `MAGPIE_NODE_PATH` and `WORKBUDDY_DEVICE_TOKEN_PUMP` let Bun hosts and macOS installs point at their own binaries.

Turn the layer off per provider with the `device_token` option (`false`), or for the whole host with `MAGPIE_WORKBUDDY_DEVICE_TOKEN=0`. Everything else is optional; the environment variables are read from the environment magpie itself was started with.

| Variable | Effect |
| --- | --- |
| `MAGPIE_WORKBUDDY_DEVICE_TOKEN=0` | off for the whole host; no option can turn it back on |
| `WORKBUDDY_DEVICE_TOKEN_SDK` | a `native/turing-sdk` directory to use instead of searching the default install locations |
| `WORKBUDDY_DEVICE_TOKEN_APP`, `WORKBUDDY_APP_PATH` | an app install root to search first |
| `WORKBUDDY_DEVICE_TOKEN_VALUE` | a token pasted in by hand: sent as given, never cached — for verification or an emergency |
| `WORKBUDDY_DEVICE_TOKEN_NODE`, `MAGPIE_NODE_PATH` | the node binary the worker runs on (default: this one when it is `node`, then common install locations, then `node` from `PATH`) |
| `WORKBUDDY_DEVICE_TOKEN_TIMEOUT_MS` | mint timeout, 1000–60000 ms, default 15000 |
| `WORKBUDDY_DEVICE_TOKEN_PRODUCT` / `_VERSION` / `_CHANNEL` | what the module is configured as: `WorkBuddy` / `5.13.2` / `109144` |
| `WORKBUDDY_DEVICE_TOKEN_KEYCHAIN=1` | lets the module use the system keychain item instead of only what it is given |
| `WORKBUDDY_DEVICE_TOKEN_PUMP` | path to a compiled macOS `turing-pump.node` (default: beside the worker) |
| `WORKBUDDY_DEVICE_TOKEN_AUTH_PATHS` | comma-separated sign-in/refresh paths that carry `X-Device-Token`; empty by default, add only measured routes |
| `WORKBUDDY_DEVICE_TOKEN_DEBUG=1` | prints why a mint failed to the console — the reason, never the token |

Diagnose it with `node scripts/device-token-probe.mjs` (`npm run device-token`): it names the module it found and its variant, the platform, whether the macOS pump is built, and what a mint returns. `--no-mint` stops before calling the module, `--json` prints the same as one object.

Two properties are deliberate. First, the token is a credential for this machine's session, so it lives only in memory — in the child while it is minted, and in the plugin's cache for at most 3 minutes of a token that lives about 5; it is never written to a file and never logged, and a token handed in through `WORKBUDDY_DEVICE_TOKEN_VALUE` is not cached either. Second, nothing is bundled: the module used is the one the app installed, no third-party implementation is copied, and the mint runs in a child process behind a watchdog (15 s by default, then a forced kill 3 s later), so a hung or crashing native module cannot stall the plugin host. Both boundaries hold together — if the module is missing, foreign or the call fails, the request goes out exactly as before.

On macOS only, the module delivers its answer onto the main thread's CFRunLoop, which a plain Node process never runs. Build the small pump once on that machine — `bash scripts/build-turing-pump.sh` (needs clang from the Xcode command line tools) writes `lib/turing-pump.node` beside the worker, or `bash scripts/build-turing-pump.sh -o /path/to.node` and set `WORKBUDDY_DEVICE_TOKEN_PUMP`. **Build it in the directory magpie actually loads**, `~/.config/magpie/plugins/node_modules/@nircikt/magpie-workbuddy`, not in a separate source checkout: the pump is loaded relative to the installed worker. Without the pump the feature stays off on macOS rather than hanging. **Windows and Linux need none of this**: no pump is built or loaded there, and the module is called directly in the child process.

See `ERROR-CODES.md` for the error contract and `CHANGELOG.md` for release notes.
