# magpie-agent-mateengine

**English** | [简体中文](README.zh-CN.md)

A [Magpie](https://github.com/yetone/magpie) agent plugin that adds **Mate Engine** to Magpie's Agents page. Pick a model in Magpie and the plugin writes it into Mate Engine's `ai.json`; Mate Engine talks to Magpie's OpenAI-compatible gateway.

Mate Engine is a Unity desktop pet. This plugin targets the Linux port with the modular AI client (the `MateEngine.AI` module), which reads `ai.json` instead of a hard-coded local Ollama endpoint.

## Install

From GitHub (topic `magpie-plugin`):

```sh
magpie plugin add github:yiwasui/magpie-agent-mateengine
```

Or from a local checkout:

```sh
magpie plugin add ./magpie-agent-mateengine
```

Then open **Magpie → Agents**, select **Mate Engine**, and pick a model. In Magpie's agent picker, model ids look like `provider/model` or `group/<id>`; the selected id is written to `ai.json`.

## How it works

The plugin declares Mate Engine with:

```js
{
  id: "mateengine",
  name: "Mate Engine",
  dir: "~/.local/opt/mateengine",
  config: "~/.config/unity3d/Shinymoon/MateEngineX/ai.json",
  format: "json",
  model: "model",
  ua: ["UnityPlayer"],
}
```

On **Connect**, Magpie writes:

```json
{
  "baseUrl": "http://127.0.0.1:3425/v1",
  "apiKey": "magpie-mateengine",
  "model": "group/auto-deepseek-v4-1-flash-1017"
}
```

into `~/.config/unity3d/Shinymoon/MateEngineX/ai.json`. `baseUrl` and `apiKey` come from `connect({ gateway })`; `model` is the model picked in Magpie.

On **Disconnect**, Magpie restores the keys it wrote (and removes keys it created) to their previous values. Keys you added to `ai.json` yourself are preserved.

Mate Engine reads `ai.json` on every message, so switching models does not require a restart. The `apiKey` is Magpie's local gateway key for the agent, not a provider API key; provider credentials stay inside Magpie.

## Requirements

- Magpie with agent-plugin support (this plugin was developed against 0.1.6651).
- A Mate Engine build with the OpenAI-compatible AI module (the `MateEngine.AI` module that reads `ai.json`). The upstream/local-Ollama-only build does not read `ai.json`. My personal changes layer is [Mate-Engine-Cachy](https://github.com/yiwasui/Mate-Engine-Cachy).

## Files

- `package.json` — npm metadata with `"magpie": {"agent": "./mateengine.agent.js"}`.
- `mateengine.agent.js` — the agent descriptor and `connect()` mapping; runs in Magpie's moejs runtime.
- `README.zh-CN.md` — Simplified Chinese README.

## License

MIT
