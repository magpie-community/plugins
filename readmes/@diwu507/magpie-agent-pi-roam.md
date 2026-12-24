![Pi Roam for Magpie](assets/cover.png)

# Pi Roam for Magpie

[简体中文](README.zh-CN.md) · [Download ZIP](https://github.com/ssdiwu/magpie-agent-pi-roam/releases/latest) · [npm](https://www.npmjs.com/package/@diwu507/magpie-agent-pi-roam)

Add **Pi Roam** to the Agents page in [Magpie](https://github.com/yetone/magpie). Pick visible models there and choose the active model in [Pi Roam](https://docs.earendil.com/pi/latest/roam). The default installation runs inside Magpie. For optional personal overrides, see [live profiles](#live-profiles).

## Install

Start Pi Roam once. Use one `pi-roam` plugin at a time. Back up any existing `providers.Magpie` entry before connecting. If switching plugins, disconnect the previous one first.

The default target is `~/.config/pi/server/default/models.json`. Check `pi-roam paths --json` if available. For a different config path, skip to [custom setup](#custom-setup). The gateway key is stored in this file. Keep the directory private and restrict the file **before** connecting. On macOS or Linux, for a regular, user-owned file, run this in a shell. From an extracted ZIP, `node setup.mjs` also performs this step.

```sh
(
  set -eu
  umask 077
  file="$HOME/.config/pi/server/default/models.json"
  mkdir -p "$(dirname "$file")"
  test ! -L "$file"
  if [ ! -e "$file" ]; then (set -C; printf '%s\n' '{"providers":{}}' > "$file"); fi
  test -f "$file"
  chmod 600 "$file"
)
```

Choose **one** installation source. Examples assume the Magpie executable is on `PATH`. On macOS you can substitute the executable inside the app bundle.

```sh
# npm
magpie plugin add @diwu507/magpie-agent-pi-roam

# OR GitHub
magpie plugin add github:ssdiwu/magpie-agent-pi-roam

# OR unzip the release to a permanent location, then from the extracted folder
magpie plugin add "$PWD"
```

Open **Agents → Pi Roam** and switch it on, or run `magpie pi-roam magpie`. Check `magpie pi-roam` and `pi-roam config check`. Choose a model under **Magpie** in Roam. Session defaults and current conversations stay under your control.

## Custom setup

Use Node.js 22+ in the extracted release folder. `node setup.mjs` prepares the default model file, retains existing content and restricts POSIX file permissions to `0600`. On Windows, check the directory ACL yourself. Use `--out` to create a new, private, standalone plugin folder for a named Pi or a custom server. Its parent must exist. Install that folder **instead of** the standard plugin.

```sh
node setup.mjs --pi work --out "$HOME/roam-work.local"
magpie plugin add "$HOME/roam-work.local"
magpie pi-roam magpie
```

| Option | Purpose |
| --- | --- |
| `--pi NAME` | Select a named Pi. Defaults to `default`. |
| `--dir PATH` | Use the absolute config directory reported by Roam, in place of `--pi`. |
| `--machine PATH` | Set the Pi family folder for MCP and skills **and** the base for `PATH/server/NAME/models.json`, where Magpie stores the gateway key. To change only MCP and skills, also pass `--dir` with the existing server config directory. Defaults to `~/.config/pi` or the Linux XDG config home plus `pi`. |
| `--cli FILE` | Optionally read Pi CLI's standard JSON `models.json` once. Only group protocols, cache lifetimes and missing reasoning flags for matching IDs are carried over. |
| `--out PATH` | Absolute new output folder. Keep this private, outside source control. Magpie expands `$` in paths, so the helper rejects it. |

To refresh a one-time import, generate a new folder, disconnect the old plugin and switch to the new one. The helper never registers plugins or contacts a service. Test coverage includes paths with spaces. End-to-end verification used macOS, Magpie 0.1.6651 and Pi Roam 1.10.0. Linux and Windows remain unverified on hardware.

## Visual settings and session roles

Prepare and install a [live profile](#live-profiles) first. A direct npm or ZIP root install provides catalog sync only. To use the npm archive, run `npm pack @diwu507/magpie-agent-pi-roam@1.3.0` in an empty folder, extract the `.tgz` and run setup inside `package/`.

| Where | What you can change |
| --- | --- |
| **Agents → Pi Roam → Details → Settings** | Choose a model, enable each role and pick a length limit. Pause CLI sync or personal overrides. Expand Advanced for single-line instructions. Enter `-` to clear them. |
| **Settings → Plugins → Pi Roam · Preferences & Roles** | Edit the same values, all 13 model fields and CLI field selections. Search the full visible catalog or enter custom length limits. The editor is in Chinese. |

Connect first. Pick a model before enabling a role. Each native list holds up to 23 models including the current choice, plus an unset option. The CLI switch appears only with `--cli`. Both `syncCli` and `useOverrides` default to `true`. Pausing a source preserves its selections and values.

Native edits save automatically. In the advanced editor, save and wait for the host receipt. Return to Agents to see changes. Refresh a detail view left open in another window if needed. The visible editor reads local state every 15 seconds and on focus. When an external change conflicts with a draft, merge or discard the draft. Merging keeps local edits on overlapping fields for review before saving. Offline model preferences apply at the next connection.

**Upgrading from 1.2**. Save drafts and back up your private profile, server `models.json` and `diwu.roam-roles.json`. Prepare a fresh live profile with the same instance and CLI arguments. Disable the old plugin, copy `preferences.json`, `previous.json` and `last-command.json` if present into the new directory, then run `node sync.mjs init` there before registering and connecting it. The same instance retains its roles and can keep Roam Roles 1.2.0. Native edits use `providers.Magpie.xRoam` and the private `native.json` tracks processed values. Role instructions also appear in the generated `roam.agent.js` as local defaults. Keep these files private. When disconnected, use the advanced editor. Stale offline inputs cannot enable roles. If a catalog refresh coincides with an edit, stops take priority. Recheck other changes in Details. If the CLI source is unavailable, both views flag pending model changes. Role edits remain available and catalog sync resumes when the source recovers.

For the two optional roles, run these commands from a permanent release folder. Pass the matching `--pi NAME` or `--dir PATH` to Pi Roam for non-default instances. Check `pi-roam paths --json` against your setup target. `--machine` alone does not relocate a Pi.

```sh
pi-roam plugin install "$PWD/companion" --yes
pi-roam plugin list
```

Each role has its own switch, chat model, character limit and optional single-line instructions. Both start off. Magpie stores the submitted settings in its plugin options as well as private files. Keep secrets out of these fields. Enabling a role sends conversation text to its selected model via Magpie when triggered and can incur additional charges.

- **Session naming** uses up to 3,000 UTF-16 units each from the first question and answer after the first successful main reply. Set a title limit of 4–32 characters. The session must still have its first-message name. A 12-second deadline applies. Failed requests keep the old title and are not automatically retried. The last name check and the rename are separate operations.
- **On-demand summary** lets the assistant call `tools.diwu__roam_roles__tools__describe({})` without another confirmation. It summarizes up to 12,000 UTF-16 units of visible exchanges from the last 256 entries, with a 4–240 character limit and a 30-second deadline. It leaves the title untouched.

Pi Roam 1.10 loads an unused role model by registering and archiving an empty subagent without tools or messages. The archived record remains visible and interruption can leave it unarchived. Missing permissions or ambiguous providers prevent dispatch. Run `pi-roam plugin off diwu.roam-roles` to suspend both roles independently of model sync. See the [companion notes](companion/README.md).

## Live profiles

Use the source or a ZIP with `--live`. Back up your Roam model file privately before switching. Keep the generated directory outside version control and shared storage.

```sh
profile="$HOME/.magpie-roam.local"
node setup.mjs --live --out "$profile" --cli "$HOME/.pi/agent/models.json"
# When switching, first run magpie pi-roam disconnect and magpie plugin off <old-spec>
magpie plugin add "$profile"
magpie pi-roam magpie
```

Omit `--cli` for a Roam-only profile. When Magpie's Bun plugin host runs, it watches the private `preferences.json`, the optional CLI source and the Roam model file. Magpie remains the sole writer of the provider. Only visible model IDs are emitted. Hidden IDs retain their pins. A disconnected agent stays disconnected. All files must be regular, user-owned standard JSON files.

```json
{
  "version": 1,
  "follow": ["api", "promptCache", "reasoning"],
  "models": { "group/example": { "name": "Writing", "maxTokens": 8192 } }
}
```

Replace `group/example` with a real ID. Personal fields take precedence over selected CLI fields, followed by the Magpie catalog. Delete a personal field to reset it, or remove a key from `follow` to stop following that field. The three shown are the CLI defaults. The available fields are `api`, `name`, `reasoning`, `thinkingLevelMap`, `input`, `inputLimits`, `cost`, `promptCache`, `contextWindow`, `maxTokens`, `samplingParams`, `samplingParamsByThinkingLevel` and `compat`. See `lib/preferences.mjs` for allowed subfields. Routes are rebuilt from the loopback gateway. Other choices use Roam's native `modelOverrides`. Keep secrets out of names and IDs.

Inside the profile run `node sync.mjs check` for a dry run, `node sync.mjs apply` to refresh, or `node sync.mjs restore` to restore the previous preference document using current CLI data. Set `MAGPIE_EXE` if Magpie isn't on `PATH`. Invalid inputs leave the last compiled snapshot in place. `xMagpieProfile` identifies generated catalogs. After the host has observed a fresh baseline it can recognize additions and edits on existing models. Prefer editing `preferences.json` directly, especially for resets, since a simultaneous Magpie refresh can overwrite a manual edit. For older files use `node sync.mjs preview BASE EDITED` then `node sync.mjs capture BASE EDITED` with a known before/after pair from the same catalog.

## What changes in the default installation

- Magpie updates `providers.Magpie` on connection and catalog changes. Other providers remain intact. Changes made by hand within this entry can be overwritten. An empty catalog raises an error and the previous list may remain.
- Each sync rebuilds the `providers.Magpie` entry from the current catalog. Credentials, endpoints, headers and prompts are never imported from Pi CLI or a separate metadata file.
- The adapter uses the local gateway only. It maps advertised endpoints to Chat Completions, Responses, Anthropic Messages or Google Generative AI, and passes through supported context, output, image, reasoning and price metadata. Individual upstream models may impose additional limits.
- Pi CLI and Pi Roam have separate visibility settings and credentials. No CLI files are read unless you explicitly pass `--cli`. Personal prompts and account data stay out of the package.
- Assign MCP servers and skills in **Magpie Library**. The adapter targets the machine's `mcp.json` and `skills/` under the Pi family folder. Other sessions on this machine may see them too. Enable machine MCP in Roam, avoid duplicate server entries, and assign only trusted tools. Search, vision and image generation require configured services and may incur charges. The plugin leaves `AGENTS.md` alone.

If an editor saves during profile publication, its save wins. If `preferences.json.recovery` exists, compare it with the current preferences, recover any needed edits, then move the recovery file out of the profile.

## Disconnect

Run `magpie pi-roam disconnect` to restore the previous provider entry. Manage MCP and skills separately in Library. To uninstall, use `magpie plugin list` and `magpie plugin rm <exact-spec>`. If the same name appears twice, check for a manual provider in Roam. Move session defaults and existing conversations to the file-managed provider before removing a manual one. Never share `models.json` or edit the Roam database.

## Development

Run `npm test` from the source repository. `npm run release:pack` uses npm, tar and zip to produce the npm tarball, installable ZIP and `SHA256SUMS` under `dist/`. Verify with `shasum -a 256 -c SHA256SUMS` alongside both downloads.

Thanks to the authors of [Pi Roam Plus](https://github.com/SivanCola/magpie-agent-pi-roam-plus), [liuweifeng's adapter](https://github.com/liuweifeng/magpie-agent-pi-roam), [Pi to Roam](https://github.com/elonnzhang/magpie-pi-to-roam), [Bridge for Pi Roam](https://github.com/JupiterD/magpie-pi-roam-bridge) and [Caho1's adapter](https://github.com/Caho1/magpie-agent-pi-roam) for reference implementations.

MIT · Unofficial community plugin.

The unmodified Pi Roam icon is from [Pi](https://github.com/earendil-works/pi), Copyright (c) 2026 Earendil Inc., under the MIT license included in `assets/PI-ROAM-LICENSE`. This project is not published or endorsed by Earendil.
