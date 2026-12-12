# magpie-prompt (Prompt Studio)

**English** | [简体中文](README.zh-CN.md)

An enhanced prompt orchestration and bidirectional regex rewriting gateway middleware for [magpie](https://usemagpie.ai), built on top of the official `@magpie-community/middleware-system-prompt`. Includes a zero-dependency visual configuration UI with bilingual (English / Chinese) support across **Anthropic**, **OpenAI Chat**, **OpenAI Responses**, and **Google Gemini** protocols.

## Screenshots

### English UI

![Prompt Studio — English UI](docs/preview-en.png)

### Chinese UI (提示词工作室)

![Prompt Studio — Chinese UI](docs/preview-zh.png)

## Key Features

1. **Optional Targeting Scope (matches all requests when left empty)**
   - **Provider IDs (`providers`)**: Filtered in `onProvider` against the routed `ctx.provider.id` (case-insensitive, supports `*` wildcards such as `team-*`). Each fallback candidate is isolated in routing groups. The UI automatically lists providers configured in magpie and adds a **Configure prompts** shortcut in the provider menu.
   - **Model Prefixes (`models`)**: Matches full model IDs, any segment after `/`, and `*` glob wildcards.
   - **Client Agents (`agents`)**: One-click quick pick for mainstream agents (`claude`, `claude-desktop`, `codex`, `opencode`, `pi`, `omp`, `gemini`, `agy`, `cursor`, `cline`, `aider`, `zed`, `droid`, `hermes`, `dsh`, `goose`, `amp`, `openclaw`, `cherrystudio`, `copilot`, `kettu`) plus custom input.

2. **Simple Mode (Default) + Advanced Orchestration (`advanced`)**
   - **Simple Mode (default, `advanced: false`)**: Injects a system prompt with 4 strategies when a request already has one (100% compatible with official `system-prompt`):
     - Append after original (`override: true, position: "append"`, recommended to preserve prompt cache)
     - Prepend before original (`override: true, position: "prepend"`, New API style)
     - Keep original only (`override: false`)
     - Replace original system prompt completely (`override: true, position: "replace"`, not recommended)
   - **Advanced Orchestration (`advanced: true`)**: Visual drag-and-drop sequence editor to add, toggle, duplicate, and freely reorder 5 node types:
     - **Original System Prompt (`original_system`)**: Built-in marker representing the client's original system prompt; reorder freely or toggle off to strip it.
     - **System (`system`)**: Add any number of custom system prompt blocks before/after the original system prompt or mid-conversation.
     - **User (`user`)**: Add any number of custom user prompt blocks between the system prompt and original conversation, or after it.
     - **Assistant (`assistant`)**: Add any number of custom assistant blocks (for few-shot / acknowledgment turns or assistant prefill); automatically mapped to `model` on Gemini.
     - **Original Messages (`original`)**: Built-in marker (non-deletable) representing the incoming conversation stream; drag freely to insert custom turns before or after it.

3. **Bidirectional Regex Replacements (`regexes`)**
   - **Direction (`direction`)**:
     - `request` (**Outgoing to upstream**): Rewrite text before sending to the upstream provider (respects rule targeting scope).
     - `response` (**Returning to client**): Rewrite replies coming back from upstream, supporting both non-streaming (`onResponse`) and streaming SSE (`onEvent`), while tracking the winning fallback provider.
     - `both` (**Bidirectional**): Apply the same rule to both outgoing requests and incoming responses.
   - **Apply Scope (`scope`)**:
     - `all`: Applies to both original messages and custom prompts (on responses, safely targets reply text only so signed thinking blocks are never corrupted unintentionally).
     - `original`: Only rewrites the client's original system prompt and original conversation messages.
     - `custom`: Only rewrites custom prompt content injected by this rule.
     - `targets` (**Specific entries**): Cherry-pick exact targets:
       - Original side: `original_system`, `original` (all conversation messages), `original_user`, `original_assistant`
       - Custom side: `custom_system` (Simple Mode) or any individual custom block `block:<id>` (Advanced Mode)
       - Response side: `response_text`, `response_thinking`
   - Supports standard RegExp flags (`g` / `i` / `m` / `s` / `u`), capture groups (`$1`, `$2`, `$&`), sequential chaining, live syntax validation, and fail-safe handling for invalid patterns.

4. **Multi-Rule Support (`rules`) & Live Preview**
   - Manage multiple independent rules in the UI; single-rule configs serialize as clean flat JSON for convenient CLI inspection.
   - Built-in live **Request** & **Response** protocol JSON preview across all 4 APIs plus Raw Options JSON import/export.

## Installation

Install directly in magpie from GitHub (or from Discover by searching `magpie-prompt` / `Prompt Studio`):

```bash
# Install from GitHub
magpie plugin add https://github.com/foamcold/magpie-prompt

# Or install from a local folder
magpie plugin add /path/to/magpie-prompt
```

After enabling the plugin:
- Open **Plugins › Prompt Studio** in the magpie sidebar to configure visually;
- Or set options directly via CLI:

```bash
magpie plugin options magpie-prompt '{"system_prompt":"Reply concisely.","override":true,"providers":["my-relay"]}'
```

## Configuration Examples

### 1. Simple Mode (with optional provider / model / agent filters)

```json
{
  "system_prompt": "Reply concisely in the user's language.",
  "override": true,
  "position": "append",
  "providers": ["my-relay"],
  "models": ["gemini-2.5"],
  "agents": ["claude", "pi"],
  "advanced": false
}
```

### 2. Advanced Orchestration (insert user/assistant turns between system prompt and original messages)

```json
{
  "providers": ["my-relay"],
  "advanced": true,
  "blocks": [
    { "role": "original_system", "enabled": true },
    { "role": "system", "content": "Follow output formatting rules strictly.", "enabled": true },
    { "role": "user", "content": "Confirm you understand the instructions above.", "enabled": true },
    { "role": "assistant", "content": "Understood. I will follow the instructions precisely.", "enabled": true },
    { "role": "original", "enabled": true },
    { "role": "assistant", "content": "Sure, here is the direct answer:\n", "enabled": true }
  ]
}
```

### 3. Regex Replacements (direction, scope, and specific entry targeting)

```json
{
  "advanced": true,
  "blocks": [
    { "id": "orig-sys", "role": "original_system", "enabled": true },
    { "id": "blk-sys", "role": "system", "content": "Respond as a {{ROLE}}.", "enabled": true },
    { "id": "orig-msg", "role": "original", "enabled": true }
  ],
  "regexes": [
    {
      "name": "Fill placeholder in one specific block",
      "enabled": true,
      "pattern": "\\{\\{ROLE\\}\\}",
      "flags": "g",
      "replacement": "Senior Architect",
      "direction": "request",
      "scope": "targets",
      "targets": ["block:blk-sys"]
    },
    {
      "name": "Redact API keys in original user messages only",
      "enabled": true,
      "pattern": "sk-[A-Za-z0-9]{16,}",
      "flags": "g",
      "replacement": "[REDACTED_KEY]",
      "direction": "request",
      "scope": "targets",
      "targets": ["original_user"]
    },
    {
      "name": "Strip filler opener from model replies",
      "enabled": true,
      "pattern": "^Sure[!,.]?\\s*",
      "flags": "g",
      "replacement": "",
      "direction": "response",
      "scope": "all"
    }
  ]
}
```

### 4. Multi-Rule Mode (`rules`)

```json
{
  "rules": [
    {
      "name": "Global language preference",
      "enabled": true,
      "system_prompt": "Reply in the language the user writes in.",
      "override": true,
      "position": "append",
      "advanced": false
    },
    {
      "name": "Relay advanced orchestration",
      "enabled": true,
      "providers": ["my-relay"],
      "advanced": true,
      "blocks": [
        { "role": "original_system", "enabled": true },
        { "role": "user", "content": "Ready?", "enabled": true },
        { "role": "assistant", "content": "Ready.", "enabled": true },
        { "role": "original", "enabled": true }
      ]
    }
  ]
}
```

## Protocol Mapping

| Protocol | System Prompt Area | Conversation Area | Notes |
| --- | --- | --- | --- |
| **OpenAI Chat** | Leading `system` / `developer` messages | Remaining `messages` | Preserves original `developer` roles & array `content`; mid-conversation `system` blocks stay in place in Advanced Mode |
| **Anthropic** | Top-level `system` | `messages` | Preserves existing `system` arrays & `cache_control`; all enabled `system` blocks combine in relative order |
| **OpenAI Responses** | Top-level `instructions` | `input` | Leading `system` blocks merge into `instructions`; mid-conversation `system` blocks stay in `input`; string `input` auto-wraps to array |
| **Google Gemini** | `systemInstruction` / `system_instruction` | `contents` | Preserves original key casing & `parts`; `assistant` blocks map to `{ role: "model", parts: [{ text }] }` |

## Running Tests

```bash
npm test
```

## License

[MIT](LICENSE)
