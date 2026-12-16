# magpie-nunloc

Single-account Magpie provider plugin for `https://nun.loc.cc`. OpenAI-compatible relay, dynamic model catalog, quota card. No MCP tools.

Install (authoritative spec):

```powershell
magpie plugin add github:nircikt/magpie-nunloc#96f819eb24d6098671219076d65b0e35bc542d7e
magpie plugin login nunloc
magpie provider on nunloc
magpie provider test nunloc
```

Back up `plugin-auth.json`, `providers.json`, `plugins.json` and `limit-notices.json` before switching. Log in before turning the provider on; `auth.single` keeps one account under the unchanged provider id `nunloc`. To upgrade, back up, remove the old spec with `magpie plugin rm`, install the new spec and run `magpie provider on nunloc` again. Verify with `magpie plugin list`, `magpie providers` and `magpie models`.

Development: `node scripts/check.mjs && node --test tests/*.test.mjs`

Provider options: `timeoutMs` (response header deadline), `idleMs` (body read idle deadline), `maxBytes` (non-streaming body cap) and `direct` (opt into a dedicated HTTPS keep-alive connection). Magpie's injected fetch wins unless `direct` is `true`. Login accepts the console's `https://api.nun.loc.cc/<prefix>/v1` address plus API Key, with an optional panel Cookie for the quota card; it can also import the local `apex-atlas` custom configuration read-only. The panel Cookie is only sent to the site's panel, and generation POSTs are never retried.
