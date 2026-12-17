# Monid for Magpie

Monid (monid.ai) tools for Magpie agents. Mirrors Monid's official MCP tool set (`discover`, `inspect`, `run`, `get_run`, `balance`, resources, feedback and disputes) and supports OAuth or API key sign-in.

## Install

```sh
magpie plugin add @magpie-community/tools-monid
```

Or from a local checkout:

```sh
magpie plugin add ./packages/monid
```

## Sign in

OAuth (recommended for personal use):

```sh
magpie plugin login monid oauth
```

API key (`monid_live_...`):

```sh
magpie plugin login monid api
```

OAuth tokens and API keys are stored in Magpie's `plugin-auth.json`; the OAuth public client registration is kept beside it as `monid-oauth-client.json`. The plugin also accepts the `apiKey` plugin option or `MONID_API_KEY`.

## Tools

The 18 tools are exposed as `monid_<tool>` through Magpie's tools MCP server and each plugin's Library MCP server: `discover`, `inspect`, `run`, `get_run`, `stop_run`, `list_runs`, `balance`, `promo_codes`, `redeem_promo_code`, `topup`, `list_workspaces`, `resources` tools, `feedback` and `dispute`.

`discover` and `inspect` are free. `run` calls Monid's paid endpoints and spends the workspace wallet balance; use `get_run` to poll long runs. `topup` creates a checkout link. Tool requests go to `https://mcp.monid.ai/v1`.

## Options

| Option | Description |
| --- | --- |
| `apiKey` | Optional Monid API key (`monid_live_...`), overrides stored auth and `MONID_API_KEY`. |
| `mcpUrl` | Optional MCP URL; defaults to `https://mcp.monid.ai/v1`. |

## Usage

The account card reads `monid_balance` and shows the Monid wallet balance in USD, plus held funds when present.

## Development

```sh
node --test tests/*.test.mjs
node scripts/check.mjs
```

`src/tools.json` is copied from Monid's official MCP `tools/list`.
