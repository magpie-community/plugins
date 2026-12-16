# magpie--Loomy

Fork of the native Loomy provider plugin for magpie. Provider id stays `loomy`. Network-only sign-in, live model catalog, credit routing, rate-limit handling and credential hardening remain unchanged.

Install:

```powershell
magpie plugin add github:nircikt/magpie--Loomy
magpie provider on loomy
```

Verify with: `magpie plugin list`, `magpie providers`, `magpie provider test loomy`, `magpie models`.

Development: `npm test && npm run check && npm run check:ua`

Provider options: `body_dedupe` (duplicate-message removal, default off — keep full context), `local_file_root` (default `*` = whole machine; set an absolute path to narrow the scope), `local_file_max_bytes` (default 1048576, hard cap 8388608). Agent tools: `loomy_status`, `loomy_checkin`, `loomy_models`, `loomy_file_read`, `loomy_file_write`, `loomy_file_patch`, `loomy_file_list`, `loomy_open_url` (opens http/https in the default browser), `loomy_shell_exec` (runs a local command, PowerShell on Windows / sh elsewhere, 60s timeout), `loomy_github_read` / `loomy_github_write` / `loomy_github_push` (read, commit single files, or push multiple local files to a GitHub repo via the REST API using the local `gh auth login` session). File tools are enabled by default and can reach any absolute path on this computer; when a root is configured they are confined to it with lexical and realpath checks. `LOOMY_PROXY` is an optional fallback for intermittent host DNS failures. Sign-in uses SMS or a pasted session; no official desktop client is required. See `docs/internals.md` and `docs/security.md` for protocol and security details.
