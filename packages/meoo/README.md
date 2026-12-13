# Meoo (秒悟) for magpie and OpenCode

Unofficial provider plugin for **Meoo (秒悟, meoo.com)**: sign in with a Meoo account and use the models behind Meoo's OpenAI-compatible gateway, with the account's points balance, the daily login check-in and the project API key handled for you.

It uses only the signed-in account's own allowance. There is no account pool, no proxy rotation and no shared-credit feature.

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

Pasting a personal AK also tries to reuse an existing project key during sign-in. If the account has no usable project, the plugin creates one and enables its cloud environment. If that fails, sign-in still succeeds — unless `MEOO_PROJECT_ID` is set, in which case the error is shown — and the plugin retries when it first fetches the model list.

**Project selection.** Usable projects are the ones you created with an enabled cloud service and an active project AK. The plugin picks one in this order: `MEOO_PROJECT_ID` (a project `url_id`, `id` or `name`; if set but nothing usable matches, or the matched project has no project API key in its cloud environment, sign-in reports an explicit error instead of silently using another project), then the project stored in the account snapshot, then the account's default project (only when the API returns one), then a project whose name looks like an AI project, then the first usable project. When `MEOO_PROJECT_ID` is not set, it reads each candidate's cloud environment in that order and uses the first one that returns a project API key; a failing candidate is skipped. A new project is created only when no usable project exists.

`MEOO_PROJECT_ID` only takes effect while the account has **no** project key yet: `ensureProjectAk` returns immediately when the snapshot already has `projectAk`, so setting the variable later does not change the stored project — sign in again (or clear the stored project key) to re-select. When it is set and no usable project or project key can be obtained, **sign-in fails with that error** instead of silently using another project or continuing with only the personal AK; the model list also surfaces the same error instead of falling back to the static catalog.

**What sign-in creates on the account:** the personal AK is requested with 13 scopes — `cli.compat`, `project.read`, `project.write`, `cloud.read`, `cloud.write`, `cloud.credentials.read`, `cloud.database.read`, `cloud.function.read`, `credit.read`, `entitlement.read`, `user.read`, `release.read`, `source.read`. If the account has no usable project, the plugin also creates a project and its cloud environment. The personal AK, project AK, project id and web cookie are stored in the host's account record; nothing is written elsewhere.

## Check-in (daily login points)

Meoo's daily points are a **web-side** reward: they are claimed with the web cookie, which the device flow cannot produce.

- Sign in with the browser method or paste a `Cookie` header and the cookie is saved; check-in then just works.
- Device-flow accounts have no web cookie. Check-in reports `inactive` and asks you to use the browser method or paste a Cookie header — this package does **not** read local browser cookie stores.
- The claim itself is `GET /api/mc/entitlement/init`. Outcomes are reported honestly: `claimed`, `done`, `inactive`, `ineligible`, `captcha`, `failed`.

This package never creates accounts, farms invitation rewards, or solves CAPTCHAs.

## Usage windows

With a web cookie, every points grant is its own window, named after its source and lifetime:

- `登录赠送（7天）` — daily login points, valid 7 days (not until midnight);
- `订阅赠送（本周期）` — subscription grant, expires at the end of the cycle;
- other sources keep the vendor's own name.

Each window carries `runsOutAt`, so magpie's routing prefers accounts whose points expire first. Without a cookie the plugin falls back to a single wallet balance without source or expiry.

## Gateway behaviour

- **1 MiB request bodies**: Meoo's gateway rejects chat bodies above 1 MiB. Requests below that limit are sent unchanged. Above it, the plugin trims `messages` (old images → over-long text → oldest turns; `tools` and the last message are always kept, tool calls and their results are dropped as pairs). A 413 triggers one more pass at half the budget.
- **Reasoning tiers**: reasoning models declare `low / medium / high` variants (`reasoning_effort`), matching magpie's Fast / Balanced / Deep selector.
- **Live catalog**: model list comes from the project AK's `/models`, with a static fallback that also carries per-model prices.
- **Client identity**: control-plane calls use Meoo's official CLI compatibility channel with the same `X-Meoo-Client: cli` header as `meoo-cli`; gateway calls carry a Chrome User-Agent because the gateway turns away other clients. Nothing rewrites the system prompt, model names or vendor branding.

## OpenCode 2.x limits

OpenCode 2.x loads the package through `opencode2.mjs`, which only carries sign-in, provider config, models and the request loader. magpie-only hooks (`usage`, `checkin`) are not called there; models still work.

## Credentials

Everything stays in the host's account store: the personal AK, the project AK, the web cookie and the account identity. The plugin writes no files of its own and never sends credentials anywhere except to `meoo.com` and `api.meoo.host`.

## License and third-party

MIT. Protocol conclusions and engineering patterns were informed by MIT-licensed projects; see [THIRD_PARTY_NOTICES.md](https://github.com/magpie-community/plugins/blob/main/packages/meoo/THIRD_PARTY_NOTICES.md). Not affiliated with Meoo. Use your own account and its own allowance.