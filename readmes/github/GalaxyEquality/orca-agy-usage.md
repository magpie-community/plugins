# Orca agy usage for Magpie

[中文说明](README.zh-CN.md)

**Retired.** Magpie officially reads Orca `agy-sessions` since **v0.1.6258** (2026-12-12, commit `aa38dade`). Checked on 2026-12-17: Magpie v0.1.6649 still has that read, and Orca v1.4.312 did not change the slot path. This plugin no longer reports usage. The default run and `--once` do not POST. `--purge` edits `usage.jsonl` only when you run it.

Rows already reported stay in the log. Magpie does not merge them with the rows it now reads from the same transcripts, so totals can count twice until you quit Magpie and run `--purge`.

## Install and run

Requires Node 22 or Bun. Magpie's plugin host is Bun.

```bash
git clone https://github.com/GalaxyEquality/orca-agy-usage.git
cd orca-agy-usage
node --experimental-sqlite index.js          # does not report; exits
node --experimental-sqlite index.js --once   # same: no scan, no POST
node --experimental-sqlite index.js --purge  # quit Magpie first; deletes this plugin's reported rows
bun index.js
magpie plugin add github:GalaxyEquality/orca-agy-usage
magpie plugin add /absolute/path/to/orca-agy-usage
```

Loading the plugin does not start a watcher and does not POST. A log line explaining why goes to stderr and to `~/.config/orca-agy-usage/orca-agy-usage.log` (`$XDG_CONFIG_HOME/orca-agy-usage/` when that is set). Nothing is written to stdout, because the plugin host uses stdout for its protocol.

The gateway URL is `http://127.0.0.1:3425`, or the port in `~/.config/magpie/settings.json` (`$XDG_CONFIG_HOME/magpie/settings.json`). `MAGPIE_ADDR` wins. `0.0.0.0` is posted to as `127.0.0.1`. Override the base with `ORCA_AGY_USAGE_URL`.

## What is reported

Every model step in the **new** directories whose conversation id is **not** already in a directory Magpie reads today. That includes transcripts that were finished before this plugin was installed. There is no "only after startup" watermark. Posting the same step again uses a stable `rid`, and Magpie answers `skipped`.

A step is a transcript line with `source` `MODEL`, integer `input_tokens` and `output_tokens`, and a non-zero token count. If `status` is present and not `DONE`, the step waits. The model id comes from that slot's `conversations/<id>.db` (`gen_metadata` / `steps`), the same place Magpie reads it. A step with no model is not reported. A conversation with `conversations/<id>.db.migrating` is skipped until the file is gone.

`usage.jsonl` stores file-scan rows and `source: "reported"` rows separately. Dedup is only on the reported `rid`. It does not merge with a row read from a session file.

## Path discovery

Both user-data names are `stat`ed. On a case-sensitive disk they are different directories. On a case-insensitive disk they are one directory and are reported once.

| System | Candidates |
| --- | --- |
| macOS | `~/Library/Application Support/Orca` and `.../orca` |
| Windows | `%APPDATA%\Orca` and `%APPDATA%\orca` |
| Linux | `$XDG_CONFIG_HOME/Orca` or `~/.config/Orca`, and the same with `orca` |

A slot is a child of `<userData>/agy-sessions/` whose name matches `^[0-9a-f]{32}$` and which contains `brain/` or `conversation_summaries.db`. The hash is Orca's; this plugin does not recompute it.

Cross-disk chats use `<geminiDir>/sessions/<same 32 hex>/` with the same layout. `geminiDir` defaults to `~/.gemini`. `GEMINI_HOME` is also scanned. On Linux, a running `agy` / `antigravity` process's `--gemini-dir` is included. A custom directory that never appears there is not scanned; set `GEMINI_HOME` to that directory.

## Conversation ids that are not reported

Magpie already counts these from local session files. The plugin compares conversation ids and does not POST them:

- `~/.gemini/antigravity-cli`
- `~/.gemini/antigravity-acp`
- Cindy: `<user config>/Cindy/owners/<owner>/plugin-engine-accounts/_root__cindy-antigravity-acp/agy/<account>/.gemini/antigravity-cli`, and the same under `CindyGlobal`. User config is `~/Library/Application Support` on macOS, `%APPDATA%` on Windows, and `$XDG_CONFIG_HOME` or `~/.config` on Linux.
- T3 Code: `$T3CODE_HOME` or `~/.t3`, then `userdata` and `dev` / `providers/antigravity/<instance>/antigravity-acp`

Ids are the `brain/<id>/` directory and `conversations/<id>.db`.

## Request id

Each row uses a fixed prefix so it can be recognized later:

```text
orca-agy:<sha256 hex of conversation id and step>:<step>
```

The whole value matches `^orca-agy:[0-9a-f]{64}:[0-9]+$`. The dedup key is the conversation id plus the step index. `Orca` and `orca`, and `agy-sessions/<32 hex>` together with `<geminiDir>/sessions/<32 hex>`, are two directories for one chat, so they share one id. A second POST of that id is `skipped`. Rows written before this change hashed the directory path as well, so they are different ids; `--purge` removes every `orca-agy:` row before Magpie counts the files itself.

`agent` is `agy`. `provider` is `session-unknown`, the same id Magpie stores for session-file rows (`UnknownProvider` in `internal/usage/ledger.go`). It is not a vendor account. `status` is `200`: `gateway-sessions.md` lists `status` as optional, but `parseReported` in `internal/gateway/usage_ingest.go` requires an HTTP status from 100 to 599. The plugin follows the code.

The Requests table's Requested and Served columns (`请求模型` and `实际模型`) are `req` and `served`. They are not filled from `model`. agy only records one model id, in the conversation database, so both are that id.

The plugin host's `magpie.usage()` records a plugin's own call to its vendor. It does not attribute an agy session, so this package does not use it.

## Official support

Magpie **>= v0.1.6258** (2026-12-12, commit `aa38dade`) reads `agy-sessions`. That read was still present in v0.1.6649 on 2026-12-17. Orca v1.4.312 did not change the slot path. This plugin therefore no longer reports. It does not edit `usage.jsonl` on its own.

Old reported rows can double-count with the file scan until you remove them:

1. Quit Magpie so it is not appending to the log.
2. Remove this plugin's rows:

```bash
node --experimental-sqlite index.js --purge
```

3. Start Magpie and let it count those chats from the files.

`--purge` rewrites `usage.jsonl` only by deleting lines that parse as JSON objects with `source` `"reported"` **and** an `rid` matching the pattern above. Every other line is copied through unchanged, including file-scan rows, other reported rows, and a trailing partial line that is not one of ours. If the file changes size while the command runs, it aborts and leaves the original in place. The default path is `~/.config/magpie/usage.jsonl` or `$XDG_CONFIG_HOME/magpie/usage.jsonl`. A portable Magpie keeps it in the `data` directory beside the binary (or beside a `.portable` marker). Set `ORCA_AGY_USAGE_LOG` if the file lives somewhere else, and `MAGPIE_BIN` if `magpie` is not on `PATH`.

The command then writes `~/.config/orca-agy-usage/stopped`. Reporting is already off without that file. Do not delete reported rows by hand while Magpie is running.

## Environment

| Variable | Role |
| --- | --- |
| `MAGPIE_ADDR` | Gateway `host:port`. Loopback is used when the host is `0.0.0.0`. |
| `ORCA_AGY_USAGE_URL` | Full gateway base URL, no path. |
| `MAGPIE_BIN` | Magpie executable, for the fix check and a portable `usage.jsonl`. |
| `ORCA_AGY_USAGE_LOG` | `usage.jsonl` to edit with `--purge`. |
| `ORCA_AGY_USAGE_INTERVAL_MS` | Poll interval. Default 5000. |
| `GEMINI_HOME` | Extra `geminiDir` for `sessions/<32 hex>`. |
| `T3CODE_HOME` | T3 Code root used only to find conversation ids to skip. |
