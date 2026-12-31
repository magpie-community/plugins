# magpie-plugin-codar

[![npm](https://img.shields.io/npm/v/magpie-plugin-codar?label=npm)](https://www.npmjs.com/package/magpie-plugin-codar)
[![test](https://github.com/MisonL/magpie-plugin-codar/actions/workflows/test.yml/badge.svg)](https://github.com/MisonL/magpie-plugin-codar/actions/workflows/test.yml)
[![node](https://img.shields.io/badge/node-%3E%3D20-5fa04e)](package.json)
[![licence](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

A [magpie](https://github.com/yetone/magpie) plugin for **Codar (科搭)**, the
research desktop app by SpeedAI. It registers Codar's models as a provider,
claims the daily check-in, and shows the account's points on the usage card.

## What it does

- **Models.** A `codar` provider with whatever the vendor serves that day,
  embedded in `lib/catalog.mjs` and refreshed from `GET /v1/codar/models` when
  signed in. Chat goes to `https://api.claw.speedai.com/v1` — OpenAI-compatible
  for most models, Anthropic Messages for the Claude ones.
- **Sign-in.** Three ways: read this machine's Codar login, draw the vendor's
  QR code or walk the phone-plus-SMS flow on a page the plugin serves, or sign
  in with the account's own name and password. The token is kept with the
  expiry the vendor states; magpie asks for a renewal as it runs down, and the
  vendor answers that — an early request is refused and the same token is kept,
  which is why a sign-in can still be needed (the note below says what to do).
- **Check-in.** `POST /v1/daily-sign`, once per rolling 24 hours. The answer
  says what was claimed (with the points it added) or that the day was already
  claimed, and carries `until` so magpie re-asks exactly when the next window
  opens.
- **Usage card.** General and agent points, today's check-in state, running
  free-model activities, and the one-time free-model claim when one is open.
  The claim rides on the check-in, so it only happens for an account whose
  check-in is switched on in magpie.

## Install

```bash
magpie plugin add magpie-plugin-codar                 # from npm
# magpie plugin add github:MisonL/magpie-plugin-codar # or from GitHub
# magpie plugin add "$PWD"                            # or from a checkout
magpie plugin login codar     # press Enter to read this machine's Codar login
```

If `magpie` is not on your `PATH`, use the app's own binary (for example
`/Applications/magpie.app/Contents/MacOS/magpie` on macOS) with the same
arguments. The Discover page (插件 → 发现) installs the same npm package.

Then pick a `codar` model in magpie, and enable its check-in under Settings
(设置) → 额度 (Quota) → 预热与签到 (warm-up & check-in) → 插件 (Plugins).

## Signing in

Codar keeps its JWT in `provider.speedai.token` in its own config file:

- macOS / Linux: `~/.codar/config.json`
- Windows: `%USERPROFILE%\.codar\config.json`
- `$CODAR_HOME/config.json` when `CODAR_HOME` is set

The “科搭令牌（留空读本机）” field reads that file for you when left empty —
read-only, never written — and checks the token names an account and has not
expired before saving it; a pasted token gets the same checks. The other two
methods are described on the sign-in page magpie opens: 扫码登录 (the plugin
draws the code and polls its status), and 手机号登录 (phone number, the
vendor's Aliyun captcha, SMS code). To copy the token out of the file yourself:
a config Codar wrote on Windows carries a UTF-8 BOM, so open it as `utf-8-sig`.

The vendor refuses an SMS code without a solved captcha, which is why that tab
is a page rather than a prompt. A sign-in is kept with the token's own expiry;
when it runs out the card asks for a sign-in instead of calling the API. Renewal
is the vendor's decision, not the plugin's: it answers `400 Token is not close
to expiration` to an early request, so the hook hands the same token back and a
lapsed sign-in is ended by signing in again — the quickest road is to open Codar
once, which writes a fresh token this plugin reads.

### What the sign-in page holds

The page lives at a loopback URL carrying a 128-bit path token
(`http://127.0.0.1:<port>/s/<token>`). Treat that link as a password: whoever
holds it can drive the page's endpoints until it closes, and the host puts it
on a command line when it opens a browser. The page never holds the account's
token; it calls the plugin, and the plugin calls the vendor.

The captcha script (`codar-web.speedai.com/ct4.js`) executes inside the page
and can see that path token, the phone number typed into the form and the SMS
code once it is typed — the whole document is its DOM. What it cannot see is
the account's token: no page request carries it and no page field holds it,
because the plugin makes every vendor call. The SMS code is the credential
this exposure does reach: it is the vendor's own SMS login code, and a script
that read it could sign in as the person at the vendor's own page, outside the
plugin. That is the cost of the vendor's captcha running in this document, and
the page does not put the account's token anywhere near it. The script is
loaded without an integrity hash on purpose; its content changes with every
vendor deploy, and a pinned hash would become a silent outage. The page's
other security headers (`frame-ancestors 'none'`, `base-uri 'none'`,
`form-action 'none'`, `object-src 'none'`, `Referrer-Policy: no-referrer`) are
in `lib/signinpage.mjs`.

### Where the password goes

`POST /v1/login {username, password}` on `api.kuaipaper.com` — the endpoint the
vendor's own client uses — and nowhere else. The password is not written to
disk, to magpie's saved account, or to a log; it is held in memory only while
that request is in flight. If the vendor stops the sign-in with its IP check
(`code 201`), the plugin keeps nothing: the temp token that answer carries is
good for one vendor call, and the card says to finish the check in Codar's own
app. Error messages are scrubbed of both the account and the password.

## Notes

- **An installed plugin is not a signed-in provider until it is signed in.**
  `magpie plugin list` shows the plugin and its models as soon as it loads;
  `magpie providers` lists `codar` only after a successful sign-in. A
  sign-in also clears magpie's “removed” mark on the provider.
- **Prices stay as magpie sets them.** Codar prices in CNY and magpie's cost
  column is USD, so the plugin reports no price rather than inventing a rate.
  What each model carries is the vendor's own credit multiple (`rate_badge`,
  e.g. `0.20x`); a model the vendor does not badge carries none.
- **Reasoning levels are not mapped to variants.** The vendor's levels describe
  request-body rewrites the desktop applies itself; the models carry
  `reasoning: true` and no variants.
- **The plugin states no concurrency limit.** magpie reads a stated number as a
  queue, and the vendor's own limit cannot be read per model or per account
  from its 429. A queue can be set in magpie's provider settings.
- **Fallback list.** Two different lists answer a failed fetch, and the
  distinction matters: with a live catalog out of reach, the plugin hands magpie
  back the very table the host gave it, marked as a fallback, so an outage never
  replaces the account's models with someone else's list; `lib/catalog.mjs` is
  the separate list built into the package (generated from the vendor's public
  catalog, refreshed weekly) and is what answers when the host has no table of
  its own to hand back. It may trail the vendor's current count. A model's reply
  ceiling comes from the vendor's own `max_tokens.maximum`.
- **The check-in is a text row, not a percentage** — it is not an allowance
  that runs out. A wait the plugin cannot use is left off rather than guessed,
  so magpie asks again at its own retry instead of waiting out a wrong window.
- **Vendor fields are measured shapes, not a published schema.** If the vendor
  renames one, the card drops that row rather than inventing a value; unknown
  waits are omitted, and oversized answers are refused while they are read.
- **A restriction is the vendor's policy, not a sign-in problem.**
  `account_restricted` (chat access) and `client_not_supported` (a login
  credential the vendor limits to its own client) both name the gate and stop
  there — signing in again cannot fix either, and the plugin does not pass
  itself off as the desktop client to get through. If Codar support issues you
  an API key for third-party clients, say so in an issue and a way to use it
  can be added. A `429` is passed through with the vendor's `Retry-After`.
- **The card's requests use the desktop's own transport when it can.** A small
  Go proxy reproduces the Codar sidecar's client (TLS shape, headers, host
  choice) for the catalog, check-in and account calls, and for chat streaming;
  without a binary for the platform it falls back to the ordinary fetch. The
  full story — toolchains, the ClientHello comparison, the forwarded hosts and
  headers — is in
  [CONTRIBUTING](https://github.com/MisonL/magpie-plugin-codar/blob/main/CONTRIBUTING.md#the-native-proxy-binaries).

## Upgrading

- **A custom `api` gains `/v1`.** Since 0.3.1 the plugin writes the address it
  asks as `https://…/v1`; set the address with the path it really serves.
- **Your models, renames and address survive.** Models you added are kept by
  id across catalog refreshes, and a price or limit you changed keeps your
  value. A live catalog cannot express a field you deleted from an embedded
  model: the vendor's value comes back for that field, so edit the value you
  want rather than removing it.
- **A saved sign-in keeps working.** Nothing in 0.3.x invalidates a saved
  token — only its own `exp` does.
- **The platform package is pinned to the version.** An upgrade swaps it by
  name; if that install fails the plugin still loads and answers through the
  ordinary fetch — chat never fails because the native path is missing.
- **Going back is reinstalling the older version.** The only file the plugin
  writes is `plugins.json` through magpie's config hook, and its shape has been
  the same since 0.1.0.

## Development

```bash
npm test                           # the whole suite; no vendor calls
bun test test/guarded.test.mjs test/native.test.mjs test/plugin.test.mjs test/signinpage-ui.test.mjs test/style.test.mjs test/token-rules.test.mjs  # the runtime magpie loads plugins on
node scripts/catalog.mjs --check   # is lib/catalog.mjs still what the vendor says?
node scripts/catalog.mjs           # regenerate it from the vendor
node scripts/build-native.mjs      # rebuild native/bin for this machine (needs Go)
node scripts/build-native.mjs --all  # ...every platform, for a release
node scripts/native-packages.mjs   # stage the platform packages
cd native && out=$(gofmt -l .) && test -z "$out" && go vet ./... \
  && test -f cmd/codar-proxy/main_test.go && go test ./...
```

These are **checkout** commands, all three of them: `npm test`,
`npm run native:test`, and the `go test ./...` above (the published package ships the
proxy's source but not its `main_test.go`, and no `test/`). From an install the first two
stop at "not found" and "no such file"; the Go line carries its own `test -f` guard because
a bare `go test ./...` there answers **exit 0** over `[no test files]` — a check that ran
nothing must not look like a check that passed (2026-12-31 review).

The suite needs no credential and talks to no vendor host. `CODAR_OFFLINE=1`
skips its one ask to `registry.npmjs.org`; the local-registry preflight
(`scripts/tarball.mjs`) still runs, and `scripts/check-packed-install.mjs`
needs no registry — npm may still ask one for the optional platform packages,
but the install succeeds without it. A checkout without `native/bin` simply uses the ordinary fetch. `test/style.test.mjs` pins the formatting in `.editorconfig` across
`.mjs`, `.md`, `.json`, `.yml` and `.yaml` files, and holds a few rules a bug already
paid for — [CONTRIBUTING](https://github.com/MisonL/magpie-plugin-codar/blob/main/CONTRIBUTING.md)
lists them, along with the gate chain, the release steps and the CI layout.

`lib/catalog.mjs` is generated with the plugin's own reader, so the fallback
and the live list follow the same rules. `node scripts/catalog.mjs --check`
exits `0` (nothing moved), `1` (a record moved) or `2` (the run could not
finish); a failed run writes nothing. The weekly `catalog.yml` check fires:
the 2026-12-14 slot ran about sixteen hours late and flagged real drift, and
the 2026-12-21 slot ran about seven hours late and passed. A scheduled slot
can arrive hours late; run the check by hand before a release.

Troubleshooting the native transport:

```bash
CODAR_PLUGIN_DISABLE_NATIVE=1   # every request takes the plain fetch
CODAR_PROXY_RETRY_MS=20000      # pause before a failed proxy start is retried
CODAR_PROXY_BIN=…               # name a different executable
```

`CODAR_NATIVE_OUT` moves where `native:all` writes and where the release
scripts check; the plugin still looks in `native/bin` and the platform package.

### Proxies

Neither road asks the environment about a proxy. The proxy build reaches the
vendor's four hosts directly, because the desktop's own sidecar does (the
official-host set it routes is routed with `Proxy` cleared), and the ordinary
fetch is handed `proxy: false` for every request — Bun's `fetch` would otherwise
follow `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` where Node's does not. On a machine
whose only way out is a proxy, this plugin cannot reach the vendor at all, and
neither can the desktop: that is the vendor client's shape, not a setting here.

## The native proxy binaries

Each platform's build ships in its own npm package, named in
`optionalDependencies`, so an install is one ~6 MB binary rather than five. The
proxy listens on a private socket (loopback TCP on Windows), holds no
credential of its own, and removes its ready file on the way out. The packaging
table, the build and verification steps, and why the darwin builds are not
signed are in
[CONTRIBUTING](https://github.com/MisonL/magpie-plugin-codar/blob/main/CONTRIBUTING.md#the-native-proxy-binaries).

Something looks wrong? [Open an issue](https://github.com/MisonL/magpie-plugin-codar/issues/new/choose) — the form asks for the two version numbers and the platform. If it could leak a credential, do not file it publicly: [SECURITY.md](https://github.com/MisonL/magpie-plugin-codar/blob/main/SECURITY.md) says where it goes (the file is not shipped in the npm package, so the link goes to the repository).

Versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html); [CHANGELOG.md](CHANGELOG.md) records every release, and the release process is in [CONTRIBUTING.md](https://github.com/MisonL/magpie-plugin-codar/blob/main/CONTRIBUTING.md).

## Licence

MIT.
