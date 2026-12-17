# Day Card Filters

**English** · [简体中文](./README.zh-CN.md)

Turn your Magpie usage into a receipt you can copy or save as a PNG. Filter requests by provider, model, or agent to see where your money and tokens went.

![Day Card Filters showing a sample receipt for Codex requests through Example API](filters-preview.png)

## Install

In Magpie, open **Plugins → Discover** and search for **Day Card Filters**, or install it from GitHub.

```sh
magpie plugin add github:Memory455/magpie-page-day-card-filters
```

Open **Plugins → Day Card Filters** in the sidebar. Magpie starts the plugin's local service automatically. Tested with Magpie 0.1.6631.

## Create a receipt

1. Choose **Day**, **Week**, **Month**, or **All**. Week and Month cover the 7 or 30 days ending on the selected date.
2. Open **Filters** to combine the fields from **Usage → Requests**. Filter by agent, provider, model, account, purpose, computer, gateway key, source, or status. Selecting a model clears the keyword search and vice versa.
3. Review costs by agent and model. Filtered receipts show the provider alongside each model so you can compare the same model across providers.
4. Choose a background, zoom in to inspect the receipt, then select **Copy image** or **Save PNG**. The image marks filtered results and omits account names, gateway key names, and search terms.

Changing the date or period keeps your filters. Select **Clear filters** to see all requests again.

### How to read the numbers

The **Failed** filter includes requests with at least one failed attempt. **Retried** counts those that eventually succeeded. **Errors** counts only requests that ultimately failed.

Filtered receipts omit the usage streak and comparison with the historical daily average. When the gateway provides daily totals, weekly, monthly, and all-time receipts show active days and average cost per active day.

## Refresh and caching

Click **Refresh usage** next to **Today**, change the date or period, or return to the plugin to get fresh data. The page never polls in the background. A new page starts with all requests. If Magpie keeps the page open, your filters stay in place when you return.

The first time you open **Filters**, the plugin reads up to 500 records at a time. Large histories can take a few seconds. Viewing the original receipt skips this step.

| Panel status | What happens when you change filters |
| --- | --- |
| **Filtering locally** | The page recalculates totals without querying the gateway. Keyword searches use the local service's in-memory index. |
| **Using gateway queries** | The plugin queries the gateway for new combinations and caches the last 12 results. |

The plugin switches to gateway queries if the period exceeds 50,000 records, a page is incomplete, or the totals fail verification. If the gateway is busy or rate-limited, the plugin retries once after a short wait when possible.

If a filtered query fails, the plugin hides the previous receipt and pauses export. Select **Retry** or **Clear filters** to recover.

## Local data and privacy

The plugin's Bun service listens on `127.0.0.1:3495` by default. Use the `port` option to change the port. Magpie Web uses its existing proxy.

When Magpie reloads plugins, two hosts can briefly overlap. The new host checks for Day Card Filters, uses the existing service, then takes over the same port when it becomes available. If a different application is listening there, choose an unused port in the plugin options.

Magpie's `usage:day` supplies the original receipt, date range, and display settings. The service reads `GET /v1/magpie/usage/requests` from the local gateway and sends only grouped totals and filter choices to the page.

The plugin keeps usage data in memory and sends no telemetry. The service retains up to four search indexes. Each expires after 30 minutes of inactivity.

Request dates follow the gateway's usage time zone. If you use Magpie Web from another time zone, set the time zone in Magpie's usage settings to align day boundaries.

## Development

Run `magpie plugin add .` from the repository root to load a local checkout. Disable the GitHub installation first if both copies use the same port.

The tests use synthetic records. The service and browser tests need permission to listen on localhost. The browser test also needs Chromium.

```sh
npm test
npm run test:service
bun test ./day-card.test.mjs
npm install --ignore-scripts
npm run test:browser
```

Set `CHROMIUM` to the Chromium executable and `DAY_CARD_PLAYWRIGHT` to an existing `playwright-core` installation if needed.

## Credits

This independently maintained plugin builds on [Day card 0.3.8 by magpie-community](https://github.com/magpie-community/plugins/tree/6390850771bcac7a8afc300cb2bca93d052ca516/packages/day-card). The receipt design draws inspiration from [nowdex](https://nowdex.app).

See the [MIT license](LICENSE), [attribution notice](NOTICE), and [font license](page/fonts.LICENSE.txt).
