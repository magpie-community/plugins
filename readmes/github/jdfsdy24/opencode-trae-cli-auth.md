# TRAE CLI · Doubao Enterprise

[简体中文](README.zh-CN.md)

Use TRAE CN models in Magpie or OpenCode with Doubao Enterprise SSO and the TRAE quota assigned by your organization. This unofficial plugin starts the official `traecli acp serve` and talks to it over the Agent Client Protocol (ACP) via stdio.

## Install

> **The first sign-in downloads several hundred MB.** Installing or loading the plugin alone does not download the CLI. The first sign-in or request with a restored account installs a private copy on the machine running Magpie or OpenCode. Accounts share this executable, not their credentials. An existing plugin-managed installation is reused.

[Open the plugin in Magpie](https://usemagpie.ai/p/github/jdfsdy24/opencode-trae-cli-auth), confirm installation, then choose **TRAE CLI · 豆包企业版** in Providers. If you already have it, check for plugin updates first. You can also install from the terminal:

```sh
magpie plugin add github:jdfsdy24/opencode-trae-cli-auth
magpie plugin login traecli
```

For a local checkout, pass its folder to `magpie plugin add` instead. In OpenCode, load the plugin and select the `traecli` provider and a model.

The plugin installs the [official TRAE CN CLI](https://docs.trae.cn/cli_get-started-with-trae-cli) in the background. Linux and macOS use the [official shell installer](https://trae.cn/trae-cli/install.sh) and need `sh`. Linux also requires `script`.

Since v0.2.11, Magpie versions with native CLI installation show a spinner and the downloaded size of the main archive at first sign-in. The total is shown when the archive matches the official stable manifest. Verification and extraction can take a little longer. Magpie continues sign-in automatically once installation is ready. Complete browser authorization or enter a code if prompted.

Cancel stops this sign-in and its progress updates without opening the authorization page. The shared installer continues in the background so other accounts are not interrupted. A new sign-in joins the running installation or reuses the installed CLI. In older Magpie versions and OpenCode, retry sign-in after setup if prompted. Check `<Magpie config>/trae-cli-provider/install.log` if it stalls.

## Sign in and choose a language

Starting with v0.2.11, new sign-ins use Doubao Enterprise SSO only. Select the organization with TRAE access on the official authorization page. Paste a code only when prompted. Updating does not delete saved accounts or convert personal accounts into enterprise accounts.

Magpie displays the sign-in button in its interface language. Installation, authorization and common error messages default to both languages, ordered by the host locale. Set `TRAECLI_LANG=zh` for Simplified Chinese or `TRAECLI_LANG=en` for English before starting the host. This does not change the language of Magpie or the TRAE authorization page.

### Multiple organizations

Choose **TRAE CLI · 豆包企业版 → Add account** in Magpie. Select your first organization on the official authorization page and note the `Enterprise-xxxxxxxx` label. Use **Add account** again for another organization. Each sign-in creates a separate entry with a random label, not a verified organization ID.

The accounts share one CLI executable but have separate sign-ins, working directories and sessions. **Do not rely on default routing to separate organizations.** Restrict each gateway key to one account, or get its `pin` from `GET /v1/magpie/accounts?provider=traecli` and send it in `X-Magpie-Account`. Start a new chat when switching companies so the client does not resend the previous conversation.

If an older version merged two entries, add the missing organization again. When an enterprise sign-in expires, add and verify a new entry, update pins or gateway permissions, then remove the old one. These multi-account instructions apply to Magpie.

### macOS

Since v0.2.9 the plugin requests an authorization link over the official CLI’s `app-server` protocol, without a terminal. Complete sign-in in a browser on the same Mac as the plugin. The callback is local; a remote Mac without a local browser is not supported. `TRAECLI_LOGIN_MODE=cli` is a Windows fallback, not a Mac setting.

### Windows and remote hosts

Magpie and OpenCode can run the plugin on Windows without WSL, Git Bash, or a separate CLI installation. The plugin uses Windows PowerShell 5.1 and the [official Windows installer](https://trae.cn/trae-cli/install.ps1) in a private directory. It leaves existing commands and the user `PATH` unchanged and launches `traex.exe` directly. The tool bridge uses an authenticated loopback connection on Windows; it is not exposed to the network.

By default on Windows, the plugin obtains the authorization URL from `traex app-server`, and the host opens it at most once. Complete sign-in in a browser on the same Windows machine; if automatic opening is disabled, open the displayed link yourself.

On a remote Windows host, or with an older CLI that lacks the browser sign-in protocol, set `TRAECLI_LOGIN_MODE=cli` before starting the host to use the original CLI sign-in flow. The CLI may open the page on that host. If the flow asks for a code, open the displayed link in your browser and paste the code into the sign-in prompt. The plugin does not automatically start a second flow.

If installation stalls on Windows, check `%USERPROFILE%\.config\magpie\trae-cli-provider\install.log` (or `%XDG_CONFIG_HOME%\magpie\trae-cli-provider\install.log` when set). Check whether your PowerShell policy permits the installer and whether the host can reach the official download. On a remote host, keep the Magpie config directory on persistent storage so restarts retain the CLI and sign-in state. The default is `~/.config/magpie` unless `XDG_CONFIG_HOME` is set.

## Use the provider

In Magpie, use a model ID such as `traecli/MiniMax-M4-Highspeed` and your configured gateway URL and credentials. Magpie exposes `/v1/chat/completions` (streaming or non-streaming), `/v1/responses`, and `/v1/messages`. The plugin itself implements chat completions; Magpie adapts the other two API formats.

The bridge reuses an ACP session when the conversation can continue. Use `x-traecli-session` to identify the session explicitly; otherwise the bridge derives an ID from the first two messages.

### Tools and permissions

When a request supplies tools, the plugin exposes those tools to TRAE through a session-local MCP server named `agent`. In chat completions, an MCP call comes back as `tool_calls`. The calling agent decides whether to execute it under its own permissions and returns the result as a `role: "tool"` message. The plugin passes the result to the waiting MCP call.

The bridge does not advertise ACP filesystem or terminal capabilities and rejects those requests. For ACP permission prompts, it auto-approves only calls the CLI marks as MCP tool calls, and only if the prompt offers an allow option. Other prompts are rejected or cancelled. This allows the MCP call to reach the calling agent; it does not grant that agent permission to run it.

### Data and credential storage

Prompts and tool results go to TRAE through the official CLI. Each account uses its own CLI home under `<Magpie config>/trae-cli-provider/`, separate from the existing `~/.trae` (and a separate `USERPROFILE` on Windows). The host's saved sign-in and its backups can restore CLI credentials. Magpie saves refreshed credentials back to the corresponding account.

## Models

The plugin lists 28 base models and two aliases. `MiniMax-M4-Highspeed-Max` and `Kimi-K3.1-Pro-Highspeed-Max` use the corresponding base models with the CLI's highest reasoning effort (`high`).

| Vendor | Model IDs |
| --- | --- |
| Doubao | `Doubao-Seed-2.2-Turbo` (default), `Doubao-Seed-Evolving`, `Doubao-Seed-2.1-Pro-0915`, `Doubao-Seed-2.1-Turbo`, `Doubao-Seed-Code` |
| Coze | `Coze-2.2-Turbo` |
| Kimi | `Kimi-K3.2-Flash`, `Kimi-K3.1-Pro-Highspeed`, `Kimi-K3.1-Pro-Highspeed-Max`, `Kimi-K3.1-Pro`, `Kimi-K3`, `Kimi-K2.8-Preview` |
| GLM | `GLM-5.4`, `GLM-5.3-FlashX`, `GLM-5.3-Flash`, `GLM-5.3` |
| DeepSeek | `DeepSeek-V4.1-Flash-1214`, `DeepSeek-V4.1-Flash-1017`, `DeepSeek-V4.1-Flash`, `DeepSeek-V4-Pro` |
| MiniMax | `MiniMax-M4-Highspeed`, `MiniMax-M4-Highspeed-Max`, `MiniMax-M4`, `MiniMax-M3.1-Flash` |
| MiMo | `MiMo-V2.6-Pro`, `MiMo-V2.6-Flash` |
| Step | `Step-5`, `Step-5-Preview` |
| Qwen | `Qwen4-Max`, `Qwen3.8-Max` |

Magpie's default list omits the four Step and Qwen IDs. Use their IDs directly or add them in Magpie's model settings. TRAE controls availability for each account; if the CLI does not offer a model, the bridge returns `model_not_found`.

## Limits

- A cold start can take about 30 seconds for the CLI and another 15–20 seconds to start a session. Later turns in the same session have taken about 5–10 seconds. These are rough timings, not guarantees.
- The CLI adds its own system prompt (about 16–17k tokens per turn). TRAE's content-safety rules still apply, including enterprise policies where applicable.
- The model decides whether to request a tool. A previous smoke test covered tool calls with `DeepSeek-V4-Pro` and `MiniMax-M4-Highspeed`; tool use is not guaranteed on every request or model.
- Each sign-in uses one active CLI worker. The worker handles up to four prompts at a time and queues the rest. Requests in the same conversation run in order.

## Tests

Run the offline tests without an account:

```sh
node --test test/bridge.test.mjs test/platform.test.mjs test/browser.test.mjs test/i18n.test.mjs test/unix.test.mjs test/accounts.test.mjs test/install.test.mjs
```

Linux exercises `script` with a simulated CLI. The macOS CI smoke test runs the official CLI, checks the enterprise callback listener, cancels sign-in and initializes ACP. It does not complete SSO or call a model.

On a clean Windows runner, `node test/windows-smoke.mjs` downloads the official CLI and checks the enterprise sign-in link, callback listener, cleanup and ACP startup. The hosted Windows workflow also checks browser reuse. It does not submit an authorization code or call a model.

The manual integration scripts `test/local.mjs` and `test/tools.mjs` require a prepared CLI sign-in in the plugin's private home and access to TRAE. Use `MODEL` to select a model.

## License

MIT.
