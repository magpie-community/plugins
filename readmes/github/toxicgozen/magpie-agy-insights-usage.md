# magpie-agy-insights-usage

English | [简体中文](./README.zh-CN.md)

A minimal, read-only Magpie plugin that displays Google Antigravity (`agy`) quota usage directly in **Insights → Usage → Overview**.

All Google Antigravity Terms of Service safeguards are hardcoded in code. See [COMPLIANCE.md](./COMPLIANCE.md) for the exact rules and official Terms links.

## Features

- **Native Overview Card**: Renders directly in Magpie's Overview with progress bars, used/remaining toggle, reset countdown, pace estimate, and remaining-quota trend chart.
- **Hardcoded Compliance**:
  - Executes only the unmodified official `agy usage --json` CLI (`shell: false`).
  - Zero credential access, zero model exposure (`models: {}`), zero inference proxying (`loader: () => ({})`).
  - Hard 120-second minimum refresh floor, in-flight request deduplication, and exponential backoff on failure (up to 10 minutes).
- **Zero Dependencies**: Built exclusively with Node.js built-in modules.

## Prerequisites

The official `agy` CLI is installed and signed in, and the following command returns JSON:

```bash
agy usage --json
```

## Install

1. Add the plugin from GitHub (or search `magpie-agy-insights-usage` under **Plugins → Discover → Unofficial (GitHub)** in Magpie):

   ```bash
   magpie plugin add github:toxicgozen/magpie-agy-insights-usage
   ```

2. Activate the read-only local slot once:

   ```bash
   magpie plugin login agy-usage
   ```

   Or in Magpie desktop: **Models → Providers → Antigravity → Connect local agy CLI**.

3. Open **Insights → Usage → Overview** to view the Antigravity card.

## Test

```bash
npm test
```

## License

MIT
