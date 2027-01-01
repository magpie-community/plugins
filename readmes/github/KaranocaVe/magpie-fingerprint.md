# Magpie Fingerprint

[简体中文](README.zh-CN.md) · [Magpie](https://github.com/yetone/magpie) · [lm-detector](https://github.com/Ikaleio/lm-detector)

Investigate suspected model substitution directly in Magpie. Compare numeric
response fingerprints across providers or repeat a run after a service changes.
The page reuses Magpie’s configured models and gateway; the pinned
`lmfpd-sdk` detector ranks nearby reference-bank models. Rankings are evidence
for investigation, not proof of model identity.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark.png">
  <img src="docs/preview.png" alt="Fingerprint workspace with demo data">
</picture>

- Compare models and accounts with the same three challenges in a batch of up to 24 targets.
- Reuse Magpie authentication and native endpoint metadata.
- Choose editable Codex CLI, OpenCode, Cline or Roo Code header presets,
  or enter per-batch headers in Advanced settings;
  other headers require the provider's `passHeaders` setting in Magpie.
- Follow live sample counts, cancel work, and inspect the actual response route.
- Compare ranked candidates, including partial and unscorable outcomes.
- Keep raw replies and data versions in local history; export or copy JSON.
- Follow Magpie’s language, theme and wallpaper. Recover after a local service restart.
- Compact model lists, keyboard-accessible view tabs, and narrow-screen layouts.

## Install

Install this repository from **Plugins**, or use the CLI. Requires a current
Magpie release with `page.service` support and Bun 1.4.2+:

```sh
magpie plugin add github:KaranocaVe/magpie-fingerprint
```

Open **Fingerprint** in the sidebar, or choose **Fingerprint** from a provider's menu.
Starting a detection sends three requests per target and uses that provider's quota.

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
[`8303a05`](https://github.com/magpie-community/plugins/commit/8303a05e871b1c7300c5ba676526ee1feae15c4a).

```sh
bun run rebuild
bun start
```

`rebuild` installs with `--frozen-lockfile --ignore-scripts` in an isolated
copy, runs typecheck/build/tests, and copies `dist/` back. This avoids Bun
resolving the parent monorepo's workspaces; its temporary directory is removed
on completion. In a standalone copy of this package, `bun install
--frozen-lockfile --registry https://registry.npmjs.org` and `bun run check`
produce the same build.

## Service and reference data

The default port is `4388`. Magpie's gateway defaults to `http://127.0.0.1:3425`.
If Windows blocks the launcher scripts, the page tries the default port after six
seconds. For a custom port, open `http://127.0.0.1:<port>/` in a browser.

The standalone plugin defaults to `autoCheckBank: true`. Set it to `false` to
skip background checks. **Check for updates** runs a check immediately. The download icon next
to it fetches a fresh copy even if the version is unchanged. A run
also checks for missing data or a snapshot last checked at least 24 hours ago.
If an update fails, the last usable snapshot stays available.

The primary source is
`https://lm.ikale.io/data/`; its fallback is
`https://cdn.jsdmirror.com/npm/lmfpd-data@latest/`. These hosts see the client's
IP address. Reference downloads carry no provider credentials, model ids,
prompts or replies. Only an explicitly started job sends sampling prompts
through the configured gateway. See [integration.md](integration.md) for gateway
authentication, `magpie web`, environment variables, local reference sources,
and the explicit `--demo` fixture.

## Scope and limits

The first release supports numeric fingerprinting. Each run retains its loaded
reference snapshot and records its `builtAt` value. The remote reference data
is not version-pinned or authenticated by a locally pinned hash; the fallback
uses `@latest`. Runs use three shared challenges per batch, bounded work, and
cancellation. It records proposed, observed, and failed evidence separately;
it does not prove provider identity, authenticate a model, or infer hidden
tokenizers. `--demo` runs an isolated illustrative workflow without model calls.

Magpie middleware and protocol adapters still apply. A changed actual provider/model
invalidates that target's aggregate score. Tokenizer probing is deferred.

To compare accounts, select the models first, then select accounts individually or
choose **Select all accounts**. The picker lists providers with at least two
available accounts. Each model runs once per selected account from its provider.
A provider with no accounts selected uses Magpie's default routing.
For models from a single provider, **Advanced settings** also accepts a manually
entered account ID or name when no listed account is selected. Account pinning
does not turn a routed channel into an upstream identity guarantee.

MIT licensed. Third-party notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
