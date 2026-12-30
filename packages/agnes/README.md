# agnes

Agnes AI ([agnes-ai.com](https://www.agnes-ai.com)) in
[OpenCode](https://opencode.ai) and [magpie](https://usemagpie.ai). The plugin
uses Agnes's OpenAI-compatible endpoint at `https://apihub.agnes-ai.com/v1`,
discovers the account's text models, and reads both Token Plan and Agent Plan
usage. Its primary sign-in opens the official Agnes login in a private browser
window and finishes without asking for your password or a copied token.

**Provider ids:** `agnes` (international site) and `agnes-cn` (China site)

`agnes` is the **international site**: `platform.agnes-ai.com` and
`apihub.agnes-ai.com`. The China site's accounts are separate, so it is a
provider of its own, `agnes-cn`; see [China site](#china-site-agnes-cn).

## Sign-in

### Browser sign-in

Choose one of the browser sign-in methods:

- **Agnes browser sign-in (plan key)** for a Token Plan or Agent Plan key.
- **Agnes browser sign-in (personal key)** for a `default` profile key.
- **Agnes browser sign-in (enterprise key)** for an `enterprise` profile key.

The plugin starts a separate Chrome, Edge, Chromium, Brave or Thorium window, found in
its standard install location (on Windows: Chrome, Edge, Brave and Thorium; on macOS
and Linux: all of them). When more than
one of them is installed it asks which to use first, then opens the official
Agnes login page, and waits for you to sign in. It then reads the
session through Chrome DevTools Protocol, reveals the selected profile's API
key, and closes the browser window.

The dedicated profile is kept at
`~/.config/magpie/agnes-browser` (`AGNES_PROFILE` overrides it), so the next
sign-in can reuse the login instead of asking again. It is separate from your
everyday browser profile; the plugin does not read your normal cookies, saved
passwords or history. The profile is created with mode `0700`, but it does
contain the Agnes session because the browser keeps it there.

The API key and console session are also stored in the plugin account. Set
`AGNES_BROWSER` to a Chromium-based browser path if it is outside the usual
locations.

Browser accounts are labeled `Agnes Plan`, `Agnes Personal` or
`Agnes Enterprise`; the account's email or username is not written into
Magpie's plugin auth file.

Personal and enterprise keys are billed from the account balance and can use
the free models enabled for that key. If a profile has more than one active
key, the browser sign-in picks the first active key in the platform's list; use
the API-key fallback if you need a specific key.

This browser path is experimental because it relies on Agnes keeping its
current `localStorage.token` login shape.

### External Chromium (international site)

Set `AGNES_BROWSER_CDP` to a dedicated Chromium endpoint such as
`http://127.0.0.1:9222`. Keep the debugging port on loopback or use an SSH
tunnel. Complete sign-in in the isolated tab. Each account has its own
browser context and a key fingerprint in its label to distinguish accounts
with the same key type. The plugin leaves the default context alone.

After Chromium restarts, the next usage check restores the console token
in the Agnes origin’s local storage. The console must accept the token and
return the same API key for the selected profile. If verification fails,
sign in again. Model requests still use the saved API key. Removing
`AGNES_BROWSER_CDP` does not launch a local browser for these accounts.

### 外部 Chromium（国际站）

将 `AGNES_BROWSER_CDP` 设为专用 Chromium 的调试地址，例如 `http://127.0.0.1:9222`。调试端口只绑定回环地址，远程连接使用 SSH 隧道。请在独立标签页中登录。每个账号使用独立的浏览器上下文，账号名附带密钥指纹以区分同类型账号。插件不使用默认上下文。

Chromium 重启后，下次查询用量时，插件会验证控制台令牌和所选类型的 API 密钥，匹配后将令牌恢复到 Agnes 站点的本地存储。验证失败时请重新登录。模型请求仍使用已保存的 API 密钥。取消设置 `AGNES_BROWSER_CDP` 不会为这些账号启动本地浏览器。

### API key fallback

There are two credentials:

- **API key** (for example `cpk-…` for a Token Plan key): used for model
  requests. Create or copy it in the Agnes platform's API key page.
- **Console token** (optional): used only to read plan usage. Sign in at
  [platform.agnes-ai.com](https://platform.agnes-ai.com), then copy
  `localStorage.getItem("token")` from the browser console and paste it into
  the plugin's sign-in prompt.

In the fallback, the API key is stored as the account key and the console token
is stored in `metadata.consoleToken`. The plugin sends the console token only
to `platform-backend.agnes-ai.com`; it never sends it to the model API. A
refused console token does not sign the API key out.

The fallback also asks for the key type, so a manually entered personal or
enterprise key does not request plan quota endpoints.

Treat the console token like a password: it grants access to the Agnes account,
not just to usage.

Agnes currently offers no standard OAuth callback for third-party clients, so
the console token has to be pasted manually. It can expire independently of
the API key; sign in again with a fresh token when that happens.

## Models

After sign-in, `GET /v1/models` supplies the account's live list. Image and
video generation models are left out because this is a chat provider; their
quotas still appear on the usage card.

The bootstrap and documented text models are:

| Model | Context | Max output | Input |
| --- | ---: | ---: | --- |
| `agnes-3.0-flash` | 512K | 65,536 | text, image URL |
| `agnes-2.5-flash` | 512K | 65,536 | text, image URL |
| `agnes-2.5-pro` | 1M | 65,536 | text, image URL |
| `agnes-2.5-pro-beta` | 1M | 65,536 | text, image URL |

All documented models support streaming, tools and reasoning. Prices shown by
magpie use Agnes's published list prices in USD per million tokens. During a
promotion or trial, Agnes may bill less; the platform's usage page remains the
source of truth.

## Usage

The usage card supports both Agnes plans:

- **Token Plan** (`/api/user/subscription`): text requests in the 5-hour and
  weekly windows, daily image count and daily video seconds.
- **Agent Plan** (`/api/user/agentplan/subscription` and `/credits`): monthly
  Credits, the shared 5-hour Credits window and purchased Credits balance.
- **Personal / enterprise keys** (`/api/user/balance`): the available USD
  balance only. Their model calls are billed from that balance.

An account holding both plans sees both sets of windows. The usage endpoints
are Agnes platform interfaces rather than the public inference API, so a
future upstream change may require a plugin update.

Only accounts signed in with a **plan key** query Token Plan/Agent Plan
usage. **Personal** and **enterprise** accounts show only the wallet balance.
Plan-key accounts do not show the wallet balance.

## China site (`agnes-cn`)

Agnes's China site has accounts of its own: the console at
[platform.agnes-ai.cn](https://platform.agnes-ai.cn) (email sign-in) and the
API at `https://api.agnes-ai.cn/v1`, the base URL the China docs name. An
international account or key does not work there, and the other way round.
(`apihub.agnes-ai.cn` is not the China API: it serves the international
backend, so a China key is refused there. 0.1.3 sent keys to it.)

- **Sign-in:** paste a pay-as-you-go API key created on the China console's
  **API 密钥** page,
  [platform.agnes-ai.cn/settings/apiKeys](https://platform.agnes-ai.cn/settings/apiKeys).
  Not the console's `localStorage.token`: that is the console's own sign-in,
  not an API key, and the plugin doesn't send it anywhere; an account signed
  in with it says to paste a key instead. There is no browser sign-in: the
  China console's plan interfaces differ from the international ones
  (`/user/subscription` doesn't exist there).
- **Models:** the key's live list from `GET /v1/models`, without image and
  video models. Before the first list arrives, the international model ids
  stand in, without prices: the international USD list prices don't apply.
- **Usage:** what is left on the key, read with the key itself from the
  API's OpenAI-style billing routes (`/v1/dashboard/billing/subscription`
  less `/v1/dashboard/billing/usage`). The routes don't name a currency, so
  none is shown; an unlimited key shows no amount. When they can't be read,
  the card shows the plan alone, without an error. When both answered, the
  key requests send works, so a "sign in again" mark magpie set before, from
  a request's 401, goes (0.1.9; before, the account stayed signed out in
  magpie while its key read fine). A 401 there, or any read that failed,
  leaves the mark as it is.

```sh
magpie plugin add @magpie-community/opencode-agnes-auth
magpie plugin login agnes-cn
magpie provider test agnes-cn
```

## Install

```sh
magpie plugin add @magpie-community/opencode-agnes-auth
magpie plugin login agnes
magpie provider test agnes
```

In OpenCode, add the package under `plugin` and sign in with
`opencode auth login`.

## Development

```sh
bun test
bun scripts/check.mjs agnes
```

MIT. Not affiliated with Agnes AI.
