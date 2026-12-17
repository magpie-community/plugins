# Day Card Filters · 每日用量卡筛选版

A Magpie page that turns a day, a week, a month or all of your usage into a receipt you can copy or save as a PNG. Filter it using the same request fields as **Usage → Requests**.

基于 [Magpie 社区的 Day card 0.3.8](https://github.com/magpie-community/plugins/tree/6390850771bcac7a8afc300cb2bca93d052ca516/packages/day-card)，保留背景、日期、缩放和 PNG 导出，新增「用量 → 请求」风格的组合筛选。

![The filter panel and a receipt with sample usage](filters-preview.png)

## Install · 安装

Open **Plugins → Discover** in Magpie and search for **Day Card Filters**, or install from GitHub.

```sh
magpie plugin add github:Memory455/magpie-page-day-card-filters
```

安装后，在 Magpie 侧栏打开「插件 → 每日用量卡 · 筛选」。点「筛选」选择条件，点「清空筛选」恢复完整账单。已在 Magpie 0.1.6631 上测试。Magpie 会自动启动插件的本地服务。

## Request filters · 筛选条件

- Agent, provider, model, account, purpose, computer, gateway key, source, status and keyword.
- Combine conditions and carry them across dates and ranges. The model and keyword fields are mutually exclusive, as they are in Magpie's request page. Reopening the plugin starts with all requests.
- The receipt recalculates cost, requests, errors and tokens using Magpie's ledger. The PNG marks the result as filtered and leaves account names, gateway key names and search text out of the image.
- 「失败」包含至少一次尝试失败的请求。「错误」只统计最终失败。「重试成功」包含重试后获得回复的请求。
- 筛选后的卡片省略连续使用天数和历史日均对比。网关返回逐日统计时，周、月和累计卡片会显示活跃天数及活跃日均。

## Local data · 本地数据

The plugin's Bun host serves the page on loopback, port `3495` by default. The `port` plugin option can change this. Magpie Web serves the page through its existing proxy. The service reads the local gateway's `GET /v1/magpie/usage/requests` and sends only aggregates and filter choices to the page. Magpie's `usage:day` read provides the unfiltered receipt, date range, and display settings. There is no separate telemetry or upload.

请求日期使用本机网关的用量时区。通过 Magpie Web 跨时区查看时，可在 Magpie 的用量设置中指定时区，使两边的日期划分一致。筛选查询失败时会隐藏旧卡片并暂停导出，重试或清空条件即可恢复。

## Development · 开发

Install the checked-out folder using `magpie plugin add .` from the repository root. Stop the GitHub copy first if both use the same local port. The included tests use synthetic usage records.

```sh
node test/usage.test.mjs
bun test ./day-card.test.mjs
npm install --ignore-scripts
npm run test:browser
```

The browser test uses Chromium. Set `CHROMIUM` to its executable path and `DAY_CARD_PLAYWRIGHT` to an existing `playwright-core` install if needed. Run the browser test where localhost listening is allowed.

## Credits · 来源

[Day card by magpie-community](https://github.com/magpie-community/plugins/tree/main/packages/day-card) is MIT-licensed. Its receipt design follows [nowdex](https://nowdex.app). See [LICENSE](LICENSE), [NOTICE](NOTICE) and the [font license](page/fonts.LICENSE.txt). This repository is maintained independently.
