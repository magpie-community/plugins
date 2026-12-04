# Meoo (秒悟) for magpie and OpenCode

Unofficial provider plugin for **Meoo (秒悟, meoo.com)**: sign in with a Meoo account and use the models behind Meoo's OpenAI-compatible gateway, with the account's points balance, the daily login check-in and the project API key handled for you.

## Install

magpie:

```sh
magpie plugin add @magpie-community/opencode-meoo-auth
magpie plugin login meoo
```

OpenCode, in `opencode.json`:

```json
{ "plugin": ["@magpie-community/opencode-meoo-auth"] }
```

then `opencode auth login`.

## Sign-in

| Method | magpie | OpenCode 1.x | OpenCode 2.x |
|---|---|---|---|
| Device authorization (`meoo.com/cli/login`) | yes | yes | yes |
| Browser sign-in (controlled Chromium, takes the whole web cookie) | yes | no (hidden to avoid a second browser window) | no |
| Paste the web `Cookie` header | yes | yes | yes |
| Paste a personal AK (`meoo_ak_…`) or a full JSON snapshot | yes | yes | yes |

The browser method is the shortest path: it returns the identity, the personal AK, the project AK and the web cookie in one step, so the daily check-in works immediately.

## Check-in (daily login points)

Meoo's daily points are a **web-side** reward: they are claimed with the web cookie, which the device flow cannot produce.

- Accounts signed in with the browser method or a pasted cookie: the cookie is already saved; check-in just works.
- Other accounts: before claiming, the plugin reads (read-only) the cookie stores of Chrome, Edge, Brave, Chromium, Vivaldi and Firefox on this computer and adopts a session **only when `/api/v1/user/me` returns `user_id` equal to the signed-in account's id**. A mismatch is discarded, never written into another account.
- The recovered cookie is written back to the account record and reused.
- macOS may ask once for Keychain access to the browser's Safe Storage; choose "Always Allow" to stop the prompt. Windows Chrome 127+ App-Bound (v20) cookies cannot be decrypted outside the browser and are skipped.
- Set `MEOO_COOKIE_AUTOLOAD=0` to disable the local browser scan entirely; paste a cookie instead.

The claim itself is `GET /api/mc/entitlement/init`. Outcomes are reported honestly: `claimed`, `done`, `inactive`, `ineligible`, `captcha`, `failed`.

## Usage windows

With a web cookie, every points grant is its own window, named after its source and lifetime:

- `登录赠送（7天）` — daily login points, valid 7 days (not until midnight);
- `订阅赠送（本周期）` — subscription grant, expires at the end of the cycle;
- other sources keep the vendor's own name.

Each window carries `runsOutAt`, so magpie's routing prefers accounts whose points expire first. Without a cookie the plugin falls back to a single wallet balance without source or expiry.

## Gateway behaviour

- **1 MiB request bodies**: Meoo's gateway rejects chat bodies above 1 MiB. Before sending, the plugin trims `messages` (old images → over-long text → oldest turns; `tools` and the last message are always kept, tool calls and their results are dropped as pairs). A 413 triggers one more pass at half the budget.
- **Reasoning tiers**: reasoning models declare `low / medium / high` variants (`reasoning_effort`), matching magpie's Fast / Balanced / Deep selector.
- **Live catalog**: model list comes from the project AK's `/models`, with a static fallback that also carries per-model prices.

## OpenCode 2.x limits

OpenCode 2.x loads the package through `opencode2.mjs`, which only carries sign-in, provider config, models and the request loader. magpie-only hooks (`usage`, `checkin`) are not called there; models still work.

## Credentials

Everything stays in the host's account store: the personal AK, the project AK, the web cookie and the account identity. The plugin writes no files of its own and never sends credentials anywhere except to `meoo.com` and `api.meoo.host`. The local cookie scan reads browser databases only; it never writes to them.

## License and third-party

MIT. Protocol conclusions and engineering patterns were informed by MIT-licensed projects; see [THIRD_PARTY_NOTICES.md](https://github.com/magpie-community/plugins/blob/main/packages/meoo/THIRD_PARTY_NOTICES.md). Not affiliated with Meoo. Use your own account and its own allowance.