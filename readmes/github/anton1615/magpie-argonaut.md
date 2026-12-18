<p align="center">
  <img src="icon.png" alt="magpie-argonaut logo" width="160">
</p>

<h1 align="center">magpie-argonaut</h1>

<p align="center">Argonaut (Argo) free tiers as a Magpie provider plugin.</p>

---

`magpie-argonaut` connects [Magpie](https://usemagpie.ai) to Argonaut (`https://argoai.top`) as the `argo` provider. It supports both the anonymous free quota and free Scout account sign-in, including multi-account pooling, streaming, tool calls, reasoning output, and quota windows.

## Features

- **Anonymous free quota**: generates and persists one 32-hex device ID, signs requests with the upstream Argonaut v0.3.1 contract, and exposes the five anonymous models.
- **Free Scout accounts**: device-code OAuth login (`/cli/device` + `/cli/token`), 22 non-paid models, and automatic token renewal through `/cli/refresh` 24 hours before expiry.
- **Multi-account support**: every OAuth account gets its own device ID and account ID. Repeat the OAuth login for each free Scout account; Magpie merges the model catalog and routes across accounts.
- **OpenAI-compatible chat**: streaming and non-streaming responses, reasoning, usage, and tool calls. Requests without `tools` receive an inert tool with `tool_choice: "none"` because the upstream requires a non-empty tools array.
- **Quota reporting**: reads `/cli/me` and maps the daily token meters to Magpie quota windows.
- **Device-safe request flow**: serializes requests and retries the short-lived per-device lock twice; other upstream errors keep their HTTP status and become JSON errors.

## Models and quotas

The following limits are the upstream contract observed at Argonaut v0.3.1. Upstream may change them at any time.

| Mode | Models | Daily token windows (reset 00:00 UTC) |
| --- | --- | --- |
| Anonymous device | 5 | Qwen 10M, GPT-6.3 Astra 5M, Aethos family 10M shared |
| Free Scout account | 22 | Qwen 20M, GPT-6.3 Astra 10M, Aethos family 20M, Shared free models 20M |

Anonymous requests also have per-window request caps (1,000 / 500 / 1,000). Scout accounts have higher request limits and the extra shared-window allowance. Anonymous quota is tracked per device ID; changing the egress IP does not reset it. Paid-plan models (for example `glm-5.4`, `river/kimi-k3.1-pro`, `river/kimi-k3`, `river/glm-5.3`, and `river/qwen3.8-27b`) are intentionally omitted.

<details>
<summary>Full model list</summary>

**Anonymous (5)**

- `qwen4-35b-a3b-abliterated`
- `gpt-6-astra`
- `aethos-symbiosis-v2`
- `aethos-palamedes`
- `aethos-cerberus`

**Additional free Scout models (17)**

- `auto`
- `gpt-6.1-sol`
- `nemotron-3-ultra-550b-a55b-uncensored:free`
- `nemotron-3.5-lightning-30b-a3b:free`
- `laguna-xs-2.1:free`
- `mistral-large-4-1t-a52b:free`
- `glm-5.3-flash:free`
- `particle-1-uncensored:free`
- `nim/nemotron-3-ultra`
- `nim/nemotron-3.5-lightning`
- `nim/inkling-2-small`
- `nim/minimax-m3.1-flash`
- `nim/step-5-preview`
- `river/deepseek-v4.1-flash`
- `river/glm-5.3-flash`
- `deepseek-v4.1-flash-fast`
- `deepseek-v4.1-flash-abliterated-fast`

</details>

## Install

Requires a recent Magpie version with provider-plugin support.

```sh
# Install directly from GitHub
magpie plugin add github:anton1615/magpie-argonaut

# Or from a local checkout
git clone https://github.com/anton1615/magpie-argonaut.git
magpie plugin add ./magpie-argonaut
```

Then sign in to the `argo` provider.

```sh
# Anonymous quota: choose method 1 (keyless, no account)
magpie plugin login argo 1 --no-open

# Free Scout account: choose method 2 (OAuth device code)
magpie plugin login argo oauth --no-open
```

`--no-open` prints the verification URL instead of opening a browser; open it on any device and enter the code shown. Omitting `--no-open` opens your browser automatically. On the desktop app, use **Plugins → argo** to sign in.

### Multiple accounts

Run the OAuth login again for each additional free Scout account:

```sh
magpie plugin login argo oauth --no-open
```

The first account is stored as `argo`; later accounts use `argo#<accountId>`. Magpie merges the signed-in model list and routes requests across the accounts. The anonymous keyless login keeps one persistent device ID and does not create additional anonymous devices.

### Verify

```sh
magpie plugin                 # plugin and provider status
magpie quota                  # quota windows for each signed-in account
```

On a running gateway, `GET /v1/models` should list 5 `argo/*` models while anonymous or 22 when at least one free Scout account is signed in. `magpie plugin ls` may show the default config models; use the gateway `/v1/models` endpoint for the authoritative live catalog.

## How it works

### Sign-in and request signatures

- Anonymous requests use `Authorization: Bearer argonaut-anon` plus the `X-Argonaut-*` headers signed with the public per-release client key from Argonaut v0.3.1.
- Scout sign-in uses a device-code flow: `POST /cli/device`, `POST /cli/token`, `GET /cli/me`, and `POST /cli/refresh`.
- The session header is derived from the client session so requests stay stable within a conversation.
- Request bodies are re-serialized and signed byte-for-byte after adding the required tool and streaming usage options.

### Security and privacy

- Magpie stores OAuth tokens in its own `plugin-auth.json`; this plugin never logs tokens or conversation content.
- The anonymous device ID is stored at `${XDG_CONFIG_HOME:-~/.config}/magpie/argo/device-id` with mode `0600`.
- Chat prompts, tool calls, and responses are sent to `https://argoai.top` according to its terms. The plugin has no telemetry or analytics endpoint of its own.
- The client signing key and version are public upstream values. They are automatically synced from the upstream release by `.github/workflows/sync-upstream.yml`; review the upstream diff before updating.
- This is an unofficial community plugin and is not affiliated with Argonaut.

## Development

```sh
bun test
node scripts/sync-upstream.mjs --check
```

The `probe/` folder contains optional live probes for the upstream contract, quota behavior, and a running Magpie gateway. They make real requests and consume quota; never commit device IDs, API keys, or tokens.

Upstream synchronization:

- The workflow checks the latest `Celaris-dev1/Argonaut` release.
- It extracts `package.json` version and `CLIENT_SIGNING_KEY` from `src/providers/argo.ts`.
- It updates `VERSION` and `SIGNING_KEY` in `src/argo.mjs`, runs `bun test`, and opens or updates a PR when values change.

## Credits

- Protocol observations and upstream client constants are based on [`Celaris-dev1/Argonaut`](https://github.com/Celaris-dev1/Argonaut).
- Built for [Magpie](https://usemagpie.ai) and the OpenCode provider-plugin interface.

## License

MIT — see [LICENSE](LICENSE).
