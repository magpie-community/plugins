# magpie-keyhub

Add and manage native [Magpie](https://usemagpie.ai) Gateway Keys from a page in Magpie. Organize them by project, set models and limits, and see live usage. A CLI does the same from a terminal.

[Interactive demo](https://correctroadh.github.io/magpie-keyhub/demo/) · [Project site](https://correctroadh.github.io/magpie-keyhub/) · [npm](https://www.npmjs.com/package/magpie-keyhub)

## Install

```sh
magpie plugin add magpie-keyhub
```

Open **KeyHub** in Magpie Desktop or Magpie Web.

- **Add key** creates a native Gateway Key, filled in from its group's template. Copy the secret or the `.env` lines before leaving. They are shown once.
- Select a key to rename it, move it, see its spending trend, models and last call, change its models, limits, accounts, concurrency, sessions or aliases, turn it off, rotate it or delete it.
- Tick several keys to move, turn on or off, or delete them together. Filters show keys over or near a limit, idle or never used.
- Select a group to edit its template, add keys or subgroups, or turn all of its keys off. **Apply template to existing keys** shows each change before writing it. Deleting a group keeps its keys.

KeyHub needs a key with admin access. If Magpie has none, the page shows the two commands to create it.

```sh
magpie gateway-key add keyhub-admin
magpie gateway-key admin <id> local
```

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
```

Use group IDs or slugs. A child inherits its parent's defaults unless it supplies its own value. Alias maps merge down the tree. Templates can specify models, aliases, accounts, cost and token budgets, concurrency and sessions. Editing a template affects future creations, and existing keys only when you apply it on the page. If Magpie rejects a setting, the CLI attempts to pause the new key and reports its ID and status. Removing a group moves its children and assignments up one level and preserves the native keys.

With `--write-env`, creation writes `OPENAI_BASE_URL` and `OPENAI_API_KEY`, and rotation replaces the key. Without that flag, creation and rotation print the new secret once. Keep terminal output private.

## Service and access

- The plugin runs a small service on 127.0.0.1, port 3517. Set the plugin option `port` to move it, for example `magpie plugin options magpie-keyhub '{"port": 3600}'`. Magpie Web reaches it through its own address. Inference never passes through it, so clients keep working when KeyHub is off.
- Whoever can open the page can manage ordinary Gateway Keys. Protect Magpie Web accordingly. Admin, read-only, browser, memory and library keys are neither shown nor changed.
- KeyHub uses an enabled Admin Gateway Key from Magpie's `caller-keys.json`, which it only reads. New secrets are returned once and never stored. Groups stay in `keyhub/tree.json` in the Magpie profile, under `$XDG_CONFIG_HOME/magpie` or `~/.config/magpie`.
- For another gateway set `MAGPIE_GATEWAY` and `MAGPIE_ADMIN_KEY`. `MAGPIE_PUBLIC_URL` sets the client URL written to `.env`. CLI commands also accept `--config-dir` or `MAGPIE_CONFIG_DIR`.

## Upgrading from 0.4

Keys can now be changed on the page, and usage is live. The `sync` and `snapshot` commands and the command builder are gone. Groups and keys need no migration. Clear the old snapshot with `magpie plugin options magpie-keyhub off`.

## Development

```sh
npm install
npm test
npm run test:browser   # needs Google Chrome
npm run build:pages
npm publish --dry-run
```

Open `docs/demo/index.html` after building to try the page with synthetic data. See [the page and service contract](https://github.com/CorrectRoadH/magpie-keyhub/blob/main/docs/page-plugin.md) for the runtime and trust boundaries.

MIT
