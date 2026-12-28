# @magpie-community/middleware-tool-summary

Restore a missing `toolSummary` on OpenAI Chat Completions tool calls when the
caller's tool schema requires it and an upstream relay drops it.

Antigravity (`wireProtocol: "openai"`) requires `toolSummary` on `run_command`
(and eager `mcp_*` tools), while disallowing extra fields on sibling tools
(`read_file`, `write_file`, `edit_file`, `run_workflow`). When an upstream relay
strips `toolSummary`, clients fail validation with `missing property 'toolSummary'`.

This middleware inspects `body.tools` read-only (`onRequest` returns `undefined`,
keeping outgoing bytes and prompt caches intact) and restores a fallback
`toolSummary` (`"Run command"` for `run_command`, or the tool name, matching
`agy-cli` / `agy-tui`) on streamed SSE and non-streamed Chat replies only for
tools whose schema lists `"toolSummary"` in `required`.

## Install

```sh
magpie plugin add @magpie-community/middleware-tool-summary
```

Set `magpie plugin options tool-summary '{"mode":"off"}'` to disable.
