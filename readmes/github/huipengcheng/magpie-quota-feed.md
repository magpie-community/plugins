# Quota Feed for Magpie

English · [简体中文](README.zh-CN.md)

See remaining quotas and reset times in Magpie’s **Allowances** panel. Use the Antigravity, Claude or Codex presets, run your own command, or read a local JSON file. Each source has its own card, icon and on/off switch.

Quota Feed registers no models and proxies no inference requests. Presets use the CLI’s existing session. The plugin itself never reads the system keychain or OAuth tokens.

## Quick start

With Magpie installed on macOS or Linux, run the command below. Quota Feed has no runtime dependencies or build step.

```sh
magpie plugin add github:huipengcheng/magpie-quota-feed
```

1. Open **Plugins → Quota Feed** in Magpie’s sidebar and click **Add source**.
2. Choose a source below. Saving an enabled source connects it automatically. No separate plugin login is required.
3. Open **Allowances** to see the remaining quota, reset times or a query error.

**Sources stay on this computer.** Magpie can sync the plugin installation. A new computer starts with an empty list. On startup, Quota Feed loads only [local settings](#local-data-and-sync). It skips CLI discovery and ignores synced sources.

| Source | How to add it | Default refresh interval |
| --- | --- | --- |
| [Antigravity](#antigravity) | Sign in to `agy`, then click the preset. | Follow Magpie |
| [Claude](#claude-code) | Sign in to Claude Code with a supported subscription. Keep `claude` or enter a compatible executable, then click **Save**. | Random · 5–15 minutes |
| [Codex](#codex) | Sign in to `codex` with ChatGPT, then click the preset. | Follow Magpie |
| [Custom command](#run-a-command) | Enter a display name, an executable and one argument per line. | Follow Magpie |
| [Local file](#try-a-local-file) | Enter a display name, a JSON file path and the output format. | Follow Magpie |

Want to try it without an account? [Show 75% remaining with a JSON file](#try-a-local-file). To avoid background Claude Code queries, [read a status line snapshot](#read-the-status-line).

## Manage sources

- **Edit** changes the name, icon, executable or file path, and [refresh interval](#refresh-intervals). For a preset, enter only the executable name or path. Clear the field and save to restore the default.
- Use the **on/off switch** to pause or resume checks. **Remove** keeps the original file or program intact.
- **Retry** if Magpie couldn’t find an executable. Install it or enter its absolute path under **Edit** first.
- **Update** Quota Feed from **Plugins → Installed**. The terminal command `magpie plugin update` updates all plugins.

Magpie calls each source a **Provider** and lists registered sources under **Serves**. **Signed in** refers to Magpie’s activation record. Check the reading in **Allowances** to verify the CLI session. **No models exposed** is expected for a quota-only plugin.

## Refresh intervals

Choose **Edit → Refresh interval** for each source. The Claude preset defaults to **Random · 5–15 minutes**, including when you change its executable. Each successful query picks a new whole-minute interval. Magpie requests during that interval reuse the reading. Other sources, including custom commands and local files, default to **Follow Magpie**, which checks the source on each request.

You can also choose a fixed interval of 5, 15, 30 or 60 minutes. A quota window reset ends the interval early. Quota Feed waits for Magpie’s next request to check again. The plugin does not schedule its own quota checks.

To skip the cache for a single reading, click **Refresh now** on the allowance card. This [card action](https://usemagpie.ai/docs/plugins#card-actions) appears for cached sources on supported Magpie versions. For example, to refresh Claude from a terminal, run `magpie quota action claude-local refresh-now`.

Older versions such as Magpie 0.1.5124 send the same request for scheduled checks and the standard refresh button. To bypass Quota Feed’s cache for one CLI invocation, use the source ID in both places below. Magpie still enforces its own 30-second minimum between refreshes on that version.

```sh
QUOTA_FEED_REFRESH=claude-local magpie quota refresh claude-local --json
```

If a source reports a rate limit (HTTP 429), even manual refreshes wait. The first pause lasts the configured interval or 5 minutes, whichever is longer. Each further rate limit doubles the pause up to 60 minutes. A successful reading clears it.

## Antigravity and Codex

### Antigravity

Sign in with `agy login` if needed. Check that your CLI supports `agy usage --output-format json`. The preset runs only that command.

Set `AGY_BIN` to override the executable. Otherwise the plugin checks `~/.local/bin/agy`, `/opt/homebrew/bin/agy`, `/usr/local/bin/agy`, then `PATH`. It groups quota windows by model pool and skips disabled or unmeasured buckets.

### Codex

Sign in with your ChatGPT account using `codex login` if needed. For a fresh reading, Quota Feed starts `codex app-server --listen stdio://`, sends [`account/rateLimits/read`](https://developers.openai.com/codex/app-server/) over standard input and closes the connection after the response. It opens no listening port, creates no thread and sends no prompt.

The card shows the plan, quota windows, reset times and credit balance when available. Window lengths come from Codex. Accounts with only a weekly limit show only that window. Additional limits appear under their own pool names.

Set `CODEX_BIN` to override the executable. Otherwise the plugin checks `~/.local/bin/codex`, `/opt/homebrew/bin/codex`, `/usr/local/bin/codex`, then `PATH`.

After adding the Codex preset, you can also refresh it in a terminal with `magpie quota refresh codex-local --json`. Quota Feed handles the protocol. You only need to enter the executable name or path if you want to override it.

A replacement Codex executable must accept the preset arguments and support the app server over standard input and output.

## Claude Code

### Query the CLI

1. Select **Add source → Claude**. Leave **Executable** set to `claude` or enter a compatible wrapper such as `claude-cage-auto`. Use only the executable name or path. The preset supplies the arguments and Claude icon.
2. Click **Save**. Check **Allowances** for the first reading. You can change the executable under **Edit**.
3. Magpie may refresh in the background. The default [refresh interval](#refresh-intervals) is a random 5–15 minutes. Quota Feed does not inspect Claude sessions for recent activity, so a check can run while Claude Code is idle. Turn off the source to stop checks.

The preset runs the built-in [`/usage` command](https://code.claude.com/docs/en/commands) with [customizations disabled](https://code.claude.com/docs/en/cli-reference). Use a recent CLI or a wrapper that accepts these flags, including the empty argument after `--tools`.

```sh
claude -p /usage --output-format json --verbose --no-session-persistence --safe-mode --tools "" --strict-mcp-config
```

The parser uses structured `usage_report` readings when available and fills gaps from English text. It rejects results reporting model turns, tokens or cost. This check happens after execution. Use a trusted executable. The preset never sends SDK control requests or reads OAuth credentials. To override the default binary locally, set `CLAUDE_BIN` in Magpie’s environment.

### Read the status line

Claude Code can pass subscription limits to a [status line command](https://code.claude.com/docs/en/statusline#rate-limit-usage) during normal interactive use. This optional setup makes no additional Claude requests. It never reads credentials, starts Claude or edits your settings.

1. Save [claude-statusline.mjs](examples/claude-statusline.mjs) in `~/.claude/`. This standalone example requires Node.js.
2. If you have no status line, merge the following entry into `~/.claude/settings.json`. If you already have a status line script, keep it and pass a copy of its stdin to the example instead. In a shell script that already stores the JSON in `input`, add `printf '%s' "$input" | node "$HOME/.claude/claude-statusline.mjs" >/dev/null`.
3. After Claude Code updates the status line, choose **Add source → Local file**. Enter `Claude`, path `~/.cache/magpie-quota-feed/claude.json`, **Output format → Claude JSON** and **Icon → Claude**. Click **Save**.

```json
{
  "statusLine": {
    "type": "command",
    "command": "node ~/.claude/claude-statusline.mjs"
  }
}
```

The example shows usage in the terminal and saves only the 5-hour and 7-day percentages and reset times. Supported subscriptions supply these fields after the first API response. The last snapshot can be stale between sessions. Missing readings clear the file's quota data and expired windows disappear on refresh. Turning off the Magpie source stops file reads. Remove the example from your status line to stop writes.

### Use your own command

If a wrapper takes different flags, select **Custom command**, enter a trusted executable and supply its documented arguments, one per line. For example, if your own `claude-cage-auto` wrapper emits a JSON object with English `/usage` text in `result`, choose **Claude JSON**. A wrapper can also print an SDK usage result with `rate_limits_available` and `rate_limits` directly as **Claude JSON**. For a wrapper returning Magpie windows, select **Magpie JSON**. Set **Icon → Claude** independently. Custom commands receive only the arguments you supply. Review [Anthropic’s credential rules](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) before enabling third-party software.

## Custom commands and files

### Try a local file

Save the following as `~/quota-demo.json`. This file holds a quota snapshot. Keep it separate from the plugin’s settings file.

```json
{"windows":[{"name":"Daily","used":25}]}
```

Choose **Add source → Local file**. Enter `Demo` as the name and `~/quota-demo.json` as the path. Keep **Magpie JSON** as the output format and click **Save**. **Allowances** should show **75% remaining**. Change `used` to `40` and save the file. The next refresh should show **60% remaining**.

A desktop app, background service or scheduled task can update the same file. Quota Feed reads it without starting another process.

Use a regular file up to 1 MiB. The plugin rejects symlinks at the file path. Have the writer replace the file atomically and keep it up to date. The plugin shows the last snapshot even if the writer stops. Prefer an absolute `resetsAt`. A relative `resetSecs` counts from the file’s modification time. For an HTTP API, an external task can save its response in this format.

### Run a command

To try the [demo script](examples/quota.js), save it locally and make sure Node.js is installed. Choose **Add source → Custom command**. Enter `node` as the executable and the absolute path to the script as the only argument. The demo reports 25% used and resets at midnight UTC.

For your own program, enter only its name or path in **Executable**. For example, to run `my-quota --json`, enter `my-quota` in **Executable** and `--json` in **Arguments**. Put each argument on a separate line. Use a script for pipelines or output conversion.

### Output format

**Magpie JSON** works for any service. **Antigravity JSON**, **Claude JSON** and **Codex JSON** accept their respective source formats.

For **Magpie JSON**, store one [Magpie usage object](https://usemagpie.ai/docs/plugins#usage) in the file. A command should print the same object to stdout and exit with code 0. Send diagnostics to stderr. Combined output is limited to 1 MiB.

```json
{
  "plan": "Pro",
  "windows": [
    { "name": "5 hours", "used": 32, "span": 18000, "resetSecs": 7200 },
    { "name": "7 days", "used": 68, "span": 604800, "resetsAt": "2027-01-01T12:00:00Z" }
  ]
}
```

- `used` is the percentage **already spent**. A value of 32 means 68% remains. You can also report `amount` with `limit`, a numeric window `balance`, or a text-only `display`.
- `span` and `resetSecs` are in seconds. For `resetsAt`, use an ISO 8601 timestamp with a time zone or a Unix timestamp in seconds or milliseconds.
- For a balance alone, return `{"balance":"$12.40"}`. For a message safe to show on the card, return `{"error":"Sign in to the CLI","windows":[]}`. A nonzero exit produces a generic error without exposing raw output.

## Advanced source options

The settings page supports up to **16 sources**. Quota Feed creates `~/.config/magpie-quota-feed/sources.json` on the first save. If `XDG_CONFIG_HOME` is an absolute path, the file lives at `$XDG_CONFIG_HOME/magpie-quota-feed/sources.json` instead.

The file has the shape `{"sources":[]}`. Each entry in the array uses the fields below. If you edit it by hand, preserve the generated `id` and `activation` fields and restart Magpie afterward. For a source without an activation marker, open **Edit** and click **Save** to generate one. The entire settings file must fit in 64,000 bytes.

| Field | Meaning |
| --- | --- |
| `enabled` | Set to `false` to pause checks. Defaults to true. |
| `preset` | Optional. Use `agy`, `claude-code` or `codex` to start with a built-in configuration. |
| `file` | Absolute or `~/` path to a JSON snapshot. Use it without `preset`, `command`, `args` or `timeoutMs`. |
| `command` | Required without a preset or file. Use an absolute path, a `~/` path or an executable name on `PATH`. |
| `args` | Array of literal strings. Replaces all preset arguments. No shell expansion. |
| `id` | Stable, unique provider ID. Use 1–64 lowercase ASCII letters, digits, hyphens or underscores, starting with a letter or digit. For manual entries, IDs default to a slug of the name. Set one explicitly for non-Latin names. Avoid existing Magpie IDs. |
| `name` | Card title. Defaults to the preset name, explicit ID, executable filename or snapshot filename without the .json suffix. |
| `parser` | Commands and files without presets default to `json`. Choose `agy`, `claude` or `codex` to parse a matching JSON format. For `codex`, supply the JSON result object with `rateLimits` and optional `rateLimitsByLimitId`. Only the Codex preset performs the RPC handshake. |
| `icon` | Built-in `antigravity`, `claude`, `codex`, `deepseek` or `openai`, an HTTPS URL, an image data URI or a local PNG/SVG path (absolute or `~/`). The final URI must fit in 1 MiB. |
| `refreshMinutes` | The `claude-code` preset alone supports and defaults to `"random"` (5–15 minutes). Other sources default to `0` (Follow Magpie). All sources accept `0`, `5`, `15`, `30` or `60`. |
| `timeoutMs` | Default 25000. Accepts integers from 1 to 120000. Magpie can cancel a query earlier. |

## Local data and sync

Commands run with your user permissions and can have side effects. Use only trusted, read-only programs. Keep secrets out of plugin options, arguments and output. The plugin passes arguments directly, but an interpreter you select can still execute scripts.

Names, commands, arguments, paths, icons, refresh intervals and switches stay in the local [`sources.json`](#advanced-source-options) file. Back it up separately if needed. With `magpie web`, “local” means the computer running Magpie. Anyone who can operate that Magpie instance can configure commands there. Restrict access accordingly.

The editor uses Magpie’s page service on `127.0.0.1:47823`. It needs a writable plugin directory for a private, per-process key in `page/.local/session`. Only the settings file is editable through the service. Saving sends empty plugin options to Magpie to reload the sources. This clears any options previously stored in Magpie for this plugin.

Quota Feed stores source state under `$XDG_STATE_HOME/magpie-quota-feed/` (default `~/.local/state/magpie-quota-feed/`). Existing installations keep their original state directory. The `usage/` subdirectory holds local rate-limit delays and cached card fields, which can include the account name and balance. Quota Feed omits raw command output and arguments. Turning off or removing a source in the settings page clears its entry.

## Development

To develop the plugin, install a local checkout.

```sh
git clone https://github.com/huipengcheng/magpie-quota-feed.git
cd magpie-quota-feed
magpie plugin add "$PWD"
```

Keep this directory in place. Magpie loads the plugin from it.

Run these checks from a checkout with Node.js and Magpie installed.

```sh
npm test
npm run test:magpie
npm pack --dry-run
```

The integration test uses a temporary home directory, three simulated CLIs, a simulated Claude Code status line, a JSON snapshot and the demo script. Magpie may download Bun. The test does not use live subscriptions. For a live check, compare the icon, title, plan, remaining percentages and reset times in Allowances with the CLI output.

Brand icons come from [Lobe Icons](https://github.com/lobehub/lobe-icons), `@lobehub/icons-static-svg` 1.107.0, under the [included MIT license](assets/LICENSE.lobe-icons). Brand names belong to their respective owners.
