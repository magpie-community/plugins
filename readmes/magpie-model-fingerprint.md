<p align="center">
  <img src="page/icon.png" width="96" height="96" alt="Model Fingerprint">
</p>

# Model Fingerprint · 模型指纹

[简体中文](README.zh-CN.md) · [npm](https://www.npmjs.com/package/magpie-model-fingerprint) · [Magpie](https://github.com/yetone/magpie) · [lm-detector](https://github.com/Ikaleio/lm-detector)

Check for suspected model substitution, capability nerfing, and account degradation in Magpie or any external OpenAI/Anthropic-compatible relay. Compare standard 3-round numeric fingerprints, Ciallo / Dingdong quick probes, and curated capability checks across accounts and routing groups, schedule checks, and automate Codex pool governance.

Investigate suspected model substitution directly in Magpie. Compare numeric
response fingerprints across providers or repeat a run after a service changes.
The page reuses Magpie’s configured models and gateway; the pinned
`lmfpd-sdk` detector ranks nearby reference-bank models. Rankings are evidence
for investigation, not proof of model identity.

![Fingerprint workspace (explicit demo data)](docs/preview.png)

- **High-Contrast Anime Discover Icon (v2.1)**: `magpie.icon` ships an inline `128×128` quantized PNG data URI (loads instantaneously even on domestic mirrors), while the in-app `page/scan-01.svg` stays monochrome and native to Magpie.
- **Built-in Echo 2.0 Feedback Center (v2.3)**: Complete in-app ticket submission, lifecycle tracking, and two-way replies natively styled to Magpie (light/dark/trilingual, desktop split-pane & narrow drill-down). Includes a 4-node progress pipeline (Submitted → Author read with timestamp → In progress → Fixed), topbar unread badges + independent green fixed notices & lightweight toast, genuine viewport-observed read sync, per-message follow-up read receipts, one-click prefill with scoped redacted diagnostics from detection results, and offline cache fallback.
- **Standalone Mode & Redacted Feedback Hub (v2.2)**: Run without Magpie via the single-file `model-fingerprint.exe` (GitHub Releases) or `bunx magpie-model-fingerprint`; auto-switches to **Standalone mode** directly on the External Relay tester when no Magpie gateway is running. Adds an explicit-consent **Feedback / My tickets** modal with full redacted JSON preview (`redactJobForExport`) and two-way ticket reply threads (plus web form at `shmi1y-feedback.shmi1y.workers.dev/submit?app=magpie-fingerprint`).
- **Minimalist Full-Width Magpie-Native UI (v2.0 Architecture)**: All four tabs (**Overview**, **Manual Test**, **Auto Monitor**, **History**) share one unified full-width layout and top toolbar grammar, paired with a scroll-locked slide-over **Progress** drawer, clean account cards + detail drawer, and light/dark + Magpie 2.4+ **Liquid Glass** theme support.
- **3 Core Test Categories, Zero Bloat**:
  - **Model Fingerprint (Standard 3 rounds)**: Identifies the exact underlying model (e.g., `gpt-6.3-astra → 5.6-luna`) with four-state normalized conclusions, Top-1/Top-2 margin, zero-request protocol & fake-streaming audit, and one-click online reference bank updates.
  - **Quick Test (1 req · Minimal)**: `Ciallo` and `Dingdong` (`叮咚鸡 → 大狗叫`) single-turn probes for ultra-cheap degradation and rate-limit screening.
  - **Capability Probes (5 Curated)**: `Tool calling`, `Vision anti-drop`, `Candy puzzle`, `Pelican SVG`, and `Animated pelican`.
- **Unified Manual Test & External Relay**: Switch cleanly between **All accounts**, **Selected / Routing groups**, and **External Relay** inside Manual Test (auto-selecting the newest flagship model), unpack Magpie routing groups in one click, and test external OpenAI/Anthropic endpoints with API keys kept strictly in memory.
- **Codex Pool Governance & Background Monitoring**: Safe `1×1` serial pacing defaults, automatic colored remarks (`🟠降智` / `🔴限流降智`) preserving custom notes, healthy-first account sorting, optional auto-quarantine (retaining ≥1 healthy account), quota-recovery rechecks, and Bark / ntfy / Feishu / WeCom / DingTalk / Discord Webhooks.
- **Privacy, Sandbox Safety & Coexistence**: Exports, copy summaries, and outbound alerts pass through `stripSecrets` redaction (default-on redaction for emails/names/URLs/session IDs), and the plugin never reads `providers.json` or credential files. Runs on isolated default port (`4389`) and data directory side-by-side with other fingerprint plugins.
- **Date-Snapshot Verdicts & Native Desktop Alerts**: Distinguishes bare-to-dated matches (`Matches model (dated snapshot)`), cross-date mismatches (`Date snapshot mismatch`), and undated insufficient evidence. Auto-monitor supports opt-in Windows Toast / macOS `osascript` / Linux `notify-send` popups with independent per-channel cooldowns (30s retry on failure), plus explicit user-triggered npm version checks in **About**.

> **Disclaimer**: Fingerprint conclusions reflect closed-set statistical ranking against the Dubias / `lmfpd-sdk` reference bank. Rankings are diagnostic evidence, not deterministic proof of model identity.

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

Manual runs and automatic monitors default to **Model Fingerprint (standard 3 rounds)**. Each probe runs in a fresh chat without conversation history:

- **Model Fingerprint** (3 requests): Identifies the exact underlying model against the online reference bank, paired with four-state conclusions and protocol/fake-stream auditing.
- **Quick Test** (1 request, minimal usage): **Ciallo** (checks for a kaomoji reply) or **Dingdong** (sends `叮咚鸡` and checks that the reply contains all three characters `大`、`狗`、`叫`, e.g. `大狗叫` or `大狗大狗，叫叫叫`). Missing replies flag rate-limiting (`🔴限流降智`); off-pattern replies flag suspected degradation (`🟠降智`).
- **Capability Probes** (1 request each): **Tool calling** (`fp_echo_code` across Chat / Responses / Messages), **Vision anti-drop** (dynamic 4-digit PNG), **Candy puzzle** (minimum 21 candies), **Pelican SVG**, and **Animated pelican**.

Optional per-account daily limits default to `0` (unlimited) and apply only to background automatic monitoring—never silently blocking explicit manual tests or retests. Age-based history cleanup is disabled by default (`0` days).

## Automatic tests

Choose models and account exclusions in **Targets**, set intervals, limits and rechecks in **Schedule settings**, and toggle in-app alerts in **Notifications**. The saved schedule shows its status, coverage and next run.

If you have a Codex account, **Automatic tests** selects Codex by default. Otherwise, choose a provider first. No models are selected on initial setup. Switching providers keeps selected models visible. Click × to remove a model.

New schedules default to five hours (300 minutes). Existing intervals are preserved. Review the account and request counts, set an interval and click **Save and start first round**. The service queues batches of up to 24 pairs and continues while the page is closed. An overdue monitor runs once on service restart.

Each round includes new cached accounts for configured providers. Select models for new providers. Pausing stops subsequent batches. Cancel the current batch separately. At 200 batches only the oldest automatic monitoring records rotate. If other history fills the available space, clear some manually.

The monitor supports overnight windows in local time, up to 50% additional random delay and a daily cap. Equal times allow the entire day. Zero means unlimited. Each round counts once before dispatch, including Run now, failed or cancelled rounds, even across multiple batches. The count survives pauses, edits, history clearing and restarts. Manual tests are independent of these limits.

Model selections, intervals and limits persist as a local draft until you save. You can exclude accounts from automatic tests and set a result lifetime in hours. Zero disables expiry. Optional delayed fingerprint rechecks are off by default. An automatic round can recheck newly suspected pairs and substantial baseline drops once after five minutes, within the daily cap and time window. An earlier regular run takes precedence.

In-app alerts report new failures, suspected degradation and recovery per account and model. The first monitored run also reports existing issues. Unread alerts persist with history. Optional **native desktop popups** (Windows Toast, macOS `osascript`, Linux `notify-send`) and **Webhook** pushes (Bark / ntfy / Feishu / WeCom / DingTalk / Discord) track cooldowns independently (cooldown starts only after success; failures retry after 30s), with `stripSecrets` redaction. Repeated anomalies are indicators, not proof of a model change.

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

Fingerprint verdicts represent closed-set statistical ranking against the loaded reference bank, not deterministic proof of model identity. Each fingerprint run retains its loaded reference snapshot and records its `builtAt` value. The remote reference data is not version-pinned or authenticated by a locally pinned hash; the fallback uses `@latest`. The plugin never reads `providers.json` or credential files, and copy summaries, exports, and outbound alerts pass through `stripSecrets` redaction. The **Check updates** button inside **About** queries `registry.npmjs.org` only when explicitly clicked.

Magpie middleware and protocol adapters still apply. A changed actual provider/model invalidates that target's aggregate score. Account pinning is optional; it does not turn a routed channel into an upstream identity guarantee. Tokenizer probing is deferred.

## Acknowledgments

Thank you to [KaranocaVe](https://github.com/KaranocaVe/magpie-fingerprint) for the original Magpie Fingerprint plugin, to [MyRemme/magpie-fingerprint](https://github.com/MyRemme/magpie-fingerprint) (MIT) for UX and safety inspiration (date-snapshot verdict refinement, independent desktop/Webhook cooldowns, and secret scrubbing), and to the [lm-detector](https://github.com/Ikaleio/lm-detector) contributors for the fingerprinting engine.

MIT licensed. Third-party notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
