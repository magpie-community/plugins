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

The toolbar has a browser picker and three buttons:

- **浏览器** — a list of the browsers installed here (Edge, Chrome, Firefox, Brave, …)
  with the one that opens https links right now selected. Each entry carries a
  coloured tag saying which browser it is: **firefox purple**, **edge green**,
  **chrome yellow**, **brave red** (read off the ProgId, the name and the exe, so
  a browser installed anywhere is still tagged). Pick another and it is
  asked to take the job over. Windows has not let a program set this
  association silently since Windows 8 (the choice sits in `UserChoice` behind a
  signature only the shell can make — Chrome's, Edge's and Firefox's own "make
  default" only reach Settings too), so the page says plainly whether the switch
  happened or whether it opened Windows' **默认应用** page, where one click
  finishes it.
- **打码** — masks every account name on the page (`as•••t@gmail.com`), the
  current account included. The choice is remembered, so a screenshot taken
  afterwards is masked too. Click again to show the names again.
- **截图** — photographs the window holding this page and saves it as a PNG in
  your **Downloads** folder (`antigravity-accounts-YYYYMMDD-HHmmss.png`), then
  says where it went. The whole desktop is taken if no window is in front.
- **刷新** — reads the account list again.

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
  background: an account is read when you click it.
  An account `agy` cannot answer for (Google turned it away, it needs a
  verification, it was disabled) says so in one Chinese line instead of agy's
  English: `需验证` (with the link when Google gives one), `无资格`, `无许可`,
  `已停用`, `需登录`, `网络错误`, `超时`. Those refusals are final — `agy`
  gets the same answer — so they are reported at once and not retried.
- **免费 Pro / 付费 Pro** — both are always shown; the default is **免费 Pro**.
  Click to switch the account between free and paid. This is your manual label,
  not a value read from Google.
- **已禁用** — click to mark an account disabled; click again to clear it.
- **来自哪个浏览器** — a coloured tag per account saying which browser it came
  from: firefox purple, edge green, chrome yellow, brave red (the same four the
  browser picker uses). Click to cycle 未设置 → firefox → edge → chrome → brave →
  未设置.

The Pro state, the disabled flag and the browser tag are stored only in
`~/.config/magpie/page-agswitch-tags.json` (`XDG_CONFIG_HOME` when set), keyed
by email. Usage results are kept in memory until the plugin service restarts.

## 额度自动切换

The row under the account line is the automatic hand-off. It is on by default;
the button turns it off.

What it reacts to is what the desktop app itself recorded, never a quota query: a
`SYSTEM_MESSAGE` or `ERROR_MESSAGE` in the app's own conversation transcript
(`~/.gemini/antigravity/brain/<conversation>/.system_generated/logs/transcript.jsonl`)
whose text is a `RESOURCE_EXHAUSTED` / `code 429` refusal. Everything that only
looks like one — `503 No capacity available`, an unexpected EOF, a TLS timeout, a
reset connection — is left alone. Reading the quota instead would answer "how
much is left", which is not the same question as "did the app just get refused".

A refusal is acted on only when all of this holds:

- the running app answers `GetUserStatus` right now, and the account it reports is
  the same one it has reported continuously since before the refusal was written;
- the refusal is newer than the moment this run first saw that account, so text
  already sitting in a transcript (another account's, an earlier session's) can
  never be the reason to move;
- that account has not already been handled in the last 30 minutes.

Then it waits a random moment between 20 and 250 seconds — inside five minutes —
and hands the desktop to the **next** account in the list marked **付费 Pro** and
not marked **已禁用**. Accounts that failed inside the last 30 minutes are skipped
as targets.

Just before switching it checks again: the account still has to be the one that
failed (a manual switch during the wait cancels it), and the target still has to
be 付费 Pro and not 已禁用. Only one switch is ever pending — a second refusal
while one waits is ignored — and a failed switch is reported once and never
retried on another account. With no eligible account it says so and does nothing.

The row shows the account being watched, the pending switch with its countdown,
and the last trigger. State lives in
`~/.config/magpie/page-agswitch-auto.json` (`XDG_CONFIG_HOME` when set) with a
lock file beside it so two plugin hosts cannot both switch.
`AGSWITCH_BRAIN_ROOT` overrides where transcripts are read from.

## Requirements

- Windows 10/11.
- Antigravity desktop 2.x at the default install path
  `%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe`.
- magpie's `agy-cli` plugin with accounts under
  `%USERPROFILE%\.local\state\magpie-agy-bridge\accounts`.
- `agy` CLI for the usage reads, normally `%LOCALAPPDATA%\agy\bin\agy.exe`
  (the copy magpie's `agy-cli` plugin installs is found too); an account must
  have a usable sign-in (or its saved refresh token). agy 1.5.22 or newer is
  used through its own `agy usage`, older builds through `agy -p /usage`.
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

The read follows magpie's own `agy-cli` plugin (`packages/agy-cli/usage.mjs`),
because the same `agy` is being asked:

- **The build picks the command.** `agy --version` is asked once per binary
  (cached by path, size and modification time). 1.5.22 and newer have
  `agy usage --output-format json`, a plain quota read; older builds only have
  `agy -p /usage`, a print-mode turn that asks Google about a dozen times over
  5–20 seconds. The turn is run *only* for a build without the subcommand —
  running both for every account is what made a refusal cost twenty seconds.
- **A refusal by Google is final.** `agy`'s output is classified: not eligible
  for Antigravity, an account Google wants verified (the link is kept),
  403 #3501 (no licence), an account disabled for terms, no sign-in left. Each
  is reported at once in one Chinese line and is not retried; re-running `agy`
  gets the same answer. Only a network failure, a timeout or an empty answer is
  worth another try.
- **The read is isolated.** `agy` runs in a scratch folder whose `AGENTS.md`
  forbids tools, with `BROWSER` pointed at a stub that exits 1 (a failed renewal
  can otherwise open a Google sign-in in the browser) and auto-update off, in
  the account's home with `SSH_CONNECTION` set so the sign-in stays in that
  account's token file.
- **A read that runs out of time is ended as a tree** (`taskkill /T /F`), so no
  helper is left holding the pipes.

The output is read tolerantly — the last JSON object wins, camelCase and
snake_case fields both count — and a build that answers with the `response` text
and no groups is read from that text. Two reads of one account at the same time
share the run instead of asking `agy` twice.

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
server/agy.mjs     finding, starting and stopping the agy CLI
server/usage.mjs   the quota read: command choice, isolation, refusal wording
server/screenshot.ps1  the 截图 button: window picture into Downloads
server/browsers.ps1   which browser opens https, and switching it
server/watch.mjs       reads quota refusals out of the app's own transcripts
server/auto.mjs        waits, picks the next 付费 Pro account, switches once
web/index.html     account list and in-page confirmation
page/              magpie-hosted launcher (sandboxed frame)
server/switch.ps1  credential swap, app restart and verification
test/              checks (see below)
```

No build step and no runtime dependencies.

### Checks

```powershell
node test/selftest.mjs                                        # parsing, refusals, version gate
node test/auto.mjs                                            # the quota watcher's guards
powershell -NoProfile -ExecutionPolicy Bypass -File test\consent.ps1   # app_storage rewrite
node test/smoke.mjs [email]                                   # live service, real agy probe
```

`test/auto.mjs` drives the watcher against temporary transcripts and a fake clock:
one refusal schedules exactly one switch, a refusal older than the running account
is ignored, a missing answer or a changed account cancels, and a failed switch is
reported instead of walking on to another account.

`smoke.mjs` starts the service on port 3499, so it does not disturb a running
magpie. It reads a real account's quota; pass an email to choose which. They use
`AGSWITCH_USAGE_TIMEOUT_MS` (default 60000) for one account's read.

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
`AGSWITCH_CRED_USER`; `AGSWITCH_USAGE_TIMEOUT_MS` bounds one account's usage
read (default 60000).

## License

APACHE2.0NC-1.0 © 2026 iron-water — see [LICENSE](LICENSE) (https://github.com/tacticodotai/apache2.0nc)
