# magpie-dumate

Provider plugin for magpie: Baidu DuMate (百度搭子) models via the official gateway. Cookie login, live models, points and daily check-in are handled by the plugin. Provider id: `dumate`. No MCP tools.

Current release **0.3.33**: full P0–P3 audit fixes plus live E2E regression, short-TTL client-version negotiation cache, published release gates and green Linux CI. Full test count and details: [DETAILS.md](DETAILS.md).

Install:

```powershell
magpie plugin add github:nircikt/magpie-dumate
magpie provider on dumate
```

Pick a model in the agent as `dumate/<model>`, for example `dumate/deepseek-v41-flash`. Default exposes the 14 main chat models (upstream has no GPT series). Use browser sign-in, import from the DuMate desktop client, or paste a cookie.

Security boundary: remote image URLs in chat messages are **rejected by default**. Only after enabling the plugin option `allow_remote_images` (or `MAGPIE_DUMATE_ALLOW_REMOTE_IMAGES=1` for tests/advanced use) are `https` images fetched, and then only after DNS/private-network/per-hop-redirect validation and count/byte/time budgets. Credentials stay in magpie's account store; the plugin's own copy lives under `~/.cache/magpie`.

Development: `npm test`, `node scripts/check.mjs`, `node scripts/verify-release.mjs --offline . v0.3.33`. Live E2E (real account, consumes quota): `node scripts/e2e-live.mjs --live`. Full setup, options, limits, environment variables and release gates: [DETAILS.md](DETAILS.md).
