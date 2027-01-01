# magpie-page-agswitch

A [magpie](https://usemagpie.ai) page plugin that switches **Antigravity desktop**
between Google accounts, and keeps those accounts itself: add one through
Google sign-in, sign in again, remove one — no other plugin needed.

Windows only. It reuses the saved refresh tokens; switching never opens a
Google login page.

## Install

From magpie **Plugins → Discover → Unofficial · GitHub**, or:

```powershell
magpie plugin add github:iron-water/magpie-agswitch
```

The page appears as **AG Switch** / **Antigravity 账号** under Plugins in the
sidebar.

## Use

The toolbar has a browser picker and five buttons:

- **添加账号** — signs a Google account in and keeps it in the account list (see
  below).
- **浏览器** — a list of the browsers installed here (Edge, Chrome, Firefox, Brave, …)
  with the one that opens https links right now selected. Each entry carries a
  coloured tag saying which browser it is: **firefox purple**, **edge green**,
  **chrome yellow**, **brave red** (read off the ProgId, the name and the exe, so
  a browser installed anywhere is still tagged). Pick another and it becomes
  the https handler: the plugin writes the `UserChoice` key itself, with the
  hash Windows requires. That hash is no secret signature — it is computed from
  the scheme, the user's SID, the ProgId and the key's last-write minute (the
  algorithm SetUserFTA / PS-SFTA reverse-engineered, and what Firefox's own
  `-setDefaultBrowser` writes). Chrome, Edge and Brave's own "make default"
  only reach Settings, which is why switching to them used to look impossible;
  with the hash written by hand they switch like Firefox does. When the key
  refuses the write (Windows 11's UCPD driver running, or a protected key) the
  page says so and falls back: it asks the browser itself, then opens Windows'
  **默认应用** page where one click finishes it.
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

A switch that says **Antigravity 没有退出（窗口还开着…）** while the app is in
front usually means Antigravity is running as administrator: Properties →
Compatibility → **Run this program as administrator** (the `RUNASADMIN` flag
under `HKCU\Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers`).
A magpie running as the normal user cannot close or end an elevated app —
Windows blocks the close message and the process kill. Clear that compatibility
setting (or run magpie as administrator) and switching works again.

## Adding and managing accounts

The plugin owns the accounts: one folder per account under
`%USERPROFILE%\.local\state\agy-bridge\accounts` (the same layout agy and
magpie's `agy-cli` plugin use, so accounts already there — added by either —
show up as they are; `AGSWITCH_ACCOUNTS_ROOT` overrides the folder).

- **添加账号** — starts a real Google sign-in, run by `agy acp --login` in a fresh
  account folder: the dialog shows the sign-in link (opened in the default
  browser, or copied into whichever browser is signed in to the account), and
  what the page shows afterwards — the authorization code or the whole address
  it landed on — is pasted back into the dialog. agy trades the code and
  writes the sign-in into that account's folder; the account joins the list.
  Cancelling, or a link that waits past 15 minutes, removes the half-made
  folder; nothing is left behind.
- **重新登录** — the same sign-in again: log in to that account and its old
  folder is replaced by the fresh sign-in (one folder per account, not two).
  Use it for an account whose sign-in Google no longer takes (`需登录`).
- **移除** — deletes the account's folder(s) from this computer, and with them
  every sign-in saved for that account. The Google account itself is untouched.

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
- `agy` CLI, normally `%LOCALAPPDATA%\agy\bin\agy.exe` (the copy magpie's
  `agy-cli` plugin installs is found too): it does the Google sign-in for a new
  account and the usage reads. agy 1.5.22 or newer is used through its own
  `agy usage`, older builds through `agy -p /usage`.
- magpie `>= 0.1.1340`.

## How it works

Antigravity's `language_server.exe` reads the shared Google OAuth token from a
Windows generic credential at startup. Since language server 2.43 (Antigravity
44.x) it signs in on a **unified** track: the entry `gemini:antigravity-unified`
while the empty flag `~/.gemini/antigravity-unified-session` is in the user's
home, the old `gemini:antigravity` while it is not. `language_server.exe` writes
that flag itself the moment a sign-in on the unified track succeeds, and from
then on it never looks at the old entry again — so a switch that only wrote
`gemini:antigravity` left the app signed out (or still on the previous
account), which is what made switching stop working after the update.

Under the keyring the file fallback is `~/.gemini/antigravity-cli/antigravity-oauth-token`
for the old track and `…-oauth-token-unified` for the unified one. Each
account home stores a sign-in the same way: `antigravity-oauth-token` in
`<home>/.gemini/antigravity-cli/`, or `antigravity-oauth-token-unified` with
the empty flag `antigravity-oauth-token-unified-session` beside it on the
unified track (agy 1.5.30 and later). The unified sign-in is the same JSON
with `"unified": true` (and the `writer_id` of whatever saved it before).

The page runs a local HTTP service on `127.0.0.1` (the port magpie passes). On a
switch it:

1. closes Antigravity — gracefully if a window is open, otherwise by ending the
   windowless leftover;
2. ends a `language_server` left behind by a crash, so the app cannot re-attach
   to the previous account;
3. writes the chosen account's token JSON to `gemini:antigravity` **and**, with
   `"unified": true`, to `gemini:antigravity-unified` — whichever track the app
   is on finds its account, and the other slot is ready if the track changes;
4. writes the CLI fallback token file, and the `-unified` one while the unified
   flag is there;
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
rewrites the stored sign-in (`gemini:antigravity`, or `gemini:antigravity-unified`
on the unified track) whenever it rotates accounts, so a credential match does
not mean the desktop is on that account. A switch therefore only short-circuits
as "已经是当前账号" when the *running app* confirms it.

### Signing an account in

`agy acp --login` does the Google sign-in. The service starts it for a fresh
account folder with `HOME`/`USERPROFILE` pointing at that folder and
`SSH_CONNECTION` set — agy reads that as a session over SSH and keeps the
sign-in in the folder's own token file instead of the one keyring entry every
account would share. agy prints the sign-in link; the dialog hands it to the
browser and sends the pasted code (or the whole address the sign-in page
landed on) to agy's stdin. agy trades the code and writes the token; the
service reads the email out of it and the account is on the list. `重新登录` is
the same flow — a successful sign-in for an email that is already there
replaces its old folder.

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
magpie plugin rm github:iron-water/magpie-agswitch
```

(or remove the local path/folder install in magpie's Plugins page).

## Development

The repository is the installed plugin source:

```text
index.mjs          starts the local service
server.mjs         HTTP API, account scan, usage read, static UI
server/agy.mjs     finding, starting and stopping the agy CLI
server/accounts.mjs  account homes: token files, new home, drop home
server/signin.mjs  the Google sign-in (`agy acp --login`): link, code, finish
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
node test/accounts.mjs                                        # add / sign in again / remove, fake agy
node test/browsers.mjs                                        # the https UserChoice hash validates
powershell -NoProfile -ExecutionPolicy Bypass -File test\consent.ps1   # app_storage rewrite
powershell -NoProfile -ExecutionPolicy Bypass -File test\unified.ps1   # unified track and payload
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
plus the resolved `Antigravity.exe`, without changing anything. `credential` is
the slot the app reads now, `credentialLegacy` / `credentialUnified` the two
slots themselves and `unified` whether the unified flag file is there.
`-List -Json` prints the stored accounts.

These environment variables override paths for testing or a non-default layout:
`AGSWITCH_ACCOUNTS_ROOT`, `AGSWITCH_APP_STORAGE`, `AGSWITCH_AGY_TOKEN`,
`AGSWITCH_AGY_UNIFIED_TOKEN`, `AGSWITCH_DAEMON`, `AGSWITCH_APP_EXE`, `AGSWITCH_AGY`,
`AGSWITCH_CRED_TARGET`, `AGSWITCH_CRED_USER`, `AGSWITCH_UNIFIED_CRED_TARGET`,
`AGSWITCH_UNIFIED_CRED_USER`, `AGSWITCH_UNIFIED_FLAG`; `AGSWITCH_USAGE_TIMEOUT_MS`
bounds one account's usage read (default 60000).

## License

APACHE2.0NC-1.0 © 2026 iron-water — see [LICENSE](LICENSE) (https://github.com/tacticodotai/apache2.0nc)
