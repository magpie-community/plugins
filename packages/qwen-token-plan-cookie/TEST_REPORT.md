# Verification status

## Account-specific reason for this package

The reporter's existing Magpie built-in Qwen Token Plan sign-in can complete,
but its usage still reads expired. This is an account-specific report, not
proof of a universal built-in defect or a measured fixed 48-hour lifetime.
Magpie's current `qianwen_plan.go` documents that the CLI device credential
has no refresh token. This package therefore offers the user's deliberately
pasted, web-console Cookie as a separate read-only usage credential; it does
not claim that this credential is permanent or more durable.

The built-in `qwen` provider and its CLI authorization stay untouched. A
built-in authorization/usage issue still belongs in a `yetone/magpie` issue;
this package is an alternative path, not a claim to fix that implementation.

## Automated evidence

- `index.test.mjs`: synthetic official-console/API fixtures; no real account.
  Tests cover expired HTML/401 responses, blank responses, rejection of an
  unrelated `Set-Cookie Domain`, separate API-key and Cookie credentials,
  model discovery, and Cookie-only accounts returning no models.
- The package check and the community bumped/listed/check tests are run
  locally before a release candidate is offered.
- `host.test.mjs` is explicitly opt-in. It loads Magpie's actual Bun
  JSON-RPC host in a temporary HOME with deterministic synthetic fetch,
  checks both sign-in orders, merged per-account models, usage, Cookie-loader
  refusal and Cookie refusal through the actual `fetch` RPC. It uses no real
  network, account, Cookie or API Key.

## Local live evidence

- 2026-12-04, Magpie 0.1.4916: the installed path-based candidate retained
  its existing Cookie account and the provider page displayed the monthly
  remaining quota and reset time. Account-specific amounts are omitted.
- The same page's Add-account dialog visibly offers **Token Plan API Key**
  first and **Token Plan 用量 · 官网 Cookie** second. The existing `qwen`
  provider's three selected models remain untouched.
- The user's existing console Cookie is preserved by local candidate updates.
  A successful usage read verifies that this Cookie works at that observation
  time only; it is not a long-term persistence result.
- Real Cookie usage was observed in the UI. Real inference through this
  version's separate native API-key account was not independently verified;
  the host integration below uses synthetic data.
- QianFan's separate core-managed Cookie field cannot be exposed verbatim by
  the community provider protocol. The equivalent supported structure here
  is one provider with a normal API-key account and an independent Cookie
  usage sign-in.

## Pending observation — not passed

No future result is inferred. Record local time, source, success/failure and
whether the same unchanged Cookie remains authorized, without recording the
Cookie itself. App restart, browser close/reopen and computer restart should
be separate observations. The following checkpoints remain unverified:

| Checkpoint | Status |
|---|---|
| Initial Cookie authorization | Passed at the observation above only |
| 1 hour / 12 hours / 24 hours | Pending |
| 48 hours / 72 hours | Pending; does not reproduce a fixed CLI expiry claim |
| 7 days / 14 days / 30 days | Pending |
| Browser/app/computer restart | Pending unless separately observed |
| Web sign-out and expired Cookie detection | Synthetic handling tested; live sign-out pending |

Any successful checkpoint is evidence only for that account and interval.
Failed reads retain an expired/error state; they are never replaced with zero
usage or a fabricated live value. No PR push or separate repository is implied
by this report.

## Review-driven regression checks, 2026-12-04

- Package default `bun test`: 16 pass, 0 fail, 2 explicit host-test skips.
- Explicit real-host integration: 2 pass, 0 fail, covering both sign-in
  orders, two accounts, three synthetic discovered models, usage, refusal
  of Cookie-account load/fetch, and refusal of off-origin model requests.
- Community `check.mjs qwen-token-plan-cookie`: passed.
- Community bumped/listed/check tests: 32 pass, 0 fail.
- `bumped.mjs a5e002d9` and `listed.mjs a5e002d9`: passed.
- Mutation check: removing the HTML/blank-to-expired branch makes its named
  test fail. Removing the Cookie Domain check makes its named cross-domain
  test fail. Original code was restored and the tests were rerun green.
- `git diff --check`: passed. `npm pack --dry-run --ignore-scripts`: package
  contains only the runtime, manifest, README and LICENSE; tests and this
  report are not shipped to users.
