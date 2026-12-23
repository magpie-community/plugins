# WorkBuddy

Hardened fork of the WorkBuddy provider plugin for magpie. Provider ids are unchanged: `workbuddy` (CN) and `workbuddy-ai` (global). No MCP tools.

Install (authoritative spec):

```powershell
magpie plugin rm github:nircikt/magpie-workbuddy#v0.1.5
magpie plugin add github:nircikt/magpie-workbuddy#v0.1.6
magpie provider on workbuddy
magpie provider on workbuddy-ai
```

Back up `plugin-auth.json`, `providers.json`, `plugins.json`, `limit-notices.json` before switching. Verify with `magpie plugin list`, `magpie providers`, `magpie provider test workbuddy`, `magpie provider test workbuddy-ai`, `magpie models`. Model counts are account/config dependent (CN typically 21, global 32).

Development: `node scripts/check.mjs && node --test tests/*.test.mjs`. Release gate: `node scripts/verify-release.mjs . v0.1.6`.

## Rate limits and how 0.1.6 answers them

A WorkBuddy `429` (`code` 6004, "usage exceeds frequency limit" / "您的使用量已超出频率限制") is a **model-specific 24-hour token window**, not a general account block and not a local QPS limit:

- It is counted per **account × model**, including `cache_read` (`in + cache_read + out`). The window starts at the first answered request after the previous one ended and runs 24h; only the vendor's own refusal reports it, as a reset time.
- Nothing in WorkBuddy's `/v3/config` or billing meter endpoints reports that window's remaining tokens, and no endpoint resets it. Header, User-Agent, IP or endpoint tricks do not lift it (the plugin already sends the official client's shape).
- What does work, and what 0.1.6 does automatically:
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

See `ERROR-CODES.md` for the error contract and `CHANGELOG.md` for release notes.
