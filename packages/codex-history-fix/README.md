# Codex History Fix

Automatically fixes Codex's config when Codex runs on magpie, so opening a historical thread no longer waits on chatgpt.com plugin and `codex_apps` MCP requests.

Codex Desktop synchronously asks for remote ChatGPT plugins and the remote `codex_apps` MCP while it resumes a thread. When those hosts are slow, the thread can sit for 1–7 minutes. This plugin changes only `config.toml`:

- `chatgpt_base_url` points at the local magpie gateway
- `[features] apps = false`
- `[features] remote_plugin = false`
- `magpie`, `playwright` and `threejs-devtools` MCP startup timeouts become 15 seconds

Each actual change is preceded by a timestamped backup, `config.toml.bak.magpie-codex-history-fix.<time>`.

It does not read, store or upload API keys, tokens or session files.

## Install

```sh
magpie plugin add @magpie-community/gateway-codex-history-fix
```

Then fully quit and reopen Codex Desktop.

## Options

There is no custom page. Use **Plugins → Installed → Codex History Fix → Options**:

```json
{
  "autoFix": true,
  "restoreOnce": false,
  "codexHome": "",
  "_help": "autoFix=true 自动修复；restoreOnce=true 恢复一次。恢复时建议同时设置 autoFix=false；重新开启自动修复需先设 false 保存，再设 true。"
}
```

- `autoFix: true` repairs an unfixed config whenever the plugin host loads.
- `autoFix: false` stops automatic changes.
- `restoreOnce: true` restores the newest backup made by this plugin.
- `codexHome` defaults to `CODEX_HOME` or `~/.codex`.

To restore, set `autoFix` to `false` and `restoreOnce` to `true`, then save. After restoring, saving `autoFix: false` once and then `autoFix: true` re-enables automatic repair.

## Difference from Codex History Filter

`@magpie-community/middleware-codex-history` rewrites outbound Responses history after switching providers and never edits Codex's config. This plugin fixes the other half: the startup/resume wait on remote plugin and MCP lookups. They can be used together.

## Security

The plugin runs as a magpie gateway hook because an install-time automatic repair cannot be done by a pure MCP tools plugin. It reads one known file, `config.toml`, and edits only the keys above. It never reads credentials.
