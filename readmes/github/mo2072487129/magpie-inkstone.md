# magpie-inkstone

Magpie provider plugin for **书生·端砚 (Intern InkStone)**: account import, browser password sign-in, model listing, chat passthrough, and a 墨点 quota card.

![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Tested on Magpie 0.1.8119](https://img.shields.io/badge/tested%20on-Magpie%200.1.8119-2f6feb)

## Overview

| Item | Value |
|---|---|
| Provider id | `inkstone` |
| Display name | `书生` |
| Remote gateway | `https://discovery-api.intern-ai.org.cn/v1` |
| Console and SSO | `https://discovery.intern-ai.org.cn` |
| Login page | `https://sso.openxlab.org.cn/login` |

The plugin keeps two credentials per account: an API key for gateway requests and a `uaa-token` for console APIs such as quota and key management. Both can be imported from the local InkStone `accounts.csv`; browser sign-in can also create a fresh API key and write the new token back to that file.

## Features

- **Account import** from the local `accounts.csv` used by InkStone. The first imported row uses the provider id `inkstone`; additional rows use `inkstone#<username>`.
- **Browser password sign-in** with a temporary Chromium profile and CDP. The flow opens the SSO page, switches to password login, ticks visible checkboxes, fills the form with `Input.insertText`, submits it, reads `uaa-token` with `Network.getAllCookies`, validates it against `/api/tokenplan/v1/users/validate`, and writes the token back to `accounts.csv` with a timestamped backup.
- **API key lifecycle** through the cookie-authenticated `/api/tokenplan/v1/keys` endpoint. Names follow `ink-<host4>-<acct4>-<rand4>`; creation uses an `Idempotency-Key`, supported retry cases delete the refused key and try a fresh name, and a new key is probed through `/v1/models` with retries.
- **Model catalog** read from the OpenAI-compatible `/v1/models` endpoint and exposed to Magpie.
- **Chat passthrough** for OpenAI-shaped requests, including server-sent event streams.
- **Quota card** built from `/api/tokenplan/v1/credits/balance` and `/api/tokenplan/v1/credits/packages`: available 墨点, 5-hour and 7-day usage windows, active packages, and the RPM/TPM limits.

## Requirements

- Magpie 0.1.8119 or newer on Windows, macOS, or Linux. The tested configuration is Windows.
- The Node/Bun runtime bundled with Magpie. No separate runtime installation is needed when using the plugin through Magpie.
- A Chromium-based browser for browser password sign-in. The launcher can be pointed at a specific executable with `MAGPIE_BROWSER`.
- An InkStone account and either an `accounts.csv` file with usable credentials or an API key.
- No third-party npm dependencies; the plugin is pure ESM.

## Installation

```text
magpie plugin add --yes <path-or-repo>
```

`<path-or-repo>` is a local checkout path or the repository spec accepted by Magpie. Once installed, the provider id is `inkstone`.

## Sign in

```text
magpie plugin login inkstone
```

Magpie presents two methods. The labels below are quoted as they appear in the login method picker.

| Option | Label | Purpose |
|---|---|---|
| 1 | `书生账号登录（账户密码 · 浏览器）` | Start the browser password flow and store the resulting token and API key. |
| 2 | `书生账号库：导入全部（Key + 已有 token）` | Import every row of the local `accounts.csv` without opening a browser. |

### Option 1: Browser password sign-in

Enter an account name from `accounts.csv`; leaving the prompt empty selects the first row. The row must contain the account password. The plugin launches a Chromium-based browser with a temporary profile and a local DevTools connection, then:

1. Opens `https://sso.openxlab.org.cn/login` and selects the password-login form.
2. Ticks visible checkboxes and focuses the account field.
3. Types the account name and password through CDP `Input.insertText`, then submits the form.
4. Polls browser cookies for `uaa-token` and validates the token with `/api/tokenplan/v1/users/validate`.
5. Creates or reuses an API key and writes changed credentials back to `accounts.csv`.

If the site presents a CAPTCHA, the plugin attempts to tick the CAPTCHA control automatically while it waits for the token. If that does not complete, finish the challenge in the opened browser window; the plugin continues to poll. The browser and temporary profile are closed after the flow finishes.

A successful test run on 2027-01-02 reported `已拿到有效 uaa-token（293 字符）并回写 accounts.csv`, and the command ended with `✓ signed in to 书生`.

### Option 2: Import the account library

Select `书生账号库：导入全部（Key + 已有 token）`. The plugin reads every non-empty `username` row from `accounts.csv` and imports the stored API key and token. The first account is saved as `inkstone`; the remaining accounts are saved as `inkstone#<username>`. No browser or password is needed for this method.

A tested import loaded 21 accounts. If a token expires, the quota card reports that sign-in is required; use option 1 to refresh it.

## Account import

The plugin looks for the InkStone data directory in this order and uses the first candidate that contains `accounts.csv`:

1. `INKSTONE_DATA_DIR`
2. `data_dir` from `%LOCALAPPDATA%\InkStoneTool\location.json`
3. `%LOCALAPPDATA%\InkStoneTool`
4. `XC_HOME`

The CSV is parsed by header name. `username` identifies a row; `api_key`, `token`, and `password` are read when present. A password is required for browser sign-in. Token and API key writes require the corresponding `token` or `api_key` column and first create a backup named `accounts.csv.bak-<timestamp>`.

## Quota

```text
magpie quota inkstone
magpie quota inkstone --json
```

The normal command shows the quota card; `--json` returns the same data for scripts. The card contains:

- The available 墨点 balance and active package count.
- `5h` and `7d` windows with used-amount / limit values and reset times when supplied by the service.
- Active 墨点 packages with remaining and total amounts, plus an expiry when available.
- The account's `RPM` and `TPM` limits when present.

The 2027-01-02 test output reported `9998.97 墨点 · 1 个可用包`, a 5-hour window of `1.03 / 10000`, a 7-day window of `1.03 / 50000`, a monthly pack with `9998.97 / 10000` remaining, and `50 RPM · 2,000,000 TPM`.

Console requests use the stored `uaa-token` as a cookie. A 401 response or an expired-token error is surfaced as a sign-in-expired state; run `magpie plugin login inkstone` again to refresh it.

## Models and chat

```text
magpie provider models inkstone
magpie models
```

`magpie provider models inkstone` reads the provider catalog from the gateway and caches it for 60 seconds. The test run returned 12 models. `magpie models` lists models through Magpie's normal catalog command.

Chat requests are forwarded to `https://discovery-api.intern-ai.org.cn/v1` on the same path. The request body is passed through unchanged, including streaming responses when the request uses `stream: true`. Only selected protocol headers are forwarded, and the `Authorization` header is replaced with the account's API key.

## Configuration

The provider declares no per-provider options. Its URLs and display name are defined in `package.json` under `magpie.providers.inkstone`; the plugin-level `magpie.maxConcurrency` is 4.

| Environment variable | Effect |
|---|---|
| `INKSTONE_DATA_DIR` | Directory containing `accounts.csv`; takes precedence when the file exists there. |
| `XC_HOME` | Alternative data directory checked when no earlier candidate contains `accounts.csv`. |
| `MAGPIE_BROWSER` | Absolute path to the Chromium-based browser executable used for browser sign-in. |

## How it works

- `index.mjs` registers the provider, auth methods, quota reader, model catalog, and request forwarder.
- `src/accounts.mjs` resolves the data directory and reads or updates `accounts.csv`.
- `src/login.mjs` runs the browser sign-in flow; `src/browser-runtime.mjs` finds and drives Chromium over CDP.
- `src/keys.mjs` lists, creates, prunes, and probes API keys.
- `src/quota.mjs` maps the balance and package responses to Magpie quota windows.
- `src/models.mjs` and `src/chat.mjs` serve the model catalog and forwarding path.

Architecture notes: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Endpoint and payload notes: [docs/API.md](docs/API.md).

## Security and privacy

- The `uaa-token` is stored in the Magpie account store and in `accounts.csv`; the API key is stored alongside it. `accounts.csv.bak-*` files contain the same secrets.
- Passwords are read from `accounts.csv` only to fill the InkStone login form. The plugin does not write passwords anywhere else.
- Browser sign-in uses a temporary Chromium profile. The browser process and profile are removed after the flow ends.
- The plugin sends no telemetry. Its own network requests go only to InkStone endpoints: the gateway, the console/SSO host, and the login page.
- Treat `accounts.csv`, its backups, and the Magpie account store as credentials. Do not commit them to a repository.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `accounts.csv` is not found | Confirm `%LOCALAPPDATA%\InkStoneTool\location.json` points at the data directory, or set `INKSTONE_DATA_DIR` to a directory containing `accounts.csv`. |
| Browser sign-in cannot start | Install a Chromium-based browser or set `MAGPIE_BROWSER` to its executable. |
| The login form is not filled | The site may have changed its selectors; the flow currently targets `#normal_login_account`, `#normal_login_password`, and `#normal_login button[type="submit"]`. |
| CAPTCHA does not clear automatically | Complete it in the opened browser window. The plugin keeps polling for the token. |
| Quota reports an expired sign-in or HTTP 401 | Run `magpie plugin login inkstone` again to obtain and validate a fresh token. |
| A new API key is not accepted | The account may have reached the console's key limit. The plugin prunes older keys with its own `ink-` prefix and retries; if it still fails, create a key in the console and put it in the `api_key` column. |
| No models are shown | Check that `accounts.csv` contains a valid API key and try `magpie provider models inkstone`. A 401 or 403 means the key was rejected. |

## Status and roadmap

Verified on Magpie 0.1.8119, Windows, 2027-01-02:

- Browser password sign-in produced a valid 293-character `uaa-token`, wrote it to `accounts.csv`, and ended with `✓ signed in to 书生`.
- `magpie quota inkstone --json` returned the balance and usage windows described above.
- `magpie provider models inkstone` returned 12 models.
- The account import loaded 21 accounts from `accounts.csv`.

Not yet implemented or not yet verified:

- A real chat completion request, including end-to-end streaming, has not been exercised.
- Daily check-in through `/users/free-grant` is not implemented.
- Silent or scheduled token renewal is not implemented; sign in again when the token expires.
- Browser sign-in has been tested on Windows only. The browser lookup includes macOS and Linux paths, but those paths have not been exercised here.

## Development

The plugin is pure ESM with no build step and no third-party npm dependencies. Syntax-check the entry point and all source files with Node:

```powershell
Get-ChildItem index.mjs, src\*.mjs | ForEach-Object { node --check $_.FullName }
```

On a POSIX shell:

```sh
for f in index.mjs src/*.mjs; do node --check "$f"; done
```

There is no `scripts.test` entry in `package.json` and no test suite in this repository, so `npm test` is not available. Validate behavior through Magpie with the CLI commands above.

## License

MIT.

## Acknowledgements

- 书生·端砚 (Intern InkStone) is a third-party service. This is an unofficial plugin and is not affiliated with or endorsed by the service operator.
- 书生·端砚 is the service's brand. The plugin icon is the site's official favicon, used to identify the service.
- Magpie is a separate project.
- Maintained by Contributors.
