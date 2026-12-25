# magpie-opendesign-cn

Open Design 中国站（[opendesign.cn](https://opendesign.cn/)）as its own provider, **`opendesign-cn`**, for magpie and OpenCode. A standalone community plugin: the same code is proposed to the official [magpie-community/plugins](https://github.com/magpie-community/plugins/pull/2947) package as `opendesign-cn` (PR #2947). This repository exists so the China site can be used before that PR is merged; it will be removed once it is.

> Unofficial — not reviewed by the magpie maintainers.

> magpie 插件列表 / Discover 里显示的名字：**opendesign中国站**。

## Install

- magpie: **Plugins → Discover → Unofficial (GitHub)**, search `opendesign中国站` / `opendesign` — once magpie's community catalogue (`tagged.json`) has picked this repository up — or install it right away with
  `magpie plugin add github:sryimnoob123/magpie-opendesign-cn`.
- It provides only `opendesign-cn`; the official `opendesign` plugin (international site) can stay installed beside it.
- OpenCode 1.x/2.x can load the package (`main` = `opencode.mjs`, `exports['.']` = `opencode2.mjs`). It has no runtime dependencies.

## What it does

- **Sign-in**: China account device sign-in (the site's own CLI device authorization, approve at <https://opendesign.cn/cloud/cli/activate>; yields a runtime key and a control key), a pasted China-site API key, or device sign-in pinned to a chosen workspace (`x-vela-workspace-id` on catalog, allowance, chat, image and video requests).
- **Endpoint**: `https://api.opendesign.cn/v1`, OpenAI-compatible Chat Completions.
- **Models**: the account's live `GET /v1/models` list wins (24 seeded China text models plus `deepseek-v4.1-flash-1214` when the account serves it); a readable but empty catalog stays empty, other failures keep the previous list. Image (Seedream) and video (Seedance 2.6 / 2.5 / 2.5 Flash / 2.0, Wan 3.0, Wan 2.7, MAGI-2) rows come from the China tables and are served only when `GET /api/v1/media/models` lists them (that is the entitlement list; `/v1/models` is not).
- **Image**: `POST /v1/images/generations` passes straight through with the account key.
- **Video**: the OpenAI-shaped `POST /v1/videos` is translated to the China media task API (`/api/v1/media/videos/tasks`), polled by `GET /v1/videos/{id}`, downloaded from `GET /v1/videos/{id}/content`; China ranges and options (`seconds`/`duration`, `size`, `ratio`, `resolution`, `generate_audio`) are validated.
- **Allowance** (account sign-in): reads the control plane — `/api/v1/workspaces/current`, `/workspaces/{id}/billing/preflight`, `/billing/summary`, `/reset-cards` — and reports the Coding Plan's 5-hour / 7-day windows, wallet balance and reset-card count.
- **Reset cards**: where magpie offers card actions, the usage card carries **Use a reset card**, **Settle the last reset** and **Get reset cards** for the China control plane, with the persisted operation id and lock (a real spend was not exercised: the test account holds no card).
- **Identity**: display names and sign-in labels say 中国站; generated placeholder emails (`…@phone.opendesign.invalid`) are not used as an account name (a real email still wins).
- **Not wired yet**: image edits / reference uploads, reference images or videos for video (a request carrying them is refused with 400, never sent with references dropped), audio, 3D, Responses / Messages.

## Plan limits seen on the live site (2026-12-24)

- **Go Coding Plan**: on 2026-12-24 the live list had 26 text ids and 10 answered 200; by the morning of 12-25 `deepseek-v4.1-flash-eco` had left the list, leaving 25 text ids of which **9 answered 200** (`deepseek-v4-pro`, `deepseek-v4.1-flash`, `deepseek-v4.1-flash-1214`, `glm-5.4`, `hy4`, `hy4-flash`, `kimi-k2.7-code`, `mimo-v2.6-flash`, `mimo-v2.6-pro`); the other 16 answer 402 `insufficient_balance` / `first_recharge_required`. Image and video are not in Go (402 / 403, media catalog empty). The site changes its catalogue; whatever `/v1/models` lists is what the plugin serves.
- **Free account**: the catalog lists rows but chat answers 402; media calls answer 402 / 403.

## Tests

```sh
bun test
```

## 中文

这是 Open Design 中国站（opendesign.cn）的 magpie / OpenCode 独立社区插件，只提供 `opendesign-cn` 这一个 provider，可与官方 `opendesign`（国际站）插件并存。它支持设备码登录、API Key 与「指定工作区」登录；提供中国站的文本 / 图像 / 视频模型（按账号 `/v1/models` 与媒体权益目录）、Coding Plan 的 5 小时 / 7 天额度窗与钱包余额、重置卡操作（用卡 / 结算 / 获取），并把手机号账号的占位邮箱从显示名里去掉。原始提案与相同代码在 [magpie-community/plugins#2947](https://github.com/magpie-community/plugins/pull/2947)；合并后本仓库会删除，届时使用官方包里的 `opendesign-cn`。

## License

MIT — see [LICENSE](LICENSE).
