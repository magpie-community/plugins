<div align="center">
  <img src="assets/icon.svg" width="88" height="88" alt="Magpie Council">
  <h1>Magpie Council</h1>
  <p><strong>Auditable multi-model decisions for agents — MCP server, CLI, and native <a href="https://usemagpie.ai">Magpie</a> sidebar page.</strong></p>
  <p>
    <a href="README.zh-CN.md">简体中文</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#how-it-works">How It Works</a> ·
    <a href="#mcp-tools--presets">MCP Tools</a> ·
    <a href="#native-magpie-page-plugin">Magpie Plugin</a> ·
    <a href="#data-and-security">Security</a> ·
    <a href="CHANGELOG.md">Changelog</a> ·
    <a href="PUBLISHING.md">Publishing</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-0.2.28-3b5fe0?style=flat-square" alt="Version 0.2.28">
    <img src="https://img.shields.io/badge/Go-1.26%2B%20·%20Zero%20CGO-00ADD8?style=flat-square" alt="Go Zero CGO">
    <img src="https://img.shields.io/badge/Magpie-%3E%3D0.1.1340-6366f1?style=flat-square" alt="Magpie >=0.1.1340">
    <img src="https://img.shields.io/badge/license-MIT-10b981?style=flat-square" alt="MIT License">
  </p>
</div>

---

**[Check a sample decision](https://johnwangggg.github.io/magpie-council/demo/)** — no install, no account: follow a recommendation back to the seat and round that supports it, then edit the transcript and watch the audit notice.

---

Use models already configured in your local **Magpie** gateway to review a decision. A council defaults to three seats; given additional rounds, seats can cross-examine one another anonymously before a judge synthesizes the verdict. Use `--seats 1` with one selected model for a second opinion without peer review. A seat is a role, not necessarily a distinct model. The ledger links claims to transcript quotes and rounds, and records a human's decision to adopt, revise, or hold.

Every request goes strictly through your local Magpie gateway (`http://127.0.0.1:3425` or discovered `MAGPIE_ADDR`), so your existing accounts, quota pacing, routing groups, failover, and usage ledger work out of the box with zero extra API keys.

<p align="center"><img src="site/assets/demo.gif" width="760" alt="Magpie Council demo: scored council, evidence ledger, human decision, ADR export"></p>

## Highlights

**The short version** (if you read nothing else):

- **Evidence you can check, not just read.** Every claim carries a verbatim quote; `audit` re-reads the named seat's transcript to confirm it is really there (flipping the stored `verified` flag does not pass), and records the earliest round that supports it.
- **A receipt someone else can verify offline.** `bundle` then `bundle verify` re-checks every hash, the Ed25519 signature, and a `policy_sha256` over the gates the run was judged under, on a machine with no access to your data directory.
- **A gate that stays honest.** `audit --all --baseline ... --fail-on-new` runs one policy over the whole archive in CI and goes red only on regressions, so a team does not have to switch the gate off.
- **Decisions, not prose.** The judge's summary sits beside a per-claim ledger a human can adopt / revise / hold, and the judge's original call stays untouched beside that decision.

**Everything else**

<details>
<summary>Debate engine, scoring, cost control, integrations, and the UI (12 more)</summary>

- **Anti-sycophancy 3-phase debate engine** — Parallel blind opening prevents anchoring bias; anonymous cross-examination (`Participant A/B/C…`) enforces concrete critiques, calibrated confidence (`1–10`), and Borda peer ranking before Judge synthesis.
- **Best-of-N opening drafts** — pass `--drafts 2` (or the MCP `drafts` field) to generate N blind openings per seat; the same seat picks its strongest draft with a one-line rationale, and every draft is kept for audit. Calls per seat become N+1, so this is opt-in for decisions worth the cost.
- **Rubric-scored verdicts** — pass `--criteria "security=40,performance=30,maintainability=30"` (or the MCP `criteria` field); the judge must score every criterion 0–10 with a rationale, and the scores ship with the ledger, transcript, report, and ADR.
- **Ed25519 verdict signatures** — `--sign-key` (or `MAGPIE_COUNCIL_SIGN_KEY`) signs the completed session; `magpie-council verify <id>` re-checks the canonical JSON and reports the key fingerprint. Pin the expected signer out of band with `--expect-fingerprint SHA256:...` (or `--expect-public-key`) so a rewritten `session.json` cannot swap in a different key. Sign after final claim sign-off; any later edit invalidates the signature instead of silently passing.
- **Receipts in the dashboard** — every session page has a **Receipt** link that opens the same self-contained receipt page the CLI writes, with a clear banner saying it was generated live and not hash-verified as a bundle.
- **One policy, three surfaces** — `ui --policy <file>` makes the dashboard judge sessions with the same gates as `audit` and CI. The overlay shows the policy path and enabled gates, and says explicitly when it is on built-in defaults (which may be looser than CI).
- **Archive health** — the dashboard's rail has one entry that audits the newest N completed sessions and shows pass/fail, error counts, and a per-session list; clicking a failure jumps straight into that session's audit panel. It reuses the same per-session policy as the panel, so the two views never disagree.
- **Audit gate everywhere** — `magpie-council audit` (and the `council_audit` MCP tool) checks the session signature + pin, approval-signature coverage and operator pins, per-claim evidence and `file:line` sources, sign-off, rubric completeness, and quorum. `audit --all` runs the same policy over the whole archive and prints a pass/fail table with per-session failures, so a team can gate on the entire decision history, not one file. It accepts an exported `session.json`, so CI can gate an artifact; the dashboard exposes the same report in one click.
- **Opt-in URL evidence checks** — `audit --check-urls` (and MCP `check_urls`) fetches each cited URL once, strips markup, and records whether the quote actually appears on the page. It is off by default, capped (2 MiB body, 10 s timeout, 3 redirects, 20 URLs), refuses private/loopback/link-local addresses after DNS resolution, and supports a host allow list. Results are cached in `source-check.json` next to the session, so the dashboard can show them without ever fetching on its own. `--require-url-sources` turns a miss into a gate failure.
- **Offline-verifiable receipt bundle** — `magpie-council bundle <session_id> --out receipt.zip` packages `session.json`, the ADR, the transcript, the audit report, and a SHA-256 manifest. `bundle verify receipt.zip --expect-fingerprint SHA256:...` re-checks every hash and the Ed25519 signature without the original data directory. Add `--sign-key` when building to seal the manifest itself (`--require-manifest-signature` / `--expect-manifest-fingerprint` on verify), so derived files such as `adr.md` cannot be rewritten together with their hashes.
- **Hard cost budget** — pass `--max-cost 0.25` (or MCP `max_cost_usd`) to cap a run in USD. Every paid call reserves a conservative upper bound before it starts; unpriced models are excluded from selection, and if the next call cannot be reserved the run stops and persists the partial session instead of overspending.
- **Auditable decision ledger** — every claim carries verbatim evidence, verified against the named seat's statement and tagged with the earliest round that supports it. The judge marks adopt / revise / hold, a human can override any claim, and every decision/note is appended to an approval history with operator, timestamp, and source. The ledger is rendered into `transcript.md`, `report.html`, and the `claims` CLI.
- **Unleash each model's full capacity** — Session ingestion scales to the **strongest** participating model's `context_window` (up to 160k runes in `deep` mode); only smaller-window seats get per-call 70%/30% head+tail smart slicing instead of dragging down the entire council.
- **Deep Magpie-native integration** — Zero-config gateway discovery (`MAGPIE_BASE_URL` → `MAGPIE_ADDR` → `~/.config/magpie/gateway.json`), quota-pacing smart selection (`/v1/magpie/quotas?kept=1`), custom Chinese/English provider display-name matching (e.g. `自建中转`), `all_models` (up to 12 seats), per-seat `X-Magpie-Session` route/failover tracing, and automatic compatibility retries (`400/422` params & `502` reasoning-budget exhaustion).
- **Live SSE spectator & 2x PNG share cards** — Debates launched from any terminal or MCP agent appear automatically in the built-in dark/light dashboard and native Magpie sidebar page (`Council / 议会`), complete with sub-second SSE progress, live interim Borda leaderboard, inline operator notes, one-click ADR download, provider right-click quick launch, and zero-dependency Canvas 2D **2x Retina PNG** export.
- **Crash-safe single binary** — Pure Go (zero CGO), OS-level per-session `flock`, atomic `fsync` + `rename` persistence (`session.json`, `transcript.md`, standalone `report.html`), orphan-runner detection, and seamless `--session` continuation.

</details>

## Why an auditable council?

Most "council" products give you a better answer and stop there. The hard part in real decisions is not the answer — it is proving where it came from, who signed off, and what changed since last time.

| | Perplexity Model Council | Copilot Researcher | Karpathy's llm-council | **Magpie Council** |
| --- | --- | --- | --- | --- |
| Where it runs | Hosted, Max plan | Microsoft 365, Frontier | Local web app | Local binary, MCP, native sidebar |
| Models | 3 fixed | GPT + Claude | Configurable via OpenRouter | 3–12 from your Magpie gateway |
| Auth / keys | Perplexity subscription | M365 license | `OPENROUTER_API_KEY` | Zero extra keys; reuse Magpie accounts |
| Evidence | Agree / differ summary | Per-model reports + summary | Chairman synthesis | **Per-claim verbatim quotes, verified against the transcript, with round provenance** |
| Human sign-off | — | — | — | **Adopt / revise / hold per claim, persisted beside the judge's call** |
| Audit artifacts | — | — | Transcript | `session.json`, `transcript.md`, `report.html`, `claims` CLI |
| Maintenance | Commercial | Commercial | Author states it is unmaintained | Active |

### Other open-source councils

| Project | Form | Strength | Gap vs Magpie Council |
| --- | --- | --- | --- |
| [hex/claude-council](https://github.com/hex/claude-council) (~975★) | Claude Code plugin + Claude Desktop extension | Fans one question out to several coding agents and providers, then shows their answers side by side; Codex specialists can work on their own branch (experimental) | Answers are compared, not audited: no per-claim evidence ledger, no adopt / revise / hold sign-off, no signed decision record |
| [the-ai-counsel](https://github.com/jacob-bd/the-ai-counsel) (~167★) | Self-hosted web UI (FastAPI + React) | Council mode plus persona-advisor debate; bring your own API keys or OAuth | No evidence verification, approval history, or signed ADR export |

Star counts are approximate, from a 2026-12-06 scan. Magpie Council ships as a local binary, MCP server, Magpie sidebar page, and `npx skills add` skill; there is no hosted mode.


## How It Works

```mermaid
flowchart LR
  U["Terminal / Agent (MCP) / Magpie Sidebar"] --> S["Magpie Discovery & Quota Selector"]
  S --> R1["Phase 1: Blind Opening\n(Parallel, Isolated Seats)"]
  R1 --> R2["Phase 2: Cross-Examination\n(Anonymous Critique + Borda Ranking)"]
  R2 -->|Supermajority or Max Rounds| J["Phase 3: Judge Synthesis\n(Consensus · Disagreements · Actions)"]
  J --> A["Atomic Store + SSE Live UI\n(session.json · transcript.md · report.html · 2x PNG)"]
```

1. **Zero-config gateway & quota awareness**: Reads `GET /v1/models`, `GET /v1/magpie/quotas?kept=1`, and `GET /v1/magpie/limit`, aligning seat selection with Magpie's smart pacing (`resetsAt`, `runsOutAt`, `outlasts`, `pricing`) and routing groups (`group/*`).
2. **Problem-solving-first adversarial debate**: Round 1 collects independent opening positions with zero peer visibility. Round 2..N anonymizes seats (`Participant A`, `B`, `C`…) so models critique claims rather than brand names, absorb strong peer evidence, and converge promptly once a solid solution emerges.
3. **Verdict & continuation**: A Judge model synthesizes concise **Consensus**, unresolved **Disagreements (Pro / Con)**, and concrete **Recommendations** (with an enriched deterministic fallback if every judge candidate fails). Continue any session anytime with `session_id` + `follow_up` reusing the exact same seats.

## Quick Start

### 1. Build & Install the Binary

```bash
# Apple Silicon macOS (remove first to ensure a fresh AMFI inode)
rm -f /opt/homebrew/bin/magpie-council && \
  go build -o /opt/homebrew/bin/magpie-council ./cmd/magpie-council

# Intel macOS / Linux
go build -o /usr/local/bin/magpie-council ./cmd/magpie-council
```

### 2. Connect to Magpie MCP Router + Skill (Recommended for Agents)

**Fast path (any MCP client, no Magpie Library):** Choose one command and paste the generated JSON into your MCP client.

```sh
# If the CLI is on PATH:
magpie-council mcp-config

# With Node.js/npm, no installed CLI required:
npx -y magpie-council mcp-config --npx
```

The npx-based config uses the current published package; pin its package version if you need reproducible installs. To run a debate, Magpie's gateway must be running with at least one available model. The [workflow skill](skills/magpie-council/SKILL.md) is optional.

Inside Magpie, register `magpie-council` once in its Library so every agent behind Magpie (**OMP, Claude Code, Codex, Devin, Cursor, Antigravity…**) can convene debates natively:

```sh
magpie library mcp add council \
  /opt/homebrew/bin/magpie-council mcp \
  env=MAGPIE_BASE_URL=http://127.0.0.1:3425 \
  call-timeout=300 idle=never
```

Add the companion workflow skill ([`skills/magpie-council/SKILL.md`](skills/magpie-council/SKILL.md)) or import MCP + Skill together:

```sh
magpie library plugin import /path/to/magpie-council
```

Then just ask your agent naturally in any terminal:

> *"Use all models under Magpie provider `my-relay` in deep mode to review this project for concurrency bugs, optimization opportunities, and roadmap priorities."*

Most meetings start mid-session, not from the page: the agent already holds the context, so it writes
the brief and calls `council_debate` in one step. The playbook for that (what context to hand over,
which preset, when to go `async`, what to do with the verdict) is in
[`docs/agent-usage.md`](docs/agent-usage.md).

### 3. Add the Native Magpie Sidebar Page (`Council / 议会`)

```sh
magpie plugin add /path/to/magpie-council/magpie-plugin
```

- Opens a **Council / 议会** tab under **Plugins** in Magpie Desktop and `magpie web`.
- Adds **Convene Council / 召开多模型议会** to every provider's right-click menu in Magpie's **Providers** list — click it to open Quick Run pre-filled with that provider.

### 4. Run Directly from the Terminal (CLI)

```bash
# Inspect live providers, custom display names, models, and quota health
magpie-council providers
magpie-council providers -p "my-relay"

# Fast cross-provider debate (subscription-first pacing)
magpie-council run -p auto -m fast --cost subscription_first "Evaluate SQLite vs file-backed session storage"

# Deep code review using ALL healthy models under one provider + exact line ranges
magpie-council run -p "my-relay" --all-models -m deep --preset code_review \
  --context-file "/abs/path/server.go:1-240,/abs/path/engine.go" \
  "Audit concurrency races, edge-case bugs, and high-ROI optimizations"

# Continue or recover an existing debate with new constraints
magpie-council run --session <session_id> --follow-up "New constraint: zero CGO; dig deeper into Disagreement #1"

# Inspect saved sessions, specific rounds, or standalone HTML report path
magpie-council session --list
magpie-council session <session_id> --transcript --round 2
magpie-council session <session_id> --report

# Print the operator claim ledger for a session (hold → revise → approve)
magpie-council claims <session_id>

# Record a human decision on claims; it is persisted beside the judge's call
magpie-council claims <session_id> --operator alice --operator-key ~/.config/magpie-council/alice.key \
  --decide C2=approve --decide C3=hold --note "verified in staging"
# `verify` also reports approval-signature coverage and fails on tampered approvals
magpie-council verify <session_id> --expect-fingerprint SHA256:...
# Audit gate for CI: exit non-zero on unverified evidence, missing sign-off, or a bad signature
magpie-council audit <session_id> --require-signature --require-sign-off --require-evidence --min-evidence-ratio 1
magpie-council claims <session_id> --decide C2=          # clear an operator override

magpie-council claims <session_id> --json

# Print a ready-to-paste MCP client config (local binary or npx)
magpie-council mcp-config
magpie-council mcp-config --npx

# Export a verdict as an ADR (stdout, or --out to write a file)
magpie-council export <session_id>
magpie-council export <session_id> --out docs/adr/0001-storage.md

# Compare two runs: added/removed/changed claims, consensus, recommendations
magpie-council diff <old_session_id> <new_session_id>

# Manage persistent defaults (~/.config/magpie-council/config.json)
magpie-council config show
magpie-council config set mode=deep language=zh

# Launch the standalone spectator dashboard (default 127.0.0.1:3497)
magpie-council ui --addr 127.0.0.1:3497

# Raise per-call budgets for slow reasoning models (seconds; 0 = config/default)
magpie-council run -m deep --deep-timeout 300 --fast-timeout 120 "Audit the scheduler"

# Score the verdict against explicit criteria (weights are relative)
magpie-council run --criteria "security=40,performance=30,maintainability=30" "Review this auth flow"

# Best-of-N: 3 opening drafts per seat (up to 4x calls per seat)
magpie-council run --drafts 3 "Choose the storage engine for the next five years"

# Hard budget: reserve a conservative upper bound before each paid call,
# stop and persist the partial session rather than overspend
magpie-council run --max-cost 0.25 --criteria "security=40,performance=30" \
  "Review the auth flow before we ship"

# Signed verdicts: generate once, sign automatically, verify later
magpie-council keygen --out ~/.config/magpie-council/ed25519.key
magpie-council run --sign-key ~/.config/magpie-council/ed25519.key "Review this design"
magpie-council verify <session_id>

# Pin the signer out of band (use the fingerprint printed by keygen)
magpie-council verify <session_id> --expect-fingerprint SHA256:<fingerprint>

# CI gate: unsigned claims, unverified quotes, or a bad signature exit non-zero
magpie-council audit <session_id> --require-signature --require-sign-off \
  --require-evidence --expect-fingerprint SHA256:<fingerprint>

# Pin each operator's key and require two distinct approvers
magpie-council audit <session_id> --require-signed-approvals \
  --expect-operator alice=SHA256:... --expect-operator bob=SHA256:... \
  --require-distinct-operators 2

# Prune by status: preview first, then --force (running is refused by default)
magpie-council prune --status failed
magpie-council prune --status failed --older-than 48h --force

# Read-only diagnosis: ports, daemon identity, token, interrupted runs, orphan directories
magpie-council doctor            # add --json to paste into an issue

# Clean up directories a crashed run left behind (no session.json)
magpie-council prune --orphans            # preview
magpie-council prune --orphans --force    # remove

# Deleting is recoverable: sessions go to .trash before removal
magpie-council trash                      # list recoverable deletions
magpie-council trash --restore latest     # bring the newest one back
magpie-council trash --empty              # permanently clear the trash

# Team policy as a reviewed file instead of a wall of CI flags
magpie-council audit --all --policy .magpie-policy.json --write-policy effective.json
# --explain turns each error code into the command that clears it
magpie-council audit <session_id> --explain

# Batch-audit the whole archive (team hygiene / release readiness)
magpie-council audit --all --require-signature --require-evidence
magpie-council audit --all --limit 50 --json

# Adopt today's findings as the baseline, then gate only on new regressions
magpie-council audit --all --write-baseline .audit-baseline.json
magpie-council audit --all --baseline .audit-baseline.json --fail-on-new

# Audit an exported artifact without the local data directory
magpie-council audit --session-file ./session.json \
  --require-signature --require-evidence

# Opt-in URL evidence: fetch cited pages and check the quote is really there
magpie-council audit <session_id> --check-urls --allow-url-hosts docs.example.com
magpie-council audit <session_id> --require-url-sources   # gate on a miss

# Ship a receipt: session + ADR + transcript + audit + sealed SHA-256 manifest
magpie-council bundle <session_id> --out receipt.zip --sign-key ~/.config/magpie-council/ed25519.key
magpie-council bundle verify receipt.zip \
  --require-manifest-signature --expect-manifest-fingerprint SHA256:... \
  --expect-fingerprint SHA256:... --expect-policy .magpie-policy.json \
  --html receipt.html   # standalone page: verdict, trust state, issues, fixes
```

### Interrupted runs and orphan directories

- The dashboard’s **Live** count and filter include only saved `running` sessions with a detected held run lock. **All** also shows interrupted and unconfirmed runs. An unlocked snapshot is shown as **Interrupted** only when its `updated_at` is more than 15 seconds old.
- `doctor` does not create the data directory or change sessions. `sessions.running` still counts the saved status; `runner_active` and `interrupted` are subsets, not additional sessions. `orphans` counts directories at least an hour old with no `session.json` and no detected held lock. `prune --orphans` without `--force` only previews those directories; it does not target interrupted saved sessions.
- **Resume (+1 round)** adds one round after the saved round records and then attempts a final verdict. It does not replay a partial round, run all originally planned rounds, or run the judge by itself. With no saved round records, continuation is unavailable.
- These are point-in-time observations. Unix uses an advisory cross-process lock; on non-Unix platforms the existing lock is process-local, so `doctor` cannot see locks held by a separate process there.

## MCP Tools & Presets

### Tools Exposed by `magpie-council mcp`

| Tool | Purpose | Key Parameters |
| --- | --- | --- |
| `council_providers` | List enabled Magpie providers, custom display names, routing groups, models, context windows, and quota health | `provider` (ID, display name, or substring) |
| `council_debate` | Convene a new debate or continue an existing `session_id` (supports 12s progress heartbeats and `async: true` background execution) | `topic`, `provider`, `all_models`, `seats`, `models`, `mode`, `preset`, `cost_preference`, `context`, `context_files` (supports `:start-end`), `max_context_runes`, `criteria`, `drafts`, `max_cost_usd`, `session_id`, `follow_up`, `async` |
| `council_session` | Poll running progress (including live lock & orphan recovery hints) or fetch the final verdict, `report.html` path, and optional verbatim transcript | `session_id`, `include_transcript`, `round` |
| `council_audit` | Gate a persisted verdict on signature validity/pin, approval-signature coverage, per-claim evidence, sign-off, and rubric completeness; returns one how-to-fix entry per error code | `session_id`, `strict`, `require_signature`, `require_sign_off`, `require_evidence`, `require_signed_approvals`, `operator_pins`, `require_distinct_operators`, `require_rubric`, `min_evidence_ratio`, `check_urls`, `require_url_sources`, `explain`, `expect_fingerprint` |

### Modes & Presets

| Mode / Preset | Behavior |
| --- | --- |
| `fast` *(default)* | Up to 3 rounds, concise structured responses, `X-Magpie-Fallback: 1`, 60s per-call budget |
| `deep` | Up to 5 rounds, unrestricted high-density reasoning (`max_tokens` up to 16,384, context up to 160k runes), 150s per-call budget |
| `architecture` *(default)* | Architect · RedTeam · Pragmatist (+ Evolution / Security / Systems / DX / Testing seats when `seats > 3`) |
| `code_review` | BugHunter · Maintainability · Performance |
| `security` | Attacker · Defender · Compliance |
| `product` | UserAdvocate · Skeptic · Delivery |

Budgets are defaults, not hard limits: persist `fast_timeout_seconds` / `deep_timeout_seconds`
in `config.json` (5–900s) or pass `--fast-timeout` / `--deep-timeout` to `run`, `ui`, and `mcp`.
Timeouts and rate limits are reported with an actionable hint, and secrets echoed by providers
are redacted before they reach the session log.

## Reliability & Fairness

- **Per-seat retry**: after a completed debate, retry exactly one absent or failed seat
  (`POST /api/sessions/{id}/retry`) instead of re-running the whole council.
- **Cancellation**: stop a running debate from the dashboard or `POST /api/sessions/{id}/cancel`.
  A cancelled run is saved as `cancelled` with its reason; a model timeout remains a failure.
- **Degraded results are labeled**: verdicts record absent seats, judge fallback, local fallback,
  and whether the judge was itself a seat (`self_judged`), plus judge-only cost.
- **Decision evidence ledger**: the judge marks each claim adopt / revise / needs-decision and
  supplies proposed wording plus verbatim quotes. The dashboard flags whether each quote can be
  matched in the named seat's statement and jumps back to it; needs-decision items carry the
  operator question. Hold items sort first; filter by decision or unmatched quotes, and quotes lay out in two columns on wide screens. An anchor rail and ↳ badges on source statements link each claim back to the turn that supports it. A human can then adopt / revise / hold each claim in the dashboard or with `claims --decide`; the override is persisted beside the judge's recommendation, with an optional note, and the ledger re-sorts and re-counts by the effective decision. The same ledger is rendered into `transcript.md` and the offline `report.html`, carrying operator notes and any judge/operator difference. Evidence may also carry a `source` citation (`file:line` or URL) when the judge cites a concrete artifact.
- **Session timeline**: rounds run vertically, each with seat nodes showing status, duration, retries, and their supporting claim IDs, followed by the judge node. `magpie-council claims [id] [--json]` prints the same ledger for operator handoff.
- **Bias controls**: each viewer sees statements in a distinct deterministic order; an independent
  judge is preferred over seat models; the judge prompt asks for evidence quality, not verbosity.
- **Cache-aware cost**: prompt-cache discounts are applied when the provider reports cache reads.

## Native Magpie Page Plugin

The native page plugin in [`magpie-plugin/`](magpie-plugin) follows Magpie's `kind: "page"` specification:

- **Launcher (`magpie-plugin/page/index.html` + `boot.js`)**: Runs in Magpie's strict CSP sandbox (`connect-src 'none'`, zero inline scripts), negotiates theme/language/options/provider actions over `_magpie/bridge.js`, and navigates to `window.magpie.service` (proxied remote `magpie web`) or `http://127.0.0.1:3493/` (with SSH tunnel guidance on older remote setups).
- **Host part (`magpie-plugin/index.mjs`)**: OpenCode v1 `{ id, server }` export loaded by Magpie's Bun host. Adopts a running `magpie-council ui` or spawns and supervises one with `stderr` draining and bounded backoff restarts.
- **Plugin options** (**Plugins › Installed › Magpie Council › Options** or `magpie plugin options`):

```json
{
  "port": 3493,
  "binary": "",
  "gatewayUrl": "",
  "idleTimeout": "20m"
}
```

`idleTimeout` is how long the daemon waits, with no request and no open page, before
it exits (default `20m`, `0` = never). It reaches the daemon through an environment
variable, so an older binary ignores it instead of failing on an unknown flag.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `MAGPIE_BASE_URL` | Auto-discovered | Explicit Magpie gateway URL (overrides `MAGPIE_ADDR` and `gateway.json`) |
| `MAGPIE_ADDR` | Set by Magpie host | Gateway `host:port` (auto-inherited inside Magpie's plugin host and sandboxes) |
| `MAGPIE_API_KEY` | *(empty)* | Optional Magpie gateway API key (for LAN/remote or key-restricted setups) |
| `MAGPIE_COUNCIL_DATA_DIR` | `~/.local/share/magpie-council/sessions` | Directory where `session.json`, `transcript.md`, and `report.html` are stored |
| `MAGPIE_COUNCIL_CONFIG` | `~/.config/magpie-council/config.json` | Persistent user defaults shared by CLI, MCP, and Web UI |
| `MAGPIE_COUNCIL_LANG` | `auto` | Output language override (`zh` or `en`); takes precedence over `config.json` |
| `MAGPIE_COUNCIL_ALLOWED_ROOTS` | *(unrestricted)* | Optional colon-separated allowlist restricting which root directories `context_files` may read |
| `MAGPIE_COUNCIL_SIGN_KEY` | *(unset)* | Optional Ed25519 key file; completed sessions are signed automatically |
| `MAGPIE_COUNCIL_OPERATOR` | `$USER` | Default operator name recorded in claim approval history |
| `MAGPIE_COUNCIL_OPERATOR_KEY` | *(unset)* | Optional Ed25519 key that signs each claim approval, binding it to the claim content |
| `MAGPIE_COUNCIL_BIN` | Auto-resolved | Explicit path to the `magpie-council` binary used by `magpie-plugin/index.mjs` |

## Data and Security

- **Zero external telemetry or credential storage**: `magpie-council` registers no provider, stores no upstream API keys, and sends zero telemetry. All model inference goes exclusively through your configured Magpie gateway.
- **Zero bridge reads**: `magpie-plugin/package.json` declares `"permissions": []` — the sandboxed page reads no private Magpie bridge data.
- **Out-of-band signer pinning**: `verify` does not treat the public key embedded in a session as a trust root. Pass `--expect-fingerprint SHA256:...` (or `--expect-public-key`) to require the key you recorded separately; a rewritten `session.json` re-signed with another key fails with a fingerprint mismatch instead of passing.
- **Hardened loopback UI service (`127.0.0.1`, default `3493` in the plugin / `3497` standalone)**:
  - Validates loopback `Host` headers (`127.0.0.1`, `localhost`, `::1`, `*.localhost`) to block DNS rebinding.
  - Guards every JSON API, SSE stream, and HTML report route with a 256-bit `X-Council-Token` (created atomically with `0600` permissions) embedded only in `GET /` with `Cache-Control: no-store` and no permissive CORS.
  - Blocks unauthenticated cross-origin and `Sec-Fetch-Site: cross-site` requests while supporting same-origin `magpie web` reverse proxying.
  - Sets `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff` on responses.
- **Safe server-side file ingestion**: `context_files` opens paths with Unix `O_NONBLOCK` + regular-file `fstat` (never blocks on FIFOs/devices), rejects binary NUL files before truncation, trims cleanly on UTF-8 rune boundaries, and resolves symlinks via `os.SameFile` when `MAGPIE_COUNCIL_ALLOWED_ROOTS` is set.

## Scope & Known Limits

- **Why stdio MCP instead of Magpie's `tool` hook**: Magpie's plugin `tool` hook enforces a hard 55-second timeout and has no MCP `notifications/progress` channel. Running the 3 tools through stdio MCP (`magpie-council mcp`) supports multi-minute `deep` debates, 12s progress heartbeats, and `async: true` background sessions without duplicating tools in Magpie Library.
- **`暂未连上 127.0.0.1:3493` / "not connected"**: run `magpie-council doctor` first — it prints the daemon's version/protocol/pid/instance, the token file mode, the gateway URL and any orphaned directories. The plugin daemon outlives Magpie's plugin host, so it should never disappear when a window closes. If the page still reports it, check `curl http://127.0.0.1:3493/api/health` (expect `"service":"magpie-council"`); if nothing answers, run `magpie-council ui --addr 127.0.0.1:3493` once to confirm the binary works, then toggle the plugin off and on in Magpie. A port held by another plugin produces the same page: see the default-port list below.
- **Default ports**: The page plugin's service defaults to `3493` (`3497` is `@magpie-community/page-amp-usage`, `page-window-warmup` uses `3492`, `page-usage-tree` `3494`, `page-harnessweight` `3496`). The standalone `magpie-council ui` CLI defaults to `3497`; pass `--addr` or change `"port"` in Plugin Options if needed.
- **Quota usage**: Every debate sends live chat completion requests through your Magpie gateway and consumes the selected provider/account quota.

## Project Structure

```text
magpie-council/
├── assets/icon.svg                  # Brand SVG icon (128x128 viewBox)
├── cmd/magpie-council/              # Single-binary CLI / MCP / UI entrypoint
├── internal/
│   ├── config/                      # Shared defaults & MAGPIE_COUNCIL_LANG override
│   ├── debate/                      # 3-phase debate engine, prompts, context_files
│   ├── magpie/                      # Magpie gateway client, route/quota/limit, compat retry
│   ├── mcpserver/                   # Official Go MCP SDK stdio server
│   ├── selector/                    # Quota-pacing model selector & display-name matcher
│   ├── store/                       # Atomic persistence, flock, stat cache, report.html
│   └── webui/                       # Hardened HTTP/SSE server & embedded dashboard.html
├── magpie-plugin/                   # Native Magpie page plugin (index.mjs, page/, registry-entry.json)
├── docs/agent-usage.md              # Mid-session playbook: brief, presets, async, verdict handoff
├── npm/                             # Zero-dependency npx Go binary launcher (SHA-256 verified)
├── skills/magpie-council/SKILL.md   # Canonical agent workflow skill
├── server.json                      # Official MCP Registry manifest
└── PUBLISHING.md                    # Release & Magpie Market publishing guide
```

## Development & Verification

```bash
go vet ./...
go test -race -count=3 ./...
node --test internal/webui/dashboard.test.mjs
go build -o ./bin/magpie-council ./cmd/magpie-council
node --check magpie-plugin/index.mjs magpie-plugin/page/boot.js npm/bin/magpie-council.js
```

See [`PUBLISHING.md`](PUBLISHING.md) for GoReleaser, npm launcher, Official MCP Registry (`server.json`), `magpie library plugin import`, `npx skills add`, and `magpie-community/plugins` submission steps.

## License

MIT © 2026 magpie-council contributors. See [`LICENSE`](LICENSE).
