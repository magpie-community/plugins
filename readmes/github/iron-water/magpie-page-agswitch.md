# magpie-page-agswitch

A [magpie](https://usemagpie.ai) page plugin that switches **Antigravity desktop**
between the Google accounts already stored by magpie's `agy-cli` plugin, then
restarts Antigravity.

Windows only. It reuses existing refresh tokens; it does not open a Google
login page or create accounts.

## Install

From magpie **Plugins → Discover → Unofficial · GitHub**, or:

```powershell
magpie plugin add github:iron-water/magpie-page-agswitch
```

The page appears as **AG Switch** / **Antigravity 账号** under Plugins in the
sidebar.

## Use

1. Open **AG Switch**.
2. Click **切换** next to an account.
3. Confirm. Antigravity closes, the account's token is written, and Antigravity
   opens again. The page then asks the running app which account it is on and
   says so; if it cannot get an answer it says that too instead of pretending
   the switch succeeded.

Save unsaved work first. An app with a visible window is only asked to close;
the plugin never force-closes one, and it stops with a message if a save dialog
is in the way.

## Tags and usage

Each account row has:

- **用量** — click to read that account's current quota with `agy`. It lists
  every measured slot (for example Gemini · 5h, Gemini · 7d, Claude & GPT · 5h,
  Claude & GPT · 7d) with a used-percentage bar; the chip says how many slots
  were returned (`用量 · 4 槽`). A read makes the same Antigravity request
  `agy usage` does and usually takes 5–20 seconds. Nothing is read in the
  background.
- **免费 Pro / 付费 Pro** — both are always shown; the default is **免费 Pro**.
  Click to switch the account between free and paid. This is your manual label,
  not a value read from Google.
- **已禁用** — click to mark an account disabled; click again to clear it.

The Pro state and the disabled flag are stored only in
`~/.config/magpie/page-agswitch-tags.json` (`XDG_CONFIG_HOME` when set), keyed
by email. Usage results are kept in memory until the plugin service restarts.

## Requirements

- Windows 10/11.
- Antigravity desktop 2.x at the default install path
  `%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe`.
- magpie's `agy-cli` plugin with accounts under
  `%USERPROFILE%\.local\state\magpie-agy-bridge\accounts`.
- `agy` CLI for the usage button, normally `%LOCALAPPDATA%\agy\bin\agy.exe`;
  an account must have a usable sign-in (or its saved refresh token).
- magpie `>= 0.1.1340`.

## How it works

Antigravity's `language_server.exe` reads the shared Google OAuth token from
the Windows generic credential `gemini:antigravity` at startup, with
`~/.gemini/antigravity-cli/antigravity-oauth-token` as a fallback. Each agy-cli
account home stores the same JSON shape.

The page runs a local HTTP service on `127.0.0.1` (the port magpie passes). On a
switch it:

1. closes Antigravity — gracefully if a window is open, otherwise by ending the
   windowless leftover;
2. ends a `language_server` left behind by a crash, so the app cannot re-attach
   to the previous account;
3. writes the chosen account's token JSON to `gemini:antigravity`;
4. writes the CLI fallback token file;
5. updates `agy.onboarding.lastLoginUsername` in
   `%APPDATA%\Antigravity\app_storage.json`, touching only that value;
6. starts Antigravity and asks its language server (`GetUserStatus`) which
   account it is really on.

It does not change magpie's `switch-only` setting, agy routing, quotas or the
Antigravity installation/device ID. It only swaps the desktop credential.

### Which account is "current"

The list is read from the account homes without starting PowerShell. The
signed-in account comes from the running app, not from the credential:

- **live** — `GetUserStatus` from Antigravity's language server. This is what the
  app actually shows.
- **stored** — `agy.onboarding.lastLoginUsername` in `app_storage.json`, used
  when the app is not running. The page labels it 上次登录账号.

The shared credential is deliberately not used for this: magpie's agy-cli plugin
rewrites `gemini:antigravity` whenever it rotates accounts, so a credential
match does not mean the desktop is on that account. A switch therefore only
short-circuits as "已经是当前账号" when the *running app* confirms it.

### Reading usage

`agy usage --json` is a plain quota read, so it is used first. Older `agy`
builds that have no `usage` subcommand fall back to
`agy -p /usage --output-format json`. Both forms are read tolerantly: the last
JSON object in the output wins, so a banner or MCP warning on stdout does not
turn a good answer into an error. A transient failure (timeout, empty output,
no quota data) is retried once within a 150-second budget; a signed-out account
is reported immediately and is not retried. Probing one account twice
concurrently joins the first probe instead of failing.

## Security

- The service listens on `127.0.0.1` only.
- API calls need a random per-start token embedded in the served page, plus a
  matching Host and Origin (the sandboxed magpie frame sends `Origin: null`).
- The page and service read local token files; the plugin itself makes no
  network request to Google. Antigravity makes its normal requests after it
  starts.
- The plugin does not print tokens or send them anywhere.

Switching only changes which existing sign-in is active. It does not lift an
account-level ban or quota limit; using several accounts to evade restrictions
may violate the provider's terms.

## Uninstall

```powershell
magpie plugin rm github:iron-water/magpie-page-agswitch
```

(or remove the local path/folder install in magpie's Plugins page).

## Development

The repository is the installed plugin source:

```text
index.mjs          starts the local service
server.mjs         HTTP API, account scan, usage read, static UI
web/index.html     account list and in-page confirmation
page/              magpie-hosted launcher (sandboxed frame)
server/switch.ps1  credential swap, app restart and verification
test/              checks (see below)
```

No build step and no runtime dependencies.

### Checks

```powershell
node test/selftest.mjs                                        # parsing and usage fixtures
powershell -NoProfile -ExecutionPolicy Bypass -File test\consent.ps1   # app_storage rewrite
node test/smoke.mjs [email]                                   # live service, real agy probe
```

`smoke.mjs` starts the service on port 3499, so it does not disturb a running
magpie. It reads a real account's quota; pass an email to choose which.

### Diagnostics

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File server\switch.ps1 -Status -Json
```

reports what the app (`live`), the credential and `app_storage.json` each say,
plus the resolved `Antigravity.exe`, without changing anything. `-List -Json`
prints the stored accounts.

These environment variables override paths for testing or a non-default layout:
`AGSWITCH_ACCOUNTS_ROOT`, `AGSWITCH_APP_STORAGE`, `AGSWITCH_AGY_TOKEN`,
`AGSWITCH_DAEMON`, `AGSWITCH_APP_EXE`, `AGSWITCH_AGY`, `AGSWITCH_CRED_TARGET`,
`AGSWITCH_CRED_USER`.

## License

MIT © 2026 iron-water
