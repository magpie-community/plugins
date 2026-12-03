# @magpie-community/opencode-omniai-auth

Magpie provider plugin for **OmniAI** (`sub.omniai.cc`), an AI gateway built on [Sub2API](https://github.com/Wei-Shaw/sub2api).

## What it does

| Feature | Detail |
|---|---|
| Email + password sign-in | Calls `POST /api/v1/auth/login` directly. OmniAI has Turnstile, Tencent Captcha and TOTP all disabled, so no browser flow is needed. |
| Automatic API key | Looks for a key named `magpie-*` first; creates one bound to the first available group only when none is usable. |
| Model sync | Reads `GET /v1/models` with the key, so new models appear without a plugin update. |
| Balance | Reads `balance` and `concurrency` from `GET /api/v1/auth/me`. |
| Daily check-in | `GET /api/checkin/status` to inspect, `POST /api/checkin` to claim. Streak adds $10 per day. |

## Sign-in

Pick **OmniAI 账号登录（邮箱 + 密码，自动创建 key）** in magpie's plugin page, then fill in your OmniAI email and password.

An existing API key (`sk-…`) can also be entered directly, but then balance and check-in are unavailable because those need the panel session token.

## Where credentials live

`~/.config/magpie/plugin-auth.json`, under the `omniai` key:

| Field | Meaning |
|---|---|
| `key` | The API key used for inference |
| `metadata.accessToken` | Panel JWT, used for balance and check-in |
| `metadata.refreshToken` | Used to renew the JWT when it expires |

Nothing is written back to OmniAI except the `magpie-<username>` API key created on first sign-in.

## Models

Whatever `GET /v1/models` returns. On the reference account that is `gpt-6-astra`, `gpt-6.1-sol`, `gpt-6.2-astra` and `gpt-6.2-sol`.

## Daily check-in

OmniAI's check-in is not part of Sub2API — it lives at `sub.omniai.cc/api/checkin`, outside the `/api/v1` prefix, and its page is `/checkin/?user_id=…`.

The plugin implements magpie's `auth.checkin` hook; magpie calls it once per Beijing day for every signed-in account. Turn it on in Settings → daily check-in (`pluginCheckins.omniai`).

Rule: first claim $288, then $10 more per consecutive day.

## Known limits

1. Accounts with TOTP enabled cannot sign in automatically — the login response only carries `temp_token`. Use an API key instead.
2. OmniAI's model plaza (`/api/v1/model-plaza`) is disabled, so models come from the gateway's `/v1/models`.
3. Keys whose group was deleted keep `status: active` but return `403 GROUP_DELETED`. The plugin probes each candidate key against `/v1/models` and skips the dead ones.

## License

MIT
