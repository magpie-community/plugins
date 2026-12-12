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
  account's metadata, the same place the browser route keeps it.
- **Browser sign-in** — the plugin opens Chrome against a throwaway profile
  (created per sign-in, removed afterwards) on the portal's login page; you
  finish the email sign-in there, and it reads the cookies over CDP (httpOnly
  included), trades them for the key your account already holds
  (`POST /api/api_keys {"action":"get_keys"}`), and keeps that session **on the
  account itself** (its `metadata`), never in a file another account would read.
  It always signs in through the browser: a plugin-wide `{"session": …}`,
  `BAILUCODE_SESSION` or `sessionFile` belongs to the account that set it, so it
  never decides who a new account signs in as. Only an account with no *active*
  key gets one created (`create_key`, name `magpie`; a disabled key counts as
  none).

  The browser is the one you name first: the plugin's `browser` option
  (Plugins › BAILU（白鹿）› Options, `{"browser": "D:\\Apps\\Chrome\\chrome.exe"}`)
  or `BAILUCODE_CHROME_PATH`, the executable or the folder holding it. Without
  one it is, on Windows, the default browser when that is Chrome, Edge or
  Chromium (a portable Chrome++ registers itself there), then the usual install
  paths. Chrome++ (`chrome++.ini` or `version.dll` beside `chrome.exe`) is
  started with `--portable`, so it runs in place instead of starting itself
  again. If the browser exits before the portal sets a cookie (a Chrome++
  without `--portable`, or the window closed), the sign-in stops with that
  reason instead of hanging.

## What the card shows

`GET /openapi/v1/models` gives the key's own model list (26 ids on 2026-12-12,
all `bailu-*` / `yuyu-*` / `apex-*`; the gateway's count is its own). The quota
is account-scoped: its live numbers come from the signed-in session
(`POST /api/auth {"action":"check_session"}`), because the page's embedded wall
`var S = {...}` lags (it read `api.used = 0` after a million tokens). A page
wallet is used only when the session has never answered, and the card says the
figures are old rather than passing them off as live. The card follows magpie's
`amount = used` convention (not remaining):

| Line | From (check_session) | Example |
| --- | --- | --- |
| 白鹿编码 | `credits_used` / `credits_quota` | `已用 2,150 / 8,000 Credits` |
| 附加 Credits | `credits_addon_consumed` / `credits_addon_remaining` | `已用 0 / 共 18,500 Credits` |
| API 平台 | `api_tokens_used` / `api_tokens_quota` | `已用 1,103,004 / 3.2 亿 Tokens` |
| 定向额度 | `api_directed_packs[]` (Anthropic and friends) | `已用 0 / 共 2000 万 Tokens` |

The browser sign-in stores the session on the account. To point an account at a
session by hand, name it: the `session` option or `BAILUCODE_SESSION`; a file is
read only when `sessionFile` names it (and written 0600 in a 0700 directory).
No default path is read on its own — that is what made two accounts share one
wallet.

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
  the portal refused is listed in the message, and the next round reads the
  updated wallet. The portal quotes the unit in each item's own line
  (`+3,500 Credits`, `+500 万 Tokens`) while `reward` is always tokens; `credit`
  is read off that line, so a token-only pack stays a token figure and an item
  that quotes no unit adds nothing instead of passing a token count as credits.

## Notes

- Model capabilities come from `GET /models` itself, one field at a time
  (`multimodal.vision`, `architecture.input_modalities`, `reasoning`), not from
  the name: `bailu-auto` sees images, `bailu-2.7` does not, and a model that
  says nothing about reasoning still gets the family rule. Entries are written
  both ways, ai-sdk v5 (`capabilities.*`, `limit.input`) for magpie and the v4
  keys for OpenCode; `capabilities.input.image` is always a boolean, and an
  embedding model carries `capabilities.output.text: false` so magpie keeps it
  out of the chat picker.
- `GET /models` still lists `bailu-embedding` and `yuyu-embedding`, but
  `POST /embeddings` answers `404 model_not_found` for both (2026-12-12;
  `apex-embedding` works), so they are filtered out of the list.
- Cloudflare answers a browser-shaped user agent sent over a non-browser TLS
  stack with a challenge; this plugin keeps an honest client user agent on every
  request, which the gateway accepts. A malformed key draws the same challenge
  as `400` with an HTML body, which is reported as Cloudflare's, not the key's.
- The gateway has no per-key quota route (probed over a hundred paths), so
  without a portal session the card shows only whether the key is accepted.
- The pasted or browser-read cookie is filtered to `bailucode.com` (and its
  subdomains) only — a lookalike domain's cookies never ride along — while
  `cf_clearance` is kept for Cloudflare.

## Test

```sh
bun test
