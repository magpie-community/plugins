# gush

[![test](https://github.com/rijianyunxi/gush-magpie-plugin/actions/workflows/test.yml/badge.svg)](https://github.com/rijianyunxi/gush-magpie-plugin/actions/workflows/test.yml)

Gush Studio ([api.gush.cc](https://api.gush.cc)) in [OpenCode](https://opencode.ai)
and [magpie](https://usemagpie.ai). Gush serves an OpenAI-compatible inference
API at `https://api.gush.cc/v1` (chat completions; the same gateway also speaks
the Responses API and Anthropic Messages). This plugin signs every request with
your account's token, so agents reach its models like any other provider —
multi-account, failover, quotas and all.

**Provider id:** `gush`

## Sign-in

Three ways, the first is the one the Gush Studio desktop app itself runs:

1. **网页授权（设备码）** — the plugin starts Gush's device flow
   (`POST /api/v1/cli/device/start`), magpie opens
   `https://api.gush.cc/cli/authorize?code=<user_code>`, you sign in to your
   Gush account and confirm the code, and the plugin polls
   `/api/v1/cli/device/poll` until it hands back a `gapp_<64 hex>` desktop
   token. That account bills against the **subscription's windows** (or the
   wallet, on a balance account): every request carries
   `X-Gush-Billing-Mode: subscription`, the same header the Studio sends.
   To bill an account from the wallet instead, set `metadata.billing` to
   `"balance"` in the saved sign-in.
2. **gapp_ 桌面登录态** — paste the desktop token directly (the same string
   Gush Studio keeps in `~/.gush-studio/auth.json`). Same billing as above.
3. **sk- API Key** — a key from the portal's [Keys page](https://gush.cc/keys).
   Billed by the key's own binding (its routing group / pay-as-you-go); no
   billing header, the gateway decides.

The token is stored in OpenCode's `auth.json` and magpie's `plugin-auth.json`
(permissions 600) as `{ "type": "api", "key": "…" }`; a token Gush refuses
marks the account for sign-in again.

## Models

The models your account can use, listed per account from `GET /v1/models`
(cached 60 s; when Gush can't answer, magpie keeps the list it had — the
bundled `deepseek-v4.1-flash` stands in before the first sign-in). Every model
streams, reasons and calls tools; prices (`cost`) and the documented limits
(`131 072` context / output) come from the gateway's own metering. Reasoning
levels are `low` / `high` / `max`, with an effort fixed in the model id
(`gemini-…-high`) offering that level alone; image input is on for every model
except `glm-5.3`, which the gateway serves text-only (the Studio filters it the
same way).

## Usage

The account card shows, for both token kinds, the **wallet balance**
(`GET /v1/usage`: `remaining`, in US$, as a prepaid window routing goes by) and
**today's usage** (tokens, cost, requests). A `gapp_…` account additionally
reads `GET /api/v1/cli/billing` — the same read Gush Studio's billing page
makes — and adds the subscription's **daily / weekly / monthly windows**
(used %, reset times) and each **consumption group's** daily window (the
「Gush managed routing」 groups the portal shows beside the plan).

The card carries the plugin's own buttons (where the magpie running it shows
card actions):

- **切换为余额计费 / 切回订阅计费**（`gapp_…` accounts only）— the portal's
  own switch, `PUT /api/v1/cli/billing`: switching to the wallet when the
  subscription is selected, back to the selected subscription when the wallet
  is. Effective from the next request; the saved sign-in's billing mode and
  both caches follow the server's answer, and the card re-reads afterwards.
- **使用重置卡（剩 N 张）**（`gapp_…` accounts, when the account has one）—
  spends the portal's 重置卡 on the selected subscription: the same two-step
  `prepare` → `confirm` the Studio runs (a confirmation that failed after the
  card was committed is repaired by repeating it). Resets the plan's **today
  and this week** used quota; the monthly window stays.
- **密钥页** — opens the portal's Keys page.
- **充值 / 订阅** — opens the portal's Plans & Quotas page.

Multi-turn chats send the conversation's `session-id` header, which the Gush
gateway routes on for prompt-cache affinity — later turns hit the cache instead
of paying full price for an unchanged prefix.

## Options

Set with `magpie plugin options gush-magpie-plugin '<json>'` (in OpenCode, the
package's config):

- `"apiBase"` — a mirror gateway's https origin (`https://mirror.example`);
  every request, the device flow and the billing read go there. Defaults to
  the official `https://api.gush.cc`.
- `"billing"` — `"balance"` makes a `gapp_…` account bill the wallet by
  default (`X-Gush-Billing-Mode: balance`) unless the account's own
  `metadata.billing` says otherwise; anything else is `subscription`.
- `"deviceName"` — the device name the authorize page shows for the device
  sign-in (defaults to the machine's hostname).

## Install

```sh
magpie plugin add ./gush            # this folder, or the npm name once published
magpie plugin login gush            # pick 网页授权（设备码） and confirm in the browser
magpie provider test gush
magpie quota                        # the usage card
```

In OpenCode, add the same package under `plugin` and sign in with
`opencode auth login`.

## Development

```sh
node --test                       # 16 tests: the token shapes, the billing → windows
                                  # mapping, the switch and reset-card flows (Gush stubbed)
# in the community repo's layout (packages/gush):
bun scripts/check.mjs gush        # loads the package as magpie does; checks the hooks' shape
```

CI runs both on every push (`.github/workflows/test.yml`): unit tests on Node
22, and the community's `check.mjs` on Bun against a fresh
magpie-community/plugins checkout.

## Publishing

1. Put this folder in its own git repository, `package.json` at the root.
2. `npm publish` — the name `opencode-gush-auth` and the keywords make the
   Plugins page's search find it.
3. Tag the repository **`magpie-plugin`** on GitHub: magpie lists it within
   minutes under Discover → Unofficial, on GitHub.

If you'd rather ask for the community list, PR it against
[magpie-community/plugins](https://github.com/magpie-community/plugins): the
folder goes in `packages/gush` and `registry.json` gains

```json
{
  "package": "opencode-gush-auth",
  "name": "Gush Studio",
  "icon": "https://api.gush.cc/favicon.ico",
  "providers": ["gush"],
  "summary": {
    "en": "Gush Studio (api.gush.cc): a device-code sign-in for the desktop subscription (gapp_…) or an sk- API key; live models, wallet balance and the subscription's daily/weekly/monthly windows on the card.",
    "zh": "Gush Studio（api.gush.cc）：设备码登录拿桌面订阅（gapp_…），或粘贴 sk- API Key；模型按账号实时拉取，卡片显示钱包余额与订阅的日/周/月额度（含消费分组）。"
  }
}
```

MIT. Not affiliated with Gush.
