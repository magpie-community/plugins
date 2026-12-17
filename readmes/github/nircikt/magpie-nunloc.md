# magpie-nunloc

Single-account Magpie provider plugin for `https://nun.loc.cc`. OpenAI-compatible relay, dynamic model catalog, quota card. No MCP tools.

Install (authoritative spec):

```powershell
magpie plugin add github:nircikt/magpie-nunloc#db08295009df177002c1f0463749c63033ed6cb0
magpie plugin login nunloc
magpie provider on nunloc
magpie provider test nunloc
```

Back up `plugin-auth.json`, `providers.json`, `plugins.json` and `limit-notices.json` before switching. Log in before turning the provider on; `auth.single` keeps one account under the unchanged provider id `nunloc`. To upgrade, back up, remove the old spec with `magpie plugin rm`, install the new spec and run `magpie provider on nunloc` again. Verify with `magpie plugin list`, `magpie providers` and `magpie models`.

Development: `node scripts/check.mjs && node --test tests/*.test.mjs`

Provider options: `timeoutMs` (response header deadline, default 120 s), `idleMs` (body read idle deadline), `maxBytes` (non-streaming body cap), `cooldownMs` (local free-pool cooldown after a 429, default 30 s; `0` disables) and `direct` (`true` forces the dedicated HTTPS keep-alive transport, `false` disables the proxy fallback). By default the host fetch is kept and a `proxyconnect` / `ECONNREFUSED` failure falls back to the direct hop once; streamed bodies and FormData are never replayed. The direct transport uses a 120 s idle timeout to match NunLoc's 17–120 s first byte.

Login accepts the console's `https://api.nun.loc.cc/<prefix>/v1` address plus API Key, with an optional panel Cookie for the quota card; it can also import the local `apex-atlas` custom configuration read-only. The panel Cookie is only sent to the site's panel, and generation POSTs are never retried.

NunLoc's `Apex Atlas` and `Prime Sirius` are currently supplied by `opencode-zen-free`; `free_usage_limit_reached` means the free upstream pool is exhausted, not that the account's coin balance ran out. The quota card shows the balance and the most recent free-pool error/cooldown.