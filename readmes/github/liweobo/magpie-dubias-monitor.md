# Magpie Dubias Monitor

[简体中文](README.zh-CN.md) · [Magpie](https://github.com/yetone/magpie) · [lm-detector](https://github.com/Ikaleio/lm-detector)

Run each target through its matching local client and the Magpie gateway to
check availability, then fingerprint the models that pass. The Fingerprint tab uses
`lmfpd-sdk` to compare numeric response patterns with models in the reference bank.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark.png">
  <img src="docs/preview.png" alt="Fingerprint workspace with demo data">
</picture>

- Review latency and the last 24 checks for each relay and model pair.
- Select up to 24 models for a custom check, with the same three challenges per batch.
- Choose the API format automatically or select Responses or Messages. Account pinning is available for models from a single relay.
- Follow live sample counts, cancel work, and inspect the actual response route.
- Compare ranked candidates, including partial and unscorable outcomes.
- Keep raw replies and data versions in local history; export or copy JSON.
- Follow Magpie’s language, theme and wallpaper. Recover after a local service restart.
- Compact model lists, keyboard-accessible view tabs, and narrow-screen layouts.

## Scheduled checks

In **Relay checks**, tick one or more relays and click **Check selected** for a single run.
The first visit starts with an empty selection. **Select all (incl. new)** also
includes future relays. **Clear** shows records across all relays.
**Enable schedule** starts a run immediately and repeats it at the chosen
interval (default 60 minutes) while the plugin service is active. Scheduling
defaults to off. Use **Save schedule** to apply a new selection to an active schedule.

Click **Details** beside a model's status to inspect the client, session ID,
actual route and account, latency, and available response diagnostics. The
diagnostics include the HTTP status, error code, request ID and a redacted
response preview when recorded. The dropdown and history bars select among the
last 24 checks. In History, each fingerprint sample has its own **Response details**.

Each run refreshes the catalog and sends “叮咚鸡” to each text model on the
selected relays, skipping automatic and group routes. Delisted models are hidden.
Once all checks finish, models with a valid text reply and a verified matching
relay, model and pinned account receive three fingerprint challenges from the
client used for their availability check. The monitor splits passing models into
batches of up to 24 and links their results to History. A run with 10 availability
checks and 6 passing models schedules 18 fingerprint samples. Clients may retry requests.

Manual and scheduled runs automatically uncheck a model in its Magpie provider
when all three samples are scored, the selected model is in the reference bank,
and a different model ranks first without a tie. This can leave a provider with
zero selected models. History records the outcome and any error.

Single-relay checks, individual retries and custom runs on the **Fingerprint**
tab follow the same sequence. An existing relay schedule takes precedence over
the legacy fingerprint model list. A schedule saved on the page supersedes both.

A relay response of `HTTP 403 / client_not_allowed` appears as **Client restricted**
with the relay's error message. If the relay requires an interactive session,
start one in its supported official client and send “叮咚鸡” on the same relay,
model and account.

## Install

The plugin requires a Magpie release
with `page.service` support and Bun 1.4.2+. Install the local clients required
by your relays on the machine running the Magpie plugin service. Put Codex CLI,
Claude Code or Antigravity `agy` on `PATH`; Codex and Claude Code also accept
explicit executable paths. [Client configuration](integration.md#model-check-clients)

```sh
magpie plugin add github:liweobo/magpie-dubias-monitor
```

Open **Dubias Monitor** in the sidebar, or choose its action from a provider's menu.
Manual and scheduled checks use the selected providers' quotas.

## Development

Run these commands from the plugin directory. Source, tests and the built
`dist/` assets are checked in. Installation and the offline tests do not need
package downloads: `vendor/lmfpd-sdk` pins the MIT SDK at 0.2.0. Only rebuilding
the UI and running the type checker require the development dependencies.
Direct build-tool versions are exact in `package.json`; `bun.lock` fixes the
complete dependency graph using `registry.npmjs.org`. Builds use Bun 1.4.4.
There are no install/pack lifecycle scripts. After a source change, rebuild
and commit the resulting `dist/` files.

The detector is based on the Magpie Fingerprint plugin and the `lmfpd-sdk`.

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

The default port is `3489`. Magpie's gateway defaults to `http://127.0.0.1:3425`.
If Windows blocks the launcher scripts, the page tries the default port after six
seconds. For a custom port, open `http://127.0.0.1:<port>/` in a browser.

The community plugin defaults to `autoCheckBank: false`. Opening or refreshing
the page leaves reference servers untouched. Set it to `true` for background
checks. **Check for updates** runs a check immediately. The download icon next
to it fetches a fresh copy even if the version is unchanged. A run
also checks for missing data or a snapshot last checked at least 24 hours ago.
If an update fails, the last usable snapshot stays available.

The primary source is
`https://lm.ikale.io/data/`; its fallback is
`https://cdn.jsdmirror.com/npm/lmfpd-data@latest/`. These hosts see the client's
IP address. Reference downloads carry no provider credentials, model ids,
prompts or replies. See [integration.md](integration.md) for gateway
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
invalidates that target's aggregate score. Account pinning is optional; it does not
turn a routed channel into an upstream identity guarantee. Tokenizer probing is deferred.

MIT licensed. Third-party notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
