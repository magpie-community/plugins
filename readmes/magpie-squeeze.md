<div align="center">

<img src="icon.png" width="132" height="132" alt="magpie-squeeze">

# 🐟 magpie-squeeze

### At the Magpie gateway, send each image and each tool output only once.

**A context-slimming plugin for the Magpie gateway.**<br>
Images are truly decoded and re-encoded with `sharp` before they go upstream, and duplicate images in a turn become placeholders;<br>
tool text is deduplicated, stale snapshots and old tool results are folded or pruned, and bloated historical arguments and tool text are replaced — so context grows slower and uploads shrink.

[![npm](https://img.shields.io/npm/v/magpie-squeeze?color=111111&logo=npm&logoColor=white)](https://www.npmjs.com/package/magpie-squeeze)
[![downloads](https://img.shields.io/npm/dm/magpie-squeeze?color=111111)](https://www.npmjs.com/package/magpie-squeeze)
[![magpie](https://img.shields.io/badge/magpie-community%20plugin-blueviolet)](https://usemagpie.ai/docs/plugins)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)
[![platform](https://img.shields.io/badge/Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-x64-4F46E5)](#)

**[Quick start](#-quick-start)** &nbsp;·&nbsp; **[Is it for you](#-is-squeeze-for-you)** &nbsp;·&nbsp; **[How it works](#-how-it-works)** &nbsp;·&nbsp; **[Options](#options)** &nbsp;·&nbsp; **[Protocols](#supported-protocols)** &nbsp;·&nbsp; **[Changelog](#052)**

</div>

<br>

## 🎯 Is Squeeze for you?

An agent turn makes dozens of tool calls, and every turn the client resends the whole history: a 4 MB screenshot, a 30k-character `git diff` that has not changed, a build log nobody reads anymore — all of it goes upstream again. The Magpie gateway sits on that path for every request, so compressing there needs no change to the client, the model, or the subscription.

- **✅ Shrinks images by default.** Oversized uploads are truly decoded and re-encoded with `sharp`; low-density PNG screenshots go through a full-resolution lossless path; exact duplicate images in a turn become placeholders that point at the original — the price is that this turn's images can shift the next turn's cached prefix.
- **✅ Deduplicates tool text by default (rewrites this turn).** Lines repeated from history and whole blocks shifted out of place are found by content-defined chunking and dropped this turn (`toolDedupe`, `content-chunks` mode). Because the bytes change, the next turn's prefix cache may no longer match from the rewritten message onward.
- **✅ Folds stale snapshots and prunes old tool output by default (lossy).** A same-target re-read or re-run replaces older copies with a line naming the newer one (`snapshotFold`); old provably-successful results become one-line markers (`historyPrune`, in cache-aligned batches so a settled prefix stays byte-identical); historical `Write`/`Edit` payloads superseded by a later full read/write become markers (`inputPrune`). The model no longer sees the original, but each stub can carry a `[recall: ...]` label that fetches it back from the local log (`recall`, default on).
- **🛡️ A cache breakpoint protects only what it covers.** A message-row `cache_control` keeps that row and its `0..K` prefix byte-identical and leaves later rows eligible; a breakpoint on `system`/`tools` protects nothing (those are never rewritten); a signed/thinking block pins only its carrier. A rolling tail breakpoint (`tailCacheControl: "watermark"`, default) keeps small requests untouched and peels once message text reaches `tailWatermarkBytes` (default `triggerBytes`, in UTF-8 bytes). Only a **top-level** `body.cache_control` passes the whole request through.
- **⛔ Leaves alone what you didn't ask for.** Lossy truncation (`truncateToolText`) is off; history images are not dropped (`historyImageKeepTurns: 0`); `cacheControl` is `off`, so it never touches the client's existing cache boundaries.
- **↩️ One-line byte-for-byte rollback.** `{"toolDedupe":false,"historyPrune":false,"inputPrune":false,"snapshotFold":false,"historyTrim":false}` (add `"imageDedupe":false` for images too); `preset:"safe"` is the one-switch conservative profile.

If all you want is "send fewer bytes without the model seeing less", leave text rewriting off (`toolDedupe:false`, `historyPrune:false`) and keep only the image part. If you need old tool results to remain reconstructable, do not rely on `historyPrune`; keep the originals client-side.

## 🧩 How it works

```
Client  ──►  Magpie gateway  ──►  Provider
                 ├─ Bun async hook (real sharp decode)
                 │    · find images uploaded in this turn
                 │    · re-encode when large; screenshots stay lossless
                 ├─ sync middleware (moejs, no I/O)
                 │    · duplicate images this turn → placeholders
                 │    · snapshotFold: stale same-target copies
                 │    · inputPrune: superseded / failed call arguments
                 │    · tool text: chunk dedupe / prune old / trim history
                 └─ acts only where it is provably safe; everything else is left byte-for-byte
```

Both stages share one set of image-block and text-block rules: the hook handles images that need a real decode, the middleware handles text dedupe and pruning that a synchronous pass can do.

## 🚀 Quick start

```bash
# When loading as a local folder, install deps once (sharp is the only runtime dependency)
cd magpie-squeeze
npm install --omit=dev      # or: bun add sharp

# Add it to magpie (the first add prepares the Bun host)
magpie plugin add .
magpie plugin --json        # confirm middleware / hooks both loaded
```

Defaults take effect right away: images are shrunk, this turn's tool text is deduplicated, stale snapshots and old tool results are folded/pruned, and historical tool text over 2000 chars is trimmed. To restore a byte-for-byte passthrough:

```bash
magpie plugin options magpie-squeeze '{"toolDedupe":false,"historyPrune":false,"inputPrune":false,"snapshotFold":false,"historyTrim":false}'
```

See [Installation](#installation) for details and [Options](#options) for every switch.

## This turn's text rewriting, history and cache

**All on by default** (0.4.0 default-on, extended in 0.5.0): this turn's tool-result dedupe (`toolDedupe`), history tool-result pruning (`historyPrune`, in cache-aligned batches), stale same-target snapshot folding (`snapshotFold`), historical `Write`/`Edit` argument pruning (`inputPrune`), history tool trimming (`historyTrim`, trial) and re-read slimming (`slimOnArrival`), plus image re-encoding and duplicate-image omission (`imageDedupe`). Lossy truncation (`truncateToolText`) and structured distillation (`structuredTrim`) are off by default. `historyImageKeepTurns` defaults to `0`, so history images are never dropped by default.

> **How options take effect (important):** Magpie hands the middleware the **options actually submitted** via `ctx.options`; the manifest's `magpie.options` is only a suggested default shown at install time and is **not** injected into the middleware when nothing was submitted. So this plugin's "on by default" is implemented **in the middleware code**: an **absent** option counts as on, and only an **explicit `false`** turns it off. Defaults therefore hold whether or not the user ever ran `magpie plugin options`; to roll back, submit the explicit off switch.

Switches and rollback:

- `"toolDedupe": true` (**default**) — exact dedupe and full-line diff of this turn's tool text, with the mode chosen by `toolDedupeMode`, default `"content-chunks"` (chunk search that also catches out-of-place / shifted duplicate blocks); `"toolDedupeMode": "legacy"` falls back to the old exact dedupe + greedy line diff (no chunking). Identical fields become `[identical to message N text K, M chars omitted]`; similar fields are marked like `[... message N text K lines 3-5 unchanged, 2 lines omitted]` or `[leading M chars repeated from message N text K, omitted]`. Changed lines are kept verbatim and only merged into one marker when their historical positions are contiguous, so the text can be rebuilt character for character; search has its own work budget and only shorter output is accepted.
- `"truncateToolText": true` (default `false`) — lossy truncation of this turn's oversized tool text, thresholded by `truncateToolAbove` (default 24000 UTF-16 code units) and `head`/`tail` (default 9000/3000), marked like `...[truncated N chars]...`. With `"trim":"smart"` it also keeps diagnostic lines matching error, warning, timeout, etc. Parseable JSON objects and arrays keep their structure and go through the lossless head-tail path.
- `"historyPrune": true` (**default**) — old tool-result pruning: once the UTF-8 bytes of tool-result text in the request reach `triggerBytes` (default 200000), starting from the earliest complete historical turn it replaces provably successful old result text in place with one ASCII marker (e.g. `[history pruned: 14337 chars from tool "bash"; success: exit_code 0]`) until the total drops to `targetBytes` (default 100000). It only replaces fields, keeping message/content-block positions, array indices and tool-call pairing.

**Independent rollback of each** (all via an explicit off switch):

- Turn everything off, byte-for-byte (compatible with 0.3.1): `magpie plugin options magpie-squeeze '{"toolDedupe":false,"historyPrune":false}'`.
- Only turn off this-turn dedupe (F off, history pruning still on): `{"toolDedupe":false}`.
- Only turn off history pruning (C off, dedupe still on): `{"historyPrune":false}`.

`truncateToolText`, `historyPrune` and `toolDedupe` are independent; turning on any one never brings another on. Smart truncation without dedupe, or dedupe without truncation, each follows its own option.

The writable zone for this turn is the last user/tool message or tool-output item in the request. The plugin reads comparison evidence from earlier messages in the same request, keeping message order, tool-call IDs and signature blocks.

Anthropic cache breakpoints are added only when `"cacheControl": "auto"` is explicitly configured: a breakpoint can be added to the last tool definition, and a message-level breakpoint to the last text block only when the whole current-turn message is raw user text. If a top-level or block-level breakpoint already exists, the client's setting is kept. Default is `"off"`, and empty options add nothing, so installing the plugin does not change the client's existing cache boundaries.

`historyTrim` is **on by default since 0.5.0** (a trial; set `"historyTrim":false` to turn it off). It rewrites history only — never this turn — and is independent of `toolDedupe`, `truncateToolText` and `historyPrune`. Every history rewrite can cost one prefix-cache refill from the rewritten point onward; replay on the 8-turn fixture puts the tuned default at 82.18% saved with 2/7 turns reusing the prefix.

Setting `"historyTrim":true` truncates eligible historical tool results with default settings, or an object can specify `maxToolLength` and `truncationMode`. The default `"head"` keeps the start; `"head-tail"` splits roughly 65% / 35% between start and end. History truncation happens only in the request the gateway sends upstream, and `historyTrim` is skipped when an explicit `cache_control` is present. A field already carrying this plugin's truncation marker plus a `[recall: ...]` token is kept byte-identical on later passes (no double trimming or token loss). A complete structured JSON stub (parseable outer JSON, optionally followed by one exact recall token, with only the strictly shaped `...[N more items omitted]...` / `...[object omitted at depth N]...` completion markers in structural positions the distiller produces) is kept byte-identical even without a token (`recall:false`), while arbitrary user JSON merely mentioning a marker is not mistaken for a plugin stub. Gemini `functionResponse` envelopes use the same failure rule as the rest of the plugin (`ok:false`, non-zero exit codes, non-success status, and nested `payload.error` are errors and stay verbatim; `error:false` is normal output and may trim); protected parent containers (Anthropic `tool_result` blocks/items, Responses tool-output items, Gemini `functionResponse` parts) are never rewritten, whether their inner content is a string or an array — including the current turn's dedupe/slim/truncate fields under a protected parent. `foldBlankLines` honours the same guard: pinned fields and protected items/blocks/parts keep their text verbatim while sibling unprotected fields still fold.

Setting `"cacheAlign":true` inside the `historyTrim` object is opt-in cache-aligned trimming (default `false`, which keeps the immediate per-row output byte-for-byte). Each historical candidate is measured on the real JSON wire bytes of its actual output stub, including any recall token. Candidates accumulate oldest to newest, and only complete batches whose saving reaches `batchBytes` are committed. Eligible `historyPrune` fields join the same age-ordered batch, so trim and prune can commit together without one stage replacing the other stage's marker. Joint prune candidates are reserved from `snapshotFold`, and sent prune markers remain byte-identical across later turns. The trailing incomplete batch stays original. Copy-on-write is preserved throughout. Local budget exhaustion or an unserializable shape aborts the whole trim step without partial commits, while a shared preflight-budget `PRUNE_PASS` restores the whole request snapshot. Weak fold-superseder rows and locally proven arrival-slim re-reads are force-reproduced to the same stub bytes. The local proof requires the same original payload text seen on an earlier history row, the exact slim/trim head identity, a unique complete slim marker and a replay proving exact dedupe would not have won first. `foldBlankLines:true` is evaluated per candidate row and does not disable reproduction for tool-result rows.

Setting `"foldBlankLines":true` inside the `historyTrim` object additionally folds blank lines: only in eligible plain-text historical user and assistant messages, runs of three or more `\n` outside code fences are folded to two. System and developer messages, tool calls and results, text inside code fences, signed content, and text carrying diff or image-location markers are protected. Plain-text arrays are handled block by block, up to 256 blocks each, preserving block count and order.

`historyPrune` is **on by default** (`true`); set `"historyPrune":false` to turn it off (independent of this turn's `toolDedupe`, `truncateToolText` and `historyTrim`). It sets a threshold on the UTF-8 bytes of tool-result text across the whole request: nothing changes until `triggerBytes` (default 200000) is reached; past that, starting from the earliest complete historical turn, it replaces old tool-result text fields that are provably successful, in place, with one ASCII marker such as `[history pruned: 14337 chars from tool "bash"; success: exit_code 0]`, until the total tool-result text drops to `targetBytes` (default 100000). Only fields are replaced; message and content-block positions, array indices and tool-call pairing are kept; a result with several text parts is replaced field by field (possibly only some of them) rather than deleting the whole block. The watermark counts all readable tool-result text in the request, **including protected error results that will not be pruned**, so protected results also consume budget.

**This is lossy omission from the model's view — but recoverable while `recall` is on (the default):** the original is not re-sent, the stub is. Every pruned original is kept verbatim in the local append-only log, and the stub carries a `[recall: …]` token that `recall_history` / the CLI can fetch back exactly (see "Reversible pruning: the append-only recall log" above). With `recall:false` the deletion is final — keep the originals client-side then.

**Success judgement (protocol-level `completed` is not command success):** only results that are provably successful with no contradicting signals are pruned. Anthropic `tool_result` requires an explicit `is_error:false`; a string success envelope must be a canonical, flat JSON object (may contain `stdout`/`output`/`result`/`content` text, empty `stderr`, `exit_code`/`exitCode`/`returncode` as integer 0, or `ok:true`, `success:true`, `error:false`, or `status` equal to `success`/`ok`/`passed`). Contradictory signals (e.g. `status:"failed"` with `ok:true`, `success:false` with `error:false`), unknown envelope fields, duplicate keys, non-empty `stderr`, and non-canonical JSON are all kept. Chat `role:"tool"` bare text, Responses `status:"completed"` (protocol completion), and Gemini responses with neither an `error` nor their own success evidence are conservatively kept.

**Protection scope (0.5.0: narrowed to what the breakpoint actually covers):** the current call chain (everything after the last model item, including parallel tool outputs) and the most recent complete historical turn are always kept; unpaired or gapped turns, error/unknown-status results, signature/thinking blocks, text carrying any plugin marker, and originals referenced by an existing diff marker or image location are not pruned. A **top-level** `body.cache_control` or cached content still passes the whole request through unchanged. A breakpoint on a **message row** protects that row and its `0..K` prefix byte-for-byte while later rows stay eligible; a breakpoint on `system`/`tools` protects nothing beyond those sections (they are never rewritten); a signed/thinking/encrypted block pins only its own carrier object. An image location must resolve to a real inline image block; if a reference is unexplainable, out of range, points at a non-image, is signature-bound, or the check budget runs out, the whole request passes through unchanged. On the current turn, protection carries down from guarded parent containers: an Anthropic `tool_result` block (including array content), a Responses tool-output item (including array output), or a Gemini `functionResponse` part blocks dedupe, arrival-slim and truncate for every inner text field beneath it.

**Whole-request transaction and combined protection:** C runs a single transaction per request — "precheck (references + budget) → plan the omission → commit". Once enabled, if any reference or eligibility cannot be verified, if a protection cannot be classified, or if any stage's shared budget runs out, the whole request passes through unchanged: no partial truncation/omission/image rewrite is committed, and no new breakpoint is added (even with `cacheControl:"auto"`). The one narrow exception is a **known** protection boundary (an explicit `cache_control`, a signed/redacted thinking block, or an encrypted field): there the protected history, tool text, history images and cache breakpoints are left byte-for-byte untouched, and the only pass that resumes is exact duplicate-image omission **inside the current writable message** (and only when that message itself carries no breakpoint, signature, encrypted field or existing marker/locator). This never opens the protected lossy truncation, history-image or cache-breakpoint paths, and it never deletes text a live `text K` or image locator points at; an unclassified/unknown shape, an unsafe reference, or an exhausted scan budget still fails closed to a whole-request pass. Only the "enabled but the last item is not writable" case (e.g. assistant prefill), which shares no state, stays fully compatible. Combined with `historyTrim` and `historyImageKeepTurns`, all share the one precheck: source lines pointed at by an active `text K` reference are not truncated; an image replacement that would change the same message's `text K` indices is skipped entirely; originals pointed at by an image location (even inside tool arguments) are not replaced by a placeholder; this turn's reference carriers are kept verbatim under `truncateToolText`/`toolDedupe`. With trim alone / only the old options on, behavior is byte-for-byte identical to 0.3.1. JSON strings inside tool arguments are decoded under the shared budget before checking references (`\uXXXX` escapes are recognized too); if it cannot be verified safely, it is kept. Pruning runs after trim and before the diff index and image locations, and an automatic breakpoint is skipped after history is actually rewritten. Replay, adjacent outbound prefixes and character-for-character rebuild are in `bench-prune/` (a separate directory, not a release file).

Setting `"historyImageKeepTurns":1` keeps images from the most recent user turn (including this one) and omits earlier inline images that can be safely replaced. A placeholder only says an attachment once existed and contains no image detail; to reason about that image again later, resend it. History images are kept when an Anthropic request already carries an explicit cache breakpoint. If this plugin rewrites history images, it also skips the automatic breakpoint for that request.

In OpenAI Responses requests, setting `historyImagePlaceholder` to `"image-slim"` switches to the image-slim slot format that agy-bridge recognizes, e.g. `[0.25 MB image left out here: omitted]`. `historyImageKeepTurns` must then be set to `1`–`32`. Each eligible old `input_image` is replaced, in place, with an `input_text`, including inline images in user messages and in `function_call_output` / `custom_tool_call_output` arrays. The format keeps block count and order. Under other protocols and with this option off, the history-image placeholder is `[historical image omitted]`.

Every marker this plugin writes into model-visible text is neutral English, including image / history-image placeholders, locations, exact/prefix/suffix/multi-hunk dedupe, and smart/head-tail truncation. The plugin still recognizes the Chinese markers written by 0.3.0 (such as `[重复图片，已省略]`, `[历史图片，已省略]`) and the supported image-slim format: those old markers are never rewritten again, and their locations still protect the originals they point at. User text, the meaning of locations, and the protection logic do not change with language.

Dependencies in the synchronous stage use only relative imports inside the plugin. The text algorithm borrows diff-match-patch's idea of stripping common prefixes and suffixes and reimplements it by line boundary, history range and gateway budget; image encoding keeps using sharp. [Magpie middleware](https://usemagpie.ai/docs/zh/plugins#middleware) · [diff-match-patch source](https://github.com/google/diff-match-patch/blob/62f2e689f498f9c92dbc588c58750addec9b1654/javascript/diff_match_patch_uncompressed.js#L135-L157) · [sharp resize](https://github.com/lovell/sharp/blob/fc32e0bd3f9111b80cf078df7b0cfc355695674e/lib/resize.js#L200-L249)

## What 0.5.0 adds

Six new passes and a rewritten pruning core. All are described in the Options table below; this is the short version.

**New default-on passes (lossy, each has an explicit off switch):**

- `snapshotFold` — a stale same-target copy (file read again, identical read-only command re-run) becomes `[stale snapshot: N chars of "path" superseded by message R text K]`. Only a newer *successful* result supersedes, reads need covering ranges, shell commands must be identical and read-only, and the superseding row is pinned so the marker always names a surviving copy.
- `inputPrune` — historical `Write`/`Edit` **arguments** (not results) become `[input pruned: …]` when a later full read/write of the same path supersedes them (`supersedeWrites`), or when a failed call is older than `errorTurnDelay` turns (`purgeErrors`). Routing keys and JSON shape are kept.
- `slimOnArrival` — a large re-read whose recall label already exists in history is head-cut on arrival to the exact bytes `historyTrim` would produce next turn, so the prefix does not change next turn and no bytes are lost (the original is in the recall log). Next-turn `historyTrim` reproduces that exact placeholder locally from the request's recall labels, independent of `snapshotFold`/`historyPrune` (including under cache-aligned batching), but only when the previous turn's exact dedupe would not have preempted it and the reproduced marker matches the unique complete slim shape.
- `historyTrim` — now on by default (trial): historical tool results over `maxToolLength` (2000) are truncated to head + marker; optional `foldBlankLines`.
- `recall` — every pruned original is kept verbatim in a local append-only log (`$XDG_CACHE_HOME/magpie-squeeze/prune-log/<user>`, 32 MiB / 512 records / 7 days) and each stub carries a `[recall: facet#hash]` token. Three MCP tools (`recall_history`, `list_labels`, `search_history`) and a `magpie-squeeze-recall` CLI read it back; the log never leaves the machine. Labels are shape-checked (16-hex hash + matching metadata) so a token can never read outside the log.

**Rewritten pruning core:**

- **Cache-aligned batches** (`historyPrune.cacheAlign`, `batchBytes`; opt-in `historyTrim.cacheAlign`, `batchBytes`) — fixed-size watermark batches committed in row (age) order, so a settled pruned/trimmed prefix stays byte-for-byte identical across appended turns instead of being re-cut every turn. `historyTrim.cacheAlign` is off by default. When enabled, eligible trim and prune writes share one age-ordered wire-byte batch, and prune markers are reserved from later snapshot folding.
- **Narrowed protection** — a message-row `cache_control` protects only its `0..K` prefix; `system`/`tools` breakpoints protect nothing; signed blocks pin only their carrier. Previously an explicit breakpoint disabled compression for the whole request.
- **`historyPrune.pinMode`** — `"loose"` (default) pins only real squeeze markers and locator-shaped fragments; `"strict"` restores the 0.4.3 any-unparseable-fragment rule.
- **Entity-label staleness scoring** — `snapshotFold`, `toolDedupe` and the legacy greedy prune pass order candidates by `100·superseded − 50·sticky + size`; the cache-aligned batch path deliberately uses row order (see the changelog note on stale-marker retraction).
- **Rolling tail watermark measured in UTF-8 bytes** — `tailCacheControl: "watermark"` counts the message array's text in bytes, not UTF-16 code units.

**Opt-in:**

- `structuredTrim` — shape-aware distillation of old tool results (test logs keep failing blocks; listings keep counts; JSON keeps top-level keys and status). `"structuredTrim": true`.
- `summarize` — LLM compaction of the oldest span into one checkpoint, double-gated (context ≥ 80%, prose ≥ 50% of the window), default off and no model reachable by default. The span never deletes text the recall log does not hold; the checkpoint header states what was verified.
- `egressGate` — a pre-send gate that lowers the prune trigger toward a window-anchored line; off by default because the plugin cannot see provider usage.

**Metrics and replay:** `metrics` / `metricsLog` (bounded, zero-PII per-request accounting) and `scripts/replay.mjs` for per-turn savings and prefix-cache stability. Fixture numbers: default **82.18%** saved (2/7 turns reuse the prefix), `historyTrim:false` 47.94%, `slimOnArrival:false` 61.72%, `preset:"safe"` 33.66% (3/7).

**Safe preset:** `preset: "safe"` = `historyTrim` off, strict pinning, recall on, summarize/truncate/structured/slim/egress off — one switch for the conservative configuration.

## Installation

When loaded as a folder, dependencies are not installed automatically; install `sharp` once in the plugin directory:

```bash
cd magpie-squeeze
npm install --omit=dev
# or: bun add sharp
```

Then add it to magpie (the first add prepares the Bun host):

```bash
magpie plugin add .
magpie plugin --json          # confirm middleware / hooks both loaded
```

After upgrading an installed local directory, run `magpie plugin off magpie-squeeze` then `magpie plugin on magpie-squeeze` so the Bun host loads the new source too. When only the middleware entry changes, the gateway checks the file periodically.

## Options

```bash
magpie plugin options magpie-squeeze '{"maxEdge":1568,"quality":82,"toolDedupe":true,"truncateToolText":true,"cacheControl":"auto"}'
```

From 0.4.0, `toolDedupe` (content-chunks) and `historyPrune` are on by default; 0.5.0 adds `snapshotFold`, `inputPrune`, `slimOnArrival`, `recall` as default-on and turns `historyTrim` on as a trial. Read the current options, merge your changes into the existing JSON, then submit the whole object; to roll back the default rewriting, add the explicit `false` switches (`"toolDedupe":false,"historyPrune":false,"inputPrune":false,"snapshotFold":false,"historyTrim":false`).

### Presets

`"preset": "safe"` is a one-switch conservative profile: `historyTrim` off, `historyPrune.pinMode:"strict"`, `recall` on, `summarize`/`truncateToolText`/`structuredTrim`/`slimOnArrival`/`egressGate` off. Explicit options always win over the preset; a misspelled preset name changes nothing (fail-safe). Measured on the 8-turn fixture: 33.66% saved with 3/7 turns reusing the prefix, versus 82.18% / 2-of-7 for the tuned defaults. Other presets do not exist — any value but `"safe"` is the default configuration.

### Migrating from 0.3.0

0.3.0 had this-turn dedupe on by default, 24000-char truncation on by default, and `cacheControl: "auto"` by default. 0.3.1 turned all three off by default; 0.4.0 default-on turns this-turn dedupe (`toolDedupe`, content-chunks) and history pruning (`historyPrune`) back on, while **lossy truncation and automatic cache breakpoints stay off by default**:

- `toolDelta: true` (and the exact dedupe it enabled by default) becomes `"toolDedupe": true` (default `true` in 0.4.0); the chunk mode is chosen by `"toolDedupeMode": "content-chunks"` (default) or `"legacy"`.
- The old `truncateToolAbove: 24000` that took effect directly now requires `"truncateToolText": true` first (**still off by default**); `truncateToolAbove`, `head`, `tail`, `trim` remain the threshold and mode.
- `cacheControl` still defaults to `"off"`; only an explicit `"auto"` adds breakpoints.

After upgrading, the old `toolDelta` key is ignored, and a standalone numeric `truncateToolAbove` no longer triggers truncation; this is deliberate, to avoid silently going back to 24000-char truncation after an upgrade. To keep the old behavior, submit this explicitly in a new session:

```bash
magpie plugin options magpie-squeeze '{"toolDedupe":true,"truncateToolText":true,"truncateToolAbove":24000,"trim":"head-tail","cacheControl":"auto"}'
```

The history example below limits history-image omission to Responses and keeps the most recent turn's images. History tool truncation and blank-line folding apply only to Anthropic, Chat and Responses, excluding Gemini. They are independent of this turn's `toolDedupe` / `truncateToolText`.

```bash
magpie plugin options magpie-squeeze
magpie plugin options magpie-squeeze '{"historyTrim":{"maxToolLength":8000,"truncationMode":"head","foldBlankLines":true,"protocols":["anthropic","chat","responses"]},"historyImageKeepTurns":1,"historyImagePlaceholder":"image-slim","historyImageProtocols":["responses"]}'
```

`historyTrim.protocols` and `historyImageProtocols` take case-sensitive arrays of Magpie protocol names (`anthropic`, `chat`, `responses`, `gemini`). When omitted, the enabled history rewriting applies to all supported protocols. An empty array or a non-array matches no protocol, and unknown values match none. The two only limit their own kind of history rewriting; this turn's dedupe, truncation and image re-encoding remain controlled by their own options.

Setting `historyTrim` to `false` turns off both history tool truncation and blank-line folding. To turn off only folding, set `historyTrim.foldBlankLines` to `false`. To turn off history-image omission, set `historyImageKeepTurns` to `0`.

| Option | Default | Purpose |
|---|---|---|
| `preset` | `"default"` | `"default"` (tuned defaults) or `"safe"` (safe preset, see Presets above). Any other value is ignored and the tuned defaults apply. Explicit options always win over preset values |
| `gatewayTimeoutMs` | _(none)_ | Host-supplied cap for Magpie's async request hook, in milliseconds. The plugin has no default for it; the effective hook deadline is `min(selfTimeoutMs, gatewayTimeoutMs)` when the host supplies one, and `selfTimeoutMs` (2500 ms) otherwise |
| `selfTimeoutMs` | `2500` | The plugin's own compression timeout, in milliseconds. Enforced by the async hook and by the synchronous middleware (a wall-clock check between stages, plus `ctx.signal`); the middleware passes the request through unchanged when it fires |
| `maxEdge` | `1568` | Long-edge cap for the resize path. Full-resolution lossless screenshots keep their size |
| `quality` | `82` | JPEG quality |
| `minBytes` | `65536` | Minimum image byte size to enter re-encoding. Duplicate-image matching is decided separately |
| `keepPng` | `true` | Regular PNGs stay PNG after re-encoding, keeping the alpha channel. Full-resolution lossless screenshots always output PNG |
| `losslessScreenshots` | `true` | Enable full-resolution lossless compression for eligible PNG screenshots |
| `bppScreenshotMax` | `0.5` | Maximum compression density for the screenshot heuristic, in original bytes ÷ pixels |
| `maxScreenshotPixels` | `16000000` | Maximum pixel count for the full-resolution lossless path |
| `pngAdaptiveFiltering` | `true` | Use Sharp's adaptive lossless PNG filters for ordinary opaque PNGs when the request has enough time; screenshot and transparent PNG paths keep their stable recipes |
| `pngAdaptiveMaxPixels` | `2000000` | Pixel limit for the adaptive `pngKeep` path; larger images use the regular filter-none path |
| `pngAdaptiveMinRemainingMs` | `1100` | Minimum remaining image-hook time before starting adaptive PNG encoding; if the deadline is closer, the request uses the regular path |
| `alphaFlatten` | `false` | Explicitly allow flattening convertible transparent PNGs onto `alphaBg` and outputting JPEG |
| `alphaBg` | `"#ffffff"` | Flatten background, accepts `#rgb` or `#rrggbb` |
| `toolDedupe` | `true` | **On by default.** Exact dedupe and line diff of this turn's tool text; set `false` for byte-for-byte passthrough. Mode via `toolDedupeMode` |
| `toolDedupeMode` | `"content-chunks"` | `toolDedupe` mode: `"content-chunks"` (default, chunk search, catches out-of-place duplicates) or `"legacy"` (old exact dedupe + greedy line diff) |
| `dedupeMin` | `512` | Minimum character count for tool-result dedupe/diff when `toolDedupe` is in effect |
| `truncateToolText` | `false` | Set to `true` explicitly to lossy-truncate this turn's oversized tool text (**off by default**). Independent of `toolDedupe` |
| `truncateToolAbove` | `24000` | `truncateToolText` threshold in UTF-16 code units. `head` default 9000, `tail` default 3000 |
| `trim` | `"head-tail"` | Under `truncateToolText`, set `"smart"` to keep extra diagnostic lines from oversized tool results, still marking what was omitted |
| `imageDedupe` | `true` | Replace exact duplicate image copies in this turn with a placeholder pointing at the original |
| `historyTrim` | `true` (trial) | `true` enables history tool-text truncation with default settings; an object can override the sub-options below; `false` turns it off |
| `historyTrim.maxToolLength` | `2000` | Truncation length for historical tool text in UTF-16 code units, range `256`–`1000000`, independent of this turn's `truncateToolAbove` |
| `historyTrim.truncationMode` | `"head"` | `"head"` keeps the start, `"head-tail"` keeps start and end. Independent of this turn's `trim` |
| `historyTrim.foldBlankLines` | `false` | Set `true` explicitly to fold blank lines in eligible historical plain-text messages |
| `historyTrim.protocols` | omitted (all supported) | Limits both history tool truncation and blank-line folding to the listed protocols |
| `historyTrim.cacheAlign` | `false` | **Off by default (opt-in).** Set `true` to build one age-ordered wire-byte batch for eligible history trimming and history pruning. The incomplete tail stays original, committed trim and prune markers stay byte-identical next turn, and locally proven arrival-slim re-reads are force-reproduced even when `snapshotFold` or `historyPrune` is off. Any value other than boolean `true` keeps it off |
| `historyTrim.batchBytes` | `100000` | Bytes saved per committed `historyTrim.cacheAlign` batch. Positive integer `1`–`16MiB` (`16777216`); missing, zero, negative, non-integer or non-number values fall back to `100000`; above the ceiling clamps to `16MiB`. Ignored when `cacheAlign` is off |
| `slimOnArrival` | `true` | **On by default.** Head-cut a large re-read on arrival (see below); `false` turns it off. Only effective when `toolDedupe` is on (the current-turn family master switch) and only after dedupe produced no replacement for the field |
| `slimOnArrival.minChars` | `8192` | A current-turn result must be at least this long (UTF-16 code units) to be slimmed on arrival. Range `1024`–`1MiB`; raised to at least `headChars + 1` |
| `slimOnArrival.headChars` | `2000` | Head kept by the arrival placeholder; defaults to `historyTrim`'s effective `maxToolLength`, so a slimmed re-read is byte-identical to what `historyTrim` produces for it next turn. Range `256`–`1000000` |
| `historyPrune` | `true` | **On by default.** Old tool-result pruning; set `false` to disable, or an object overrides the sub-options below |
| `historyPrune.triggerBytes` | `200000` | UTF-8 byte threshold for tool-result text in the request; unchanged below it. Range `1024`–`16MiB` |
| `historyPrune.targetBytes` | `100000` | Prune until total tool-result text is at or below this, starting from the earliest complete turn. Capped at trigger when above it |
| `historyPrune.minFieldBytes` | `4096` | A single tool-result text must be at least this large to be a candidate. Range `256`–`1MiB` |
| `historyPrune.scanMax` | `16777216` (16 MiB) | Character budget for parsing, verification and counting; exhausting it makes the whole request pass through. Default 16 MiB, scan-only ceiling 32 MiB (`33554432`); raising it does not raise `triggerBytes`/`targetBytes`/`batchBytes` or the tail watermark (fixed 16 MiB ceiling). Absent, negative or non-integer values use the 16 MiB default; values above the ceiling clamp to 32 MiB (never silently back to 8 MiB). `0` stays valid and fails closed |
| `historyPrune.maxNodes` | `65536` | Visited-node budget for the same preflight walk, source lookup and decoded-JSON walk; exhausting it makes the whole request pass through. Default 65,536, hard ceiling 262,144 (values above it clamp to the ceiling); absent, negative or non-integer values use the default. `0` is valid and fails closed. With the default, histories of 1022/1023/2000 tool turns fit and still prune; roughly 4,000 tool turns fit before the node ceiling |
| `historyPrune.protocols` | omitted (all supported) | Enable only for the listed protocols |
| `historyPrune.cacheAlign` | `true` | Prune in fixed watermark batches so a settled pruned prefix stays byte-identical across appended turns. `false` keeps the legacy greedy pass |
| `historyPrune.batchBytes` | `triggerBytes - targetBytes` | Bytes saved per watermark batch; an explicit positive integer overrides the default. Range `1`–`16MiB` |
| `historyPrune.pinMode` | `"loose"` | Which reserved-keyword fragments pin their field verbatim in the preflight. `"loose"` (default) pins only real squeeze markers (`[history pruned:`, `[stale snapshot:`, …) and locator-shaped fragments (carrying a `message N` / `text N` ordinal or a `lines A-B unchanged` range, which might be a malformed locator naming a real source). `"strict"` restores the 0.4.3 rule: any unparseable fragment (`[9 lines omitted]`, `lines omitted]`, `已省略`) pins its whole field. Valid locators, signed blocks and cache breakpoints pin identically in both modes. Loose is what lets the default reach 82.18% on the 8-turn fixture; strict gives 62.68% (42.26% in the first historyTrim trial, before arrival slimming and the fold-superseder weak pin added ~20pp) |
| `recall` | `true` | **On by default.** Every pruned original is kept verbatim in a local append-only log and each stub carries a `[recall: facet#hash]` token; three MCP tools and the `magpie-squeeze-recall` CLI read it back. Set `false` to disable logging and tokens (pruning then becomes irreversible). Sub-options: `maxStoreBytes` 32 MiB, `maxRecords` 512, `retentionDays` 7, `minLogChars` 64 |
| `snapshotFold` | `true` | **On by default.** Fold stale same-target snapshots (a re-read file, or the same read-only command run again) into `[stale snapshot: …]`. Needs `minBytes` (default `512`) as its floor. Set `false` to disable; automatically off when `historyPrune` is `false`, unless `snapshotFold:true` is given |
| `inputPrune` | `true` | **On by default.** Prune bloated historical tool-call **arguments**; set `false` to disable, or an object overrides the sub-options below. Automatically off when `historyPrune` is `false`, unless `inputPrune:true` is given |
| `inputPrune.supersedeWrites` | `true` | Replace a historical `Write`/`Edit` payload already superseded by a later complete successful full-file `Read` or `Write` on the same path |
| `inputPrune.purgeErrors` | `true` | Replace the arguments of a failed call after `errorTurnDelay` model turns; the error result itself is kept |
| `inputPrune.errorTurnDelay` | `4` | Model turns that must pass after the failed call. Minimum `1` |
| `inputPrune.minBytes` | `1024` | Minimum argument/field size to consider. Minimum `128` |
| `structuredTrim` | `false` | Set `true` explicitly to distill **historical** tool results by shape (test logs, listings, large JSON). Opt-in, independent of `truncateToolText` |
| `structuredTrim` cut | see text | `headLines` `12` (`20` for a flat list), `tailLines` `15` (`10`), `perFile` `3`, `maxFiles` `40`, `blockBudget` `8000`, `minBytes` `4096` |
| `summarize` | `false` | **Off by default.** LLM summarization (L2): replaces the oldest history span with one summary checkpoint, the only stage that caps absolute growth. Double-gated (context ≥ 80% of `windowChars`, prose ≥ 50% of the window); needs a configured summarizer — `ctx.summarize`, `summarize.module` (a JS file exporting `summarize`), or `summarize.endpoint` (OpenAI-compatible chat-completions URL, operator-supplied `headers` for auth). Sub-options: `windowChars` `1048576`, `contextRatio` `0.8`, `proseRatio` `0.5`, `maxSummaryChars` `4096`, `minSpanChars` `20000`, `retainTurns` `1`, `timeoutMs` `60000` |
| `egressGate` | `false` | **Off by default (opt-in).** Pre-send egress gate (see above): when the projected context crosses `min(windowChars × contextRatio, windowChars − outputBudgetChars − 0.02 × windowChars)`, the `historyPrune` trigger/target are lowered toward a retained tail of `windowChars × retainRatio`. Only an explicit `true` or an object with `"enabled": true` turns it on — it runs unanchored (no provider usage is visible to the plugin), so a wrong window only moves when it fires. Inert when `historyPrune` is `false` |
| `egressGate.windowChars` | `1048576` | The model's context window in chars; set it from the model's real window. Range `1024`–`64MiB`. Keep in sync with `summarize.windowChars` |
| `egressGate.contextRatio` | `0.8` | Line A: the gate fires at this fraction of the window. Range `0`–`1` |
| `egressGate.outputBudgetChars` | `0.25 × windowChars` | Output budget reserved by line B; `null` (default) means `0.25 × windowChars`. Range `0`–`64MiB` |
| `egressGate.retainRatio` | `0.2` | Retained tail after compaction, as a fraction of the window. Range `0`–`1` |
| `egressGate.charsPerToken` | `3.5` | Chars per token for the (dormant) usage-anchor conversion only |
| `egressGate.lastPromptTokens` | omitted | Optional usage anchor: the previous request's prompt tokens, from the host (`ctx.lastPromptTokens`) or config. Nothing in Magpie supplies it today |
| `metrics` | `false` | Exact before/after wire accounting per request into the in-process snapshot. Bodies above `256 KiB` are reported as `estimated`, with `savedBytes: null` and `savingsPct: null` (never a stage-hit count) rather than measured twice |
| `metricsLog` | `false` | Emit one `squeeze: metrics {…}` JSON line per request (protocol, byte counts, stage counts, skip reason; never text or secrets). Implies a cheap stage-count summary; does not measure exact bytes unless `metrics` is also on |
| `historyImageKeepTurns` | `0` | `0` disables. Set `1`–`32` to keep the most recent N user turns (including this one); earlier inline images that can be safely replaced become placeholders. Images inside a cache-breakpoint-protected prefix are always kept |
| `historyImageProtocols` | omitted (all supported) | Limits history-image omission to the listed protocols |
| `historyImagePlaceholder` | `"text"` | Default placeholder is `[historical image omitted]`. `"image-slim"` switches the slot format for Responses only, still requiring `historyImageKeepTurns` |
| `cacheControl` | `"off"` | Only an explicit `"auto"` adds breakpoints to tool definitions and raw plain-text messages. Existing breakpoints or exceeding the scan cap (1,024 messages / 4,096 content blocks) keeps the client's setting. Any non-`"auto"` value injects nothing. An automatic breakpoint is also skipped for a request whose history was actually rewritten |
| `tailCacheControl` | `"watermark"` | Controls how rolling tail `cache_control` on the active tail (when the final message row carries a breakpoint) interacts with compaction. `"watermark"` (default) keeps the cached prefix untouched while the message text stays below `tailWatermarkBytes` (which defaults to `triggerBytes`), then peels off only the rolling tail breakpoint so compaction runs in cache-aligned batches while any earlier explicit row breakpoint stays protected; `"strict"` locks `0..finalRow`; `"bypass"` always peels rolling tail breakpoints |
| `tailWatermarkBytes` | `triggerBytes` (`200000`) | The `"watermark"` high-watermark, in UTF-8 bytes of the text in the message array (`messages`/`contents`/`input`: message text, tool-result text, JSON-string tool arguments, image base64; before JSON quoting, excluding `system`/`tools` and object keys). Absent, non-integer or out-of-range values fall back to `triggerBytes`. Range `1024`–`16MiB` |
| `scanMax` | `8388608` | Middleware-wide history scan character budget, to protect the middleware's 250ms. Separate from `historyPrune.scanMax` (default 16 MiB); the prune preflight's node budget is `historyPrune.maxNodes` (default 65,536, hard max 262,144) regardless of this value |
| `historyWindowMessages` | `1024` | Number of messages immediately before the current row considered by content-chunks; range `1`–`4096`, with scan, field and node budgets still applying |
| `debug` | `false` | Log each stage's per-request counts (`dedupe`, `truncate`, `imgDedupe`, `historyImages`, `historyTrim`, `snapshotFold`, `structured`, `inputPrune`, `historyPrune`) plus image-processing stats; implies `metricsLog` |

## Supported protocols

`ctx.protocol` handles all four; the writable zone is decided as follows:

| Protocol | Writable zone | Image block | Text block |
|---|---|---|---|
| `anthropic` | Last `role:"user"` | `image.source.base64` | `text` / `tool_result.content` |
| `chat` | Last `user` or `tool` | data URL in `image_url.url` | `text` / string |
| `responses` | Last user message or `function_call_output` | `input_image.image_url` | `input_text` / `output` |
| `gemini` | Last `role:"user"` contents | `inlineData` / `inline_data` | `functionResponse.response`'s `output` / `result` / `content` / `stdout` strings |

## Client-side long-output recall

This is a **client-invoked** local command, not part of the gateway runtime. It runs a test once, stores the raw output locally, and prints a shorter result to the console. The gateway never calls it, and installing the plugin does not enable it; whether to use it is up to the user at the terminal.

The first supported source is `node --test`'s TAP output, for clients that already have a terminal tool. The command runs the test once, keeps failing assertions, stack traces, source line numbers and statistics, folds passing cases, and prints a command to recall the original by log line number plus an opaque record ID. The command passes through the test process's exit status. **What gets printed to the console is exactly what the client's terminal tool sees**, and the gateway only forwards that portion as the tool result, so the original stays local and is not sent upstream. If the original or a recalled slice still appears in the terminal, it will of course also enter the next request as a normal tool result — when you need "don't hand the evidence upstream", use recall and read only the lines you need.

```bash
# Run the tests in the current directory (equivalent to node --test --test-reporter=tap) and print a summary
magpie-squeeze-output run

# Run your own node test command; adds --test-reporter=tap if no reporter is given
magpie-squeeze-output run -- node --test --test-reporter=tap test/foo.test.js

# Recall the original by record ID and a line range from the raw log (1-based, inclusive)
magpie-squeeze-output read r-1234567890abcdef --lines 18-26 --numbers

# Cleanup: by default clears expired records; --all clears all of this user's records; --id deletes one
magpie-squeeze-output gc
```

`run`'s output looks like:

```
# node --test summary — record r-1234567890abcdef (exit 1)
# 6 tests · 3 pass · 3 fail · 139ms

## FAIL fails middle [testCodeFailure] @ /work/test/demo.test.js:6:1
  middle evidence marker …
  operator: strictEqual
  actual:   …
  expected: …
  stack:
    TestContext.<anonymous> (file:///work/test/demo.test.js:8:10)
    …
# 3 passing tests folded (not shown).
# full log: 3131 B / 99 lines. read any slice with:
#   magpie-squeeze-output read r-1234567890abcdef --lines 1-99
```

### Where the original is stored, and how big

- The location is the caller's private local directory: `$MAGPIE_SQUEEZE_OUTPUT_HOME` (when set), otherwise `${XDG_CACHE_HOME:-~/.cache}/magpie-squeeze/output-recall`, then a per-local-user subdirectory (uid + home hash), with directory mode `0700` and file mode `0600`. Before every read, write and cleanup it checks that this user directory is still owned by the user, is not a symlink, and has no group/other permission bits; if not, it refuses to use that storage (recall exits `4`, and a write falls back to the original text) rather than writing somewhere else. Different local users cannot see each other, and nothing is written into Magpie's own data directory.
- Per user the default is at most `32` records, `32 MiB` total, kept `7` days; one read is at most `500` lines / `1 MiB`. **Capture/save share an `8 MiB` cap** (`stdout` and `stderr` combined); saving a record, eviction and publishing all happen atomically under one cross-process lock; a failed write undoes a half write, and `gc` can clear any leftover orphan files. When over the limit, the oldest are evicted first, but **it first checks whether the new record fits; if not, it delivers the original text and keeps the old records** — it does not delete valid old evidence to make room for one that won't fit.
- These limits can be tuned with environment variables: `MAGPIE_SQUEEZE_OUTPUT_HOME`, `MAGPIE_SQUEEZE_OUTPUT_MAX_RECORDS`, `MAGPIE_SQUEEZE_OUTPUT_MAX_BYTES`, `MAGPIE_SQUEEZE_OUTPUT_RETENTION_DAYS`, `MAGPIE_SQUEEZE_OUTPUT_CAP_BYTES`, `MAGPIE_SQUEEZE_OUTPUT_READ_MAX_BYTES`, `MAGPIE_SQUEEZE_OUTPUT_READ_MAX_LINES`, `MAGPIE_SQUEEZE_OUTPUT_TIMEOUT_MS`.
- A record stores **this one command's raw test output**, with `stdout` and `stderr` kept as their own bytes (multi-byte UTF-8 across chunks is not re-encoded); when both are non-empty they are joined into one record with a `# ---- stderr ----` marker line, and recall reads line numbers over that same joined text. It does not capture other processes, read other logs in the environment, or make network requests.
- Metadata kept next to each record stays local: exit status, TAP statistics, raw bytes/lines, read count and cumulative read bytes, and **that run's command arguments (up to 32 items)**. All of it is local, expires with the record or is deleted by `gc`; clear it all when you need to clean up.
- Recall reads only the file for its record ID. The ID must be `r-` plus 16 hex digits; the record file must be a regular file inside the storage directory — if it has been replaced by a symlink or points elsewhere it is refused. `--max-bytes` / `--max-lines` can only tighten the limits recorded at save time; passing larger values does not loosen them.

### Exit status and back-off

- `run` passes through the test process's exit status as-is: `0` when tests pass, the corresponding non-zero when they fail; a signal-terminated process maps to `128+signal` (using the platform signal number, e.g. `SIGUSR2` gives `140`); a timeout gives `124`.
- In the following cases it **delivers the raw output as-is**, saves no record, and the exit status still comes from the test process: the output is not recognizable TAP; the TAP is incomplete (only a version header, no results or plan); it contains non-comment lines that cannot be classified and no failing result; it reports an unexplainable fatal error with no test results; the raw output exceeds the `8 MiB` capture cap (then it streams the full original, never truncating the tail, and runs only once); a line in the log is larger than one read's byte cap, making line-complete recall impossible; the raw output cannot be written to the local directory; the summary is not shorter than the original (no real byte gain); the record-count limit is `0` (same as not saving: deliver the original, take no storage lock, touch no existing records).
- The summary **keeps all failing assertions** (error message, operator, actual/expected values, code, stack, file line numbers) and statistics, and prints a `read` command shown to fetch it back in one go; only when the summary is no shorter than the original does it deliver the original, never trimming failures or the recall entry point to squeeze bytes.
- `read`'s exit status: `0` on success; `4` for an invalid ID, an out-of-range slice, exceeding a single-read limit, an unsafe path, or a non-private storage directory; `4` when the record is missing or expired. Each recall accumulates read bytes and count in the record's metadata (cross-process locked; the count matches the successful response), verifiable via `read`'s stderr hint.
- A timeout terminates and waits only for the direct child; if a grandchild still holds the output pipe, it waits at most about `0.6 s` more, then forces a finish and exits with `124`, never waiting forever.

With `node --test`, the command runs tests only under an explicit `run`, and only once; the summary folds passing cases and keeps failing assertions, stacks, file line numbers and statistics. When the format is unrecognized, saving fails, a limit is exceeded, or there is no real byte gain, it does not re-run the tests — it falls back to the raw output.

## Metrics and offline replay

`"metrics": true` logs one bounded line per request: protocol, before/after bytes and savings (or `null` when the body is over 256 KiB and only estimated), per-stage counts (`historyTrim`, `historyPrune`, `snapshotFold`, `structuredTrim`, `inputPrune`, `slim`, `egressGate`, `toolDedupe`, `imgDedupe`, `historyImages`, `truncate`), timing (`onRequestMs`, `preparePruneMs`, `inputPruneMs`) and a skip reason. No text, arguments or keys are ever written. `"metricsLog": true` appends the same line to a local file.

`node scripts/replay.mjs` replays the 8-turn fixture turn by turn and prints per-turn before/after bytes, savings, active stage and whether the next turn's prefix was reused or invalidated; `--options` and `--summarize-stub` reproduce the supported variants in this README. The script currently has no `--prefix` option.

## Verification

Run in a sandbox without touching your own config or sign-ins:

```bash
sb=$(mktemp -d)
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache \
        MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }

m plugin add ./magpie-squeeze </dev/null
m plugin --json
m provider test <provider>
m quota
```

For acceptance, compare upstream bytes with the same input, check changed lines, history content and image parameters, and record the actual model's input and cache tokens separately. The plugin side only guarantees upstream bytes and markers; whether the provider hits cache and how many tokens are saved is decided by the model's `usage`. The plugin does not claim that default settings reduce your bill or slow context growth.

Verifying default-on and rollback: with defaults (empty options or absent keys) this-turn dedupe (`toolDedupe`, content-chunks) and history pruning (`historyPrune`) should trigger, and the request should not grow. When `{"toolDedupe":false,"historyPrune":false}` is submitted explicitly, this turn's tool text, the history array and the client's existing `cache_control` that reach upstream should all be byte-for-byte identical (the same as the original request "without the plugin"). Then submit only `{"toolDedupe":false}` (only F off, history pruning still on) and only `{"historyPrune":false}` (only C off, dedupe still on), confirming each affects only its own capability; `"truncateToolText":true` alone truncates and does not dedupe. Test the default image behavior (re-encoding and duplicate-image omission) separately: with all other bytes unchanged, check whether duplicates become placeholders, whether originals are kept, and whether tool-call IDs and signature blocks stay untouched; do not mix its saving into claims about text rewriting.

When verifying history tool truncation, compare `historyTrim: false` and `historyTrim: {"maxToolLength":2000}` on the same request. Check that eligible old tool text is shorter and tool-call IDs still match. This turn's tool result should be the same as with `historyTrim` off; for the test, pick a result that will not trigger diff compression or this-turn truncation.

When verifying blank-line folding, place a run of newlines both inside and outside a code fence in a historical plain-text message, and compare the upstream request with `foldBlankLines` `false` and `true`. After enabling, only runs of three or more newlines outside the fence should shrink to two; text inside the fence and this turn's text should stay as-is.

When verifying history-image omission, give four user turns one distinct inline image each, with assistant replies between them. Compare the request sent upstream on turn 4. `0` keeps the history images. `1` keeps turn 4's image and replaces eligible images from turns 1–3 with placeholders. Under Responses, also switch to `"image-slim"` and check each replaced image has a corresponding `input_text` in its original position. After adding an explicit `cache_control` to an Anthropic request, `1` should also keep the history images.

Local unit tests (Node 22):

```bash
cd magpie-squeeze
npm install --omit=dev
node --test
```

Re-test the image hook with the Bun runtime Magpie downloads (adjust the path to the local cache; the Windows executable has `.exe`):

```bash
"${XDG_CACHE_HOME:-$HOME/.cache}/magpie/bun/1.4.2/magpie-bun" test test/images.test.cjs
```

### 0.5.2

The package metadata and release checks were tightened: the Magpie manifest is included in npm packages, the package declares its Node 22 runtime, `sharp` is upgraded to the security-fixed 0.35.6 line, and the publish guard stops on unexpected registry responses. Opaque screenshot encoding now uses the smaller lossless PNG path and successful image cache entries up to 4 MiB are reused across turns. The replay documentation now matches the supported command-line options. The default fixture replay remains a gateway-side wire-byte measurement, not a provider billing or cache-hit claim.

### 0.5.0

New default-on passes: **`snapshotFold`** (stale same-target copies), **`inputPrune`** (superseded/failed historical tool-call arguments), **`slimOnArrival`** (head-cut a re-read on arrival to next turn's exact bytes), **`recall`** (append-only local log + `[recall:]` tokens + three MCP tools + CLI), and **`historyTrim`** turned on as a trial (five defects fixed from the first cut). New opt-in: **`structuredTrim`**, **`summarize`** (LLM compaction, no model by default), **`egressGate`** (off; no provider usage visible). New core: **cache-aligned `historyPrune` batches** (`cacheAlign`/`batchBytes`, row-order commits so a settled prefix is byte-identical) and opt-in **cache-aligned `historyTrim` batches** (`historyTrim.cacheAlign`/`batchBytes`, default off; wire-byte measured, copy-on-write, recall-token stubs idempotent, weak-superseder force identity). In the current implementation, cache-aligned `historyTrim` and eligible `historyPrune` writes share one age-ordered wire-byte batch, and joint prune markers are reserved from later `snapshotFold` rewrites. Replay on the bundled fixture with `batchBytes:100000` saves 71.57% and reuses 3/7 prefixes (experimental; provider cache hit rates are not measured). Other additions: **narrowed protection** (message-row breakpoints protect their `0..K` prefix only; `system`/`tools` protect nothing; signed blocks pin only their carrier), **`historyPrune.pinMode`**, **entity-label staleness scoring**, **UTF-8 tail watermark**, **`metrics`/`metricsLog` + `scripts/replay.mjs`**, **`preset:"safe"`**. P0 fixes: `jsonLen` crash on array-valued fields, plain-text errors taken as success, Gemini tool names dropped in structured mode. Safety follow-ups: recall label shape/metadata check (path traversal), hook budget skips already-logged originals and reports every way the log can fail, Gemini enters the recall enumerator, chat `role:"function"` treated as a tool result, one `is_error` value rule on all protocols, and summary span never deletes text the log does not hold (checkpoint header states what was verified). Replay: default 82.18% saved (2/7 prefix reuse), safe 33.66% (3/7); full suite 607 tests green under Node 22.

### 0.4.2 (local patch candidate)

- **Protected requests keep safe image dedupe.** With `historyPrune` on by default, a request carrying an explicit `cache_control`, signed/redacted thinking, or an encrypted field no longer silently skips *all* rewriting. It now leaves the protected history, tool text, cache breakpoints and history images byte-for-byte untouched, and applies only exact duplicate-image omission inside the current writable message (skipped when that message itself carries a breakpoint, signature, encrypted field or an existing marker/locator). Unknown shapes, unsafe references and exhausted scan budgets still pass the whole request through unchanged. This restores the duplicate-image omission that is safe in these cases without opening the protected lossy paths.
- **Order-independent preflight.** The protected-field precheck no longer stops at the first protected field: it records protection and finishes the reference and budget checks, so a reference found before or after a protected field yields the same outcome regardless of JSON key order. An unverifiable reference or an exhausted budget still passes the whole request through unchanged. A top-level automatic cache breakpoint (which may cover the current row) keeps the whole request as sent; a system-local or history-only breakpoint still allows the current-message image-only pass.
- Documentation: the summary now leads with "tool output is rewritten by default" and the next-turn prompt-prefix cache cost; `historyPrune` is described as lossy (the model no longer sees old successful results); the image-only safe path and its fail-closed boundaries are spelled out. Switches and defaults are unchanged.

### 0.4.0

- New plugin icon (`icon.png` / `magpie.icon`) and install-list display name `Squeeze`.
- `toolDedupe` and `historyPrune` turned on by default (see above); lossy truncation and automatic cache breakpoints stay off by default.
- New client-side local command `magpie-squeeze-output`.

- `historyPrune` **on by default** (`true`; set `false` to disable): once tool-result text reaches `triggerBytes`, starting from the earliest complete historical turn it replaces provably successful old tool results, in place, with one ASCII omission marker until the total drops to `targetBytes`. **This is lossy**: the replaced text is gone from later requests, so the model no longer sees those old results' original content and it cannot be rebuilt from the marker. Keeps the current call chain, the most recent complete turn, unpaired/error/unknown-status results, signatures, explicit cache breakpoints, and originals pinned by diff/image references; if a reference cannot be verified, the whole request passes through. Protocol-level `completed` is not taken as command success. A *known* protection (explicit `cache_control`, signed/redacted thinking, encrypted field) still allows the current-message-only duplicate-image omission described above, never history rewriting.
- `toolDedupe` **on by default** (`true`, `toolDedupeMode` default `"content-chunks"`; set `false` for byte-for-byte passthrough).
- Pruning runs after `historyTrim` and before the diff index and image locations; after rewriting history it skips the `cacheControl:"auto"` automatic breakpoint. Independent replay and character-for-character rebuild are in `bench-prune/`.
- New client-side local command `magpie-squeeze-output` (package `bin`, see "Client-side long-output recall"): runs only when explicitly invoked, runs `node --test` once and saves the raw output to a private local directory, and prints to the console a summary keeping failure evidence and statistics plus a recall command by record ID / line number; the gateway does not call it, and the original is not sent upstream.

### 0.3.0

- Default behavior changed to: re-encode uploaded images, omit duplicate images; this turn's tool text is kept verbatim, and exact dedupe, line diff and truncation all require explicit opt-in (`toolDedupe` / `truncateToolText`), with `cacheControl` defaulting to `off`.
- All model-visible markers became neutral English, still recognizing 0.3.0's Chinese markers and the image-slim format.
- With text rewriting on, this turn's tool text supports multi-hunk diff and references by contiguous history line numbers; smart truncation can be turned on as needed to keep diagnostic lines from the middle of long logs.
- First-upload PNG screenshots prefer their original size and pixels; transparent PNGs keep their alpha channel, and WebP passes through.
- Duplicate attachments accept equivalent base64 spellings and explicitly reference the kept image content block. History messages stay byte-for-byte unchanged.

### 0.2.1

0.2.0's exact-duplicate placeholder was `[与消息 1 的文本 1完全重复…]`, missing a space between the number and "完全重复"; 0.2.1 adds the space, becoming `[与消息 1 的文本 1 完全重复…]`. Only the placeholder text is affected; the dedupe decision is unchanged.

### 0.2.0 local samples

Compare two versions on the same request, counting serialized bytes as UTF-8. The text sample changes the port number in the middle of a file to `PORT=9999`. The image sample submits the same 1,575,156-byte JPEG as both history and this turn's original, then runs the Bun hook and the middleware in turn.

| Item | 0.1.0 | 0.2.0 |
|---|---:|---:|
| Tool-result field with one line changed in the middle | 5,927 B | 169 B |
| Whole request containing that tool result | 12,369 B | 6,433 B |
| A separate new tool-result field | 5,740 B | 5,740 B |
| This turn's re-sent JPEG content block (JSON + base64) | 949,695 B | 51 B |

The history arrays of the two image requests share the same SHA-256. Of 200 seeded file edits, 178 produced head-tail diff text, and all 178 can be rebuilt verbatim from the referenced history. The cloud model's input tokens and prefix-cache benefit are counted separately via the provider's usage.

An isolated Magpie 0.1.5265 gateway forwarded the same 281-line test request to a local HTTP upstream. When line 141 changed, the whole request the upstream received dropped from 44,661 B to 22,969 B, and the final tool result from 21,368 B to 233 B. The 22,409 B of history JSON hashed identically in both requests, tool-call IDs stayed paired, and changed lines were kept verbatim.

0.1.0 old-version measurements (magpie 0.1.5265, Bun 1.4.4, catpaw/deepseek-v4.1-flash):

| Request | Upstream bytes | input_tokens | Note |
|---|---|---|---|
| A last tool_result duplicates history | 2,840 | 233 | Omits only the prefix still visible in history, keeps the rest |
| B one extra char at the tail | 2,841 | 233 | Duplicate prefix removed, new tail kept |
| C control, completely different content | 4,754 | 611 | No dedupe |

A single 2,120-character tool output repeated saves about 1.9KB / 378 input tokens. The Bun hook compressed the 1,575,156-byte test image to 712,210 bytes, byte-for-byte identical across two outputs.

## 0.4.0 default-on and performance boundaries

From 0.4.0, the gateway main package enables **ContextPilot content-defined chunk dedupe (`toolDedupe` + `toolDedupeMode:"content-chunks"`)** and **history tool-result pruning (`historyPrune`)** **by default**; both can be disabled with an explicit `false` for a byte-for-byte passthrough (see "Independent rollback of each").

- **ContextPilot content-defined chunking (`toolDedupe` default `true`, `toolDedupeMode` default `"content-chunks"`)**: locates head/tail changes and whole-block shifts in duplicate historical text by full-line content, then still verifies source lines, positions and actual online references character by character, with a per-request work budget that falls back to the verified old result when exhausted.
  Behavior branches (keep them distinct):
  - `toolDedupe` absent, or `toolDedupe:true` with `toolDedupeMode` absent: **ContextPilot chunking is on by default**;
  - `toolDedupe:true` with `toolDedupeMode:"legacy"`: the **old exact dedupe + greedy line diff** (same meaning as 0.3.1, no chunking);
  - `toolDedupe:false`: **tool text kept verbatim**, no dedupe, no chunking (rollback).
  **Measured cost (accepted by the user as a known cost of the default behavior)**: on the locked R7h3 combination (middleware `bacad371…`, chunks `844de9fd…`), same-base F-off→F-on (B→C) per suite over three runs:
  - `par4-paired`(n=40): **3/3 over the line**, about 2.8–3.1× (B≈1.1ms→C≈3.0ms, **Call +1.75–3.09ms / Call+Unmarshal +1.85–3.30ms**);
  - `par4-250k`(n=40): **2/3 over the line** (about 1.4×);
  - `extra`(n=160): **run 2 CU only 0.042ms over the `B+1ms` line** (2/3 pass, run 2 slightly over);
  - `locked`(n=800), `zero-hit`: **3/3 pass**.
  **Against the official v0.3.1 dedupe baseline (R→C): passes for all suites, all groups, three runs** (C far below the v0.3.1 baseline).
  The same-base gate at its original threshold still records **NOT-PASS (same-base)** — this is an **accepted, bounded performance delta that grows with the new default**, recorded honestly and **not relabeled as pass**. **No supplier cache-hit or billing benefit is claimed.**

**English (brief):** From 0.4.0 the gateway main package enables ContextPilot content-defined chunking (`toolDedupe` default `true`, `toolDedupeMode` default `"content-chunks"`) and history pruning (`historyPrune` default `true`) BY DEFAULT; both can be disabled with explicit `false` to restore a byte-for-byte passthrough. Behavior branches (keep distinct): (a) `toolDedupe` absent or `true` with `toolDedupeMode` absent → **ContextPilot chunking by default**; (b) `toolDedupe:true` + `toolDedupeMode:"legacy"` → the **legacy exact-dedupe + greedy line delta** (same as 0.3.1); (c) `toolDedupe:false` → **tool text kept verbatim (rollback)**. Measured cost the user accepted AS A KNOWN COST OF THE NEW DEFAULT, same-base F-off→F-on (B→C) per suite over three runs: `par4-paired` (n=40) **3/3 over** ≈2.8–3.1× (**Call +1.75–3.09ms, Call+Unmarshal +1.85–3.30ms**); `par4-250k` (n=40) **2/3 over** (~1.4×); `extra` (n=160) **run2 CU over the `B+1ms` line by only 0.042ms** (2/3 pass); `locked` (n=800) and `zero-hit` **3/3 pass**. The official v0.3.1-dedupe baseline comparison (R→C) passes for all suites over all three runs. The unchanged same-base threshold therefore records **NOT-PASS (same-base)** — an accepted, bounded delta that now applies by default, not relabeled as pass. No supplier cache-hit or billing benefit is claimed.

> **Headroom cross-turn prefix replay** is NOT part of the gateway main package and is NOT a gateway option. It is enabled only via a **separate client-side local MCP adapter** (`magpie-squeeze-client-adapter`, candidate.4) that the user configures explicitly (default off, manual registration, private store). The main package ships no such switch or other gateway option. See that adapter package's README.

## Migrating from the standalone middleware

The gateway config above covers the common migration paths of two older plugins, with a more conservative overall rewrite. Compare the upstream payload with the same request and confirm the kept scope and size changes. Cache hits and token changes on the model side follow the provider's usage.

- `historyTrim` covers `@magpie-community/middleware-history-trim`'s history tool-text truncation and limited blank-line folding. It keeps messages and content blocks and does not port trailing-whitespace cleanup, blank-block merging, system-prompt dedupe, or adjacent-duplicate-message deletion. When used together, Squeeze still recognizes the old plugin's default `\n...[truncated]` suffix and keeps this turn's new tail when deduping against the history prefix.
- `historyImagePlaceholder: "image-slim"` covers the single-slot replacement use of Responses history images, and `historyImageKeepTurns: 1` provides a similar keep scope. Squeeze replaces eligible old inline images only and keeps the originals that references point at. The old image-slim's text splitting and per-agent or per-model filtering remain that plugin's own.
- `@magpie-community/middleware-think-tags`'s response adaptation and `@magpie-community/middleware-param-override`'s request parameter overriding continue to be handled by their own plugins.

## Removal

```bash
magpie plugin rm magpie-squeeze
```

Or by path: `magpie plugin rm ./magpie-squeeze`.

## Known limits

- Image transfer can be measured directly in bytes. Visual tokens are computed from a specific model's image size, tiling and detail settings; JPEG file size cannot be converted to tokens directly.
- **The middleware has no I/O**: moejs has no fetch / timers / Node APIs, so image decoding can only happen in the Bun hook.
- **Don't change parameters or upgrade sharp mid-session**: a change in encoding parameters or encoder version can change the generated image. Switching at the start of a new session is recommended.
- **A very large history stops `historyPrune` entirely, fail-closed**: past the character budget (`historyPrune.scanMax`, 16 MiB default, 32 MiB scan-only max; trigger/target/batch and the tail watermark keep their fixed 16 MiB ceiling) or the preflight's node budget (`historyPrune.maxNodes`, 65,536 default, 262,144 hard max, shared by the walk, source lookup and decoded-JSON walk), the prune plan refuses and the request goes out byte-for-byte unchanged — not compressed, not corrupted. Absent, negative or non-integer budget values use their defaults; values above a ceiling clamp to that ceiling (they never silently fall back to 8 MiB or 16,384 nodes). Histories of 1022/1023/2000 tool turns pass the default node budget and still prune; a low `maxNodes` (including `0`) still fails closed with `PRUNE_PASS`. With the default 65,536 nodes, roughly 4,000 tool turns fit before the node ceiling. Raising `historyPrune.scanMax` recovers the character case and raising `historyPrune.maxNodes` (up to 262,144) recovers the node case.
- **The recall log is bounded and its old tokens expire**: 512 records / 32 MiB / 7 days, oldest evicted first. A long session can evict records that earlier stubs still point at; those tokens then return `not found`. The hook reports a log that cannot be written, but not records the caps evicted later — treat the caps as the lifetime of a token.
- **`summarize` only compacts the oldest span** (never the whole history) and only when a summarizer is configured; it is off by default. A session containing rows the recall log can never hold (under `minLogChars`, already-marked text) compresses less, because the summary span stops before them.
- **The image disk cache is not in Magpie's data directory**: it is at `$XDG_CACHE_HOME/magpie-squeeze/img-v4` (`~/.cache/magpie-squeeze/img-v4` when unset), kept after uninstall and deleted manually when needed; it holds encoded images and "no re-encode benefit" verdict records. Successful encoded images up to 4 MiB are cached for reuse across turns.
- Images are deduplicated only when an exact original exists in the current request. If the client keeps a differently encoded image, deleted the original, or exceeds the history scan budget, this turn's image is kept.
