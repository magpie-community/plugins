# magpie-codex-untrusted-input-fix

[中文文档](./README_zh.md)

A [Magpie](https://usemagpie.ai) gateway middleware that rewrites Codex Desktop's synthetic `untrusted_input` tool calls (such as interactive HTML preview `visualization_state_*` events) into normal `user` context messages before protocol translation.

## Why this exists

When using Codex Desktop through Magpie with Gemini models routed over an Anthropic Messages bridge (for example `*-cc-format` / `anthropic-genai-bridge`):

1. After an assistant turn produces a signed Gemini `thinking` block and an interactive visualization preview, interacting with the preview causes Codex Desktop to inject a synthetic `function_call` (`name: "untrusted_input"`, `call_id: "visualization_state_..."`) and `function_call_output` into the conversation history.
2. During `/v1/responses` → Anthropic `/v1/messages` conversion, Anthropic does not allow consecutive `assistant` messages, so the synthetic `tool_use` gets merged into the previous signed Gemini `assistant` turn.
3. The upstream Anthropic-to-GenAI bridge rejects the modified turn with HTTP 500:
   `ValueError: Signed GenAI history contains content outside its Part layout`
   (and some bridges echo the full request payload including HTML back inside the 500 error).

## What this middleware does

- Runs directly inside Magpie's gateway (`magpie.middleware`, single-file, zero dependencies).
- Zero overhead passthrough (`undefined`) when a request has no `untrusted_input` items.
- Rewrites matching `untrusted_input` `function_call` / `function_call_output` pairs (and Anthropic `tool_use` / `tool_result` pairs) into plain `user` context messages prefixed with `[UI / visualization state update]`.
- Never modifies real coding tool calls (`exec_command`, `apply_patch`, `view_image`, MCP tools, etc.).
- Keeps Codex interactive HTML previews working and revives already-stuck threads without starting a new chat.

## Install

```sh
magpie plugin add github:326263466/magpie-codex-untrusted-input-fix
```

Or find **Codex Untrusted Input Fix** in Magpie's **Plugins › Discover** page.

## Options

```json
{
  "enabled": true,
  "header": "[UI / visualization state update]",
  "toolNames": ["untrusted_input"],
  "models": []
}
```

- `enabled`: Toggle rewriting on or off (default `true`).
- `header`: Prefix added to rewritten `user` context messages.
- `toolNames`: Synthetic tool names to rewrite (default `["untrusted_input"]`).
- `models`: Optional list of case-insensitive substrings to scope which `body.model` values are rewritten. Empty array `[]` applies to all models.

## License

MIT
