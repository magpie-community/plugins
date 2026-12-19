# Quota Feed for Magpie

English · [简体中文](README.zh-CN.md)

Show remaining quotas and reset times in Magpie’s **Allowances** panel. Read a local JSON file, run a command that prints JSON, or use the Antigravity and Claude presets.

Each source has its own card, optional icon and on/off switch. The plugin registers no models, proxies no inference requests and has no runtime dependencies. For CLI sources, it uses the existing sign-in and never reads the system keychain or OAuth tokens itself.

## Install

Install on macOS or Linux. No build or dependency installation is needed.

```sh
magpie plugin add github:huipengcheng/magpie-quota-feed
```

For a private repository, the GitHub shortcut can return 404. Clone with a GitHub SSH account that has access, then install the local checkout.

```sh
git clone git@github.com:huipengcheng/magpie-quota-feed.git
cd magpie-quota-feed
magpie plugin add "$PWD"
```

Keep this directory in place. Magpie loads the plugin from it.

## Add a source

**A fresh install starts empty.** The plugin runs no quota commands until you add a source. In Magpie’s sidebar, open **Plugins → Quota Feed** and click **Add source**.

| Source | What to do |
| --- | --- |
| Antigravity | Click the preset. Requires an installed, signed-in `agy`. |
| Claude | Click the preset. Requires a configured `claude-cage-auto`. |
| Custom command | Enter a display name, an executable and one argument per line. For example, enter `my-quota` as the executable and `--json` as the argument. |
| Local file | Enter a display name and a JSON file path such as `~/.cache/my-app/quota.json`. |

Presets check for the executable automatically. If it’s missing, install it and click **Retry**. For a custom command, file or local icon, open **Plugins → Installed**, click **Sign in** for Quota Feed, choose the source if prompted and review the local path and arguments. Approve once per computer. No API key or second OAuth sign-in is needed.

**Connected** means Magpie recognizes the source. Magpie schedules the first reading. Check **Allowances** for the result. Use the switch to pause or resume checks. **Edit** changes the name, icon or custom source details. **Remove** leaves the original command or file intact. After the last source is off or removed, some Magpie versions retain an inactive Quota Feed entry under Installed. It cannot query usage.

## Preset requirements

### Antigravity

Sign in with `agy login` if needed. Check that your CLI supports `agy usage --output-format json`. The preset runs only that command.

Set `AGY_BIN` to override the executable. Otherwise the plugin checks `~/.local/bin/agy`, `/opt/homebrew/bin/agy`, `/usr/local/bin/agy`, then `PATH`. It groups quota windows by model pool and skips disabled or unmeasured buckets.

### Claude

This preset requires a separately installed `claude-cage-auto` wrapper. It runs `claude-cage-auto -p "/usage" --output-format json --no-session-persistence`. **Check that your CLI treats `/usage` as a quota query before enabling it.** Billing and session storage depend on your wrapper and CLI version.

Set `CLAUDE_CAGE_BIN` to override the executable. Otherwise the plugin checks `~/.local/bin/claude-cage-auto`, `~/.local/share/claude/claude-cage-auto`, then `PATH`. It reads English session, weekly, model-specific and extra spending entries from the JSON `result` text. It converts IANA time zones to UTC and omits reset times it cannot resolve.

Both overrides must be visible to the Magpie process and name a single executable. Pass arguments separately in the source configuration.

## Custom commands and files

To try the [demo](examples/quota.js), enter `node` as the executable and the absolute path to the script as the only argument. It needs no account and reports 25% used, resetting at midnight UTC. Magpie should show **75% remaining**.

A desktop app, background service or scheduled task can write a JSON file. Magpie reads the file on each refresh without starting another process.

Use a regular file up to 1 MiB. The plugin rejects symlinks at the file path. Have the writer replace the file atomically and keep it up to date. The plugin shows the last snapshot even if the writer stops. Prefer an absolute `resetsAt`. A relative `resetSecs` counts from the file’s modification time. For an HTTP API, an external task can save its response in this format.

### Output format

Store one [Magpie usage object](https://usemagpie.ai/docs/plugins#usage) in the file. A command should print the same object to stdout and exit with code 0. Send diagnostics to stderr. Combined output is limited to 1 MiB.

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

Magpie stores `options.sources` in the plugin’s entry in `~/.config/magpie/plugins.json` or `$XDG_CONFIG_HOME/magpie/plugins.json`. The settings page manages this array and generates IDs and activation markers automatically. Keep these fields when editing settings by hand. Manually defined sources without an activation marker use Magpie’s native Sign in action. The plugin supports up to **16 sources**, one per exported [Magpie plugin function](https://usemagpie.ai/docs/plugins#package).

| Field | Meaning |
| --- | --- |
| `enabled` | Set to `false` to pause checks. Defaults to true. |
| `preset` | Optional. Use `agy` or `claude` to start with a built-in configuration. |
| `file` | Absolute or `~/` path to a JSON snapshot. Use it without `preset`, `command`, `args` or `timeoutMs`. |
| `command` | Required without a preset or file. Use an absolute path, a `~/` path or an executable name on `PATH`. |
| `args` | Array of literal strings. Replaces all preset arguments. No shell expansion. |
| `id` | Stable, unique provider ID. Use 1–64 lowercase ASCII letters, digits, hyphens or underscores, starting with a letter or digit. For manual entries, IDs default to a slug of the name. Set one explicitly for non-Latin names. Avoid existing Magpie IDs. |
| `name` | Card title. Defaults to the preset name, explicit ID, executable filename or snapshot filename without the .json suffix. |
| `parser` | Commands and files without presets default to `json`. Select `agy` or `claude` to reuse a preset parser. |
| `icon` | Built-in `antigravity`, `claude`, `deepseek` or `openai`, an HTTPS URL, an image data URI or a local PNG/SVG path (absolute or `~/`). The final URI must fit in 1 MiB. |
| `timeoutMs` | Default 25000. Accepts integers from 1 to 120000. Magpie can cancel a query earlier. |

## Local authorization and sync

Magpie controls refresh timing. Commands run with your user permissions and can have side effects. Only authorize trusted, read-only programs. Keep secrets out of plugin options, arguments and output. The plugin passes arguments directly, but an interpreter you select can still execute scripts.

For a file, custom command, overridden arguments or local icon, local approval saves a digest of the source settings (file path and parser, or executable path and arguments) and local icon path under `$XDG_STATE_HOME/magpie-quota-feed/` (default `~/.local/state/magpie-quota-feed/`). Existing installations keep their original state directory. The digest does not track file contents. Protect the files themselves. Local icons appear on the next plugin load. If the file disappears or you omit the icon, Magpie chooses how to display the card.

Even when Magpie syncs the plugin and its options, the underlying files, CLIs and sign-ins must be available locally. Review and authorize each custom source on each machine and after changing paths, command arguments or the file parser. Keep the authorization directory out of sync. Delete the corresponding `<id>.sha256` file to revoke local approval.

If a refresh still shows the previous result after you authorize a command, wait for the refresh interval printed by Magpie and try again.

## Development

Run these checks from a checkout with Node.js and Magpie installed.

```sh
npm test
npm run test:magpie
npm pack --dry-run
```

The integration test uses a temporary home directory, two simulated CLIs, a JSON snapshot and the demo script. Magpie may download Bun. The test does not use live subscriptions. For a live check, compare the icon, title, plan, remaining percentages and reset times in Allowances with the CLI output.

Brand icons come from [Lobe Icons](https://github.com/lobehub/lobe-icons), `@lobehub/icons-static-svg` 1.107.0, under the [included MIT license](assets/LICENSE.lobe-icons). Brand names belong to their respective owners.
