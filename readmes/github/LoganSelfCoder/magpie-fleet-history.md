<p align="center"><img src="page/card.svg" width="96" alt=""></p>

# Fleet Usage History

A [magpie](https://usemagpie.ai) plugin that keeps **every computer's per-call usage forever**, past magpie's 90-day sync window, and shows all your computers on one dashboard.

[![npm](https://img.shields.io/npm/v/magpie-fleet-history?style=flat-square)](https://www.npmjs.com/package/magpie-fleet-history) ![license MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square) ![magpie plugin](https://img.shields.io/badge/magpie-plugin-555?style=flat-square) ![macOS](https://img.shields.io/badge/macOS-000?style=flat-square&logo=apple) ![Windows](https://img.shields.io/badge/Windows-0078D4?style=flat-square) ![Linux](https://img.shields.io/badge/Linux-FCC624?style=flat-square&logo=linux&logoColor=black) ![Docker](https://img.shields.io/badge/Docker-2496ED?style=flat-square&logo=docker&logoColor=white)

[Quick start](#quick-start) · [Credentials](#credentials) · [The dashboard](#the-dashboard) · [FAQ](#faq) · [简体中文](https://github.com/logan0001ai-glitch/magpie-fleet-history/blob/main/README.zh-CN.md)

## What it does

- **Keeps everything**: magpie's cross-computer sync keeps about 90 days. This plugin saves every call, back to each computer's first one, in **your own private** GitHub repo, and adds new calls every 10 minutes.
- **One dashboard for all computers**: Overview, Requests and Sessions tabs, like magpie's own usage page, with a year-long daily heatmap and breakdowns by computer, agent, model and provider. Ranges run from Today to All time, or pick your own dates.
- **Counts each call once**: a call that was synced or forwarded through a gateway leaves several copies; they are merged into one call, credited to the computer that made it.
- **Flags silent computers**: a computer that hasn't reported for 6 hours is marked on the page.
- **Your data stays yours**: it lives only in your repo, with no third-party server. The token is kept in a file in the plugin's data dir, not in magpie's options, and is redacted from logs and the page.

Useful on a single computer too: set it to "both" and its history no longer drops off after 90 days.

## Quick start

1. **Install it on every computer**: in magpie, open Plugins → Discover, search for "Fleet Usage History" and click Install. Or run `magpie plugin add magpie-fleet-history`.
2. **Make a repo and a token**: create a **private** GitHub repo (empty is fine) and a fine-grained token with *Contents: read and write* on that repo only. Paste it on each computer's setup screen (see [Credentials](#credentials)).
3. **Pick a role on the page**: open "Fleet Usage History" in magpie's sidebar. The first time, it shows a setup screen.
   - The computer you look at the stats on: tick both, "Upload this machine's usage to the archive repo" and "Show every machine's usage here".
   - Every other computer: tick only "Upload this machine's usage to the archive repo".
   - Give each the same archive repo (`owner/name`), and a friendly name if you like. Paste the token under **GitHub token**. After saving, the next screen says whether the token was found.

The first upload backfills that computer's full history, and data shows on the dashboard within minutes. **Settings** on the page brings the setup screen back to switch roles at any time.

## Roles

- **reporter** (every computer): reads this computer's own ledger (`/v1/magpie/usage/requests?computer=this`, back to its first call) and commits the raw rows to the private repo as one JSONL file per day: `archive/<computerId>/<YYYY>/<YYYY-MM-DD>.jsonl`, plus `archive/<computerId>/meta.json`.
- **aggregator** (the computer you view the stats on): imports the repo (only files that changed) and its own local feed (its own calls plus what magpie's sync brought in) into SQLite, deduplicates, and serves the dashboard.

A computer can be `both`. Each role switch is logged and kept in `role.json` in the data dir.

## Credentials

Create a fine-grained PAT with only *Contents: read and write* on the archive repo (read-only is enough for a computer that only views) and paste it under **GitHub token** on the plugin's setup screen (⚙ Settings). magpie stores plugin options in plain text, so the token only passes through them: the plugin moves it into `credentials.json` in its data dir as it starts, and the setup screen saves the options again without it. You can also write the file yourself:

```json
{ "githubToken": "<token>" }
```

| System | Data dir |
|---|---|
| macOS / Linux | `~/.local/share/magpie-fleet-history` (under `$XDG_DATA_HOME` if set) |
| Windows | `%LOCALAPPDATA%\magpie-fleet-history` |

`$MAGPIE_FLEET_HISTORY_DATA_DIR` or the `dataDir` option moves the data dir, and the token can come from `$MAGPIE_FLEET_HISTORY_GITHUB_TOKEN` instead. On macOS/Linux, `chmod 600` the file. The plugin's page shows whether the token was found and where the file belongs.

## The dashboard

- **Overview**: an upload map at the top (each computer → the repo → this archive; a magpie flies along wires that are uploading right now), then totals, cost per day, a daily heatmap for the last 53 weeks (tokens, requests or cost), and breakdowns by computer, agent, model and provider. Each computer shows its first and last call and last upload, with a `STALE` badge after `staleHours` without one.
- **Requests**: every call, newest first, with latency, first-token time and status. Show only failures, search by model, provider, agent or session, and see each model's speed.
- **Sessions**: calls grouped by session id, sortable by tokens, cost, calls or recency. Click a session for all its requests.

Computer, agent and model filters apply to all three tabs. Hover, tap or long-press a bar or heatmap day for its details. On a phone the tabs sit on top and requests and sessions become cards. The language follows magpie's, or pin English, 简体中文 or 繁體中文 on the setup screen.

## FAQ

**Is a call counted more than once?** No. One call can have up to three rows: the origin computer's own, magpie's synced copy, and a copy logged by a gateway that forwarded it (`via` set). Calls are keyed by `response_id`, then `rid`, then a signature of the origin row. The Diagnostics line at the bottom of the page shows raw rows vs. distinct calls.

**Whose is a call forwarded through a gateway?** The computer that made it. Each reporter publishes its host name in its `meta.json`, so the aggregator matches forwarded calls without setup (a match on `deviceName` also works, and a `.local` suffix is ignored). `hostAliases` on the aggregator (e.g. `{"client-host": "Mac"}`) maps any host that still doesn't match. Hosts that match no computer, typically other people using your gateway, are listed under **Colleagues**.

**Can I run it without GitHub?** Without `repo`, a reporter keeps a local copy only (`reporter.db`) and an aggregator shows only its local feed.

**What is in the repo?** Raw usage rows: models, token counts, cost, timings and ids. **Keep the repo private.** Files are never deleted, a day's file is rewritten only when its content changed, and commits are batched (≤100 files / 25 MB each) and retried if the branch moved.

**Where do computer names come from?** magpie's `usage-computer.json` in its config dir (read only). If it's missing, the plugin creates a random id once and saves it in its data dir. `deviceName` overrides the display name.

| Data dir file | What |
|---|---|
| `reporter.db` | this computer's own rows, the feed cursor, which days still need pushing |
| `archive.db` | aggregator store (raw rows per source, deduplicated calls) |
| `plugin.log` | run log (rotates at 1 MB, tokens redacted) |

## Options by hand

Instead of the setup screen, the options can be set in magpie directly (placeholders shown):

```json
{
  "role": "reporter",
  "repo": "<owner>/<private-archive-repo>",
  "branch": "main",
  "prefix": "archive",
  "deviceName": "<optional display name>",
  "intervalMinutes": 10,
  "staleHours": 6,
  "port": 18795,
  "timeZone": "<optional IANA zone for day buckets, e.g. America/New_York>",
  "language": "<optional: en | zh | zh-TW; empty follows magpie>",
  "hostAliases": { "<client host name>": "<deviceName>" }
}
```

On the aggregator use `"role": "aggregator"` (or `"both"`).

## How the page works

The page runs in a sandboxed frame, often behind an access proxy (e.g. Cloudflare Access), so `fetch()`/XHR and module scripts can't be relied on:

- The launcher (`page/boot.js`, a classic script) navigates the frame to the plugin's own service (`window.magpie.service`, on `127.0.0.1:<port>`; it refuses any other Host header).
- The service renders a complete HTML page: inline CSS and SVG charts. Ranges, filters and "Sync now" are plain links with query parameters, so everything works without script.
- One small inline script (`src/nav.mjs`, allowed by its hash in the page's CSP; no fetch, storage or history API) only polishes switching:
  - The page comes back at the same scroll position.
  - While the next page loads, the content turns into skeleton cards with magpie's bird hopping on them. The bird follows magpie's "no loading bird" and "reduce motion" settings (and the system's reduced motion).
  - It submits the search and date forms by building the link, since magpie for Windows drops real form submissions in the sandbox.

No npm dependencies: only Bun and Node built-ins (`bun:sqlite`, `fetch`, `node:*`).

## Development

Contributions go through pull requests; see [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

```sh
bun test   # in-process mocks of the usage feed and the GitHub Git Data API; no network
```

## Credits and license

Plugin layout and the page-launcher approach were informed by the MIT-licensed community plugin *magpie-multi-usage* by haoyuqi. MIT licensed.
