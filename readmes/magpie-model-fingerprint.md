# Model Fingerprint · 模型指纹

[简体中文](README.zh-CN.md) · [npm](https://www.npmjs.com/package/magpie-model-fingerprint) · [Magpie](https://github.com/yetone/magpie) · [lm-detector](https://github.com/Ikaleio/lm-detector)

Check for suspected model substitution, capability nerfing, and account degradation in Magpie or any external OpenAI/Anthropic-compatible API. Compare numeric fingerprints, tool-calling & vision anti-drop probes, and reasoning tests across accounts and routing groups, schedule checks, and automate Codex pool governance.

Investigate suspected model substitution directly in Magpie. Compare numeric
response fingerprints across providers or repeat a run after a service changes.
The page reuses Magpie’s configured models and gateway; the pinned
`lmfpd-sdk` detector ranks nearby reference-bank models. Rankings are evidence
for investigation, not proof of model identity.

![Fingerprint workspace (explicit demo data)](docs/preview.png)

- **Online reference bank & direct external API testing**: Live reference bank freshness pill in the top bar (snapshot date, model count, one-click refresh) and in-bank/out-of-bank badges. Test any OpenAI/Anthropic-compatible external endpoint outside Magpie with saved endpoint presets (API key kept strictly in memory), multi-model sequential checks, and in-session re-run.
- **Four-state fingerprint verdicts, zero-request protocol audit & auto-escalate**: Normalized model-stem comparison (`match` / `family-downgrade` / `cross-family` / `out-of-bank`), Top-1 vs Top-2 margin, one-click **Copy summary**, zero-extra-request protocol audit (missing `usage`, foreign provider fields, stream termination, **fake-streaming detection**, route mismatch), Top-10 candidates, 5-language sample cards (`ms`/`s`, `↑/↓ tok`, `tok/s`, `resp`), **auto-escalating 1→3 rounds**, and single-sample **Redraw**.
- **Anti-nerf capability probes & routing-group unpack**: Lightweight 1-request **Tool calling** (`tool_calls` across Chat/Responses/Messages) and dynamic 4-digit PNG **Vision anti-drop** probes (standalone or in Custom mix); unpack Magpie **routing groups** into individual member targets in one click, plus a cross-provider anomaly summary strip on the Overview page.
- **Magpie-native Card Matrix UI, Liquid Glass & Smooth Motion**: KPI summary strip, adaptive 1–3 column card & compact list views across `420px`–`4K`, live `5h / 7d` remaining quota progress bars, **60-cell `PAST → NOW` health timeline strip** (plus 20-cell strips in stability rankings), dedicated **Progress** tab with pacing countdown & ETA, Magpie-style sliding segmented pills, and Magpie 2.4+ Liquid Glass (`--magpie-glass-*`) theme adaptation with automatic solid fallback.
- **All-mode status badges, Codex remarks & pool governance**: Any test mode updates colored-dot remarks (`🟠降智` / `🔴限流降智`) beside Codex emails with inline custom note editing, automatic healthy-first pool sorting, optional `--for <N>h` auto-quarantine (retaining ≥1 healthy account), and quota-recovery / quarantine-expiry auto-recheck.
- **Privacy, retention protection & push alerts**: Record **Protect** toggle (skips retention cleanup), one-click **Re-run**, default-on **Redact for sharing** export (hides emails, names, external host, and session IDs), safe `1×1` serial pacing defaults, and optional push alerts to Bark, ntfy, Feishu, WeCom, DingTalk, Discord, or generic Webhooks.

## Install

> Requires a current Magpie release with `page.service` support and Bun 1.4.2+. Uses its own default port (`4389`) and isolated data directory (`~/.config/magpie/model-fingerprint`), so it can run side-by-side with the original `magpie-fingerprint` plugin without conflicts.

### Option 1: Install from Magpie Plugins UI (Recommended)

1. Open Magpie → **Plugins** → **Discover**.
2. Search for `magpie-model-fingerprint` (if you have a Chinese mirror enabled and the latest release has not synced yet, temporarily toggle off the mirror switch).
3. Click **Install** and enable the plugin.

### Option 2: Install via CLI (npm)

```sh
magpie plugin add magpie-model-fingerprint
```

### Option 3: Install via CLI (GitHub)

```sh
magpie plugin add github:Shmi11y/magpie-model-fingerprint
```

### Update

```sh
magpie plugin update
```

After enabling, open **Model Fingerprint** in the sidebar, or choose **Model Fingerprint** from a provider's menu.

## Test methods

New manual runs and schedules default to **Smart check**. Existing schedules keep their method, with **Fingerprint** as the legacy default. Smart check starts with Ciallo. A style miss, unresolved prior issue or random audit (10% by default) adds two distinct questions shared across the round. Any score below 100 adds three fingerprint samples, for 1, 3 or 6 requests per pair. Two incorrect answers without a contradictory normal fingerprint can flag a suspected issue. Style and formatting alone cannot confirm it.

**Custom mix** runs the chosen checks in order, up to 17 requests. Fingerprinting uses three requests. Each standalone prompt below uses a fresh session.

- **Ciallo** (minimal estimated usage) sends only `ciallo`. A reply with a kaomoji passes; a reply without a kaomoji flags suspected degradation (`🟠降智`); no reply (other than confirmed quota exhaustion) flags rate-limiting (`🔴限流降智`).
- **Car wash** (low) asks how to take a car to a wash 50 metres away.
- **Instructions** (low) checks sorting, odd-number filtering, squaring and a one-line JSON response.
- **Candy puzzle** (medium) checks the minimum guaranteed draw of 21 candies.
- **Structured questions** cover ice, truth tellers, probability, code tracing, seating, a long ledger and scheduling. Field checks separate answers from format.
- **Tool calling** (minimal) sends a lightweight tool schema (`fp_echo_code`) across Chat / Responses / Messages to verify `tool_calls` are not stripped or broken.
- **Vision anti-drop** (low) renders a dynamic 4-digit PNG image on the fly to verify vision input works without image dropping.
- **Custom questions** support exact, substring, JSON and manual assessment. Only the prompt goes to the model. Local history and exports may contain answers. Saved questions use browser storage.
- **Pelican SVG** and **animated SVG** (high) shows the image and source for manual inspection.

Usage estimates depend on the model, reasoning effort, output and billing policy. These checks have separate history and alerts. They do not change fingerprint baselines. Failed requests and incomplete replies are excluded from answer checks.

The overview compares results across batches in a round. Usage is based on reported tokens and same-window cached quota changes, which may include other activity. All runs count toward the local daily per-account budget for each provider. The tighter nonzero limit from the run and saved schedule applies. Cooldowns, exhausted quota and insufficient budgets skip checks. Clearing history preserves counters. Age-based history cleanup is disabled by default (0 days).

## Automatic tests

Choose models and account exclusions in **Targets**, set intervals, limits and rechecks in **Schedule settings**, and toggle in-app alerts in **Notifications**. The saved schedule shows its status, coverage and next run.

If you have a Codex account, **Automatic tests** selects Codex by default. Otherwise, choose a provider first. No models are selected on initial setup. Switching providers keeps selected models visible. Click × to remove a model.

New schedules default to five hours (300 minutes). Existing intervals are preserved. Review the account and request counts, set an interval and click **Save and start first round**. The service queues batches of up to 24 pairs and continues while the page is closed. An overdue monitor runs once on service restart.

Each round includes new cached accounts for configured providers. Select models for new providers. Pausing stops subsequent batches. Cancel the current batch separately. At 200 batches only the oldest automatic monitoring records rotate. If other history fills the available space, clear some manually.

The monitor supports overnight windows in local time, up to 50% additional random delay and a daily cap. Equal times allow the entire day. Zero means unlimited. Each round counts once before dispatch, including Run now, failed or cancelled rounds, even across multiple batches. The count survives pauses, edits, history clearing and restarts. Manual tests are independent of these limits.

Model selections, intervals and limits persist as a local draft until you save. You can exclude accounts from automatic tests and set a result lifetime in hours. Zero disables expiry. Optional delayed fingerprint rechecks are off by default. An automatic round can recheck newly suspected pairs and substantial baseline drops once after five minutes, within the daily cap and time window. An earlier regular run takes precedence.

In-app alerts report new failures, suspected degradation and recovery per account and model. The first monitored run also reports existing issues. Unread alerts persist with history. Repeated anomalies are indicators, not proof of a model change.

## Manual test

**All accounts** is the default mode. Select a provider (Codex when available), a model and reasoning effort. Review the estimate and click **Test all accounts** to test every cached subscription account for that provider. The service runs up to 24 accounts per batch and can continue after the page closes. Cancel the running batch to stop the rest. History records each batch separately.

Choose **Schedule** to reuse the model, effort, API, service tier, strictness, parallelism and timeout. A manual run is optional. The default timeout can grow with batch size up to 900 seconds. Temporary headers are never saved. Set an interval in hours or minutes, defaulting to five hours. The first round runs after one interval within the permitted hours. Every round refreshes the account list.

Confirming replacement overwrites the single schedule and draft, clears exclusions for the selected provider and preserves time windows, limits, jitter, rechecks, alerts and daily usage. Change exclusions under **Automatic tests**.

Use **Selected accounts** for individual pairs. Choose a provider and model, select an account, then click **Add pair**. Switch accounts to add another pair. You can also enter an account manually or use the gateway’s automatic routing.

## History

Filter by date, provider, account or model, and per-run verdict. Expand a record to see the first matching pair. **More actions** contains backup, restore and clear history. Reset filters before clearing all records.

Local backup keeps one snapshot of your saved schedule and detection history, including account identifiers and manual labels. Clearing history leaves this snapshot intact. Restore adds only missing records and replaces the schedule with a paused copy if present. It preserves the daily round count.

Configure recurring tests in **Automatic tests**. Legacy custom schedules remain on disk and no longer run. Once the active batch finishes, **Clear history** removes all records and keeps monitor settings. Temporary custom headers apply to manual runs only.

## Overview

### Combined assessment

The dashboard compares the latest observation with up to 30 days of retained evidence for the same account, model, reference snapshot, SDK, effective API, effort, service tier and strictness. Runs with custom header values cannot be compared across batches. Cancelled or interrupted jobs and manually labelled historical results are excluded.

- Two consecutive deviations toward the same alternative strengthen suspicion. Different alternatives or a relapse during recovery indicate instability. One normal result starts recovery and two consecutive normal results confirm it.
- The baseline uses the median target probability of at least five previous normal checks over seven days, falling back to 30 days. An inconclusive scored run at least 30 percentage points below this baseline warrants review.
- Group shift means at least three deviations among at least two thirds of comparable accounts in one round. Only definite per-run matches and suspected deviations count. Scheduled batches share a round identifier. Targeted retries are excluded. Legacy jobs are compared within each batch.

These heuristics flag fingerprint changes. They cannot establish capability loss. Expand a row for the evidence and use the model filter to isolate one model.

Overview is the default landing page. Select an account to replace the attention list with its details on wide screens or open a drawer on smaller ones. The **Review** label covers baseline deviations and group shifts. Details show the specific reason. Retest the displayed account and model directly, or expand the row to choose another monitored model. Retest issues includes suspected, unstable, recovering, shifted and failed pairs in the current filtered list. Keep the page open for successive batches of 24. Quick tests use default options and consume model quota independently of the automatic schedule.

**Overview** opens with a compact list of Codex accounts and status counts when a Codex account is available. Otherwise, choose a provider first. Changing the provider on this page leaves your automatic tests unchanged. Suspected degradation and failures appear first.

The account status and sampling views draw on [Magpie Fingerprint Lab](https://github.com/2010384626/Magpie-Fingerprint-Lab). Search by account or model, or select **Issues only**. Expand an account to switch models, edit a verdict or view trends for 24 hours, 7 days, 30 days or all history. Bar heights encode target probabilities and colors reflect verdicts including manual overrides. Click a bar to inspect the run. The hourly chart counts suspected degradation. Sample histograms use the largest number observed so far in each reply and do not affect scoring.

## Account status badges & Codex labels

The plugin syncs colored-dot labels to identifiable local Codex account aliases right next to the email and displays status badges in the **Overview** view. Custom remarks are preserved after the label and restored automatically upon recovery.

- **🟠降智 (Degraded)**: Flags any individual top candidate differing from the referenced target, Ciallo replies without kaomoji, or suspected degradation in a smart check.
- **🔴限流降智 (Limited)**: Takes precedence for failed requests, Ciallo no-reply rate limits, or fewer than three valid fingerprint samples, except confirmed quota exhaustion. Single quick checks do not require three samples.
- **Normal / Recovery & Auto-Sorting**: Accounts flagged as degraded or limited run three fingerprint samples directly during smart rechecks. Three matching samples update the badge to **Normal** and clear the abnormal alias prefix while keeping custom remarks intact. Manual verdict overrides and inline custom note edits stay synced with Codex aliases and Magpie pool ordering (healthy first, degraded middle, limited last), with optional `--for <N>h` auto-quarantine in **Automatic tests**.

These screening badges do not prove throttling or degradation. History retains individual candidates, aggregate ranking and error details.

Edit the verdict on the account page or in the result details. A manual override applies to that run and can be reset. History and JSON exports retain the original automatic verdict and evidence. The override workflow is inspired by [gateway-ops](https://github.com/guliansheng/gateway-ops#分组降智测试).

## Development

Run these commands from the repository root. Source, tests and the built
`dist/` assets are checked in. Installation and the offline tests do not need
package downloads: `vendor/lmfpd-sdk` pins the MIT SDK at 0.2.0. Only rebuilding
the UI and running the type checker require the development dependencies.
Direct build-tool versions are exact in `package.json`; `bun.lock` fixes the
complete dependency graph using `registry.npmjs.org`. Builds use Bun 1.4.4.
After a source change, rebuild and commit the resulting `dist/` files. The
`prepack` script rebuilds the package when preparing an npm archive.

This version incorporates the community plugin through
[`529929f`](https://github.com/magpie-community/plugins/commit/529929fd93432cbaf1e5e2d9a5cafb540383a733).

```sh
bun run rebuild
bun start
```

`rebuild` installs with `--frozen-lockfile --ignore-scripts` in an isolated
copy, runs typecheck/tests/build, and copies `dist/` back. This avoids Bun
resolving the parent monorepo's workspaces; its temporary directory is removed
on completion. In a standalone copy of this package, `bun install
--frozen-lockfile --registry https://registry.npmjs.org` and `bun run check`
produce the same build.

The plugin page service listens on `4389` by default and uses Magpie's gateway
at `http://127.0.0.1:3425`. The service checks the reference catalog when the
page opens and every 24 hours while it stays open. If the remote detector
version changed, the plugin downloads and installs the new snapshot in the
background. Without a cache, it downloads the initial snapshot. A failed
check or download leaves any usable cache available for detection. The
**Check for updates** button runs the check immediately. The default primary source is
`https://lm.ikale.io/data/`; its fallback is
`https://cdn.jsdmirror.com/npm/lmfpd-data@latest/`. These hosts see the client's
IP address. Reference downloads carry no provider credentials, model ids,
prompts or replies. Manual runs and enabled account monitoring send sampling prompts
through the configured gateway. See [integration.md](integration.md) for gateway
authentication, `magpie web`, environment variables, local reference sources,
and the explicit `--demo` fixture.

## Scope and limits

Each fingerprint run retains its loaded
reference snapshot and records its `builtAt` value. The remote reference data
is not version-pinned or authenticated by a locally pinned hash; the fallback
uses `@latest`. Fingerprint runs use three shared challenges per batch, bounded work, and
cancellation. It records proposed, observed, and failed evidence separately;
it does not prove provider identity, authenticate a model, or infer hidden
tokenizers. `--demo` runs an isolated illustrative workflow without model calls.

Magpie middleware and protocol adapters still apply. A changed actual provider/model
invalidates that target's aggregate score. Account pinning is optional; it does not
turn a routed channel into an upstream identity guarantee. Tokenizer probing is deferred.

## Acknowledgments

Thank you to [KaranocaVe](https://github.com/KaranocaVe/magpie-fingerprint) for the original Magpie Fingerprint plugin and to the [lm-detector](https://github.com/Ikaleio/lm-detector) contributors for the fingerprinting engine.

MIT licensed. Third-party notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
