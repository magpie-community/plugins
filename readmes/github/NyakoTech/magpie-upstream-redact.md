# magpie-upstream-redact

A Magpie gateway middleware and management page that rewrites system prompts and tool names on requests to upstream providers.

- Global rules apply to every provider.
- Each provider can add its own rules for system prompts and for tool names. Provider rules run first, then global rules.
- System prompts support literal substring replacement and regular expressions with capture groups.
- Tool names support exact-name replacement and keyword replacement inside names. Renamed tools are restored in non-streamed and streamed replies.
- No runtime dependencies, no build step, and no network access from the page.

The plugin changes requests on their way upstream. System-prompt replacements are one-way; tool names are round-tripped so agents keep seeing the names they know.

## Install

From a local checkout:

```sh
magpie plugin add ./magpie-upstream-redact
```

Or use a git spec once the repository is hosted, for example:

```sh
magpie plugin add github:NyakoTech/magpie-upstream-redact
```

The management page is available under **Plugins → Upstream Redact**. The middleware has no rules until options are saved, so installing it alone does not change requests.

## Rules and scopes

Open the page and pick a scope:

- **Global** — rules that apply to every provider.
- **A provider** — extra rules for requests whose final upstream provider has that ID. Route groups use the provider that finally receives the request.

Provider rules and global rules both apply. When both exist for a section, the provider's rules run first, followed by the global rules:

- System prompt rules run one after another, so global rules see text already changed by provider rules.
- Tool name rules are checked from top to bottom and the first match wins, so a matching provider rule takes precedence over global rules for that tool.

A provider with no local rules (a missing section or an empty list) simply uses the global rules for that section. There is no inherit/replace toggle.

Rules are evaluated from top to bottom. Use the arrow buttons to reorder them.

The page validates rules before saving. **Save** writes the plugin's options through Magpie; **Revert** restores the last saved options. Changes apply to new requests.

### System prompt rules

Rules apply in order, and every occurrence is replaced.

| Mode | Fields | Behavior |
| --- | --- | --- |
| Substring | Find, Replacement | Literal find/replace. Replacement text is literal, including `$`. |
| Regex | Pattern, Replacement, Flags | JavaScript regular expression. Matching is always global. Flags may include `i`, `m`, `s`, and `u`; `g` is implied. |

Regex replacements use JavaScript replacement syntax, including capture references such as `$1`, `$2`, and `$<name>`. For example:

- Pattern: `You are ([^.]+)\.`
- Flags: `i`
- Replacement: `You are $1's assistant.`

This rewrites both `You are omp.` and `YOU ARE droid.` while keeping the captured name.

Only system-level text is changed:

- Anthropic Messages: `system`, as a string or text blocks.
- Chat Completions: `system` and `developer` message content, as a string or text parts.
- Responses: `instructions` and `system`/`developer` input messages.
- Gemini: `systemInstruction` / `system_instruction` text parts.

User, assistant, tool, and other non-system content is left alone. Prompt changes are not reversed in replies.

### Tool name rules

For each tool name, the first matching enabled rule wins.

| Mode | Fields | Behavior |
| --- | --- | --- |
| Full name | Source, Replacement | Matches the entire tool name. Replacement is required. |
| Keyword | Source, Replacement | Replaces every occurrence of the keyword inside the tool name. An empty replacement strips it. |

Examples:

- Full name: `_read` → `omp_read`
- Keyword: `mcp_` → `x_` turns `mcp_search` into `x_search`
- Keyword: `_internal` → empty removes `_internal` from matching names

Renaming applies to tool declarations, forced-tool choices, allowed-tool lists, and historical calls/results in the supported protocols. Tool names appearing in ordinary text, tool output text, descriptions, schemas, arguments, and call IDs are not changed.

Replies restore only aliases that were actually created for that request. This covers non-streamed replies and streaming events, including Chat Completions tool names split across multiple chunks.

If renaming would be ambiguous for a request, **all tool renaming is skipped for that request** and a message is written to Magpie's log. Prompt rules still apply. Ambiguity includes two originals mapping to the same alias, an alias equal to an unchanged original, or an empty resulting name. Swaps and chains are allowed when every resulting alias is unique and unambiguous.

The plugin checks each changed name after keyword replacement. An invalid alias also skips renaming for the entire request. Use 1–64 ASCII letters, digits, underscores or hyphens for Chat, Responses and Anthropic. For Gemini, start with a letter or underscore. Gemini also allows dots and colons after the first character. The page checks the replacement text, and the middleware checks the final name against the request protocol.

## Supported protocols

| Protocol | Prompt fields | Tool name fields |
| --- | --- | --- |
| Anthropic Messages | `system` | Tool declarations, `tool_choice.name`, `tool_use.name`, `tool_reference.tool_name` in tool results and tool search results, replies and `content_block_start` |
| Chat Completions | `system` / `developer` messages | Function and custom declarations, forced choices, `tool_choice.allowed_tools.tools` and the flat `tool_choice.tools` variant, historical `tool_calls`, replies and streamed deltas |
| Responses | `instructions`, system/developer input messages | `tools[]` function/custom names, `tool_choice`, input `function_call` / `custom_tool_call`; replies, output items and response snapshots |
| Gemini | `systemInstruction` / `system_instruction` | `functionDeclarations`, `toolConfig` allowed names, history `functionCall` / `functionResponse`; candidate replies and streamed parts |

Per-request state is reset for every provider try, so a failed attempt cannot leak aliases or partial streamed names into a retry.

## Limits and error handling

- Each global or provider section supports 500 rules, including disabled rules. The page retains excess entries from imported options and requires you to reduce the list before saving. The middleware logs a warning and evaluates only the first 500 entries in an oversized section. Because provider and global rules are combined, a request can evaluate up to 1000 rules per section (provider rules first).
- Prompt patterns, literal search text, prompt replacements and tool search text each have a limit of 100,000 UTF-16 code units. Tool replacements are limited to 64 characters.
- Magpie accepts up to 1 MiB of compact UTF-8 JSON for all plugin options combined. The page checks the size before saving. A failed save keeps your edits available for retry. If loading options fails, reload the page before saving.
- Each provider attempt has a shared prompt growth budget of 1,048,576 UTF-16 code units. Every match that expands consumes the difference in length. Shortening text does not replenish the budget. A rule exceeding the remaining budget is skipped for that text block, with a log message. Earlier changes remain in effect and later rules still run.

- Disabled rules are ignored.
- Individual invalid rules are skipped by the middleware; other rules still apply. The page reports validation errors before saving.
- Unexpected hook failures remain fail-open as Magpie expects: the original request or event is used.
- A regular expression that takes too long can hit Magpie's middleware hook timeout, in which case Magpie sends the request unchanged for that attempt. Keep patterns simple and avoid nested unbounded quantifiers.
- Chat Completions buffers ambiguous name fragments until the name is unambiguous, arguments begin, a choice has `finish_reason`, or a final usage chunk arrives with empty `choices`. Magpie does not deliver `[DONE]` to `onEvent`. If the connection closes without any of these signals, a buffered name can be lost.
- Only the structured fields listed above are covered. Provider-specific extensions and free text may still contain original names. Hook timeouts and invalid mappings can send original values upstream, so these rules cannot guarantee removal of sensitive data.

## Options

The page writes the plugin's options in Magpie's `plugins.json`. The shape is:

```json
{
  "version": 1,
  "global": {
    "prompt": [],
    "tools": []
  },
  "providers": {
    "factory": {
      "prompt": [],
      "tools": []
    }
  }
}
```

- A missing or empty `providers.<id>.prompt` / `.tools` means the provider has no local rules for that section; global rules still apply.
- A non-empty provider list runs before the global list for the same section.
- Prompt rules have `id`, `enabled`, `mode` (`substring` or `regex`), `find`, `flags`, and `replace`.
- Tool rules have `id`, `enabled`, `mode` (`full` or `keyword`), `from`, and `to`.

Rules can also be edited from the CLI, for example:

```sh
magpie plugin options magpie-upstream-redact '{"version":1,"global":{"prompt":[{"enabled":true,"mode":"regex","find":"You are ([^.]+)\\.","flags":"i","replace":"You are $1 assistant."}],"tools":[]},"providers":{}}'
```

## Permissions

The page declares only `providers:list`, used to show provider IDs and names in the scope list. It has no network access. Configuration is read and written only through `magpie.options`.

## Development

Requires Node.js 20 or newer for the tests.

```sh
npm test
npm pack --dry-run
```

The tests cover rule normalization and validation, all four protocols, non-streamed and streamed replies, split Chat tool names, collisions, provider-plus-global rule ordering, retries, page constraints, and package metadata. They do not contact Magpie, a provider, or any network service.

## License

[MIT](LICENSE)
