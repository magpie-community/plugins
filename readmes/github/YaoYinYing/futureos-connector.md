# futureos-connector

English | [简体中文](README.zh-CN.md)

A [magpie](https://usemagpie.ai) **agent plugin**: FutureOS becomes its own row on
magpie's **Agents** page, with FutureOS's name, FutureOS's icon, and its usage
counted under its own name instead of under whatever its HTTP client calls itself.

## Why it is needed

magpie credits a request to an agent by the API key it carries. FutureOS keeps
its provider configuration in JSON files of its own, so this plugin writes a
provider that points at magpie's gateway with the key `magpie-futureos` — and
magpie records every request made with that key as `futureos`. Measured on the
machine this was built on: a run started by FutureOS landed in
`~/.config/magpie/usage.jsonl` as `"agent":"futureos"` with `"req":"group/levin-power"`.

The same key gives magpie's Agents page, model picker and usage page a row, a name
and an icon for it, so FutureOS is picked and measured like any other agent.

## Install

**Do not install this plugin from magpie's own plugin browser.** magpie's
*Plugins → add plugin* installs the package and stops there: the agent module
refuses to load until `slot.js` has been pinned, and magpie has no way to run the
pin. The result is a plugin listed as installed, an error in `magpie plugin`
("didn't load: not pinned yet") and no FutureOS row on the Agents page. The
scripts below do the missing step — and they also create the provider inside
FutureOS, which no plugin can do at all.

### Quit FutureOS first

FutureOS's Agent is the only writer of `models.json` and `auth.json`. A provider
written underneath a running Agent is lost the next time it saves, so the
installer stops if FutureOS answers on its socket. Closing FutureOS's window quits
its embedded Agent too.

### macOS and Linux

```sh
curl -fsSL https://raw.githubusercontent.com/YaoYinYing/futureos-connector/main/install.sh | sh
```

Needs Node.js 18+ (`node --version`). Run it in a terminal, not inside another
app's sandbox.

On Linux, magpie's command line is the `magpie-cli-linux-amd64` release asset:
put it on PATH as `magpie`/`magpie-cli`, drop it in `~/.local/bin`, or pass
`MAGPIE=/path/to/magpie-cli`.

### Windows

PowerShell:

```powershell
irm https://raw.githubusercontent.com/YaoYinYing/futureos-connector/main/install.ps1 | iex
```

Because the one-liner runs with `iex`, flags are not available; clone once for
`-List`, `-DryRun`, `-NoModels`, `-Force`, `-Link`, `-Magpie` and `-Spec`:

```powershell
git clone https://github.com/YaoYinYing/futureos-connector.git
cd futureos-connector
powershell -ExecutionPolicy Bypass -File .\install.ps1 -List     # what is set up now
powershell -ExecutionPolicy Bypass -File .\install.ps1           # set up and pin
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Link     # + a `magpie` command
```

**`install.ps1` has never been run on a real Windows machine.** FutureOS does ship
a Windows build (its docs list macOS, Windows and Linux), and the script uses the
same steps and the same `%USERPROFILE%\.future\agent` paths, but treat it as
reviewed, not proven. The macOS/Linux script is the one with a real run behind it.

### What the installer writes

FutureOS spreads the job over three files and magpie writes exactly one, so the
installer does the other two.

| file | what goes in | who writes it afterwards |
| --- | --- | --- |
| `~/.future/agent/models.json` | one provider, `magpie`: `api: openai-completions`, `baseUrl: http://127.0.0.1:3425/v1`, and magpie's model catalogue as its model list | FutureOS's Agent — re-run the installer to re-sync |
| `~/.future/agent/auth.json` | `magpie: { type: "api_key", key: "magpie-futureos" }` | the installer |
| `~/.future/agent/settings.json` | `defaultModel`, and the pinned path into `slot.js` | magpie, when you pick a model |

Every write leaves a `*.bak-<timestamp>` copy beside the original, and nothing is
written when a value is already right. Files are merged, not replaced: the
providers, keys and settings you already had are left alone.

## How a model gets chosen

FutureOS names its default model as one string, `defaultModel`, spelled
`"<provider>/<model id>"`. magpie writes the bare model id it picked at the path
the plugin declares. Those two spellings are why this plugin writes two keys:

| key in `settings.json` | value | read by |
| --- | --- | --- |
| `defaultModel` | `magpie/group/levin-power` | FutureOS, when a session starts |
| `magpieModel` | `group/levin-power` | magpie's Agents row (what it shows and reads back) |

`magpieModel` is not a FutureOS setting; FutureOS leaves unknown keys untouched,
and magpie removes it again when you disconnect. Everything magpie writes is
remembered key by key and put back on `magpie futureos default`.

## Then, in the app

**magpie → Agents → the FutureOS row → pick a model.** FutureOS reads
`defaultModel` when a session starts, so send the next message or open a new
session.

Undo:

```sh
magpie futureos default
```

## If you must do it by hand

Only for debugging an install. Adding the plugin in magpie's UI is not enough
(see above), so the steps are exactly what the installer runs:

```sh
magpie plugin add github:YaoYinYing/futureos-connector
node ~/.config/magpie/plugins/node_modules/futureos-connector/tools/pin-slot.mjs
magpie plugin off futureos-connector
magpie plugin on  futureos-connector
```

Mind the two names magpie uses. The **package** name,
`futureos-connector`, is what `plugin add/off/on/list` take. The **agent** id,
`futureos`, is what model selection takes:

```sh
magpie futureos group/levin-power   # pick a model for this agent
magpie futureos                     # show it
magpie futureos default             # disconnect, restore FutureOS's setting
```

You can also do the provider part with FutureOS's own CLI, which is what the
desktop's Providers page does — useful to check the connector did the same thing:

```sh
future models provider set magpie --name magpie --api openai-completions \
  --base-url http://127.0.0.1:3425/v1 --key magpie-futureos
future models providers --json      # hasApiKey: true, and the model list
```

That needs FutureOS's Agent running, which is the one case where writing the
provider is its job rather than the installer's.

## Why `pin-slot` exists

magpie's agent plugins run in `moejs` inside magpie's own process — no Node, no
`fs`, no `process.env`, no way to run a command. They may write **only key paths
that already exist** in one JSON file. FutureOS's configuration is three files,
and only one of them (`settings.json`) holds something magpie should change at
runtime.

So `tools/pin-slot.mjs` does the rest, once:

| command | what it does |
| --- | --- |
| `node tools/pin-slot.mjs` | create/refresh the `magpie` provider, sync magpie's catalogue, store the key, pin `settings.json` |
| `--list` | print the paths, the provider, the key and how many models it has |
| `--dry-run` | say what it would change, write nothing |
| `--no-models` | leave the provider's model list alone |
| `--force` | write even if FutureOS is running, and overwrite a `magpie` provider that points somewhere else |
| `--gateway <url>` | magpie's gateway, default `http://127.0.0.1:3425/v1` |
| `--key <key>` | the agent key, default `magpie-futureos` |
| `--dir <path>` | FutureOS's home if it is not `~/.future` (or `FUTURE_HOME`) |

One detail it does not leave to chance: **`defaultModel` must exist in
`settings.json` before magpie first writes it.** magpie restores what each key held
before it wrote, and a key that was absent comes back as a value rather than being
removed — measured on magpie 0.1.5085, where disconnecting after magpie created
the key left `defaultModel` behind. So the installer adds `"defaultModel": ""`
when the key is missing; FutureOS reads that as "no default model", which is what
a config without the key meant anyway.

## Limitations

- **The model list is a snapshot.** magpie's catalogue is copied into FutureOS when
  you install, because FutureOS resolves `defaultModel` against its own provider
  list. Models magpie gains later are not there until you re-run the installer
  (quit FutureOS first). The Agents row can still pick them; FutureOS simply will
  not find them.
- **`magpieModel` is one stray key.** FutureOS ignores settings keys it does not
  know, and magpie removes the key on disconnect — but if FutureOS ever rewrote
  `settings.json` from a typed struct instead of merging, the key would disappear
  and magpie's row would stop showing the current model. `defaultModel` itself is
  a real FutureOS setting and would survive.
- **No prices.** magpie's `/v1/models` quotes prices per token in a currency
  FutureOS asks for per 1M tokens; guessing the currency would mislabel every
  request, so the connector copies name, context window, max output, image input
  and reasoning flags only.
- **The provider needs `openai-completions`.** FutureOS accepts only
  `openai-completions`, `openai-responses` and `anthropic`; `openai` is refused as
  "unsupported provider API type". The connector uses `openai-completions`, the
  protocol magpie's gateway serves for `/v1/chat/completions`.
- **FutureOS's own picker still offers everything else.** This plugin does not
  hide or remove other providers; it adds one and points the default model at it.
- **One agent, one provider id.** The connector owns the provider id `magpie`. If
  you already had a provider by that name pointing elsewhere, it refuses unless you
  pass `--force`.

## Verified

macOS 27.0.1 (arm64), FutureOS 2.1.2 (`com.futureos.desktop`, Developer ID: Future Gene
Technology (hangzhou) Co., Ltd), magpie 0.1.5085, Node 26.12.0:

- FutureOS had never been configured: no `models.json`, no `settings.json`, no
  `auth.json` — the fresh-install case.
- `node tools/pin-slot.mjs` created the `magpie` provider with all 64 models from
  magpie's `/v1/models`, stored the key in `auth.json`, and pinned
  `SETTINGS = "~/.future/agent/settings.json"`. FutureOS's Agent started on it and
  listed the provider with `hasApiKey: true`.
- `magpie plugin add` + `plugin on` → `magpie ls` shows the FutureOS row pointing
  at `~/.future/agent/settings.json`.
- `magpie futureos group/levin-power` → `settings.json` gained
  `"defaultModel": "magpie/group/levin-power"` and `"magpieModel": "group/levin-power"`;
  `magpie futureos` shows the model.
- With FutureOS's Agent running, `future run --no-wait "Reply with exactly: ok"`
  produced a usage row `"agent":"futureos"`, `"req":"group/levin-power"`,
  `"served":"deepseek-flash"` in `~/.config/magpie/usage.jsonl` — the whole chain,
  FutureOS → magpie's gateway → the model behind it.
- `magpie futureos default` put `settings.json` back **byte for byte** (`cmp`
  against a copy taken before connecting: identical); the stray `magpieModel` key
  is gone.
- Without the pin, the plugin refuses to load and `magpie ls` has no FutureOS row.

Two things the build hit that later bit someone, both fixed here: a local
`magpie plugin add ./dir` needs `main` in `package.json`, and a long `data:` URI in
`icon-data.js` has to be one line — moejs rejects a string literal broken across
lines.

## Icon

`icon-data.js` holds FutureOS's application icon (128 px PNG) as a `data:` URI,
taken from `FutureOS.app/Contents/Resources/icon.icns`; `icon.png` is the same
picture for this README and the repository card. magpie decodes it once into
`~/.config/magpie/icons/<hash>.png` and uses it on the agent row, in its model
picker and on the usage page.

The icon is FutureOS's application icon and belongs to FutureOS; it is here only to
label FutureOS's own row, as other magpie agents do. Swap it for your own picture
if you publish a fork.

## License

MIT — see [LICENSE](LICENSE).
