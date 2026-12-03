# magpie-muse-serve-auth

Muse (Meta) provider plugin for Magpie and OpenCode — a differentiated,
maintainable successor to the reviewed `magpie-muse-auth` (v0.1.13).

**Status: skeleton / draft (v0.1.0).** The shape, hooks, and guards are
implemented and mock-tested offline. Device-code / cli-import / direct
minting is intentionally NOT wired to a live Meta endpoint yet — see
"What's stubbed" below. No login or live API call is made by this code
on import.

## What it does

- Exposes Muse models to every agent Magpie manages (including Codex)
  through Magpie's local gateway at `http://127.0.0.1:3425/v1`.
- Models: `muse-wonder-1.0`, `muse-wonder-full-1.0`,
  `muse-spark-1.3` / `1.2` / `1.1`, read from a live directory
  (`src/models/models.json`), not a hardcoded registry.
- Codex-first routing: Spark for routine code edits, Wonder for
  planning / refactoring, with reasoning-effort mapping.
- Usage observability: `auth.usage` reports 5-hour + weekly windows
  when Meta reports them; unknown values are omitted, never fabricated.
- Multi-account loading, refresh, and failover via Magpie's own hooks.

## Auth modes (compliant dual mode)

| Mode | Default? | How it works |
| --- | --- | --- |
| `serve` | **Yes** | Auth stays in the official Muse CLI. The user runs the official `muse serve` process and supplies its loopback base URL (`serveBaseURL`). No token is minted here, no client id is used, no fingerprint is spoofed. |
| `device-code` | No | Generic RFC 8628 device-code flow against user-supplied endpoints. Minting is not wired in this skeleton. |
| `cli-import` | No | Import a CLIProxyAPI DCA token (`dca:…`). A bare API key is refused — without a DCA token the next key cannot be minted. Minting is not wired in this skeleton. |
| `direct` | No | Explicit-consent only. Signs in with the Muse CLI's own OAuth client and calls Meta directly, bypassing the official CLI. |

### Terms-of-service risk (read before using direct mode)

Meta's terms describe the Muse Code subscription as for Muse Code CLI
use only. Direct mode may lead to 403 (`client_attestation_denied`)
or account action. Prefer serve mode. `-contributor` models are hidden
by default: they use Meta's Contributor lane and data may be used for
training — do not route code you do not want trained on.

## Install

```bash
magpie plugin add ./magpie-muse-serve-auth
# or, once published:
magpie plugin add magpie-muse-serve-auth
```

Sign in (serve mode, recommended):

```bash
magpie plugin options magpie-muse-serve-auth '{"serveBaseURL": "http://127.0.0.1:<port>"}'
magpie plugin login muse
magpie provider test muse
magpie quota
```

Verify the `serveBaseURL` against the official Muse CLI docs first —
no port or path is guessed in this skeleton.

Pick a model for Codex:

```bash
magpie codex muse/muse-spark-1.3
```

Then fully quit Codex Desktop (or the CLI session), reopen it, and
start a new session.

## Hooks (Magpie / OpenCode v1 shape)

`config`, `auth` (methods, loader, usage, refresh), `provider.models`,
`chat.headers`. There is NO `auth.load` hook in Magpie's docs — the
skeleton spec's "auth.load" is an internal stored-auth loader
(`src/auth/load.ts`), not a hook. The custom `fetch` allows only
`https://api.meta.ai/v1/responses` (plus, in serve mode, the
user-supplied loopback serve URL) and refuses any other destination
before reading a token. Session identity reuses Magpie's
`chat.headers` session id for a conversation instead of minting a
fresh UUID per request.

Error grading: only a genuine 401 marks sign-in expired. A
model-not-entitled error (403/404) is never mapped to 401; 429 and 5xx
are retryable.

## What's stubbed vs implemented

Implemented and mock-tested: plugin shape, model directory + validation
+ drift reporting, Codex routing, session reuse, fetch allowlist,
error grading, usage merging (unknown = omitted), auth guards
(consent, loopback-only serve URL, DCA validation), serve-mode
validation, hook check script.

Stubbed (deliberately, with a clear error instead of a guess):

- Device-code / cli-import / direct minting: no mint request shape is
  invented. Configure `deviceCodeUrl`, `tokenUrl`, `clientId`, and
  `mintUrl` via `magpie plugin options`, then verify the mint request
  against the Muse CLI / CLIProxyAPI docs before enabling it.
- Live model catalog: Meta publishes no live model catalog for this
  API. `src/models/sync.ts` only validates `models.json` and reports
  drift; `syncFromRemote()` refuses by design. Update the snapshot from
  Muse CLI / CLIProxyAPI release notes.
- `muse serve` endpoint discovery: the user must supply
  `serveBaseURL`; no port or path is guessed.

## Development

```bash
bun test            # mock tests (offline, no network)
bun scripts/check.mjs
bun run models:validate
bunx tsc --noEmit   # typecheck (needs typescript, see devDependencies)
```

Sandbox test: see `test/sandbox/README.md`. Live test: see
`test/live/README.md` — skipped by default, never in CI, never with a
main account.

## Listing

Target: magpie-community `registry.json` recommended list, or a
`@magpie-community/opencode-<name>-auth` community package
(auto-updated, no runtime dependencies, passes
`bun scripts/check.mjs`). Keywords are `opencode`, `opencode-plugin`,
`muse` so Magpie's plugin search can find it.

## License

MIT — see `LICENSE`. Clean-room code written from the Magpie plugin
docs and the skeleton spec; no code from `magpie-muse-auth` is copied.
