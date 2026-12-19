# magpie-keyhub

Group native [Magpie](https://usemagpie.ai) Gateway Keys by project and environment. The Magpie sidebar shows a searchable tree, a dated usage snapshot and a command builder. Run the commands on the Magpie host to manage real keys.

[Interactive demo](https://correctroadh.github.io/magpie-keyhub/demo/) · [Project site](https://correctroadh.github.io/magpie-keyhub/) · [npm](https://www.npmjs.com/package/magpie-keyhub)

## Install

```sh
magpie plugin add magpie-keyhub
```

Open **KeyHub** in Magpie Desktop or Magpie Web. The static page follows Magpie’s language and theme. It starts no process and listens on no port. Your applications continue to call Magpie directly, using their existing Gateway Keys and base URLs.

The page can prepare commands immediately. To show an existing tree, run the following on the machine running Magpie, with Node.js 20+ and `magpie` on PATH.

```sh
npx magpie-keyhub sync --period 30d
```

Click **Reload snapshot**. Select a group to fill in the destination for a new key or subgroup. Select a key to prepare a move. **Copy command** puts a POSIX shell command on your clipboard. Review it and run it on the Magpie host. Key creation, rotation, toggling and deletion only happen when you invoke the CLI.

## Groups and keys

```sh
npx magpie-keyhub status
npx magpie-keyhub groups create Reader --slug reader --models 'openai/*' --budget 100 --period week
npx magpie-keyhub groups create Production --slug reader-prod --parent reader
npx magpie-keyhub keys create reader-worker --group reader-prod --write-env ./reader/.env
npx magpie-keyhub keys list
npx magpie-keyhub keys move <key-id> --group reader-prod
npx magpie-keyhub keys rotate <key-id> --write-env ./reader/.env
npx magpie-keyhub groups off reader-prod
npx magpie-keyhub groups on reader-prod
npx magpie-keyhub sync
```

Use group IDs or slugs. A child inherits its parent's defaults unless it supplies its own value. Alias maps merge down the tree. Templates can specify models, aliases, accounts, cost and token budgets, concurrency and sessions. Editing a template affects future creations. If Magpie rejects a setting, the CLI attempts to pause the new key and reports its ID and status. Removing a group moves its children and assignments up one level and preserves the native keys.

With `--write-env`, creation writes `OPENAI_BASE_URL` and `OPENAI_API_KEY`, and rotation replaces the key. Without that flag, creation and rotation print the new secret once. Keep terminal output private.

## Snapshot and access

- `snapshot` prints the display data as JSON for inspection. `sync` publishes the same projection through `magpie plugin options magpie-keyhub`. The page reads this snapshot through Magpie's built-in bridge. Run sync again after changing groups or keys or to refresh spending. Periods are `today`, `7d`, `30d` (default) and `all`.
- People who can open the plugin page can see names, IDs, grouping, template summaries, key status and aggregate usage. The CLI omits secret fields, masked keys, admin keys, account lists, notes and connection settings. Keep secrets out of names and model labels. Sync refuses to replace unrelated plugin options.
- The CLI reads the active Magpie profile under `$XDG_CONFIG_HOME/magpie` or `~/.config/magpie`. The v3 tree stays in `keyhub/tree.json`. The CLI still reads existing `keyhub/settings.json` overrides. Other commands accept `--config-dir` or `MAGPIE_CONFIG_DIR`. For sync, use the same active profile as Magpie.
- By default the CLI uses Magpie's local gateway and an enabled local Admin Gateway Key from `caller-keys.json`. Without an admin key, local snapshots can still show names and groups, with usage marked unavailable. For another gateway set `MAGPIE_GATEWAY` and `MAGPIE_ADMIN_KEY` in your shell. Set `MAGPIE_PUBLIC_URL` to override the client URL written to an env file.

## Upgrading from 0.3

The plugin no longer provides a local HTTP service, the `serve` command or browser-side key writes. No tree migration or key rotation is needed. If you previously stored connection details in **plugin options**, move those values to the CLI environment and back up the options before clearing them in Magpie. Run `sync` to populate the new view.

## Development

```sh
npm test
npm run build:pages
npm publish --dry-run
```

Open `docs/demo/index.html` after building to try the page with synthetic data. The demo is generated from `page/`. See [the page and CLI contract](https://github.com/CorrectRoadH/magpie-keyhub/blob/main/docs/page-plugin.md) for the runtime and data boundaries.

MIT
