# magpie--Loomy

Fork of the native Loomy provider plugin for magpie. Provider id stays `loomy`. Network-only sign-in, live model catalog, credit routing, rate-limit handling and credential hardening remain unchanged.

Install:

```powershell
magpie plugin add github:nircikt/magpie--Loomy
magpie provider on loomy
```

Verify with: `magpie plugin list`, `magpie providers`, `magpie provider test loomy`, `magpie models`.

Development: `npm test && npm run check && npm run check:ua`

Provider options: `body_dedupe` (duplicate-message removal, default off — keep full context). On hosts with card actions, each Loomy account's usage card also gets a per-account "Use team credits / Use personal credits" action; it switches that account's server-side identity and verifies the result. `LOOMY_PROXY` is an optional fallback for intermittent host DNS failures. `LOOMY_CLIENT_UA`, `LOOMY_CLIENT_VERSION`, and `LOOMY_CHAT_VERSION_OVERRIDE` can temporarily override protocol fingerprint constants if the upstream client version changes; leave them unset unless you have a fresh packet capture. This is a provider-only plugin: it exposes no `tool` hook and no local file, shell, browser, or GitHub bridge. Agent tools belong in a separate tool/agent plugin, not inside this provider. Sign-in uses SMS or a pasted session; no official desktop client is required. See `docs/internals.md` and `docs/security.md` for protocol and security details.
