# Routing Analytics

A read-only dashboard for rule-based routing groups in Magpie Web. See which model actually served the request, how often the first three rules matched, and where unmatched turns went.

## Install

1. Open **Plugins → Discover → Pages** in Magpie Web.
2. Search for **Routing Analytics** by **josephcy95**. Check the source and the unreviewed plugin notice, then choose **Install**.
3. Open **Routing Analytics** in the sidebar. The page needs a Magpie Web version that supports page services.

Magpie discovers the public repository through the [magpie-plugin topic](https://usemagpie.ai/docs/plugins). No build, npm login, API key, extra container, or published port is needed.

## Reading the dashboard

Choose a group and date range. Leave Gateway key on **All** for an overall view. Select one or more names to narrow it down. Choices inside a filter are combined with OR. Different filters use AND. **Refresh logs** reloads the history and clears the filters. For a classifier that moved between providers, select both recorded names.

- **New decisions** counts initial rule decisions. It excludes held follow-ups, mid-turn reevaluations and requests waiting for a new turn. The model shown is the served model on that first request. A turn can still be retried or canceled.
- **Requests** includes subsequent calls. Each routing log record counts once, even with multiple provider attempts.
- **Tokens** sums the gateway's recorded token field. Missing counts contribute zero.
- **Rules 1–3** is the share of the current selection hitting any of those rules. Leave the rule filter on All to see their share of the whole group.
- **Unmatched** means the gateway recorded rule zero. The gateway can still serve the request through the group's default order. The detail panel always counts new decisions. Compare confidence against any cutoff without changing the gateway. Missing scores and classifier errors are reported separately. Tentative choices are positions in the recorded intent list, which can differ from rule numbers.

A key shared by several people appears as one key. Key names use the last observed label in loaded history. Held calls without a recorded classifier inherit the preceding decision when group, key, conversation and turn agree. Unknowns stay separate. Rule numbers reflect the configuration at the time of each request. Use a date range that avoids mixing rule revisions.

## Data and access

The plugin reads the latest 30 available daily routing files (`routing/YYYY-MM-DD.jsonl` and gzip archives) from Magpie's configuration directory when opened or refreshed. Only records with a group and a numbered rule are included. The page warns about unreadable files, broken lines, or partial results at the scan limit of 256 MiB of uncompressed line data or 150,000 rule-bearing records.

The host component runs with the plugin process's file access. It parses logs in memory and embeds aggregate counts and display labels in the dashboard. It does not send prompts, messages, raw key IDs, or conversation identifiers to the page. There are no external requests, telemetry, or writes to gateway settings. Anyone with access to the dashboard can see all key labels and usage across groups.

Magpie Web proxies the loopback-only page service (default port 45491). Other processes on that same host or container can also access the report. Keep the service private. The plugin targets Web only.

## Development

The entry point and all assets are committed. Run the focused reader test with `node --test test/report.test.js` or `bun test test/report.test.js`. It uses synthetic logs.
