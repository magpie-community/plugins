# bailucode

[BAILU AI](https://bailucode.com) (白鹿) for magpie and OpenCode: the Open
Platform's models, its API key or a browser sign-in that fetches yours, the
account's quota on the provider card, and the portal's daily check-in.

- API keys: <https://bailucode.com/api_platform/#api-keys>
- Gateway: `https://bailucode.com/openapi/v1` — one Bearer key, three faces
  (OpenAI Chat Completions, Anthropic Messages, OpenAI Responses), plus
  embeddings, all verified against the live gateway.

## Signing in

Three ways, all from the provider's own sign-in:

- **API key** — paste `sk-…`. Nothing else is asked: the gateway address is
  fixed, and a different one comes from the plugin's options
  (`{"baseURL":"https://your-mirror/openapi/v1"}`).
- **Pasted portal cookie** — the same key prompt plus the `白鹿通行证` cookie
  (F12 → Network → the `auth/` request → `Cookie:`). It is kept on that
  account's metadata.
- **Browser sign-in** — by default, the plugin opens a Chromium browser against a throwaway profile
  (created per sign-in, removed afterwards) on the portal's login page; you
  finish the email sign-in there, and it reads the cookies over CDP (httpOnly
  included), trades them for the key your account already holds
  (`POST /api/api_keys {"action":"get_keys"}`), and keeps that session **on the
  account itself** (its `metadata`). Only an explicit `sessionFile` option
  also saves the local session to disk.
  It always signs in through the browser: a plugin-wide `{"session": …}`,
  `BAILUCODE_SESSION` or `sessionFile` belongs to the account that set it, so it
  never decides who a new account signs in as. Only an account with no *active*
  key gets one created (`create_key`, name `magpie`; a disabled key counts as
  none).

  The browser is the one you name first: the plugin's `browser` option
  (Plugins › BAILU（白鹿）› Options, `{"browser": "D:\\Apps\\Chrome\\chrome.exe"}`)
  or `BAILUCODE_CHROME_PATH`, the executable or the folder holding it. Without
  one it is the system's default browser when that is a Chromium one (on
  Windows Chrome, Edge or Chromium; a portable Chrome++ registers itself there),
  then the usual install paths. Chrome++ (`chrome++.ini` or `version.dll` beside `chrome.exe`) is
  started with `--portable`, so it runs in place instead of starting itself again.

### External Chromium over CDP

Use a trusted, dedicated Chromium instance. Anyone with access to the Chrome
DevTools Protocol (CDP) endpoint can control the browser. Keep the endpoint private.

Set `BAILUCODE_BROWSER_CDP=http://127.0.0.1:9222` in the host environment before
starting magpie or OpenCode. The endpoint accepts HTTP(S) or WS(S) URLs without
embedded usernames or passwords. A stable HTTP(S) address lets the plugin discover
the new WebSocket URL after Chromium restarts.

Choose **浏览器登录白鹿通行证** and finish signing in on the external browser.
Each account gets a separate browser context. The plugin leaves the default
profile untouched and never starts a local browser for a CDP account.

After a restart, the next uncached magpie quota query or check-in restores only
that account's saved portal cookies. The plugin saves the replacement context ID
and cookies together after the portal confirms the original email address.
If verification or saving fails, the plugin discards the new context. Check the
endpoint and sign in again if the session has expired. Model requests still use
the account's API key.

### 通过 CDP 使用外部 Chromium

请使用可信的专用 Chromium 实例。能访问 Chrome 开发者工具协议（CDP）端点的用户可以控制浏览器，请勿将端点暴露到公网。

启动 magpie 或 OpenCode 前，在宿主进程的环境中设置 `BAILUCODE_BROWSER_CDP=http://127.0.0.1:9222`。
端点支持 HTTP(S) 和 WS(S)，地址中不能包含用户名或密码。使用固定的 HTTP(S) 地址时，插件可在 Chromium 重启后自动获取新的 WebSocket 地址。

选择“浏览器登录白鹿通行证”，在外部浏览器中完成登录。每个账号使用独立的浏览器上下文。插件不会读写默认上下文，也不会为 CDP 账号启动本机浏览器。

Chromium 重启后，magpie 下次向门户查询额度或签到时，插件只用该账号保存的通行证 Cookie 恢复会话。门户返回的邮箱与登录时一致后，插件才会一起保存新上下文 ID 和 Cookie。验证或保存失败时，插件会清理新上下文。请检查端点配置，会话过期时重新登录。模型请求仍使用账号的 API key。

## What the card shows

`GET /openapi/v1/models` gives the key's own model list (9 ids at the time of writing, all `bailu-*` / `yuyu-*`; the gateway's count is its own, and it served 27 earlier that day). The quota is
account-scoped, so it comes from the signed-in dashboard
(`https://bailucode.com/auth/`), whose wallet the page carries as
`var S = {...}`:

| Line | From | Example |
| --- | --- | --- |
| 白鹿编码 | `code.planRemain` + `code.addonTokens / 1000` | `21,500 Credits` |
| API 平台 | `api.usedEff` / `api.quotaEff`, reset day from the page | `657 / 3.18 亿 Tokens` |
| 定向额度 | `packs[]` (Anthropic and friends) | `剩 500 万 / 共 500 万 Tokens` |

For API key accounts, set `session`, `BAILUCODE_SESSION`, or `sessionFile` to
supply a portal session manually. Local browser sign-in writes `sessionFile`
with mode 0600 if configured. CDP accounts ignore these session sources.

## What writes

Only two, both the portal's own endpoints: `create_key` when the account holds
no active key, and `claim_*` when you press check-in. The logout route is never
called.

## Check-in

`magpie accounts checkin` (or the card's check-in entry) takes the portal's
three daily items when it can, and reports what the portal said when it can't:

- `done` — all three already taken today (nothing is sent)
- `captcha` — the portal would not take a claim from here: it wants Cap human
  verification, or it answers a bare `Unsupported action` to a request that is
  not its own page's. The plugin does not guess which — it repeats what the
  portal said and points at <https://bailucode.com/auth/>, where one tap claims
  it and magpie reads the result next round. A ticket can be handed in instead
  (`{"captchaTicket":"…"}`, `BAILUCODE_CAPTCHA`).
- `claimed` — at least one item was taken and the credit is reported; anything
  refused is named in the same message rather than replacing the result, and a
  refusal on one item never stops the next from being sent.
- `failed` — only when the request itself broke and nothing was taken or refused.

`until` is the portal's next midnight (Asia/Shanghai), which is when the three
open again.

## Notes

- Cloudflare answers a browser-shaped user agent sent over a non-browser TLS
  stack with a challenge; this plugin keeps an honest client user agent on every
  request, which the gateway accepts.
- The gateway has no per-key quota route (probed over a hundred paths), so
  without a portal session the card shows only whether the key is accepted.


## Test

```sh
bun test
```

To include the Chromium tests, install OpenSSL and run `BROWSER_TEST=/path/to/chromium bun test`.
The tests use temporary profiles and a loopback HTTPS server.
