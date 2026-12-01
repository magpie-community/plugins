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
| `~/.future/agent/models.json` | **one provider**, `magpie`, in its *inert* state: `baseUrl` `http://127.0.0.1:9/v1` and `models: []`. Connecting writes the gateway and the catalogue into it; disconnecting puts these values back | magpie, through the plugin |
| `~/.future/agent/auth.json` | `magpie: { type: "api_key", key: "magpie-futureos" }` | the installer |
| `~/.future/agent/settings.json` | nothing, unless you switch models inside FutureOS (its own `defaultModel`) | FutureOS |

Every write leaves a `*.bak-<timestamp>` copy beside the original, and nothing is
written when a value is already right. Files are merged, not replaced: the
providers, keys and settings you already had are left alone.

## How a model gets chosen

Two keys, in the one file magpie owns:

| state | `baseUrl` | `models` | what FutureOS does |
| --- | --- | --- | --- |
| installed (disconnected) | `http://127.0.0.1:9/v1` | `[]` | no magpie model, nothing routes to magpie |
| connected | `http://127.0.0.1:3425/v1` | magpie's catalogue, your pick first | uses your pick |

`models[0]` is the model magpie connected to — FutureOS uses a provider's first
model when no default model is chosen, which is why the pick in magpie's Agents
row takes effect without a second file to write. Your channel choice survives as
the name (`west-lake-ts: Qwen`), and switching inside FutureOS writes its own
`defaultModel` (`magpie/west-lake-ts/Qwen`), which it honours immediately.

## One provider, and why it holds the model list

The connector adds exactly **one** provider to FutureOS — `magpie` — and never
turns magpie's channels into providers of their own: channels come and go, and as
structure in another app's configuration every change would need a migration.

The provider also carries magpie's catalogue, because FutureOS will not pass an
undeclared model id through to the gateway (measured on 2.1.2: the call falls back
to the provider's first model and fails). That list is what lets you switch models
*inside* FutureOS, and it is written by the plugin at connect time, not by the
installer — so a disconnect takes it away again.

The plugin can do that because magpie keeps and restores every key it wrote in the
one file a plugin names. Both the address and the list live in `models.json`, so
one disconnect undoes both.

## The flow

1. **Install, one command** — `install.sh` (below). It adds the plugin, writes
   magpie's provider into FutureOS and remembers what FutureOS looked like before.
2. **magpie → Agents → the FutureOS row → pick a model or a routing group.**
   magpie's own catalogue is what the row lists, so `group/…` and `auto/…` groups
   are there alongside single models.
3. **Start FutureOS and just use it.** The model you picked is `defaultModel`.
4. **Switch inside FutureOS** — its own model picker lists every magpie model,
   each name prefixed with the channel it arrives through (`west-lake-ts: Qwen`,
   `auto: DeepSeek V4.1 Flash 1017`). Picking one takes effect on the next
   message; no restart, and magpie's row follows along because both read the same
   key.
5. **Quit FutureOS, then disconnect in magpie** — magpie → Agents → the FutureOS
   row → disconnect. The provider goes back to its inert state: no models, a
   `baseUrl` that reaches nothing, so FutureOS starts as it did before
   (`future-agent: no model configured yet`) and never touches magpie again.
   Measured: 57 models before, 0 after, and a run afterwards produced no magpie
   usage at all.

   For a factory-default install, also remove the entry and the key — from a clone
   *or* straight from the repository:

   ```sh
   sh install.sh --uninstall                       # in a clone
   curl -fsSL https://raw.githubusercontent.com/YaoYinYing/futureos-connector/main/install.sh | sh -s -- --uninstall
   ```

   The `-s --` matters: without it `sh` reads `--uninstall` as its own option. Through
   a pipe there is no script directory, so the installer downloads the newest
   `tools/pin-slot.mjs` and runs that — it works even when the plugin is already gone.

   That deletes the provider, its key, and restores `models.json`, `settings.json`
   and `auth.json` exactly as the installer found them — deleted, if FutureOS had
   none.

   A provider left connected by an older version of this connector has no recorded
   state to go back to, so that one disconnect does nothing. Quit FutureOS and run
   `curl …/install.sh | sh -s -- --reset` once; the next connect/disconnect is a
   clean pair.

   One thing disconnect cannot undo: if you switched models *inside* FutureOS, its
   own `defaultModel` still names a magpie model. Nothing resolves it once the
   provider is inert, and `--uninstall` clears it.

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

- **The model list is a snapshot, taken at connect time.** magpie's catalogue is
  copied into FutureOS when you connect, because FutureOS will not pass an
  undeclared id through and reads a provider's list only when its Agent starts. A
  model magpie gains later needs `install.sh` again (FutureOS quit) and then a
  fresh connect, so the plugin sends the new list.
- **The channel lives in the model name.** It is the only per-model text FutureOS
  shows besides the id, and a `·` or Chinese is refused, so it reads
  `west-lake-ts: Qwen` rather than `Qwen · west-lake-ts`.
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
- **Disconnecting leaves an empty provider entry.** After a disconnect the provider
  is still listed in FutureOS's Providers page with `models: []` and the inert
  address. It routes nothing and offers nothing; `--uninstall` removes it.
- **The picker is a snapshot of magpie's catalogue.** Switching inside FutureOS
  works instantly for the models that are listed; a model magpie adds later needs
  one re-run of the installer (FutureOS quit) to appear.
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

Then the five-step flow, end to end on a factory-default FutureOS (macOS 27.0.1,
FutureOS 2.1.2, magpie 0.1.5085), with `~/.future/agent` holding none of
`settings.json` / `models.json` / `auth.json`:

- `install.sh` → plugin added, provider `magpie` created **inert**
  (`baseUrl: http://127.0.0.1:9/v1`, `models: []`), catalogue pinned into the
  plugin, snapshot recording that all three files were absent.
- `magpie futureos group/levin-power` → the provider became
  `baseUrl: http://127.0.0.1:3425/v1` with `57` models, `group/levin-power` first.
- FutureOS then saw 57 magpie models and a run used the connected pick:
  `"req":"group/levin-power"`, `"served":"deepseek-flash"`, `"agent":"futureos"`.
- **Switching inside FutureOS** (`future config set defaultModel
  magpie/west-lake-ts/Qwen`, the key its picker writes) → next run
  `"req":"west-lake-ts/Qwen"`, no restart.
- **Disconnect** (FutureOS closed) → `models.json` back to the inert
  `baseUrl`/`models: []` it had before the connect, FutureOS saw **0** magpie
  models, and a run produced **no** new `"agent":"futureos"` usage row; the Agent
  logged `no model configured yet`, i.e. it behaved like a fresh install.
- `--uninstall` on top of that deleted the provider, the key and the files that
  did not exist before.

Naming the channels took three attempts, each decided by measurement (magpie
0.1.5085): a per-channel provider (`magpie-west-lake-ts`) worked end to end —
`defaultModel: "magpie-west-lake-ts/west-lake-ts/Qwen"`, a run produced
`"agent":"futureos"`, `"req":"west-lake-ts/Qwen"` — but wrote magpie's changing
structure into FutureOS. A single slot model that the plugin rewrites on connect is
impossible: a `models.json` rewrite is ignored until the Agent restarts, so every
model switch would need a FutureOS restart. What ships is one provider with the
channel in each model's name: 57 ids, 0 duplicate names, and a run on
`magpie/group/levin-power` produced `"req":"group/levin-power"` with
`"agent":"futureos"`.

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
