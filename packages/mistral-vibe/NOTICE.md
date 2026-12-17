# NOTICE

`@magpie-community/opencode-mistral-vibe-auth` runs Mistral's own Vibe
(`vibe-acp`, from [mistralai/mistral-vibe](https://github.com/mistralai/mistral-vibe),
Apache-2.0) and doesn't contain any of it. Where no `vibe-acp` is installed,
signing in downloads Mistral's release build of it (v3.2.0), checked against
its pinned SHA-256, into the plugin's own folder.

The protocol shapes (Agent Client Protocol messages, Vibe's error codes, its
`mcp_<server>.<tool>` names and `VIBE_*` settings), the browser sign-in and
the budget reads come from Vibe's source; the sign-in and budget reads are
ported from magpie's `internal/provider/mistral_signin.go` and
`mistral_plan.go`.

The ACP connection (`acp.mjs`), the MCP relay (`mcp-server.mjs`) and the
`opencode2.mjs` adapter are shaped after this repository's `agy-cli`
package (MIT; DylanLIiii, gitxm, yce), as is the Windows command-line
escaping in `platform.mjs` (which is in turn adapted from
node-cross-spawn, MIT; Made With MOXY Lda).

The plugin is not affiliated with Mistral AI. It never calls Mistral's
API with the key: every model call is made by Vibe.
