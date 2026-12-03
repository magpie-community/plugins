<p align="center"><img src="page/card.svg" width="96" alt=""></p>

<h1 align="center">magpie-fleet-history</h1>

<p align="center">A <a href="https://usemagpie.ai">magpie</a> plugin that keeps <b>every machine's per-call usage forever</b> and shows it on one dashboard.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/magpie-fleet-history"><img alt="npm" src="https://img.shields.io/npm/v/magpie-fleet-history?style=flat-square"></a>
  <img alt="license MIT" src="https://img.shields.io/badge/license-MIT-green?style=flat-square">
  <img alt="magpie plugin" src="https://img.shields.io/badge/magpie-plugin-555?style=flat-square">
  <img alt="runtime Bun" src="https://img.shields.io/badge/runtime-Bun-f9f1e1?style=flat-square&logo=bun&logoColor=black">
  <br>
  <img alt="macOS" src="https://img.shields.io/badge/macOS-000?style=flat-square&logo=apple">
  <img alt="Windows" src="https://img.shields.io/badge/Windows-0078D4?style=flat-square">
  <img alt="Linux" src="https://img.shields.io/badge/Linux-FCC624?style=flat-square&logo=linux&logoColor=black">
  <img alt="Docker" src="https://img.shields.io/badge/Docker-2496ED?style=flat-square&logo=docker&logoColor=white">
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#credentials">Credentials</a> ·
  <a href="#the-page">The page</a> ·
  <a href="#how-duplicates-are-handled">Dedup</a> ·
  <a href="#development">Development</a> ·
  <b>English</b> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

## Why

magpie's cross-machine usage sync keeps about 90 days. Each machine still holds its own full ledger locally, but nothing collects those ledgers in one place for the long term. This plugin does that:

- **reporter** (every machine): reads this machine's own ledger (`/v1/magpie/usage/requests?computer=this`, all the way back to its first call) and commits the raw rows to a **private** GitHub repo as one JSONL file per UTC day: `archive/<computerId>/<YYYY>/<YYYY-MM-DD>.jsonl`, plus `archive/<computerId>/meta.json`. The first run backfills the full history.
- **aggregator** (usually the server whose web UI you use): imports the archive repo (only blobs that changed) and its own local feed (its own calls plus what magpie's sync brought in) into SQLite, deduplicates, and serves the dashboard page.

A machine can run `"role": "both"`.

The first time the plugin's page opens on a machine with no repo set, it shows a setup screen: tick whether this machine uploads its usage, shows every machine's usage, or both, and fill in the repo, name and time zone. **Settings** on the page brings the screen back, so the role can be switched any time. Each switch is logged and kept in `role.json` in the data dir. The GitHub token is never entered on the page (options are stored in plain text); see [Credentials](#credentials). Setting the options by hand, as below, still works.

## How duplicates are handled

One real call can appear up to three times: the origin machine's row, magpie's synced copy, and a copy logged by a gateway that forwarded the call (`via` set). Row ids differ across machines, so calls are keyed by `response_id`, then `rid`, then a signature of the origin row. A forwarded copy is credited to the origin machine. Copies with no key at all are not counted. The Diagnostics line on the page shows raw rows vs. distinct calls.

## Install

```sh
git clone <this repo> magpie-fleet-history
magpie plugin add ./magpie-fleet-history
```

Then set the plugin options in magpie (placeholders shown):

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

The dashboard's ranges are Today (from local midnight in `timeZone`, hourly chart), 24 h, 7 / 30 / 90 days, 1 year, All, and a Custom from–to date range. Its language follows magpie's unless `language` pins one (also settable on the setup screen).

The page has three tabs, like magpie's own usage page: **Overview** (totals, cost chart, a daily usage heatmap for the last 53 weeks (tokens, requests or cost), and breakdowns by machine, agent, model and provider), **Requests** (the same heatmap, then every call, newest first, with latency, first-token time and status; search by model, provider, agent or session; per-model speed) and **Sessions** (calls grouped by session id, sortable by tokens, cost, calls or recency). Machine, agent and model filters apply to all three; the range starts at Today. Hover, tap or long-press a chart bar or heatmap day to see its details. Pages are cached until the archive changes and the other tabs are rendered in the background, so switching tabs is instant. On a phone the tabs sit on top, ranges collapse into a menu and request and session rows become cards.

Calls forwarded through a magpie gateway carry the client's host name. Each reporter publishes its own host name in its `meta.json`, so the aggregator counts a forwarded call under the machine it came from without any setup (a match on `deviceName` also works, and a `.local` suffix is ignored). `hostAliases` (aggregator only) maps any remaining host name to a `deviceName`. Hosts that match no machine, typically other people using your gateway, are listed separately under **Colleagues**.

### Credentials

The GitHub token is **never** an option. Create a fine-grained PAT that only has *Contents: read and write* on the archive repo (read-only is enough for an aggregator-only machine). Put it in the plugin's data dir as `credentials.json`:

```json
{ "githubToken": "<token>" }
```

Data dir: `$MAGPIE_FLEET_HISTORY_DATA_DIR`, else the `dataDir` option, else `~/.local/share/magpie-fleet-history` (`$XDG_DATA_HOME` respected), or `%LOCALAPPDATA%\magpie-fleet-history` on Windows. On POSIX, `chmod 600` the file. The token can also come from `MAGPIE_FLEET_HISTORY_GITHUB_TOKEN`. Tokens are redacted from logs, errors and the page.

Without `repo`, a reporter just keeps a local copy (`reporter.db`) and an aggregator shows only its local feed.

## The page

The page runs in a sandboxed frame, often behind an access proxy, so `fetch()`/XHR and module scripts can't be relied on. The launcher (`page/boot.js`, a classic script) navigates the frame to the plugin's own service (`window.magpie.service`, on `127.0.0.1:<port>`). The service renders a complete HTML page on the server: inline CSS, inline SVG chart, and **no scripts at all**. Range, machine and model filters, and "Sync now", are plain links with query parameters. The service binds to `127.0.0.1` only and refuses any other Host header.

It shows totals, cost per day, a per-machine table (first and last call, last report, a `STALE` badge when a reporter hasn't pushed for `staleHours`), breakdowns by model and by provider, and dedup diagnostics.

## Files written

| Where | What |
|---|---|
| data dir `reporter.db` | this machine's own rows, the feed cursor, which days still need pushing |
| data dir `archive.db` | aggregator store (raw rows per source, deduplicated calls) |
| data dir `plugin.log` | run log (rotates at 1 MB, tokens redacted) |
| archive repo | raw usage rows (models, token counts, cost, timings, ids). **Keep the repo private.** |

Files in the repo are never deleted. A day file is rewritten only when its content changed. Commits are batched (≤100 files / 25 MB each) and retried if the branch moved.

## Identity

The computer id and name come from magpie's `usage-computer.json` in its config dir (read only). If that file is missing, the plugin creates a random id once and saves it in its data dir. `deviceName` overrides the display name.

## Development

Contributions go through pull requests; see [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).


```sh
bun test     # uses in-process mocks of the usage feed and the GitHub Git Data API
```

No npm dependencies. Only Bun and Node built-ins (`bun:sqlite`, `fetch`, `node:*`).

## Credits

Plugin layout and the page-launcher approach were informed by the MIT-licensed community plugin *magpie-multi-usage* by haoyuqi.

## License

MIT
