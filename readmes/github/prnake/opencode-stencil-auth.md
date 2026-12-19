# opencode-stencil-auth

[Magpie](https://usemagpie.ai/) and [OpenCode](https://opencode.ai/) provider plugin for **Stencil Cloud (`omp login stencil` / omp pass)**.

## Features

- **Same OAuth PKCE sign-in as `omp login stencil`**: Authenticates against `https://auth.stencil.so/oauth/*` (`client_id=omp`, PKCE S256, `127.0.0.1` loopback callback preferring port `54547` with automatic fallback) and supports multiple accounts.
- **Remote / headless sign-in**: Paste the final `http://127.0.0.1:54547/callback?...` redirect URL from a browser on another machine.
- **API key sign-in**: Also accepts personal `sk-omp-…` keys.
- **Automatic token renewal**: Implements Magpie's `auth.refresh` (5-minute lead, rotating-token safe) plus single-retry on HTTP 401.
- **Native multi-protocol routing**:
  - `anthropic/*` → Anthropic Messages (`/v1/messages`)
  - `openai/*` → OpenAI Responses (`/v1/responses`)
  - `google/*`, `deepseek/*`, and other chat models → Chat Completions (`/v1/chat/completions`)
  - `jev-*` → System One judge classifier (`/v1/systemone`)
- **Live catalog, quotas, and banked resets**: Discovers live streaming models from `GET /v1/models`, reports 5-hour and weekly usage windows from `GET /v1/usage`, and exposes a card action to redeem banked resets (`POST /v1/usage/resets/consume`).
- **Speed tier translation**: Maps `service_tier` (`priority` / `ultrafast`) to `X-Stencil-Speed` and strips native body speed fields and `fast-mode-2026-02-01` beta headers.

## Install

In **Magpie**:

```sh
magpie plugin add github:prnake/opencode-stencil-auth
magpie plugin login stencil
```

Or install from **Plugins › Discover › Unofficial, on GitHub** in the Magpie app.

Verify after signing in:

```sh
magpie models | grep ^stencil/
magpie provider test stencil
magpie quota stencil
```

## Optional Environment Variables

- `STENCIL_CLOUD_URL` — Custom Stencil Cloud origin (default `https://cloud.stencil.so`)
- `STENCIL_AUTH_URL` — Custom OIDC issuer origin (default `https://auth.stencil.so`)
- `STENCIL_CLIENT_ID` — Custom OAuth client ID (default `omp`)
- `STENCIL_REDIRECT_URI` — Custom OAuth callback URI

---

## 中文说明

将 `omp login stencil`（Stencil Cloud / omp pass）接入 [Magpie](https://usemagpie.ai/) 与 [OpenCode](https://opencode.ai/) 的供应商插件：

- 支持与 `omp login stencil` 一致的浏览器 OAuth PKCE 登录、远程粘贴回调链接登录以及 `sk-omp-…` API Key 登录。
- 自动续期 OAuth token（提前 5 分钟刷新，遇 401 自动刷新重试一次）。
- 按模型前缀路由至 Stencil Cloud 原生接口（`anthropic/*` 走 `/v1/messages`、`openai/*` 走 `/v1/responses`、`google/*` 与 `deepseek/*` 等走 `/v1/chat/completions`、`jev-*` 走 `/v1/systemone`）。
- 登录后动态发现可用模型，在 `magpie quota` 及面板展示 5 小时与每周用量窗口，并在有储备重置次数时提供卡片一键重置按钮。

```sh
magpie plugin add github:prnake/opencode-stencil-auth
magpie plugin login stencil
```

## License

MIT
