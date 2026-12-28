# @magpie-community/middleware-tool-choice

Some providers accept Anthropic Messages requests with `tool_choice` and
return HTTP 200 even when the model ignores the choice. For example, a
client asks for only `lookup` and gets a call to `write`. This middleware
helps the model follow the choice on subsequent requests. It can also
apply from the first request on routes you select.

**Keep tool permissions and argument checks in the client.** A model can
still ignore a hint. The middleware never changes a reply, executes a
tool, or asks the provider for another generation. A missed call reaches
the client unchanged, including the first miss in automatic mode.

## Use

```sh
magpie plugin add @magpie-community/middleware-tool-choice
```

By default the plugin observes ordinary JSON replies and named SSE events
for explicit choices. Set **Options** on the plugin row, or use the CLI.
For example, to assist every matching request to one provider and one
specific model on a second provider, use their actual Magpie IDs:

```sh
magpie plugin options tool-choice '{"strategy":"allowlist","targets":[{"provider":"ollama-cloud"},{"provider":"my-relay","model":"my-model"}]}'
```

| Strategy | When the plugin assists |
| --- | --- |
| `auto` (default) | After observing a missed choice in the same gateway JS runtime |
| `allowlist` | Immediately on the listed providers, optionally limited to an exact model ID per entry. An empty list matches nothing |
| `all` | Immediately on every eligible route |

The plugin matches the provider and model selected on each routing attempt,
including fallback. No provider is built in. To return to automatic mode,
set `{"strategy":"auto"}`. To stop all processing, disable the plugin.

## What goes upstream

The client protocol must be **Anthropic Messages**. Only requests with a
nonempty list of ordinary custom tools are eligible. The plugin appends
an instruction to the system text or block list, keeping existing blocks,
cache markers, messages and tool results. Changes can affect prompt cache hits.

| Client choice | Assistance |
| --- | --- |
| `none` | Ask for text only. Remove the declarations and choice if there is no tool history |
| `tool` | Ask for the named tool. Offer only that tool if there is no tool history |
| `any` | Keep every tool and ask for at least one native call |
| `disable_parallel_tool_use: true` | Ask for exactly one call with `tool` or `any`, at most one with `auto` |

If any message contains a `tool_use` or `tool_result` block, the plugin
keeps all declarations and the original choice. Some providers validate
past calls against these declarations. Only the system instruction changes.

Missing or ordinary `auto` choices pass through unchanged. The plugin also
skips hosted or deferred tools, duplicate or unknown target names, and
other client protocols. Unlike [Fix Tool Args](../fix-tool-args), it does
not repair argument JSON. If the body contains a number outside the JS
safe integer range, the plugin skips rewriting to avoid rounding that
number. Use strings for large IDs throughout the tool pipeline.

## How automatic mode learns

A completed message with `end_turn` or `tool_use` can teach the plugin
that a required call was missing, a tool was forbidden or undeclared,
the named choice was missed, or multiple calls violated the single-call
constraint. Stream observation counts tool starts and waits for
`message_stop`. It skips token deltas, errors, refusals and truncated
streams. Streams with only `data:` lines and no SSE `event:` names pass
through without teaching automatic mode. No extra probe requests are sent.

The plugin keeps up to 128 hints for ten minutes each, keyed by provider
ID, model ID, protocol, choice type and single-call flag. The cache holds
no prompts, tool names, arguments or replies. Hints are shared across
clients using the same route in that runtime. Magpie pools runtimes, so
another request may use a different cache, and a restart or garbage
collection can discard hints early. Use `allowlist` for predictable
first-request behavior. The gateway still incurs its normal middleware
hook and JSON parsing costs. This plugin does not hold a stream for review.

## Test

From the repository root, run `HOME=$(mktemp -d) bun test packages/tool-choice`.
The fixtures use the community middleware harness. No account is needed.
