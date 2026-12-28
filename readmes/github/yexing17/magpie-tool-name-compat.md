# Tool Name Routing for Magpie

[简体中文](README.zh-CN.md)

Keep full MCP tool names for selected agents when a backend accepts only 64 characters. This unofficial [Magpie](https://usemagpie.ai/docs/plugins) plugin shortens names before routing and translates calls back on the way out. It includes an English/Chinese inspector, uses no third-party runtime dependencies, needs no account, and adds no provider or model.

![Settings page in dark mode](docs/settings-zh.png)

## Install

With Magpie installed, add the repository, or run `magpie plugin add .` from the root of a local checkout. Choose **one** installation method. The folder version loads in place; keep that directory available.

```sh
magpie plugin add github:yexing17/magpie-tool-name-compat
```

Open **Plugins → Tool Name Routing**. If a previously installed folder has no sidebar entry yet, reopen Magpie. The plugin does not replace Model Routing.

## Choose agents

In **Settings**, check Claude Code, Codex or other detected agents and choose **Save**. The page reads `magpie ls` when opened, revisited or refreshed. It resolves display names to IDs with `magpie <display name> --help`. Select all includes unconfigured agents and skips missing CLIs. Clearing the selection and saving disables mapping. A refresh keeps pending selections. A failed read disables saving.

## Inspect a round trip

In **Preview**, paste one tool name per line, or use the built-in examples. Click a row to see the name sent and the name returned. Preview starts in **Semantic** mode. This is a local calculation using the same code as the middleware, **not** live traffic. Use **Settings** to change actual behavior.

| Stage | Example: Semantic, 64-character limit | Length |
| --- | --- | ---: |
| Client | `mcp__plugin_example-development_example-tools-lsp__code_diagnostics` | 67 |
| Upstream | `mcp__example-tools-lsp__code_diagnostics_9bf1d007b0e5` | 53 |
| Reply | `mcp__plugin_example-development_example-tools-lsp__code_diagnostics` | 67 |

## Settings

| Key | Default | Behavior |
| --- | --- | --- |
| `strategy` | `legacy` | Keeps existing aliases. `semantic` prefers the action and server over the plugin namespace. |
| `max_length` | `64` | Integer 16–256. Invalid limits fall back to 64. |
| `agents` | `["claude"]` | Selected Magpie agent IDs. An empty array disables rewriting. |
| `trace` | `false` | Enable optional diagnostic records in the Magpie application log. |

The middleware reserves all names in a request, then assigns aliases in sorted order. It uses a 12-hex SHA-256 suffix, extends that suffix on conflict and retries with a counter if needed. A different set of reserved names can affect a collision. Semantic server extraction is a heuristic: plugin names containing underscores can be ambiguous. Changing strategy or limit can affect prompt caches.

## Trace replay and privacy

Enable logging temporarily, send a test request, then copy **only** the filtered lines into **Trace replay**. Turn logging back off when finished.

```sh
magpie log -n 1000 | sed -n 's/^.*\[info\]: \(TNC1 .*\)$/\1/p'
```

The plugin writes only a timestamp, a temporary correlation ID, strategy, stage, count and up to 24 length pairs per event. Magpie itself may prefix logs with the local plugin path. Do not share raw logs. Neither tool names nor arguments, prompts, results, model IDs or credentials are recorded by this plugin. Preview input and replay data stay in the page, not plugin settings. Magpie hosts the page and a read-only list on `127.0.0.1:37541` (option `agentPort`). Use a different `agentPort` per Magpie instance on the same computer to keep lists separate. Magpie Web uses its own service proxy. The list returns IDs, display names, configuration presence and missing CLI flags only. Paths, model names, sessions and credentials are excluded. Settings are saved through the Magpie window.

The last 500 valid imported events are grouped by ID. A mapping counts distinct names; a restore counts references or calls. A tool can be declared but never called. Log throttling and rotation can omit events. This is not a billing counter, proof of upstream delivery, or a provider-routing log.

## Scope and limits

- Supports Anthropic Messages, OpenAI Responses, Chat Completions and Gemini. Rewrites tool declarations, explicit tool choices, history and structured references. Restores JSON replies and single-data-line SSE events, including unnamed ones.
- Only requests routed through Magpie with a matching agent ID are eligible. Chat name fragments are grouped by choice and tool index. A fragment matching a declared short name passes through immediately, so an alias split at that exact point cannot be recovered.
- Text, descriptions, schemas, tool IDs, tool inputs (including `ToolSearch` queries), and JSON input deltas stay opaque. A model that puts an alias inside another tool's arguments must not rely on automatic translation.
- Short names with unsupported characters are not repaired. Other protocols are not targeted. Encoded replies or multiline SSE events Magpie passes through without calling hooks cannot be restored by this plugin.

## Test

Node.js 20+; no npm install needed.

```sh
npm test
npm run test:gateway
```

The second command also requires the Magpie CLI. It starts a temporary gateway with isolated settings and a loopback mock, using synthetic data only. The mock rejects an oversized name without the plugin. With the plugin, it checks the actual upstream alias, JSON and SSE replies, and redacted trace pairs.

## License

MIT. This is an unofficial community plugin listed under Magpie's **Plugins → Discover → Unofficial**, not reviewed by Magpie.

## Disable or remove

For a folder installation, substitute the original absolute folder path for the GitHub spec shown below. Check `magpie plugin list` for the exact spec.

Disable:

```sh
magpie plugin off github:yexing17/magpie-tool-name-compat
```

Re-enable:

```sh
magpie plugin on github:yexing17/magpie-tool-name-compat
```

Remove:

```sh
magpie plugin rm github:yexing17/magpie-tool-name-compat
```
