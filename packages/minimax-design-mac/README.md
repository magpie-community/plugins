# @magpie-community/agent-minimax-design-mac

[MiniMax Design](https://design.minimax.io) (the local multimodal creation studio, electron app id `@hilo`) as a magpie agent — **macOS edition**.

This is a macOS port of [`@magpie-community/agent-minimax-design`](https://www.npmjs.com/package/@magpie-community/agent-minimax-design). The upstream package is Windows only: its `config` and `dir` fields lean on `%APPDATA%` and `%LOCALAPPDATA%`, which don't exist on macOS. This edition keeps the same agent id and the same switch behaviour, with the macOS paths below. Because the agent id is the same, enable only one of the two packages at a time — turn the Windows package off before using this one.

```sh
magpie plugin add @magpie-community/agent-minimax-design-mac
```

**macOS only.** Quit MiniMax Design first, switch the agent on in magpie's Agents page, then start Design and pick a model under the **Magpie** entry in its model menu. Disconnecting in magpie removes the entries magpie wrote — the whole entry, not just its fields — and leaves the rest of Design's configuration untouched.

## How it works

Design keeps its custom models in `~/Library/Application Support/@hilo/desktop/hub-config.json`, under `config.customModels.<id>`:

```json
{
  "protocol": "openai-compatible",
  "providerName": "Magpie",
  "baseUrl": "http://127.0.0.1:3425/v1",
  "apiKey": "magpie-minimax-design",
  "models": [{ "id": "...", "contextWindow": 1000000, "maxOutputTokens": 65536, "reasoningLevels": ["low", "high"] }]
}
```

The agent is a switch (no model picker): Design picks its model in its own UI. Connecting writes the single entry `config.customModels.user-custom-magpie` — one key holding the whole object, so disconnecting takes the entry out whole rather than leaving an emptied `{"user-custom-magpie": {}}` behind. `apiKey` is a Design-specific key, so Usage attributes requests to this agent. `models` is mapped from magpie's current model list (`id` → `id`, `context` → `contextWindow`, `output` → `maxOutputTokens`, `efforts` → `reasoningLevels`); when magpie's models change, magpie re-calls connect and the list refreshes itself. Reasoning levels are filtered to the ones Design's model menu knows (`low`, `medium`, `high`, `xhigh`, `max`); models whose efforts are all something else (e.g. `none`) get no `reasoningLevels` field.

Design 4.0's own validator accepts between 1 and 50 models per provider and rejects a model whose `contextWindow` / `maxOutputTokens` is missing or invalid. This edition therefore omits models without valid positive limits, de-duplicates ids, and splits a catalogue larger than 50 models across `user-custom-magpie`, `user-custom-magpie-2`, … entries instead of truncating it. (On this Mac magpie currently offers 62 models → 56 usable → 50 + 6.)

## Notes

- **Pick an `auto/…` routing-group model first.** A bare provider model can be
  restricted by that vendor's account: on this Mac `workbuddy-ai/deepseek-v4.1-flash`
  answered HTTP 403 "WorkBuddy restricted this account for unusual activity",
  which Design shows as its generic 自定义模型认证失败. The same menu's
  `auto/deepseek-v4.1-flash` routing group gives a real 200 reply (see
  E2E-VERIFICATION-2026-12-16.md). The default model was set to that group.
- Quit Design before switching: a running Design writes its in-memory configuration back over the file. Restart Design after a change.
- Design accepts the non-UUID entry id `user-custom-magpie` (verified on 3.0.17 and 4.0.23).
- `~/Library/Application Support/@hilo/desktop/hub-config.json` is Electron's default userData path for the app's package name `@hilo/desktop`; confirmed on this Mac (`~/Library/Application Support/@hilo/desktop` exists and holds `hub-config.json`).
- See [COMPATIBILITY.md](COMPATIBILITY.md) for verified versions and platforms.

How agent plugins work: [usemagpie.ai/docs/plugins#agents](https://usemagpie.ai/docs/plugins#agents).
