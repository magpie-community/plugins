# @magpie-community/agent-best-agent

[Best Agent](https://github.com/Simon-He95/best-agent-releases) (`best-agent`) as a magpie agent. With this plugin installed, **Best Agent** appears on magpie's **Agents** page and in `magpie ls` like the built-in agents.

```sh
magpie plugin add @magpie-community/agent-best-agent
```

## Use

Pick one of magpie's models or routing groups in **Best Agent**'s row on the **Agents** page (or run `magpie best-agent <provider/model>`). Magpie writes into `~/.best-agent/provider.json`:

```json
{
  "model": "<provider>/<model>",
  "kind": "openai",
  "providerId": "magpie",
  "baseURL": "http://127.0.0.1:3425/v1",
  "apiKey": "magpie-best-agent",
  "compatibilityMode": "compatible",
  "credentialRef": null,
  "keychainRef": null,
  "transportProfile": null,
  "accountId": null,
  "reasoningEffort": null,
  "maxPromptTokens": null,
  "contextWindowTokens": 200000,
  "maxOutputTokens": 16384
}
```

Restart running `best-agent` sessions after choosing a model or disconnecting: Best Agent loads `~/.best-agent/provider.json` when a session starts.

## Configuration safety

Best Agent's Rust `Config` struct uses `#[serde(rename_all = "camelCase", deny_unknown_fields)]` and refuses to start on an API-key provider when OAuth-specific fields (`credentialRef`, `transportProfile`, `accountId`) remain populated from an earlier sign-in.

- Setting `credentialRef`, `keychainRef`, `transportProfile`, `accountId`, `reasoningEffort`, and `maxPromptTokens` to `null` deserializes cleanly as `None` in Rust while preserving unrelated settings such as `timeoutMs` and `subagentModels` untouched in place.
- Before modifying `~/.best-agent/provider.json`, magpie backs up each touched key and its original value. Switching back to Best Agent's own model or turning the row off (`magpie best-agent disconnect`) restores your previous OAuth or direct API-key setup verbatim.
- `contextWindowTokens` and `maxOutputTokens` are written only when magpie reports positive integer limits (bounded to Rust's `NonZeroU32` for `maxOutputTokens`); otherwise they are set to `null` so no zero-valued limit is invented.
- Reasoning effort is controlled on the Agents row (`effort: true` / `magpie best-agent effort <level>`) at magpie's gateway.

## Library notes

`library` is omitted intentionally:

- **Skills**: Best Agent scans both `~/.codex/skills` and `~/.agents/skills`, opens files with `O_NOFOLLOW` while rejecting symlinked skill directories, and treats duplicate skill names across roots as an error.
- **MCP**: `~/.best-agent/mcp.json` uses a custom transport schema that does not match magpie's standard `mcpFormat` presets.
- **Instructions**: Best Agent reads workspace `AGENTS.md` files per project rather than a single global `~/.best-agent/AGENTS.md`.

How agent plugins work: [usemagpie.ai/docs/plugins#agents](https://usemagpie.ai/docs/plugins#agents).
