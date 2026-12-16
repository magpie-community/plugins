# @magpie-community/agent-freefall

Use every model you already mapped in [magpie](https://github.com/yetone/magpie) — Claude, ChatGPT, Copilot, GLM Coding Plan, Kimi Code, API keys, local models, routing groups — as the planner model for [Freefall](https://github.com/walidboulanouar/freefall), the voice + screen agent for macOS.

把 magpie 里已经映射好的全部供应商与订阅，用作 Freefall 的规划模型。

## Install

```sh
magpie plugin add @magpie-community/agent-freefall
```

Then open magpie's **Agents** page: Freefall gets its own row. Pick any model and magpie wires Freefall to its local gateway; Disconnect puts Freefall's config back exactly as it was. From the terminal:

```sh
magpie freefall claude/claude-opus-5-5   # or any provider/model, or group/<name>
freefall run --dry-run --text "search for Jev in the browser"
```

Pick a model that can read images — Freefall plans from screenshots. A routing group (`group/<name>`) works as the planner model too, so quota failover applies to Freefall as well.

## How it works

No new provider code on either side. magpie's local gateway (`127.0.0.1:3425`) speaks OpenAI Chat Completions and translates to every vendor; Freefall already has an `openai-compatible` provider. This agent plugin tells magpie how to point the two at each other:

- Picking a model writes `provider = "openai-compatible:<provider>/<model>"` into `~/.config/freefall/config.toml`, plus `[base_urls] openai-compatible = "http://127.0.0.1:3425/v1"`.
- Freefall never stores a key in its config — `[keys]` only names the environment variable to read it from — so the gateway key is injected through magpie's launch environment (`OPENAI_COMPATIBLE_API_KEY`) when you run the `freefall` CLI from a terminal. This also covers magpie's local-key check, which refuses keyless loopback requests.
- `ua: ["freefall"]` matches Freefall's `User-Agent: freefall/0.1`, so usage is counted under Freefall. The row also gets magpie's effort field.

The plugin module runs in magpie's embedded moejs runtime: no Node, no dependencies, one file.

## Manual setup (no plugin)

The same wiring by hand, in `~/.config/freefall/config.toml` (a `./freefall.toml` in a project folder may not set these keys — Freefall ignores them there):

```toml
provider = "openai-compatible:claude/claude-opus-5-5"   # any magpie model id, or group/<name>
decider = "structured:openai-compatible:claude/claude-opus-5-5"   # optional, see below

[base_urls]
openai-compatible = "http://127.0.0.1:3425/v1"

[keys]
openai-compatible = "OPENAI_COMPATIBLE_API_KEY"
```

```sh
export OPENAI_COMPATIBLE_API_KEY=magpie-freefall
freefall doctor --ping --ping-spec "openai-compatible:claude/claude-opus-5-5"
```

`GET http://127.0.0.1:3425/v1/models` lists everything magpie currently serves, with modalities. If you changed magpie's gateway port, it is `port` in `~/.config/magpie/settings.json`.

## Limitations

- **The macOS app's model picker overrides `config.toml`.** Freefall.app has a fixed provider list and starts its brain with `--provider` from its own picker, which wins over the config file this plugin writes. So the plugin drives the CLI (`freefall run`, `freefall mcp`) and a brain you start yourself: run `freefall serve` in a terminal and the app will connect to it instead of starting its own. The clean fix is a "Magpie" entry in Freefall's `BrainLaunch.providers` (vendor `openai-compatible`, models from the gateway's `/v1/models`) — no brain-side changes needed.
- **The safety decider follows the planner.** Freefall's decider defaults to `openai:gpt-6-luna`, which needs an OpenAI key; the plugin writes `decider = "structured:openai-compatible:<model>"` for the model you picked, so decisions also go through magpie. Prefer the offline heuristic? Set `decider = "local"` after connecting (magpie rewrites it on the next model pick).
- **Speech-to-text and Live mode stay direct.** STT can be pointed at magpie manually (`stt = "openai-compatible:<transcription model>"`, see `GET /v1/models?kind=transcription`). Live mode is a realtime WebSocket session (Gemini Live / OpenAI Realtime); the gateway's chat translation does not cover it.
- **The picker lists text-only models too.** magpie agent plugins have no model-filter hook, so every chat model is offered. Choose one that accepts images.

## Development

```sh
npm test        # node --test, no dependencies
magpie plugin add ./freefall.agent.js   # install the local file into magpie
```

Verified against magpie `baf6f86` and Freefall `b015caa` (0.2.0), 2026-12-16.

## License

MIT. Not affiliated with magpie or Freefall.

## Troubleshooting (app-only installs)

- **Freefall does not appear on magpie's Agents page.** Fixed in 0.1.1
  (detection uses the app's Application Support folder). On 0.1.0,
  `mkdir -p ~/.config/freefall` makes it appear.
- **`freefall: command not found`.** Installing only Freefall.app puts no CLI
  on PATH. Wrap the brain bundled in the app:

  ```sh
  mkdir -p ~/.local/bin
  cat > ~/.local/bin/freefall <<'EOF'
  #!/bin/sh
  exec "/Applications/Freefall.app/Contents/Resources/brain/python/bin/python3" -m freefall.cli "$@"
  EOF
  chmod +x ~/.local/bin/freefall
  ```

  Note the entry point is `freefall.cli`; `-m freefall` fails (no
  `__main__` in the bundled package). Make sure `~/.local/bin` is on PATH.
- **The app shows "Not connected" or ignores the magpie model.** Turn off
  "Start the brain automatically" in Freefall Settings, start the brain
  yourself, then open the app:

  ```sh
  export OPENAI_COMPATIBLE_API_KEY=magpie-freefall
  freefall doctor --ping --ping-spec "openai-compatible:<provider>/<model>"
  freefall serve   # keep this terminal open
  ```
