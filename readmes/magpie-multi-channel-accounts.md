# magpie-multi-channel-accounts

A **Magpie page plugin**: the 多渠道账号助手 (multi-channel account assistant) inside Magpie's window.

One screen for every provider channel you keep accounts on: which channel, which accounts,
whether the browser profile has been used, what the Magpie gateway says about the account
(sign-in state, Credits / balance), and a built-in **plugin sign-in** panel that runs
`magpie plugin login` for any provider a plugin adds.

---

## What it does

- **Channels** — read from `channels.json`: id, display name, login type, account list.
- **Accounts table** — per account: 登录态 (from gateway, or from whether its browser profile
  has been used), 网关状态 (Credits / balance windows from `magpie accounts --json`),
  登录方式.
- **Open** — open the selected account, or every account of the channel, in its own
  browser profile (`--user-data-dir=<profiles>/<profile>`).
- **Refresh** — re-read `magpie accounts --json` (the gateway boots its plugin host, so this
  takes about 10–20 s; the page stays responsive).
- **Plugin sign-in** — lists every provider a Magpie plugin adds (from `magpie plugin list --json`)
  with its sign-in methods, runs `magpie plugin login <provider> <method>` and gives you a
  terminal: its output is streamed to the page, and a line box feeds stdin (API Key, etc.).
  After it exits the page refreshes the gateway state.

## Install

```sh
magpie plugin add magpie-multi-channel-accounts
```

or from GitHub:

```sh
magpie plugin add github:lj100886/magpie-multi-channel-accounts
```

or from a local checkout:

```sh
magpie plugin add D:\path\to\magpie-multi-channel
```

Then Magpie → Plugins → Pages → **Multi-Channel Accounts**（中文标签：**多渠道账号助手**）.
The repository also carries the `magpie-plugin` topic, so Magpie → Plugins → Discover lists it
under *Unofficial, on GitHub*.

## How it works

| Part | File | What it does |
|---|---|---|
| Host entry | `index.mjs` | Exports `{ id, server }`; Magpie's Bun host calls `server()` and the local HTTP service starts. |
| Service | `lib/server.mjs` | 127.0.0.1 only. Serves `ui/`, runs `magpie accounts --json`, `magpie plugin list --json`, `magpie plugin login`, spawns browsers. |
| Page (sandbox) | `page/index.html`, `page/boot.js` | A 带路页: the sandboxed frame can only navigate itself, so it redirects to the local service. No network, no `magpie.read`. |
| UI | `ui/index.html`, `ui/app.js`, `ui/app.css` | The actual interface, served by the service. |

Security: the service listens on `127.0.0.1` only, checks the `Host` header, accepts only
`Origin: null` (sandboxed frame) or its own origin, and every `/api/*` call needs the
per-process token injected into the served HTML.

## Configuration

`channels.json` lives in the config dir (option `configDir`, default `~/.config/magpie/multi-channel`):

```json
{
  "channels": [
    {
      "id": "baizhi",
      "name": "百智云 BaiZhiCloud",
      "loginType": "browser-profile",
      "browser": "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "startUrl": "https://baizhi.cloud/console/apps",
      "status": { "source": "magpie-accounts", "match": "name-prefix" },
      "accounts": [
        { "name": "账号一", "profile": "acct-1", "gatewayUser": "账号一" }
      ]
    }
  ],
  "gateway": { "exe": "C:\\path\\to\\magpie.exe", "cwd": "C:\\path\\to" }
}
```

| Field | Meaning |
|---|---|
| `loginType` | `browser-profile` / `api-key` / `device-code` — shown in the table. |
| `browser`, `startUrl` | Browser exe and the page opened with the account's profile. |
| `status.source` | `magpie-accounts` reads gateway state; `none` skips it. |
| `status.match` | `name-prefix` (account `gatewayUser` matches gateway `user`) or `channel` (first row of that provider). |
| `stateFromGateway` | true: 登录态 comes from gateway `active`; false: from whether the profile dir has been used. |
| `pluginLogin` | optional; kept for older configs (the plugin sign-in panel now covers every provider). |
| `gateway.exe`, `gateway.cwd` | Magpie executable to call; defaults to the host's own executable. |

Options (`magpie plugin options magpie-multi-channel-accounts '<json>'`):
`port` (default 3481), `configDir`, `gatewayExe`.

## Development

```sh
node scripts/check.mjs     # page sandbox rules: no inline scripts, no network, reads ⊆ permissions
```

## Privacy

Everything is local: the service talks to 127.0.0.1 and to the Magpie executable.
No telemetry, no external network calls. `profiles/` and `channels.json` are not part of
the repository or the npm package.

## License

MIT
