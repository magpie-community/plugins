# magpie-codearts

Huawei Cloud **CodeArts** + **OfficeAce** provider plugin for magpie 0.1.7905. One card: browser sign-in, signed chat forwarding, model catalog, credit windows and daily check-in. No MCP tools.

Install (authoritative spec):

```powershell
magpie plugin add github:nircikt/magpie-codearts#v0.5.0
magpie provider on codearts
magpie provider on officeace
```

Back up `plugin-auth.json`, `providers.json`, `plugins.json`, and `limit-notices.json` before switching. Verify with: `magpie plugin list`, `magpie providers`, `magpie provider test codearts`, `magpie models`.

Development: `node scripts/check.mjs` && `node scripts/check-ua.mjs` && `npm test` && `node scripts/doctor.mjs`.

Sign-in: mainland/international browser OAuth, isolated-browser "add another account" (fresh temporary profile), local CodeArts Agent IDE / Desktop credential reuse (read-only), paste credential JSON, and opt-in permanent AK/SK. The plugin uses `SDK-HMAC-SHA256`, keeps the session header stable across renewals, and sends `stream: true` because CodeArts only bills streamed replies.

Options: `thinking`, `reasoningLevel`, `showRatios`, `modelWhitelist`, `visionFallback`, `firstFrameMs`, `idleMs`, `retryBudgetMs`, `queueBudgetMs`, `userAgent`, `autoCheckin`, `isolatedLogin`, `permanentAkSk`, `customBaseUrl`, `trace`, `guardEnabled`, `selfUpdate`, `autoInvite`, `locale`.
