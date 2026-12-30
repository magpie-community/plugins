# Magpie Claude Fable Guard

[简体中文](README.zh-CN.md)

Keep Claude Pro accounts off Fable models in Magpie. By default, Max and Team accounts keep their existing routing. Magpie still chooses among eligible accounts using the configured routing strategy.

Version **v0.1.1** runs as a Magpie gateway request hook in the Bun host. On the **Plugins** page, find **Claude Fable Guard** under **Middleware / Request hook**. The hook leaves request bodies untouched and returns immediately while synchronization runs in the background.

The guard works alongside Magpie's `reserve` and `ceiling` strategies. It narrows the eligible models for each account, and Magpie applies the strategy to the remaining accounts. The `moejs` middleware's `onAccount` hook exposes an opaque account reference and omits the user and plan. The Bun plugin reads those fields from the local quota API and maintains Magpie's native per-account lists.

## Installation

Use a POSIX system and a Magpie version with Bun request hooks, per-account model lists and the local quotas and models APIs. The plugin has zero runtime dependencies. To install from the lightweight Git tag `v0.1.1`, run

```sh
magpie plugin add 'github:kogekiplay/magpie-claude-fable-guard#v0.1.1'
magpie plugin list
```

For a local installation, run the following commands from the checkout directory.

```sh
magpie plugin add "$PWD"
magpie plugin on "$PWD"
magpie plugin list
```

When Magpie loads the hook with `MAGPIE_ADDR` set and `plugins.json` present, the guard synchronizes immediately and polls every 15 seconds by default. It uses the host's working directory if it contains `plugins.json`, then falls back to `$XDG_CONFIG_HOME/magpie` or `~/.config/magpie`.

Each `onSignIn` notification triggers an immediate background sync. Magpie currently sends these alerts when an account needs a new sign-in or a sign-in is expiring. Sign-ins and account refreshes without an alert appear on the next poll, along with new models.

The guard reads cached quotas from `GET /v1/magpie/quotas?kept=1` and the exposed catalog from `GET /v1/models`. It uses the host's `MAGPIE_ADDR` or `127.0.0.1:3425`. HTTP requests stay on loopback, with a three-second deadline and a 4 MiB limit per response. Both endpoints must be readable by a local client.

## Options

On the **Plugins** page, select **Options** next to the enabled **Claude Fable Guard** entry to edit and save the JSON settings. The guard reads the saved settings on each sync.

The following local checkout example excludes Pro accounts and one additional user, with an exception for a specific Pro user. For a GitHub installation, replace `"$PWD"` in Magpie commands with the plugin name shown by `magpie plugin list`.

```sh
magpie plugin options "$PWD" '{"excludePlans":["pro"],"excludeAccounts":["limited@example.test"],"allowAccounts":["exception@example.test"]}'
```

| Option | Default | Behavior |
| --- | --- | --- |
| `provider` | `"claude"` | Provider ID used for quota rows and model prefixes. |
| `modelPatterns` | `["fable"]` | Match a bare model ID or quota window name by case-insensitive substring or a regex literal such as `/^claude-fable-/i`. Invalid regexes are matched literally. |
| `allowAccounts` | `[]` | Exempt these users from all guard rules. |
| `excludeAccounts` | `[]` | Restrict these users regardless of plan. |
| `excludePlans` | `["pro"]` | Restrict accounts with these plan names. |
| `requireFableWindow` | `false` | Also restrict accounts whose reported window list contains no match. Missing window data skips this rule. |
| `pollIntervalMs` | `15000` | Poll interval in milliseconds, limited to 2,000–300,000. |

User and plan names use exact matches after trimming and lowercasing. The table lists account rules in precedence order. Set `excludePlans` to `[]` to select users individually.

## Changes and recovery

The plugin updates `accountModels` with the allowed IDs and `accountModelsSeen` with the full catalog in Magpie's `providers.json`. Magpie reloads these lists automatically. A missing account in a partial quota response keeps its previous list. An empty catalog, zero matches or a catalog with only matching models suspends updates.

The private file `claude-fable-guard.state.json` in the same directory records the provider, account keys, model lists and update times. The plugin adopts only missing or empty lists. If you edit a managed selection or select **All models**, the plugin yields ownership unless your selection matches the new target. It remembers that decision across polls and restarts until disable, removal, explicit restore or a provider change. An upgrade or an exemption clears a managed restriction.

## Disable, remove and restore

Use `magpie plugin off "$PWD"` to disable the plugin or `magpie plugin rm "$PWD"` to remove it. A running Bun host checks the updated registration on its next poll and again on exit. It automatically restores selections that still match its last write. If the host was already stopped or exited before cleanup, run `restore` offline from the checkout after disabling or removing the plugin. The next enabled poll can apply the guard again.

From the checkout, use Node.js 20+ or Bun to preview changes, synchronize or restore. Set `config` to the Magpie configuration directory. The CLI defaults to the current directory.

```sh
config="${XDG_CONFIG_HOME:-$HOME/.config}/magpie"
node plugin.mjs status --dir "$config"
node plugin.mjs sync --dir "$config" --addr 127.0.0.1:3425 --dry-run
node plugin.mjs sync --dir "$config"
magpie plugin off "$PWD"
node plugin.mjs restore --dir "$config"
```

`status` and `sync --dry-run` report a read-only preview with aggregate counts. Both accept `--addr`. An unreadable or missing `plugins.json` gives `unknown`. The plugin merges GUI edits made during a gateway read. A conflicting change during publication gives `retry` and the host retries on its next poll.

The host and CLI coordinate writes using `claude-fable-guard.state.json.lock` in the configuration directory. They reclaim a lock if its process has exited or it is over 60 seconds old. Ownership records cover both the previous and the next model selection until the new configuration is in place.

## Tests

Run both suites from the checkout. The fixtures use temporary directories and loopback servers.

```sh
node --test test/*.test.mjs
bun test
```

MIT licensed. See [LICENSE](LICENSE).
