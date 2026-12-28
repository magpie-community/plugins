<p align="center" style="text-align: center;">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo.svg" width="96" height="96" alt="Fingerprint Lab">
  </picture>
</p>

<h1 align="center" style="text-align: center;">Magpie Fingerprint Lab</h1>

<h3 align="center" style="text-align: center;">Model fingerprinting for magpie providers and routing groups</h3>

<p align="center" style="text-align: center;">
  Compare model fingerprints from three number samples, and see every route's results on one board.
</p>

<p align="center" style="text-align: center;"><a href="https://www.npmjs.com/package/magpie-fingerprint-lab"><img src="https://img.shields.io/badge/npm-v0.1.6-8c9eff?labelColor=1f2328" alt="npm"></a> <a href="https://usemagpie.ai"><img src="https://img.shields.io/badge/magpie-%E2%89%A50.1.1340-8c9eff?labelColor=1f2328" alt="magpie"></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8c9eff?labelColor=1f2328" alt="license"></a></p>

<p align="center" style="text-align: center;"><a href="#quick-start"><b>Install</b></a> · <a href="#features">Preview</a> · <a href="#test-a-provider-or-a-routing-group">Start testing</a> · <a href="#capability-tests">Capability tests</a> · <a href="#reading-the-results">Reading results</a> · <a href="#privacy--usage">Privacy &amp; usage</a> · <b>English</b> · <a href="README_zh.md">简体中文</a></p>

<p align="center" style="text-align: center;">
  <img src="docs/images/en/detect.png" width="900" alt="Detect page: three samples are drawn in parallel and the number distribution takes shape live">
</p>

## Who it's for

Relays, aggregators and pools of API keys make models easy to get, and make it hard to say which model is really behind them. Fingerprint Lab is a [magpie](https://usemagpie.ai) page plugin built on the fingerprinting method of [lmfpd / lm-detector](https://github.com/Ikaleio/lm-detector). It checks whether the model a provider actually runs is the one it claims:

- **Test a provider or a routing group**: a routing group is tested member by member, so you can point to the route that is off.
- **See everything on one board**: the latest verdicts for every provider and model on a single grid.
- **History and trends**: every run is saved in full, so you can see when a model started to change.
- **Capability tests**: eight hands-on tests (tool calling, streaming, images, max output, long context and more) show whether a relay serves the full model.
- **Scheduled checks**: automatic checks at an interval, with random jitter, active hours and a daily cap.
- **Overrides**: pin a few settings for a provider or a family of models; they take precedence over presets.
- **Notifications**: send results to the desktop, the browser, a webhook, QQ, WeCom, DingTalk, Feishu or Telegram when a check finishes.
- **Route check**: detections through magpie's gateway check that every sample was answered by the provider, model and account under test, and give no verdict when one wasn't.
- **Auto-disable**: turn off the model (or the whole key or signed-in account) in magpie when confidence is low, and turn it back on once re-checks recover.

Detection only exchanges numbers and never touches your conversations. If you only use official APIs and never go through a relay, you probably won't need it most of the time.

## Quick start

**1 · Install**

Pick one:

```sh
magpie plugin add magpie-fingerprint-lab                       # from npm
magpie plugin add github:2010384626/magpie-fingerprint-lab     # from the GitHub repository
magpie plugin add <plugin folder>                              # from a local folder (unpacked zip / tgz)
```

<sub>Requires magpie ≥ 0.1.1340. The page service listens on `127.0.0.1:3497` by default; if the port is taken, change the `port` plugin option.</sub>

**2 · Open** Open "Fingerprint Lab" from the plugins section of magpie's sidebar, or click "Fingerprint" in a provider's context menu to open it with that provider as the target.

**3 · Test** Pick a provider and a model, or a routing group, and click "Start". Each round sends three prompts, and the verdict appears as soon as the three replies are sampled.

## Features

### Test a provider or a routing group

A target can be a **provider** in magpie plus a model (when a provider has several keys, you can choose one; for a subscription provider, you can choose an account), or a **routing group**: the plugin splits the group into its members and tests each one directly with the key the group assigns to it, giving each its own verdict. Add several targets to test them in one batch.

<table>
<tr>
<td width="50%"><img src="docs/images/en/group.png" alt="Testing a routing group: members are listed one by one and can be ticked for testing"></td>
<td width="50%"><img src="docs/images/en/result.png" alt="Result: claims gpt-6.2-sol, measured closer to gpt-6-luna"></td>
</tr>
</table>

The result shows the verdict, the measured top candidate, the confidence and the full candidate ranking. If a single sample fails or returns too few numbers, you can redraw it with a new prompt instead of rerunning the whole round. You can also turn on auto retry in "Settings › Runtime & storage" (off by default): when the upstream drops the stream, is overloaded, or returns 5xx or 429, the sample is drawn again, up to 3 times; auth, quota and timeout errors are not retried. The provider list and its order follow magpie, and you can also set your own order in the plugin.

#### Per-account detection

For a provider with several subscription accounts signed in to magpie (several ChatGPT accounts, for example), you can test account by account: pick one account, or "Each account once", and the request is pinned to that account through the magpie gateway. A checkup can tick the accounts to test, the board gives each tested account its own cell, and history and trends can be filtered by account. When one account behind a model is serving something else, it shows at a glance.

Detections through magpie's gateway also check the route: each sample is looked up by the route id in magpie's reply, to confirm it was really answered by the provider and model under test (and the chosen account, if any). If any sample doesn't match (moved to another account or a fallback model, say), the run is marked "Failed" and its board cell is tagged "Route mismatch"; the fingerprint result it would have had is shown under the result for reference, and it never triggers auto-disable. With an older magpie that keeps no route records, only the provider and model in the reply headers are checked.

<img src="docs/images/en/accounts.png" width="900" alt="Per-account detection: one model tested once on each of 5 accounts, 1 mismatches">

### Board

A provider × model grid where each cell shows the model's last 12 verdicts: line weight shows severity, color shows the latest verdict. You can tell at a glance which model is off, and whether it's a one-off or ongoing. Routing groups get one cell per member. Click a number in the summary at the top to show only that verdict; each provider or routing group can be collapsed on its own, or all at once.

A "Checkup" tests every model of a provider or routing group in one click. When a provider has several keys, tick the ones to use and the models are handed to the ticked keys in turn; for a subscription provider, tick accounts and each ticked account tests every model. Several checkups running at once are merged into one table on the Detect page, each with its own progress strip and its own Stop.

A model that is no longer in the provider's model list is marked "Delisted": it is greyed out, can no longer be tested, and is left out of the totals, checkups and schedules, while its trend and history stay available. A run where the upstream says the model does not exist is marked "Possibly delisted". A cell currently turned off by auto-disable is tagged "Auto-disabled", and one whose last run had a route mismatch is tagged "Route mismatch".

Providers switched off in magpie are hidden by default, and schedules and routing groups skip them. In "Settings › Runtime & storage" you can show them dimmed instead: they stay listed with their records and trends, but can't be tested and are left out of the totals.

<img src="docs/images/en/board.png" width="900" alt="Board: of 17 models, only gpt-6.2-sol on 星河中转 mismatches">

### History and trends

Every run saves its prompts, replies, scores, request URL and header names. Filter by time range, provider, account, model, routing group, verdict and origin (manual, checkup, schedule, re-check), overlay two runs to compare them, or export JSON (saved to your system's Downloads folder by default; you can change it in Settings).

Pick one model (or one member of a routing group) and the trend view lays out each run's confidence and verdict over time, and counts problems by hour of day. Whether it has been stable all along, gets swapped now and then, or switched to another model from a certain day, it shows.

<img src="docs/images/en/history.png" width="900" alt="Trend: gpt-6.2-sol on 星河中转 mismatched in 3 of its last 28 runs, including the latest">

### Capability tests

Fingerprinting answers "is this the model it claims to be?"; capability tests answer "is it the full model?". The **Capabilities** page in the sidebar uses the same target and configuration panels as the Detect page and has the model do real work, to catch routes that are cut down, truncated or quietly reconfigured:

| Test | What it checks |
| :-- | :-- |
| **Tool calling** | Calls a tool with valid arguments, uses the tool result, and makes parallel calls |
| **Streaming** | Time to first token, speed, usage in the stream, a clean end; spots fake streaming |
| **Image input** | Reads a random 4-digit number from an image; spots dropped images or disabled vision |
| **Max output** | Has the model count past the limit: does the output reach it, is the stop reason honest; spots a lowered output cap |
| **Questions** | Asks questions from the library and checks them against the reference answers |
| **Drawing** | Has the model draw in SVG or HTML, to compare in the gallery with other models |
| **Context capacity** | Grows the input to find the largest size accepted, and checks whether the input gets truncated |
| **Needle in a haystack** | Hides a sentence near the start, middle and end of a long text and asks the model to find all three |

<img src="docs/images/en/caps-start.png" width="900" alt="Run page: pick targets, tick the eight tests and their options, then run; results appear below">

You can add several targets at once; how many run together follows the concurrency setting in "Settings › Runtime & storage", and the timeout runs from connecting to the first byte. Context capacity and needle in a haystack are heavy and run manually only; the other six can go into a schedule and send notifications too. Test records have their own **Records** tab, filterable by time, provider, model, routing group, result, test and origin.

<img src="docs/images/en/caps-run.png" width="900" alt="Record details: all eight tests pass for claude-opus-5.5, with the key numbers for each">

The **Gallery** puts drawings from the same prompt side by side across models and over time. Filter by time, provider, model, origin and prompt, click to enlarge, or tick and delete. HTML written by a model runs in a sandbox with no network access. Each drawing is stored once, in the drawing folder set in "Settings › Runtime & storage" (your Downloads folder by default, one folder per day); change the folder and existing drawings move with it. Questions and drawing prompts in the **Library** can be added, edited, deleted and reordered by dragging.

<img src="docs/images/en/caps-gallery.png" width="900" alt="Gallery: drawings from 8 models for the same pelican-on-a-bicycle prompt">

### Scheduled checks

Set periodic checks for a provider, specific models or a routing group. The list shows each task's last verdict and its next run time; scheduled checks run while magpie is running.

| | |
| :-- | :-- |
| **Interval and jitter** | A fixed interval plus random jitter, so requests don't always go out at the same moment |
| **Active hours** | Run only within set hours, overnight allowed (e.g. 22:00–06:00) |
| **Daily cap** | Limit the number of batches per day to keep quota use in check |

<img src="docs/images/en/schedules.png" width="900" alt="Scheduled checks: editing a task's interval, jitter, active hours and daily cap">

### Presets & overrides

A preset is a set of detection settings (API protocol, client mode, reasoning effort, rounds, timeout and so on). Three are built in: Quick, Strict and Coding clients. You can also create your own.

When the API protocol is set to Auto and a specific client is chosen, the plugin prefers that client's protocol: Messages for Claude Code, Responses for Codex, Gemini API for Antigravity. If the provider doesn't support it, the protocol set for the provider in magpie is used instead. If the upstream rejects the request because the protocol isn't supported, the plugin switches to another protocol, retests, and notes this in the result. Choosing Match protocol as the client works the other way round: the client follows the protocol finally used, with Standard API for Chat Completions.

An override pins a few settings for a provider or some models, and takes precedence over the preset. For example, if a relay only exposes the Chat API, pin the API protocol for it; if you want more rounds for the Opus family, pin the round count for `claude-opus-*`. Model names support the `*` wildcard. Overrides stack from the top of the list down, so a lower rule wins over the same field in a rule above it; drag the handle on the left to reorder them. The effective settings stack in this order, later ones winning:

```
preset → overrides (top to bottom) → settings changed by hand for this run
```

<img src="docs/images/en/overrides.png" width="900" alt="Overrides: pin some settings by provider or by model wildcard">

### Notifications

When a whole batch of checks finishes, the results are summed up in one message and sent to the channels you set up. Notifications are off by default; turn them on in "Settings › Notifications".

| | |
| :-- | :-- |
| **Channels** | Desktop (system notification), browser notification, generic webhook, QQ bot (OneBot or the official bot), WeCom, DingTalk, Feishu / Lark and Telegram; add as many as you like |
| **Which checks notify** | Schedules, manual detection and checkups, each on or off; only schedules by default |
| **What to send** | Ticked per channel: results, abnormal, undecided, possibly delisted, back to match |
| **No repeats** | The same issue on the same model (and key) is sent only once within the hours you set |

The title gives the number of problems (e.g. "3 abnormal"), and the body lists the summary and, for each abnormal model, its closest candidate. Desktop notifications are shown by the computer the plugin runs on, even with the page closed, as long as magpie is running; browser notifications only appear when the plugin is opened directly in a browser at its local address. For the official QQ bot, click "Get openid" in Settings and send the bot a message to fill it in. Every channel can send a test first.

<img src="docs/images/en/notify.png" width="900" alt="Notifications: once enabled, each channel picks which kinds of notification it receives">

### Auto-disable

When a detection finds low confidence for the claimed model, that model (or the whole key or signed-in account) is turned off in magpie, and turned back on once re-checks recover. Off by default; turn it on in "Settings › Auto-disable".

| | |
| :-- | :-- |
| **Setup** | magpie's management API only takes a gateway key allowed to manage magpie: create one under "Gateway › Gateway keys" in magpie, set "Manage magpie" to "From this computer" in its menu's "Advanced" (or run `magpie gateway-key admin <id> local`), then enter it in the plugin and test the connection |
| **What gets turned off** | By default only the model at fault: it's taken off the models that key or subscription account serves, and the rest keep working; if no model would be left, the whole key or account is turned off instead. You can choose to always turn off the whole key or account. A gateway detection with no account chosen can't tell which account answered, so it is left alone unless you tick "Allow disabling a whole provider" |
| **When** | The claimed model's confidence stays below the threshold (50% by default) twice in a row; after the first low result the same channel is re-checked right away. Scheduled checks, checkups and manual runs can each trigger it, with scheduled checks and checkups on by default; failed runs and models outside the reference bank don't count |
| **How long** | Until it recovers: re-checked every so often (60 minutes by default) and turned back on after reaching 75% twice in a row, for at most 24 hours. Fixed time: 6 hours by default, re-checked 10 minutes before the end and extended if still low. A whole key or account gets an end time in magpie, so magpie turns it back on even when the plugin isn't running; a single model is put back by the plugin when time is up (on its next start if it isn't running). For a subscription account, the model is put back for the length of each re-check and taken off again if it's still low |
| **Safety** | Only models or channels the plugin turned off are turned back on; once you turn one back on or put a model back in magpie yourself, the plugin leaves it alone; a provider's last key or account in use is never turned off by default; runs with a route mismatch don't count |
| **Notifications** | Disabling and restoring are sent to the channels with "Abnormal" or "Recovered" turned on |

Channels that are off are listed at the bottom of the settings page, where you can re-check or turn them on right away; their cells on the board are tagged "Auto-disabled", and re-check runs have the origin "Re-check".

<img src="docs/images/en/autooff.png" width="900" alt="Auto-disable: management key, rules and the channels currently off">

### Also

- **Four API protocols**: Chat Completions, Responses, Messages and Gemini API.
- **Client presets**: make requests carry the traits of Claude Code, Codex or Antigravity.
- **Key concurrency**: direct requests respect each key's concurrency limit set in magpie.
- **Reference bank updates**: the reference bank and the detector SDK check for updates automatically (can be turned off); a new bank replaces the old one only after it passes verification.
- **Interface**: Chinese and English; light, dark or follow the system.

## Reading the results

| Verdict | Meaning |
| :-- | :-- |
| **Match** | The measured top candidate is the claimed model, all three samples are valid, and confidence reaches 75% |
| **Low confidence** | The top candidate matches the claim, but confidence is below 75% or fewer than three samples are valid |
| **Same model line, different revision** | Looks more like another snapshot or revision of the same model line |
| **Mismatch** | The top candidate is not in the claimed model's line |
| **Not in bank** | The claimed model isn't in the reference bank; only the closest candidates can be listed |
| **Failed** | The requests failed, the protocol isn't supported (with Auto, another protocol is tried first), no sample could be scored, or a sample through the gateway wasn't answered by the channel under test (route mismatch) |

With several rounds, the top candidate is the majority of each round's top candidate, and the confidence is the average across rounds.

When the protocol is Auto and the upstream rejects the original one, the explanation under the verdict carries a note such as "The upstream does not support Messages, so this run switched to Chat Completions automatically"; the verdict is based on the samples taken after the switch.

A verdict is a relative ranking within the reference bank. Models outside the bank, fine-tuned or quantized models, and relays that add a system prompt or rewrite requests can all shift the ranking. When you see "Mismatch", test a few more rounds at different times and read it together with the trend.

## Configuration and data

| Item | Details |
| :-- | :-- |
| **Port** | Plugin option `port`, default `3497` |
| **Detection proxy** | Chosen in "Settings › Runtime & storage": follow system (default; uses `HTTPS_PROXY` / `HTTP_PROXY` first, targets in `NO_PROXY` and loopback addresses connect directly, and Windows falls back to the system proxy), a custom address (HTTP or HTTPS proxy, credentials allowed) or off, with a connection test. Applies to every direct provider; requests through magpie's gateway follow magpie |
| **Timeout** | 120 seconds by default, counted from connecting to the first streamed byte (the full reply when not streaming); adjustable in presets or overrides |
| **Auto retry** | Off by default; set 1–3 retries in "Settings › Runtime & storage". Applies to manual runs, checkups and schedules |
| **Record retention** | Keeps the latest 2,000 runs by default; change it in "Settings › Runtime & storage" |
| **Drawing folder** | Where capability-test drawings are kept; your Downloads folder by default, changed in "Settings › Runtime & storage" |
| **Switched-off providers** | Providers switched off in magpie are hidden by default; show them dimmed in "Settings › Runtime & storage" |

All data stays on your machine under `<magpie config dir>/fingerprint-lab/` (the magpie config dir is usually `~/.config/magpie`). Uninstalling the plugin doesn't delete it; remove it by hand when you no longer need it:

| Path | Contents |
| :-- | :-- |
| `state.json` | Settings, provider list (without keys), presets, overrides, schedules, client presets, notification settings, the capability test library, auto-disable settings and the channels it turned off |
| `secrets.json` | The keys and sensitive headers of providers added by hand in this plugin, notification channel secrets (webhook URLs, bot tokens and the like), and the auto-disable management key |
| `runs/<id>.json` | The full record of each run |
| `runs-index.json` | Run summaries read by the board, the list and the trends |
| `caps.json` | Capability test records (the drawings themselves live in the drawing folder) |
| `bank/` | Reference bank |
| `sdk/` | A newer detector SDK, once downloaded (the bundled `vendor/lmfpd-sdk` is used otherwise) |
| `service.lock` | The service instance that currently owns the folder (process id, port, start time) |

Only one service instance writes to a data folder at a time; an instance started separately by the magpie CLI or `magpie web` hands over to the one already running.

## Privacy & usage

The service listens only on `127.0.0.1`, checks `Host` and `Origin`, and its API requires a key generated at random on each start. The interface only shows masked keys (such as `sk-…a1b2`). No API response, log, run record or export contains a key in plain text, and keys echoed back in upstream errors are scrubbed first. For providers in magpie, keys are not copied but read from magpie on every request; subscription and plugin providers send their requests through magpie's local gateway.

The plugin only contacts the API addresses of the providers you test (or magpie's local gateway), the reference bank hosts (`lm.ikale.io` / `cdn.jsdmirror.com`) and the npm registry (`registry.npmjs.org` / `registry.npmmirror.com`, for SDK updates, verified by sha512 after download). There is no telemetry; the last two can be turned off in Settings. With notifications on, it also contacts the channel addresses you add; like other secrets, channel secrets show only as "Saved" in the interface and are never sent back. With auto-disable on, the plugin uses the management key you enter to call magpie's local management API, only to switch keys, accounts or providers on and off and to change which models a key or account serves; the key also shows only as "Saved".

| | |
| :-- | :-- |
| **Per round** | 3 requests, each asking for about 300 numbers; reasoning models use more |
| **Batches and schedules** | Checkups and scheduled checks multiply usage, so set intervals and daily caps with care |
| **Capability tests** | A few requests per test; max output, context capacity and needle in a haystack generate or send many tokens (context capacity uses up to 2 million tokens in total by default), so pick limits with your quota in mind |
| **Client presets** | For requests through magpie's gateway, the gateway rewrites the headers, so presets have no effect on those targets. Check that a preset fits the provider's terms of use before using it |

## Local development

You can start the page service directly, without magpie (Node ≥ 22; using a proxy needs 22.21+ or 24.5+):

```sh
node serve.mjs [--port 3497] [--config <magpie config dir>] [--data <data dir>]
```

## Acknowledgements and license

Thanks to the [LINUX DO](https://linux.do) community for its support and feedback

[MIT](LICENSE)

The detection method, reference bank and SDK come from [lmfpd / lm-detector](https://github.com/Ikaleio/lm-detector) (`lmfpd-sdk`, MIT). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party components.
