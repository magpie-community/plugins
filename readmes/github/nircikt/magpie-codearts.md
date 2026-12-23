# magpie-codearts

Huawei Cloud **CodeArts** + **OfficeAce** provider plugin for magpie 0.1.6157. One card: browser sign-in, signed chat forwarding, model catalog, credit windows and daily check-in. No MCP tools.

Install (authoritative spec):

```powershell
magpie plugin add github:nircikt/magpie-codearts#v0.3.14
magpie provider on codearts
```

Back up `plugin-auth.json`, `providers.json`, `plugins.json`, and `limit-notices.json` before switching. Verify with: `magpie plugin list`, `magpie providers`, `magpie provider test codearts`, `magpie models`.

Development: `npm test` && `node scripts/check.mjs`

Sign-in: browser OAuth or paste Huawei Cloud CodeArts credentials. The plugin uses `SDK-HMAC-SHA256`, keeps `x-ot-session-id` stable across renewals, and sends `stream: true` because CodeArts only bills streamed replies.
