<div align="center">
  <img src="page/icon.svg" width="64" height="64" alt="Magpie Council">
  <h1>Magpie Council</h1>
  <p>Multi-model anonymous debate room for <a href="https://usemagpie.ai">Magpie</a>.</p>
</div>

---

## Install

```sh
magpie plugin add @magpie-community/page-council
```

The page needs the `magpie-council` binary on the Magpie host:

```sh
npm install -g magpie-council   # downloads the matching release binary on first run
```

or install it from [JohnWangggg/magpie-council](https://github.com/JohnWangggg/magpie-council)
and put it on `PATH`. In **Plugins › Installed › Magpie Council › Options** you can also set
`binary` to an absolute path.

After enabling, **Council** (`议会` / `議會`) appears under **Plugins** in Magpie's sidebar, and
**Convene Council** (`召开多模型议会`) appears in every provider's right-click menu.

This package is the community-maintained home of what was published on npm as
`magpie-council-plugin`. The page and the binary are unchanged; the host part now owns the
service lifetime and passes a fresh page token on every start (see below).

## What it does

- **Live debate spectator (SSE)**: discovers debates started from the terminal
  (`magpie-council run`) or any MCP-connected agent (`council_debate`), streaming round progress,
  elapsed time and interim Borda scores.
- **Provider right-click launch**: right-click a provider in Magpie's **Providers** tab and choose
  **Convene Council** to open the debate modal pre-filled with that provider.
- **Archive, route traces and 2x PNG share cards**: browse past sessions, blind openings, anonymous
  peer rankings and Magpie routing/failover traces, run follow-up rounds, and export zero-dependency
  2x Retina PNG cards (verdict card or full long card, dark or light).
- **Desktop and `magpie web`**: follows `magpie.page.service` when Magpie proxies the service for
  `magpie web`, and shows SSH port-forwarding instructions on older versions.

## How it works and what it can read

- **Page** (`page/index.html` + `page/boot.js`): runs in Magpie's sandboxed frame (`connect-src
  'none'`, no inline scripts). It declares `"permissions": []`, reads nothing through
  `_magpie/bridge.js` except the plugin's own options and theme/language, and navigates the frame to
  the local or proxied service URL.
- **Host part** (`index.mjs`): starts `magpie-council ui` on `127.0.0.1:<port>` through
  `supervise.mjs` (default `3493`; `3497` is `page-amp-usage`, `3492` is `window-warmup`), so the
  service stops when Magpie stops the host, even with `SIGKILL`. It never adopts a service it did not
  start, and an explicit `binary` is used as given or not at all. It requires `magpie-council`
  `>= 0.2.14` (the first release that rejects `*.localhost` `Host`/`Origin` headers and requires the
  page token on every route) and refuses older binaries. It does not read Magpie's data itself.
- **Service**: binds only to `127.0.0.1`, accepts only exact loopback `Host`/`Origin` names, guards
  every API/SSE/report route with a token generated per start (passed in
  `MAGPIE_COUNCIL_UI_TOKEN`, never written to disk), and sends model requests only to your configured
  local Magpie gateway. No credentials are stored and no telemetry is sent.

## Options

```json
{
  "port": 3493,
  "binary": "",
  "gatewayUrl": ""
}
```

- `port`: the loopback port for the service.
- `binary`: absolute path to `magpie-council`, when it is not on `PATH`.
- `gatewayUrl`: Magpie gateway URL, when it is not the default local one.

## License

MIT © 2026 magpie-council contributors. See [`LICENSE`](LICENSE).
