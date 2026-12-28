# magpie-plugin-stitch-loop

Official **Google Stitch Loop (`v2alpha`)** provider plugin for [Magpie](https://usemagpie.ai) and OpenCode.

- **100% Official API**: Uses `https://stitch.googleapis.com/v2alpha` with OAuth2 token auto-refresh — zero reverse-engineered cookies, zero hardcoded OAuth secrets.
- **Cross-Platform (macOS / Linux / Windows)**: Pure ESM JavaScript with zero native dependencies; runs directly inside Magpie's built-in Bun runtime.
- **Multi-Account Ready**: Each signed-in Google account is stored under an isolated key in the platform config directory (`0600` on POSIX), supporting Magpie multi-account pooling and 429 failover.

## Exposed Models

Once signed in, the plugin dynamically lists every Stitch Loop Workspace on your account:

| Model ID | Purpose |
| --- | --- |
| `stitch-loop/status` | Zero-side-effect health check & workspace listing (safe for `magpie provider test`) |
| `stitch-loop/coder` | Dispatch or follow up on a cloud VM coding task in your default workspace |
| `stitch-loop/coder/<workspace-slug>` | Dispatch/follow up on a specific workspace (streams `[coder]` activity as `reasoning_content`, returns PR link + walkthrough) |
| `stitch-loop/audit` | Read or trigger Gemini 4 Carbon + CodeMender security/quality assessments on your default workspace |
| `stitch-loop/audit/<workspace-slug>` | Read or trigger security/quality audit on a specific workspace |

> **Note**: `stitch-loop/coder/*` drives asynchronous cloud VM coding tasks (typically 2–6 minutes, opening GitHub PRs). Use it as a dedicated async cloud-coding model rather than placing it in a low-latency local chat routing group.

## Install

```bash
# From GitHub (macOS / Linux / Windows)
magpie plugin add github:xiahuaaaa/magpie-plugin-stitch-loop

# Or from a local checkout
magpie plugin add /path/to/magpie-plugin-stitch-loop
```

## Sign In

```bash
magpie plugin login stitch-loop
```

Three cross-platform sign-in methods are supported:
1. **Local Stitch CLI credentials** (`~/.stitch/credentials.json`, recommended if you already ran `npx @google/stitch login`)
2. **Browser sign-in via `@google/stitch`** (runs in an isolated temporary `STITCH_CONFIG_DIR` so you can add multiple Google accounts without overwriting `~/.stitch`)
3. **Manual Token / `credentials.json` paste** (for headless Linux / SSH machines)

## Options

Configure via `magpie plugin options stitch-loop '{...}'`:

```json
{
  "defaultWorkspace": "match-land",
  "pollIntervalMs": 4000,
  "taskTimeoutMs": 900000,
  "showActivityReasoning": true,
  "sessionReuse": true,
  "sessionTtlMs": 86400000,
  "stitchConfigDir": ""
}
```

## Development & Tests

```bash
bun test
```

## Publishing to Magpie Community Index

1. Push this repository to GitHub (public repo).
2. Add the GitHub repository topic **`magpie-plugin`**.
3. Magpie's ecosystem index automatically discovers repositories tagged `magpie-plugin` within minutes.
