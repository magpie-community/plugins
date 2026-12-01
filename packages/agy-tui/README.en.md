# agy-tui

Antigravity's models through agy's own interactive mode (its TUI). Each request starts the real `agy` in a terminal magpie gives it (`magpie tui-helper`), pastes the conversation into its prompt as a person would, and reads the answer from the transcript agy writes. The plugin calls none of Google's endpoints: agy does, as it does for anyone typing at its prompt.

**[中文 → README.md](README.md)**

## Use

1. Install the [Antigravity CLI](https://antigravity.google/docs/cli) (`agy`), version 1.5.19 or newer. An older agy is refused with "Update agy".
2. Install this plugin from magpie's Plugins page, add **Antigravity (agy TUI)** under Providers and pick "Sign in with Google": magpie opens agy's sign-in link, and you paste back the code the page shows.
3. The models are the ones `agy models` lists.

Each account has a home of its own (`~/.local/state/magpie-agy-tui/accounts/<id>`), where agy keeps its sign-in as a file. Your own `~/.gemini`, skills and MCP servers are neither used nor changed.

agy runs on its default agent, never a custom one (`--agent`), which agy 1.5.17 and newer bill at about four times the quota. The turn's folder holds an `AGENTS.md`, an `.agents/skills.json` that leaves agy's bundled skills out, and a PreToolUse hook (`.agents/hooks.json`) that turns down every built-in tool call. When the request declares tools, the turn spins up a local Streamable HTTP MCP server (`127.0.0.1`) in an isolated per-turn home, allows only that server's tools (`mcp_t_*`, auto-approved via `--settings`), and stops the loop via a `PostInvocation` plugin hook (`.agents/plugins/magpie-stop/hooks.json`) so agy returns the captured `tool_calls` without a second model call.

## Limits (v0.1)

- Text, images, videos and caller tools: OpenAI `tools` (`type: "function"`), `tool_choice` (`"none"`, `"auto"`, `"required"`, or a named function), parallel `tool_calls` (including streamed `delta.tool_calls`), and multi-turn `role: "tool"` results are supported. Tool names are aliased as needed to satisfy agy's 64-character identifier rule and restored on the way back; JSON Schemas are normalized for agy's Go/RE2 validator and Gemini's array rules.
- Images (PNG, JPEG, GIF, WebP, BMP, TIFF, SVG; up to 10 MB each) and videos (MP4, MOV, WebM, AVI; up to 50 MB each), sent inline as a data: URL, go to agy as attachments, the way a file dragged into its prompt does: what agy 1.5.19's prompt attaches, at its own size limits. Images work with Gemini and Claude models, videos with Gemini models. Each file is written to the turn's folder and deleted with it.
- Anything else agy's prompt doesn't attach, so it is refused (400) with what it was, never dropped: a PDF, audio, a text or code file, a HEIC, a link to a file instead of the file itself, and a video for a Claude model.
- Each request is a new agy conversation; the conversation before it (including prior `tool_calls` and `role: "tool"` results) is pasted with it as text.
- A streamed request gets the answer as the model writes it: agy commits each piece of the reply to its own conversation store (`conversations/<id>.db`), and the plugin reads what is new, read-only. When the store can't be read, the answer comes whole when the turn ends.
- It needs magpie v0.1.5027 or newer (with `tui-helper`). Not yet tried on Windows.

## Options (environment)

- `AGY_PATH`: where agy is.
- `AGY_TUI_TURN_TIMEOUT_MS`: the longest a turn may take, 15 minutes by default.
- `AGY_TUI_ATTACH_TIMEOUT_MS`: how long agy may take to attach a turn's images and videos, 15 seconds by default.
- `AGY_TUI_KEEP=1`: keep each turn's folder (its images and videos too) and agy's conversation, to look into a problem.
