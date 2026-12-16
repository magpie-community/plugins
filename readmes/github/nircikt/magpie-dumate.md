# magpie-dumate

Provider plugin for magpie: Baidu DuMate (百度搭子) models via the official gateway. Cookie login, live models, points and daily check-in are handled by the plugin. Provider id: `dumate`. No MCP tools.

Install:

```powershell
magpie plugin add github:nircikt/magpie-dumate
magpie provider on dumate
```

Pick a model in the agent as `dumate/<model>`, for example `dumate/deepseek-v41-flash`. Use browser sign-in, import from the DuMate desktop client, or paste a cookie.

Development: `npm test` (`node --test`). Full setup, options, limits and changelog: [DETAILS.md](DETAILS.md).
