# Mistral Vibe

Mistral's models in any agent, on a Le Chat plan's (Pro, Team, Student) Vibe allowance.

Requests are made by Mistral's own Vibe over ACP (`vibe-acp`); the plugin never sends Mistral a model request itself (the calls it makes are the card's read of the plan's billing and the read of the account's model catalog, each as Vibe's CLI makes it). Mistral accepts the use of its harnesses via ACP with third-party tools, so from 12-01 the use still counts against the plan's Vibe allowance, not the API allowance.

## Use

1. Install Mistral Vibe from magpie's Plugins page.
2. Add Mistral Vibe under Providers and choose Sign in with Mistral, then sign in and pick the workspace in your browser. Or paste a Vibe key made on console.mistral.ai.
3. If this computer has no `vibe-acp` 3.2.0 or newer, the plugin installs Mistral's release build of vibe-acp 3.2.9 into its own folder, and replaces it when an update of the plugin pins a newer one. One 3.2.0 or newer installed with `uv tool install mistral-vibe` is used first.

The account's card shows the plan's Vibe month.

## Notes

- Each session has its own Vibe working directory and tool configuration. Your `~/.vibe` and the system keyring are neither read nor changed. By default, each `vibe-acp` process runs one session, preserving current concurrency behavior. Set `VIBE_BRIDGE_SESSIONS_PER_PROC=4` to enable same-account sharing, with up to four sessions per process. Exiting a process affects all its sessions. While sharing, Vibe waits at most 60 seconds for a tool's result (ACP can't carry a longer time; the default mode waits about 30 minutes), so keep the default if your agent runs longer commands or waits for your approval. Set `VIBE_BRIDGE_MAX_PROCS=1` to configure the process limit.
- Vibe's prompt cache follows its session, so an agent's conversation keeps its `vibe-acp` for an hour after its last message, and a one-off ask (a title, a suggestion) for ten minutes. When more than the default eight processes are needed, one-off asks make room first. A request that doesn't follow on from the last turn (such as Claude Code's auto mode classifier, which sends its whole transcript each time) rewinds the same session to its start and is sent whole into it, so the session stays and whatever it shares with the request before is read from the cache. When the agent names its session (Claude Code through magpie does), every request of that session, its subagent and its system prompt is one conversation whatever its first message is, so the classifier keeps one session for the whole Claude Code session. A side request made from the history (a prompt suggestion, a compaction, `/btw`) goes on in the main session, which is rewound to before it when the main conversation's next message comes, so that message is still sent alone. To get the message id a rewind takes, the plugin introduces itself to vibe-acp as Mistral's VS Code extension. A conversation that needs a new session (magpie or the plugin restarted, its tools changed) reads only Vibe's own system prompt from the cache for that first message.
- The agent's tools reach Vibe as an MCP server. Vibe asks before it runs each one; the plugin hands that question back to the agent as a `tool_use` and goes on with the same turn once the result comes.
- Vibe makes no conversation titles, keeps no session log, and sends Mistral none of its usage and tool events (Vibe's own telemetry opt-out).
- Vibe adds no "Co-Authored-By: Mistral Vibe" to commits (its `include_commit_signature` is off): the agent's own settings decide how its commits are signed.
- Models: the ones your account's Vibe model catalog offers (DeepSeek V4.1 Flash and GLM 5.3 among them, as the plan allows); read when the account is listed, so they are there right after signing in. Mistral Medium 3.5 and Mistral Large 4 when the catalog can't be read, or has nothing this plugin can run. After a conversation, only the models the `vibe-acp` in use offers are listed (for one, when Mistral hides some of the catalog from the account), until the catalog changes.
