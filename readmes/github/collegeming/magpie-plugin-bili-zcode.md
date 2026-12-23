# magpie-plugin-bili-zcode

A magpie page/service plugin that keeps billion-context (`bili`) running on
`127.0.0.1:8787` and keeps ZCode's provider stores pointing through its
`/bili/` prefix.

It replaces the earlier hand-rolled setup:

- ~~`BillionContextProxy` scheduled task~~ — both tasks are now disabled; the
  plugin owns bili's lifecycle.
- ~~`BillionContextWatchdog` scheduled task~~ — the plugin's tick restarts a
  dead bili and kills one that has been unhealthy for six minutes.
- ~~`reapply-bili-prefix.mjs` SessionStart hook~~ — removed; the plugin
  re-applies the provider stores on every tick.
- ~~ZCode bili MCP server~~ — removed; requests run in bili's **wire mode**.

The plugin runs its supervisor inside magpie's plugin host. It does not depend
on magpie's own billion-context detection; it locates `billion-context`'s
`node.exe + dist/index.js` directly (or the local `bili.cmd` shim).

## Install

```text
magpie plugin add github:collegeming/magpie-plugin-bili-zcode
```

Then enable it under **Plugins** in magpie. Its page appears there as
**bili for ZCode**; the page redirects to the local service at
`http://127.0.0.1:3418/`.

Requirements: Windows (the plugin uses WMI / PowerShell to detach bili from
magpie's job object), ZCode Desktop, and `billion-context` installed under a
Node 20+ (Node 24 recommended, for the built-in `node:sqlite`). The plugin
finds `billion-context` by scanning `%LOCALAPPDATA%\mise\installs\node\*`,
then `%APPDATA%\npm`, then `~\.local\bili-shim\bili.cmd`; set `biliNode` and
`biliEntry` in the plugin options if yours lives elsewhere.

## What it does

Every `pollMs` (default 15s):

1. checks `http://127.0.0.1:8787/__bili/health` for `{"ok":true}`;
2. if bili is down, launches it through WMI `Win32_Process.Create` (so a
   magpie plugin-host restart does not kill it) and waits up to 20s; a direct
   detached spawn is the fallback when WMI is unavailable;
3. if bili listens but health does not answer for six minutes, kills that pid
   and restarts (bili's own event-loop watchdog gives up at 300s);
4. patches `~/.zcode/v2/config.json` and
   `~/.zcode/v2/provider_config.json`:
   - every loopback provider (`localhost`, `127.0.0.1`, `[::1]`) gets its
     base URL wrapped as `http://127.0.0.1:8787/bili/<original>`;
   - `x-bili-plugin` is **removed** from those providers, because that header
     switches bili into plugin mode and suppresses wire-tool injection;
5. writes a status + log under `~/.local/state/magpie-bili-zcode/`.

The provider patch is idempotent: an existing `/bili/` URL is left alone, a
direct loopback URL is wrapped once, and a provider already pointing at
`127.0.0.1:8787` (without `/bili/`) is not wrapped into a loop. Backups of the
first seen store are kept under `backups/`.

## Provider discovery

Three providers have fixed labels and are always covered:

```text
72a465f3-d907-47d1-891e-2f605f948d79   CPA
c1b6f732-024d-5847-a2ed-1d333ef1f971   CPA-Free
magpie                                 magpie
```

Everything else is discovered by base URL: any provider whose current base
URL is loopback is wrapped automatically. That covers, for example,
`new-api` at `http://localhost:13100/v1`, which the hardcoded list used to
miss. Remote providers (HTTPS) are untouched.

The page lists every covered provider with a `经 bili` / `自动接管` / `直连`
badge and the exact base URL currently written.

## Wire mode

There is no MCP server. bili injects its own tool definitions into the
outgoing request body; when the model calls `mcp__bili__compress` (or
`decompress`, `search_context`, `acp_status`, `acp_cache`,
`acp_read_original_image`) bili answers that call inside the proxy. ZCode's
own tool list does not show them.

Consequences:

- No MCP process means no per-session provider-config rollback, so there is no
  more 15-second tug-of-war.
- Compression is driven by bili's own preflight / nudge cadence
  (`nudgeGrowthTokens`, default 70000). The plugin page can force a fold for
  one session (see below); ZCode's own UI cannot.
- ZCode's context meter still shows the provider-reported `input + output`
  tokens, i.e. the size of the compressed wire request — not the size of the
  local transcript. It drops after a fold, on the next response.

## Session panel and manual compression

The page's **最近会话** card lists the ten most recent ZCode sessions bili has
seen, newest first, with:

- a context bar showing `contextTokens / contextLimit` and the percentage;
- the context source (`usage` from the upstream reply, or bili's `estimate`);
- how many blocks have been folded, and whether the session is `live`;
- the compressible ranges bili currently sees, e.g. `8 段 · 12.0 万`.

A session is marked **建议压缩** when its `contextTokens` reaches
`warnContextTokens` (default 350000) *and* `contextTokens` is still below the
model window — i.e. big enough to matter but not yet at the limit bili or
ZCode will act on by itself.

Each row has a **压缩** button. It posts the session id to `/api/compress`;
the plugin reads `compressibleRanges` from
`GET /__bili/plugin/status?conversationId=<id>` and sends
`{"conversationId", "tool": "compress", "args": {"content": "[{startId, endId}]"}}`
to `POST /__bili/plugin/tool`. This requires bili's **external summary
model**: the plugin checks `compress.externalSummary`; if it is missing it
writes (after a backup) a `providers.magpie` entry pointing at magpie's
gateway (`http://127.0.0.1:3425/v1`), targets `magpie/<summaryModel>`, and a
local token into `<config>.summary-credentials.json`. The summary request then
goes to magpie's gateway, so the main ZCode model only has to pick ranges.

If a session has no compressible ranges (`无可压段`), the button is disabled.

Related endpoints:

```text
GET  /api/sessions[?refresh=1]   snapshot of sessions + summary-model state
POST /api/compress               {"sessionId": "<uuid>"} → fold that session
```

## Options

Set with `magpie plugin options magpie-plugin-bili-zcode '<json>'`:

```json
{
  "servicePort": 3418,
  "biliPort": 8787,
  "pollMs": 15000,
  "patchZCode": true,
  "autoProviders": true,
  "excludeProviders": [],
  "providers": [],
  "warnContextTokens": 350000,
  "maxSessions": 10,
  "magpieGateway": "http://127.0.0.1:3425",
  "summaryModel": "auto/deepseek-v4.1-flash",
  "biliNode": "C:\\Users\\colle\\AppData\\Local\\mise\\installs\\node\\24.24.0\\node.exe",
  "biliEntry": "C:\\Users\\colle\\AppData\\Local\\mise\\installs\\node\\24.24.0\\node_modules\\billion-context\\dist\\index.js"
}
```

- `autoProviders` (default `true`): wrap every loopback provider.
- `excludeProviders`: provider ids to leave alone, e.g.
  `["0ae0b452-1a6f-407c-9d4a-f9cfea668e67"]`.
- `providers`: extra `{id, label, direct}` entries, or bare id strings, when a
  provider is not loopback but should still go through bili.
- `patchZCode` (default `true`): set `false` to stop rewriting the stores.
- `warnContextTokens` (default `350000`): context size above which a session
  with compressible ranges is marked **建议压缩**.
- `maxSessions` (default `10`): how many recent ZCode sessions the panel lists.
- `magpieGateway` (default `http://127.0.0.1:3425`): gateway used to write the
  `providers.magpie` summary recipe when enabling `externalSummary`.
- `summaryModel` (default `auto/deepseek-v4.1-flash`): model named in
  `providers.magpie.models` and `compress.externalSummary.targets`.
- `biliNode` / `biliEntry` are optional; without them the plugin scans
  `%LOCALAPPDATA%\mise\installs\node\*` and then falls back to
  `~/.local/bili-shim/bili.cmd`.

## Limits

- It cannot add a ZCode row to magpie's built-in `billion-context` card; that
  list is hardcoded in `biliLanes` / `biliURLLanes`.
- It changes provider configs for new ZCode sessions; a session that already
  cached a base URL needs ZCode restarted or a new session.
- bili is launched outside the plugin's process tree, so it can outlive magpie.
  The page's Stop button only kills a bili this plugin started; after a plugin
  restart it reports `startedByPlugin: false` and refuses to kill.
- The plugin host is part of magpie. If magpie is not running, nothing
  supervises bili; start magpie first.
- A fold changes the prompt prefix, so the next request may miss the cache
  once (`[cache-seam]` in bili's log). Savings and that one-time cost have to
  be read together.
