# agent-finch

![Finch](./icon.svg)

`@magpie-community/agent-finch` adds [Finch](https://finchwork.app/) to Magpie's Agents page. Pick one of Magpie's models in Finch's row and Magpie writes it into Finch's supported external-model integration file, `~/.finch/config/integrations/magpie.json`. Finch watches that file and imports it through its own model-settings transaction, so the model catalog and the default model update without a restart; switching the agent off puts the file back. The Agents row and the plugin listing use Finch's own icon, shipped in this package as `icon.svg`; `agent.icon` and `package.json#magpie.icon` embed the same SVG as a data URI, so both render offline.

The plugin writes that one file and nothing else: it does not touch Finch's internal model storage, its stable-ID registry or its encrypted credentials. The runtime is a single import-free file for Magpie's moejs sandbox, with no dependencies, no `main` and no install hooks.

## Model names

A Magpie model's display name may carry an inner provider suffix, for example `Claude Haiku 5.5 · Claude Code`. Finch shows the base name (`Claude Haiku 5.5`) and keeps the suffix only when two models would otherwise share it (`Claude Opus 5.5 (Claude Code)` vs `Claude Opus 5.5 (Relay)`). `requestModel` and `defaultModel` always keep the exact gateway `provider/model` ID, so routing is unchanged.

## Context windows

Finch requires a known positive integer context window for every model, so `connect()` skips models whose window is unknown. If nothing eligible is left, or the selected model is not in the eligible catalog, it throws a clear error instead of writing a document Finch would reject.

## Thinking levels

A model's advertised `efforts` map onto Finch's thinking fields: `thinkingModes` (`["on"]`, or `["on","off"]` when `none` is offered), `reasoningLevels` (the canonical subset of `low` / `medium` / `high` / `xhigh` / `max`) and `defaultReasoningEffort`. Finch then offers exactly the strengths the gateway really has, instead of a guessed default set.

Magpie hands an agent a model's efforts in the vendor's own words, so a vendor word for a level counts as that level before matching — `light` is `low` and `extra_high` is `xhigh` (Magpie's `catalog.EffortAliases`, e.g. Trae's models). The gateway fits Finch's word back to the model's own on the way out, so offering the canonical level is safe. The default is the advertised level nearest `medium`, a tie going up (Magpie's `catalog.NearestEffort`), so Finch starts a model at the level other agents start it at.

`supportsThinking` / `supportsThinkingModeSwitch` are still written for Finch builds that predate these fields. `supportsThinkingModeSwitch` follows whether the model can actually turn thinking off (i.e. advertises `none`), so an older Finch never offers "off" for a model that has none. Newer builds derive both from `thinkingModes` and ignore any disagreement, so the two forms can coexist.

## Known limits

- Needs Finch 1.8.1 or later: older versions don't read the integration file, so they ignore it.
- Per-model thinking strengths need Finch 1.8.3 or later; older builds ignore the three thinking fields and fall back to `supportsThinking` / `supportsThinkingModeSwitch`.
- Finch's MCP format is not among Magpie's `MCPFormats`, so the Library MCP section does not apply to this agent.

## Development

```sh
bun test packages/finch
bun scripts/check.mjs finch
MAGPIE=<magpie> scripts/try.sh finch
```

The tests are synthetic inputs; they are not a real Magpie moejs load or a Finch desktop acceptance run.

## License

MIT.
