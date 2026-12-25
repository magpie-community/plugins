# Changelog

## Unreleased

### Fixed

- **Empty 403 responses are no longer treated as an authentication failure or passed through opaquely.** Chat and catalog reads classify them as `upstream_edge_denied`, keep HTTP 403 and `X-Magpie-Sign-In`, and rest the affected account for 60 seconds without refreshing a token, retrying, or setting `Retry-After`.
- **Raccoon's `200114` model-service denial keeps its existing wording and now has a five-minute per-account cooldown.** Catalog failures still return the built-in model list with `magpie.fellBack`; generated messages are bounded, strip HTML and mask credentials.
- **Unreadable 403 bodies have a separate `upstream_body_unreadable` classification.** They are not mistaken for empty-body edge denials.

### Added

- **Usage exposes per-account `dailyClaim` state** (`claimable` / `claimed` / `unknown`) with the Beijing date, deadline, official URL, source and check time, reusing existing bills, persisted claim observations and an already-needed `setting_info` read.
- **Check-in keeps its existing outcomes and adds a structured `reason`**, including captcha, daily-claim, daily-grant, authentication and upstream-403 reasons.
- **The official daily-claim page action returns a masked account hint** so users can confirm which account is signed in in their browser. It sends no request and opens no tabs by itself.
