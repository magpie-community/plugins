# Security policy

## Scope

The plugin runs a local HTTP service for its Magpie page and sends model requests only to the local Magpie gateway. Generated HTML/SVG is untrusted and is rendered in a sandboxed frame.

Service handover uses a separate per-instance capability in `pelican-bench/service-owner.json` (0600 inside a 0700 directory). Only fixed loopback HTTP POST requests without a browser Origin can authorize retirement. Page tokens cannot do so; no request may name a URL, path or process to kill. Metadata and parent PID checks prevent ordinary accidental cross-instance requests, not malicious access by the same OS user. Other plugins running as that user are inside this trust boundary. Do not publish the ownership file or a whole Magpie configuration directory.

Monitoring is opt-in and bounded to at least one hour between rounds. Automation may still violate a provider's subscription terms and lead to throttling or account suspension/bans; the frequency limit does not grant permission or eliminate that risk.

Chat Completions is the default and neutral Responses is optional. Both use a fixed Pelican User-Agent and omit Codex originator or identity metadata; no User-Agent override is accepted. No shell, filesystem or other tool executor is exposed to generated content. Requests remain restricted to the local Magpie gateway, which may translate protocols and headers before contacting a provider. The plugin does not promise to pass a site's private client-validation rules.

## Reporting

For a suspected security issue, contact the repository owner privately before opening a public issue. Include the affected version and a minimal reproduction. Do not include Magpie gateway keys, provider credentials, cookies, or private monitor data in reports.

## Supported version

Security fixes target the latest published release. Update through Magpie's plugin interface after reviewing the release notes.
