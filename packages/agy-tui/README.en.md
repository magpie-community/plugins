# agy-tui

Antigravity's models through agy's own interactive mode (its TUI). Each request starts the real `agy` in a terminal magpie gives it (`magpie tui-helper`), pastes the conversation into its prompt as a person would, and reads the answer from the transcript agy writes. The plugin calls none of Google's endpoints: agy does, as it does for anyone typing at its prompt.

**[中文 → README.md](README.md)**

## Use

1. Install the [Antigravity CLI](https://antigravity.google/docs/cli) (`agy`), version 1.5.19 or newer. An older agy is refused with "Update agy", and its sign-in says to run `agy update` (one before 1.5.0 has no `agy acp --login`).
2. Install this plugin from magpie's Plugins page, add **Antigravity (agy TUI)** under Providers and pick "Sign in with Google": magpie opens agy's sign-in link, and you paste back the code the page shows.
3. The models are the ones `agy models` lists: asked at sign-in and kept in the account's folder, and asked again only when you refresh the list.
4. A model `agy models` lists at several thinking levels (`claude-opus-5-5-low`, `-medium`, `-high`) is listed once, as `claude-opus-5-5`, with its levels as variants. A request runs agy at the level the agent asks for (its reasoning effort or thinking level; the nearest the model has, the higher of two as near), and at `high` when it asks none, which is what Antigravity itself starts a model on (or the highest level, for a model without `high`). A level's own id, picked or set in an agent or routing group before, still works and runs that level. A model at one level, and Orchestrator, are listed as agy lists them. The list folds the next time it is asked (sign-in or refresh).
5. Quota: when you refresh the account's quota card or row in magpie, the plugin reads it with agy's own `agy usage --output-format json` (agy 1.5.22 and later) in the account's home, as the agy-cli plugin reads it: each pool's (Gemini, Claude & GPT) 5-hour and 7-day windows, and the pool each model draws on. magpie never reads it on its own. An older agy is told to update (`agy update`), never read through print mode.

Each account has a home of its own (`~/.local/state/magpie-agy-tui/accounts/<id>`), where agy keeps its sign-in as a file. Your own `~/.gemini`, skills and MCP servers are neither used nor changed.

agy runs on its default agent, never a custom one (`--agent`), which agy 1.5.17 and newer bill at about four times the quota. The turn's folder holds an `AGENTS.md` telling the model to answer in text, an `.agents/skills.json` that leaves agy's bundled skills out, and a PreToolUse hook (`.agents/hooks.json`) that turns down every call of agy's own tools.

## Tools

A request's tools (`tools`, function tools) are given to the model through magpie's tool server (`magpie mcp-helper`, which `tui-helper` starts): agy lists them as `mcp_magpie_<name>`, and only those get past the hook. When the model calls one, the response ends with that tool call (`finish_reason: "tool_calls"`), streamed or not, and agy waits, its turn kept, for the request that brings the call's result (`role: "tool"`, by its `tool_call_id`); the answer goes on from there in the same agy. A result that comes after the turn stopped waiting (10 minutes by default) starts a new turn, the conversation with its calls and results typed in as text. The tool server's config goes in a HOME of the turn's own, beside links to the account's, so turns of one account run side by side and the account's `mcp_config.json` is never written. `tool_choice: "none"` offers none. A tool result's text goes as it is, an image in it as an image (sent as a data: URL).

## Limits (v0.1)

- Images (PNG, JPEG, GIF, WebP, BMP, TIFF, SVG; up to 10 MB each) and videos (MP4, MOV, WebM, AVI; up to 50 MB each), sent inline as a data: URL, go to agy as attachments, the way a file dragged into its prompt does: what agy 1.5.19's prompt attaches, at its own size limits. Images work with Gemini and Claude models, videos with Gemini models. Each file is written to the turn's folder and deleted with it.
- Anything else agy's prompt doesn't attach, so it is refused (400) with what it was, never dropped: a PDF, audio, a text or code file, a HEIC, a link to a file instead of the file itself, and a video for a Claude model.
- A chat goes on in agy's own conversation. A turn that answers keeps its agy conversation, and the chat's next request (the same messages, that answer, then the user's new ones) carries it on with `--conversation`, typing in only the new messages; the model gets the chat's earlier turns as turns, whole, however long the chat has grown, and agy compacts the conversation itself when it gets too long. Any other request starts a new agy conversation, with the chat before its last message pasted in as text: a new chat, one the client compacted, edited or forked, an answer the client changed, a system message after the answer, and a tool call's result, which goes on in the agy that made the call. A conversation is kept for 24 hours after its last answer, 32 for each account (the oldest go first); the list of them, in the account's folder (`agy-tui-conversations.json`), holds hashes and agy's ids, no words. A chat whose instructions change on each request is always pasted whole.
- agy takes up to 192,000 bytes in a message and puts `<truncated N bytes>` for the rest, so the model wouldn't see the newest message. What is pasted is held to 180,000 bytes: the last message whole, then the instructions, then the conversation from its newest turn back; the oldest turns that don't fit are left out, with a line that says so, and instructions too long on their own are cut. A last message over it alone is refused (400).
- The models say a context of 64K tokens (about what fits in agy's message, with agy's own ~10K of instructions), and each response has the usage agy recorded (`usage`: the call's input, cache read and write, and every call's output and thinking), so an agent compacts its conversation before a request that pastes it whole would be cut.
- A streamed request gets the answer as the model writes it: agy commits each piece of the reply to its own conversation store (`conversations/<id>.db`), and the plugin reads what is new, read-only. When the store can't be read, the answer comes whole when the turn ends. The model's thinking (agy asks Gemini for it) comes the same way, as `reasoning_content`, before the answer; not streamed, it is the message's `reasoning_content`. The response ends when the answer is whole, without waiting for agy to exit (it sends its own telemetry on the way out).
- agy takes seconds to start (signed in with Google, it asks Google for the account, its plan and its models before it takes a message), so each request leaves an agy started, at its prompt, for the next request with the same account, model and tools, which only types its message into it, and a turn that keeps its conversation leaves one with that conversation for the chat's next request. One waits for each such kind (three at most), for 10 minutes at most; `AGY_TUI_SPARES=0` starts each request's agy when it comes instead.
- It needs magpie 0.1.5538 or newer (`tui-helper` and its tool server came in 0.1.5217; 0.1.5537 keeps the old per-level model ids working, 0.1.5538 reads the quota when you refresh it); an older magpie is told which version the magpie running the plugin needs when a request has tools (as a Remote magpie, the server's; a Docker image never updates itself, while its plugins update every hour). Not yet tried on Windows.

## Options (environment)

- `AGY_PATH`: where agy is.
- `AGY_TUI_TURN_TIMEOUT_MS`: the longest a turn may take, 15 minutes by default.
- `AGY_TUI_PARK_TIMEOUT_MS`: how long a turn waits for a tool call's result, 10 minutes by default.
- `AGY_TUI_ATTACH_TIMEOUT_MS`: how long agy may take to attach a turn's images and videos, 15 seconds by default.
- `AGY_TUI_SPARES=0`: no agy started ahead for the next request.
- `AGY_TUI_CARRY=0`: every request in a new agy conversation, the chat pasted in whole, and no conversation kept.
- `AGY_TUI_KEEP=1`: keep each turn's folder (its images and videos too) and agy's conversation, to look into a problem.
