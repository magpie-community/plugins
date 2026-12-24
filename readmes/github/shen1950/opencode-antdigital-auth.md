# opencode-antdigital-auth

[中文说明](#中文说明)

An [OpenCode](https://opencode.ai) and [Magpie](https://github.com/magpie-community/plugins) provider plugin for
**Ant Group Digital Tech MaaS** — 蚂蚁集团 数字科技·大模型服务平台, `https://maas-api.antdigital.com`.

| Provider id | Site | API |
|---|---|---|
| `antdigital` | 蚂蚁集团 数字科技·大模型服务平台 | `https://maas-api.antdigital.com/v1` (OpenAI-compatible) |

Models are picked as `antdigital/<model id>`, for example `antdigital/glm-5.4`,
`antdigital/deepseek-v4.1-flash-1214` or `antdigital/kimi-k3.1-pro`.

## Why a plugin

The platform speaks the OpenAI protocol at `/v1` behind an `sk-` API key, so a
generic custom provider *should* work. It doesn't, for one reason: the platform's
`/v1/models` accepts a `limit` of 1–100 only. Asked for more it answers
`400 "limit must be between 1 and 100"`, and pages by `has_more` / `last_id`.
Magpie's own custom provider asks for `limit=1000`, so it gets the 400, an empty
list, and "没有可试用的模型" under every protocol.

This plugin asks the way the platform wants, a page at a time.

The catalog also mixes chat models with image, video, audio, embedding, rerank
and decision models, which refuse `/chat/completions`. The plugin lists only the
ones known to answer it.

## Install

In Magpie:

```sh
magpie plugin add opencode-antdigital-auth      # from npm
magpie plugin add github:<owner>/opencode-antdigital-auth   # straight from GitHub
magpie plugin login antdigital 1                # the API key: paste the platform's sk- key
magpie plugin login antdigital 2                # the Token Plan: paste the console's cookie
magpie plugin login antdigital 3                # the Token Plan: sign in in a browser window
```

The number is the sign-in method's, as Magpie lists them for the provider
(1 = API key, 2 = Token Plan with a pasted cookie, 3 = Token Plan in a browser
window); in the app's sign-in dialog you pick the method by name.

Or from a checkout / tarball, by path. In OpenCode 1.x the package's
`opencode.mjs` is the plugin; OpenCode 2.x loads `opencode2.mjs`.

## Sign in

Three ways.

**API key** (`sk-…`). A key from the console's API Keys page, on pay-as-you-go.
`@ai-sdk/openai-compatible` sends it as a Bearer token; the plugin keeps nothing
and sends nothing of its own.

**Token Plan for Agent, with the console's sign-in — pasted.** The plan
([`/console/token-plan-agent`](https://maas.antdigital.com/console/token-plan-agent))
is paid in Credits, and only a plan key (`BY_CREDIT`) spends them — from the
same `/v1` as any key. To sign in this way, paste the console's `authorization`
cookie:

1. Sign in to <https://maas.antdigital.com/> in the browser.
2. Developer tools → Application → Cookies → `https://maas.antdigital.com`;
   copy the value of `authorization`.
3. In Magpie, sign in to the provider with "Token Plan for Agent: the
   console's cookie, pasted" and paste it: the value, `authorization=<value>`,
   or the whole `Cookie` header.

**Token Plan for Agent, with the console's sign-in — in a browser window.**
The same sign-in without the copying: pick "Token Plan for Agent: sign in
within a browser window", and a window of the plugin's own opens on the
console. Sign in there, however the console asks. The plugin watches the
window's cookies for the console's, asks the console who it is, takes the
plan key, and shuts the window. It waits up to five minutes; it reads no
password and keeps none — only the cookies the browser itself holds once
you are signed in. Needs Edge or Chrome (on Windows), Edge, Chrome or Chromium
otherwise; `ANTDIGITAL_BROWSER=<path>` names another.

Either way, the plugin asks the console who the cookie is
(`/onexapi/common/spi/userInfo`), takes the account's default plan key
(`/api/v1/user-tokens/{userId}` — and under the tenant too — `?tokenType=BY_CREDIT`),
and keeps both. The cookie is sent only to `maas.antdigital.com`, and only to
read the plan: the account's usage card lists each credit pack with how much of
it is used and when the rest runs out, then the pay-as-you-go balance if there
is one. When the console stops taking the cookie, the card says the sign-in
expired; sign in again either way.

**Credit packs and the plan key are two things.** An account can hold packs and
still have no key that spends them: the console makes keys of two types,
`BY_AMOUNT` (pay as you go) and `BY_CREDIT` (Token Plan for Agent). If the
account has no `BY_CREDIT` key, the sign-in still succeeds and the card shows
the packs, marked "仅额度" (usage only) — chat goes through an API key account as
before. To chat on the plan's credits, make the key in the console: **API Key →
创建 API Key → 类型选「Token Plan for Agent」**, then sign in with the Token Plan
method again.

The free claim ("免费领取") and the purchase are a web flow the plugin doesn't
automate: do those in the console.

### The sign-in window on Windows

On Windows, a browser (Edge or Chrome) started on a profile it has **never
started on** makes one try at signing in to the computer with an empty
password: its password manager asking whether the account's password is blank.
Windows counts that as a failed sign-in — event 4625, from the browser's
executable — and where a lockout policy is in force, enough failed sign-ins
in a row lock the account ([microsoft/playwright#43036](https://github.com/microsoft/playwright/issues/43036)).
Headless or not makes no difference; a throw-away profile per sign-in is how
it adds up.

So the window is started so that the try has no reason to happen, and could
not add up if it did:

- **One profile, kept.** It lives in the plugin's own folder (below), and is
  started again, not made again. The try is a profile's first start only.
- **The answer is written before the browser starts.** What the browser asks
  of that check, it keeps as two preferences in the profile's `Local State`;
  the plugin writes them first — not blank, changed this moment — before every
  start, and starts the browser with the two features turned off that had the
  question asked at startup.
- **One window at a time.** A window of the plugin's own that is still open is
  used again rather than a second one started; two starts are a minute apart
  at least; at most three starts on a profile the browser has not started on,
  in a day.
- **Nothing is retried on its own.** A start that fails is reported, with what
  to do, and the pasted way is always there.
- **Minimum verified build on Windows.** The plugin only starts a browser
  whose version is `159.0.8154.113` or newer (compared by numeric version
  parts, so Chrome's own auto-updates keep working); an unreadable or older
  build is refused with a reason, and pasted-Cookie sign-in stays available.
  Off Windows this gate does not apply.
- **Every start is written down**: time, process, parent process, profile,
  port, browser version, in `browser-launches.jsonl` — for whoever reads the
  Security log afterwards.
- **A file switches it off**: `browser-login.stop` in the same folder, and the
  window is not started until it is removed.

**What is verified, and what is not.** The plugin's side of it is tested
against a stand-in for the browser, under Node and under Magpie's Bun. A real
window sign-in with Chrome `159.0.8154.113` on this machine succeeded on
2026-12-23 (73 seconds, Windows `BadPasswordAttempts=0`, `Lockout=False`); other
builds (and older Edge with the earlier integer preference) are refused by the
minimum-version gate above rather than assumed safe. If you want an extra check
around a future browser start, `scripts/security-log.ps1` reads the Security log
from a PowerShell opened as administrator:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\security-log.ps1                  # before
# ... the first sign-in with the window ...
powershell -ExecutionPolicy Bypass -File scripts\security-log.ps1 -Since "10:30"   # after: anything new since
```

A failed sign-in (4625) by the browser at the time of one of the starts in
`browser-launches.jsonl` is the try: stop using the window, keep the file the
script wrote, and sign in with the pasted cookie instead. Until that is seen
to be clean on a computer, the first start of the window on it is the one to
watch — one start, not a few.

### Where things are kept

The browser profile and the notes about the window are in one folder of the
plugin's own: `$XDG_CACHE_HOME/opencode-antdigital-auth` (on Windows usually
`%USERPROFILE%\.cache\opencode-antdigital-auth`), or the folder
`ANTDIGITAL_PLUGIN_DIR` names.

| In that folder | |
|---|---|
| `login-profile/` | the browser profile. It stays signed in to the console as long as the console keeps the session; delete the folder to forget it (the next sign-in is then a first start again) |
| `browser-launches.jsonl` | every start, ready, reuse and stop of the window |
| `browser.json` | the window that is open now; gone once it is shut |
| `browser-login.stop` | not written by the plugin: create it to switch the window off |
| `console-sessions.json` | each account's newest console cookies, when the console has replaced the ones the sign-in kept. It is a session secret too; written for this user only |

### About the console's session

The console (`maas.antdigital.com`) has one sign-in: a session cookie named
`authorization` on `.antdigital.com`. Its front-end bundle holds no refresh
token and no "remember me" call, so the session lasts exactly as long as the
platform lets it — the plugin cannot extend it. What the plugin can do, it
does: it keeps the whole cookie the console gives, follows a cookie the console
replaces on a response, and keeps the newest one for the next read. When the
console ends the session, sign in again; the browser window's profile is kept,
so if the console still considers that profile signed in, the window comes back
signed in without typing.

`scripts/probe-usage-api.mjs` asks whether the platform can report the plan to
an `sk-` key alone. If it can, that key is the long-lived way to read the plan;
so far `/v1/models` does, and the rest answer 401 to an unknown key.

> **Status of these ways.** The signed-in reads follow the console's own
> front-end code and are tested against mocks. Against the live console only
> the refusal path has been exercised (an unknown cookie is HTTP 403), and the
> window only against a stand-in for the browser. Neither has yet been tried
> with a real account — if yours doesn't work, please open an issue with what
> the card says.

## The model list

- **Signed in:** the plugin reads the platform's live catalog and lists the
  chat models among it, replacing the built-in table.
- **Not signed in, or the catalog can't be read:** the built-in table
  (`models.mjs`). Magpie's model editor says the list fell back, and why. A key
  the platform refuses (401) is reported as a sign-in that no longer holds.
- **New models:** an entry the platform gives an input limit, under an id from
  none of the non-chat families, is listed as it appears.

`models.mjs` is what a probe found on 2026-12-20 — three tiny requests per
model: a chat, a tool call, and one solid-red image to name the color:

| | count |
|---|---|
| answer `/chat/completions` | 43 of the platform's 80 models |
| really read the image | 25 |
| made a tool call when asked | 42 of the 42 that answered the chat |

Vision can't be read off the id: `ling-3.0-flash-vl` wasn't confirmed, while
`deepseek-v4.1-flash-1214`, `qwen4-max` and others without `vl` do read images.
The table is the measurement. `scripts/` re-runs it: `chat-probe.mjs` probes,
`gen-models.mjs` writes the table, `smoke.mjs` runs the plugin's hooks without
Magpie. See [scripts/README.md](scripts/README.md).

## Behavior

| Case | What the plugin does |
|---|---|
| catalog page stalls or answers 5xx | asked once more (8 s each), then the built-in table, saying so |
| catalog answers 4xx | no retry; the built-in table, with the platform's words |
| key refused (401) | throws `signIn: "expired"`, so Magpie marks the account |
| catalog lists nothing chat-capable | the built-in table, saying so |

Magpie-specific hooks are used where it has them: the model-list `signal` (its
20 s budget), and `Symbol.for("magpie.fellBack")` / `"magpie.fellBackWhy"` on a
list handed back in place of the vendor's.

## Development

No dependencies. Node 20.3+ or Bun. (The sign-in window needs a runtime with a
global `WebSocket` to talk to the browser: Magpie's Bun, or Node 22+.)

```sh
node scripts/smoke.mjs                    # offline; add KEY=sk-… for the live checks
KEY=sk-… node scripts/chat-probe.mjs research/probe-<date>.jsonl
node scripts/gen-models.mjs research/probe-<date>.jsonl
npm pack                                  # the tarball Magpie / npm install
```

`smoke.mjs` never starts a real browser: the sign-in window is exercised
against `scripts/fake-browser.mjs`, a stand-in that answers the DevTools
protocol and "signs in" on its own. `scripts/security-log.ps1` is the Windows
check described above. See [scripts/README.md](scripts/README.md).

## Risk

- **This is a community package.** It has nothing to do with Ant Group, Ant
  Digital Tech, or the magpie-community maintainers, and none of them reviewed
  it. The platform's name and marks belong to Ant Group; the icon is the
  favicon of `https://antdigital.com/`, used only to identify the provider.
- **Your key and its quota are yours.** What the platform's terms allow is for
  the platform to say; this package only calls the same public `/v1` endpoints
  its documentation describes.
- **The catalog is read, not guaranteed.** A model the probe saw answer one day
  can be busy, renamed or withdrawn the next; the plugin lists what the platform
  says, and falls back as described above.
- **A Token Plan sign-in keeps the console's cookies**, in Magpie's own store,
  to read the plan — and the browser window keeps a profile that stays signed
  in until the console ends the session or you delete the folder. The window's
  DevTools port listens on this computer only, and is open only while the
  window is.
- **On Windows, the first start of the window is one to watch** where failed
  sign-ins can lock an account: see "The sign-in window on Windows".

## License

MIT. `opencode2.mjs` is copied unchanged from
[magpie-community/plugins](https://github.com/magpie-community/plugins) (MIT);
`browser-login.mjs` follows the approach of `maas-antdigital` (MIT). See
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

---

## 中文说明

蚂蚁集团 数字科技·大模型服务平台（`maas-api.antdigital.com`）的 OpenCode / Magpie
供应商插件，供应商 id 为 `antdigital`，用平台的 `sk-` API Key 登录。

**为什么要插件**：平台 `/v1/models` 的 `limit` 只收 1–100，Magpie 的自定义供应商写死
`limit=1000`，于是 400、模型列表为空。本插件按平台规矩分页拉取，并且只列真能对话的
模型（平台 80 个里的 43 个；其中 25 个实测能读图，全部会调工具）。图像、视频、语音、
向量、重排、决策类模型不走 `/chat/completions`，不列出。

**安装**：`magpie plugin add opencode-antdigital-auth`，然后
`magpie plugin login antdigital` 粘贴 Key。

**登录方式**（三种）：

1. **API Key**（`sk-…`）：按量计费，粘贴即可。
2. **Token 套餐：粘贴控制台的 Cookie**：浏览器登录 maas.antdigital.com，开发者工具 →
   Cookies 里复制 `authorization` 的值，粘贴给插件。插件据此取账号的套餐 Key，并在用量卡
   里列出每个 Credit 资源包的已用与到期，有按量余额的再列余额。
3. **Token 套餐：打开浏览器窗口登录**：插件开一个自己的浏览器窗口进入控制台，你在里面
   登录（扫码 / 账号密码 / 短信），插件读取窗口里该站点的 Cookie、校验、取套餐 Key，
   然后自动关窗。不读取也不保存密码。最多等 5 分钟。

**Windows 上要留意的一件事**（见上面 "The sign-in window on Windows"）：Edge / Chrome
在一个**从没启动过**的浏览器配置上第一次启动时，会用空密码尝试登录一次 Windows（密码管理
器在问“账户密码是不是空的”），Windows 把它记作一次错误登录（4625）；开了账户锁定策略的
机器上，连续多次就会锁定账户。所以插件的登录窗口：只用一个固定配置、启动前把那次检查
的答案先写进配置、一次只开一个窗口、失败不自动重试、每次启动都记账。**但在真浏览器上
还没实测过**——账户会因为错误登录而锁定的，第一次用窗口登录前后，用管理员身份各跑一次
`scripts\security-log.ps1` 对比；嫌麻烦就用第 2 种（粘贴 Cookie），它不启动任何浏览器。

**插件自己的文件夹**：`%XDG_CACHE_HOME%\opencode-antdigital-auth`（没设这个变量就是
`%USERPROFILE%\.cache\opencode-antdigital-auth`；可用环境变量 `ANTDIGITAL_PLUGIN_DIR` 改）。
里面是浏览器配置 `login-profile\`、启动记录 `browser-launches.jsonl`；在该文件夹里建一个
空文件 `browser-login.stop` 即可停用浏览器窗口登录。

**声明**：社区包，与蚂蚁集团、蚂蚁数字科技、magpie-community 均无关；图标取自
antdigital.com 的 favicon，仅用于标识该供应商。
