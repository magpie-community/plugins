<p align="center"><img src="https://raw.githubusercontent.com/DaBinBinah/cloudbase-bridge/main/docs/images/logo.png" width="110" alt="CloudBase Bridge logo"></p>

# CloudBase Bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

<p align="center">[English](README.md) | [简体中文](README.zh-CN.md) · **GitHub**: [DaBinBinah/cloudbase-bridge](https://github.com/DaBinBinah/cloudbase-bridge)</p>

In one sentence: use Tencent CloudBase models inside [Magpie](https://usemagpie.ai).

You drop one small `aiProxy` cloud function into your own CloudBase environment. Magpie can then offer Hunyuan, DeepSeek and friends to AI clients as ordinary OpenAI-compatible models.

> Community project: not affiliated with Magpie or Tencent Cloud, and not reviewed or curated by Magpie. The cloud function and API Key stay in your own accounts.

## The short version

It really is three steps:

1. Download the latest [aiProxy function ZIP](https://github.com/DaBinBinah/cloudbase-bridge/releases/download/v0.2.15/aiProxy-unified-with-deps.zip) and upload it once in CloudBase.
2. Install this plugin in Magpie and enter the environment ID and API Key.
3. Pick a `cloudbase/...` model in Cherry Studio, DSH, or another agent.

If you only need chat, you can stop there. Image input, image generation and thinking levels are optional; read those parts only when you need them.

## Optional thinking controls (0.2.12+)

**Just chatting? Skip this section.** When a chat request has no thinking fields, the bridge adds none and the model uses its own default behavior.

**Want clients to choose a level?** Update the plugin first, then run `{"action":"ping"}` on `aiProxy`. If the result does not include `reasoningLevels`, deploy the latest [unified aiProxy ZIP](https://github.com/DaBinBinah/cloudbase-bridge/releases/download/v0.2.15/aiProxy-unified-with-deps.zip) and refresh models in Magpie.

A Cherry Studio `REASONING_UNAVAILABLE` test failure usually means the `aiProxy` in that environment is still old, not that the key is wrong. Upgrade the function and try again; if you do not need thinking levels for now, turn off reasoning forwarding for that model in Magpie.

Turning levels on in Magpie means users may choose them; it does not enable every level at once. In DSH, **Off** explicitly disables thinking and **High** requests it. The final answer can be the same — look for returned reasoning content. Turning forwarding off in Magpie sends no level at all; that is not the same as explicitly disabling a model's own default thinking.

| Model | Available choices |
|---|---|
| `hy4-flash`, `hy4`, `hy4-preview` | Off, High |
| `hy3` | Off, Low, High (upstream may use High with tools) |
| `deepseek-v4.1-flash`, `deepseek-v4.1-flash-1017` | Off, Low, High, Max |

DSH **Off** (`none` on the wire) explicitly disables thinking; **High** (`high`) requests it. Some custom DSH profiles also send `none` for **Default**; disable level forwarding in Magpie if you need the upstream default. Image generation receives no reasoning controls.

![Growth-plan gift quota in the CloudBase console: 1B tokens + 100K image generations](docs/images/growth-plan-quota.png)

## Why a cloud function in the middle?

The plugin does not call the `/v1/ai/*` model endpoints directly. It invokes `aiProxy` in your environment, which calls the model with `@cloudbase/node-sdk`. Using the SDK does not change the original caller's eligibility for gift quota.

```
Agent ─► magpie gateway ─► plugin ── POST /v1/functions/aiProxy ──► aiProxy (your env) ── SDK ──► model
```

The function returns one complete result; the plugin reshapes it into OpenAI Chat Completions, and synthesizes SSE locally when the agent asked to stream.

## Models

| Model ID | Context | Image input |
| --- | --- | --- |
| `hy4-flash` | 1M | yes |
| `hy4` | 1M | yes |
| `hy4-preview` | 1M | not in the official list; images are forwarded. Marked retired in growth-plan phase 2 (then served as `hy4`); still answered on 2026-12-20 and may stop at any time |
| `hy3` | 256K | no. Marked retired in growth-plan phase 2; still answered on 2026-12-20 and may stop at any time |
| `deepseek-v4.1-flash` | 1M | yes |
| `deepseek-v4.1-flash-1017` | 1M | yes |

Image input follows the [official model list](https://docs.cloudbase.net/ai/available-models) and needs aiProxy 1.3.0 or later. Images go in user messages as OpenAI `image_url` parts (an `http(s)` link or a `data:image/...;base64` URL) and count toward the 6 MiB request size.

Availability and billing depend on the environment. Tested in December 2026: calls through this plugin were deducted from the growth-plan gift tokens. Tencent's [official source restrictions](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance) still say third-party calls are not guaranteed to use the gift quota, and the policy may change, so check the actual charges in the CloudBase console.

**DSH image generation (off by default, plugin 0.2.9+):** Chat-only users, including those on 0.2.4, don't need to change anything.

1. **New installations need just one function.** Upload the [unified chat + image ZIP](https://github.com/DaBinBinah/cloudbase-bridge/releases/download/v0.2.15/aiProxy-unified-with-deps.zip) to the `aiProxy` event function (Node.js 20, `index.main`, disable automatic dependency installation; allow 600 seconds for images). Test with `{"action":"checkImage","prompt":"A banner, 2K, 5:2"}`: expect `requestedSize: "2560x1024"` and `modelCalled: false`. Without a ratio or resolution, images default to `1024x1024`.
2. Enable **Image generation** in the Magpie plugin options. In DSH select `cloudbase/hy-image-v3.5-preview` and send a text prompt.
3. From 0.2.10, new DSH web replies show the image inline with an **打开原图** (open original) link. If you still get a bare URL, enable **Always show image previews** in Magpie and save. This requests Markdown for all image clients using that configuration, even without a DSH identifier. It doesn't change chat or previous replies. Leave it off for non-DSH clients expecting a bare HTTPS URL.
4. **Codex desktop app** (plugin 0.2.17+): Codex blocks remote images, so the plugin first downloads each generated image to `~/Downloads/CloudBase` and replies with the local copy. Click it to preview; a local file link and **打开原图** (open original) follow. If the download fails, you still get the original link and nothing is regenerated. Change the folder with the `imageDownloadDir` option. To save images for other clients too, enable **Save images for all clients**; their replies gain one line with the saved path.

**No migration required.** After a successful ping, 0.2.11 uses the configured chat function if it advertises image support, otherwise the separate `generateImage` function. A failed probe generates nothing; a submitted image request is never retried against another function. Keep `generateImage` while any 0.2.9/0.2.10 clients still use it. The Magpie option is not an access control: callers authorized to invoke the unified function directly can also generate images.

**2K / 4K:** Use the function ZIP above; 0.2.11 users do not need a plugin update for image sizes. Add `2K` or `4K` as a separate comma-delimited option, e.g. `A cat, 4K, 5:2`. Square outputs use 2048 or 4096 pixels per side. For non-square images the long side is 2560 or 3840 pixels; the short side follows the requested ratio, rounded to the nearest pixel. Without a tier, existing sizes are unchanged. Use `checkImage` to inspect the exact request before generating.

**Optional image labeling:** Set `IMAGE_FOOTNOTE_MODE` on the function that actually generates images; `aiProxy` does not inherit settings from `generateImage`. `empty` (default) sends an empty string, `space` sends one space, and `omit` leaves out the field. Check `footnoteMode` without calling the model: `{"action":"checkImage"}` on the unified function, `{"action":"check"}` on the standalone one. [CloudBase documents custom labels](https://docs.cloudbase.net/ai/image-model/custom-watermark), not a guaranteed opt-out. Follow the [content-labeling terms](https://cloud.tencent.com/document/product/301/97822) when distributing images.

Download the image before the link expires. Each prompt requests a new image; history, reference images and tools are not sent. Avoid automatic routing, background tasks and model tests here: each invocation can incur charges.

## What you need

1. A CloudBase environment with access to the model and quota eligible for your call source;
2. the `aiProxy` function deployed in that environment (next section);
3. a server-side API Key, created in the console under Environment settings → API Key.

> The API Key carries full admin rights over the environment. It lives only in Magpie's local auth store (`~/.config/magpie/plugin-auth.json`, mode 600) — don't commit it anywhere or hand it to anyone.

## Deploy aiProxy

For chat **and** image generation, use the unified ZIP above. **The following CLI deploys only chat and image input; do not run it over the unified ZIP.** [Chat function guide](cloudfunctions/aiProxy/README.md):

```bash
cp cloudbaserc.example.json cloudbaserc.json   # set envId to yours
tcb login
tcb fn deploy aiProxy --force
tcb fn invoke aiProxy --params '{"action":"ping"}'   # expect {"ok":true,...}
```

Key points: a normal Event Function (not an HTTP function), Nodejs18.15 or newer, timeout 120 s, cloud dependency install enabled. No need to configure the environment id — the runtime injects `TCB_ENV` automatically. To add or remove models, set the function's `AI_PROXY_ALLOWED_MODELS` env var (comma-separated).

## Install & login

**Why it appears as unofficial:** Since 2026-12-19, Magpie only curates packages maintained in `magpie-community`. A plugin kept in the author's own repository is shown under **Plugins → Discover → Unofficial, on GitHub** when the repository has the `magpie-plugin` topic, as this one does. That label is expected; it does not affect installing, signing in, or updates.

```bash
magpie plugin add DaBinBinah/cloudbase-bridge   # or: the npm package opencode-cloudbase-bridge, or ./cloudbase-bridge for a local checkout
magpie plugin login cloudbase
```

Login walks you through the API Key, the environment ID, the region (mainland China / international), and the function name (press Enter to keep `aiProxy`). Models then appear as `cloudbase/hy3`, `cloudbase/hy4-preview`, and so on (if the `cloudbase` id is already taken, Magpie renames the provider to `cloudbase-plugin` — both prefixes work). Which models an account actually gets is decided by your deployed function's allowlist; the plugin queries it after login.

Sign out with `magpie plugin logout cloudbase`.

## Try it in a sandbox first

None of this touches your real magpie config or logins:

```bash
sb=$(mktemp -d)
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./cloudbase-bridge </dev/null
m plugin login cloudbase
m provider test cloudbase        # or a single model: m provider test cloudbase hy3
```

No CloudBase environment yet? Walk the flow against the bundled mock gateway:

```bash
node scripts/mock-ai-proxy.mjs --port 8787
m plugin options cloudbase-bridge '{"gatewayBaseUrl":"http://127.0.0.1:8787"}'
```

`gatewayBaseUrl` is for testing only — it sends every request, including the API Key header, to that URL. Clear it afterwards with `m plugin options cloudbase-bridge off`.

## Options

| Option | What it does | Default |
| --- | --- | --- |
| `envId` / `region` / `functionName` | fallbacks beyond the login answers (handy under plain OpenCode, where the login prompts may not render) | — / `cn` / `aiProxy` |
| `timeoutMs` | how long one function invocation may take | 150000 |
| `maxConcurrency` | chat requests sent to the function at once per environment (image generation has its own lane). Keep 1 for new accounts | 1 |
| `queueTimeoutMs` | how long a request may wait for a free slot before failing fast with `429 LOCAL_QUEUE_BUSY` instead of spinning; `0` means no limit | 90000 |
| `rate_limit_fallback` | after two 429s, retry on another version of the same model: `deepseek-v4.1-flash-1017` ⇄ `deepseek-v4.1-flash`, `hy4` ⇄ `hy4-flash`, `hy4-preview` → `hy4` (`hy3` never switches, and nothing crosses families). It follows the models the function serves, not the ones ticked in Magpie; CloudBase gives each model its own resource pool. Also the **Switch model when rate-limited** toggle in the plugin panel | on |
| `historyImages` | how many screenshots the agent read back through tools stay in the history; older ones become a one-line note. Images you attach yourself are always kept; `0` keeps them all | 2 |
| `gatewayBaseUrl` | testing-only gateway URL override | unset |

## When something goes wrong

Errors come back as OpenAI-style `{ error: { message, code } }`, and the message usually says what happened. The common ones: `FUNCTIONS_NOT_FOUND` (function not deployed, or wrong environment), `AI_CHANNEL_NOT_ALLOWED` (the function must call the model via the Node SDK), `AI_MODEL_NOT_SUPPORTED` (model not available in your environment), 401 `PERMISSION_DENIED` (wrong or wrong-type API Key), timeouts, and `EXCEED_TOKEN_QUOTA_LIMIT` (quota spent or expired). Fixes for each are in [`docs/troubleshooting.md`](docs/troubleshooting.md).

Transient `429` responses use upstream `Retry-After` or, without it, local backoff (from 0.2.21: about 1, 2, 4 and 8 s, up to 4 retries; in testing most of these 429s cleared within a second or two). A 60-second hint is returned immediately; a client retry one second later gets a local `429` with about 59 seconds left, without another model call. Cooldowns apply to the same model and environment in one plugin process, not across Magpie instances. Local cooldown memory is bounded to 24 hours. The suggested concurrency for new accounts is `1`; this does not change the upstream limit. Rate-limit protection only needs a plugin update. Deploy `aiProxy` 1.3.3 separately for the DeepSeek text-recovery fixes.

## Known limitations

- No true streaming: the upstream reply is one-shot, SSE is synthesized locally, so the first token only arrives when generation finishes. Long conversations wait longer (median about 17 s once a request exceeds 1 MB); compact the context or start a new session when it feels slow;
- bigger requests are rate-limited more often (one long DSH session: about 37 % of attempts under 500 KB, 64 % above 800 KB); compact the conversation or start a new session past about 100k tokens;
- agent loops multiply that wait: drawing an SVG and screenshotting it to self-check waits for a full reply at every step. The plugin sends only the 2 newest tool screenshots by default (`historyImages`), but the biggest saving is still to ask for a single pass ("no screenshot self-check") and lower the reasoning level;
- tool calling needs aiProxy 1.1.0 or later — redeploy the function (`tcb fn deploy aiProxy --force`) after upgrading the plugin from 0.2.4 or earlier;
- image input needs aiProxy 1.3.0 or later, on user messages only; `hy3` takes text only, and video / file input is not forwarded;
- very long outputs can hit the function's 120 s timeout;
- no quota reporting (no official API for it); the gift quota itself expires (6 months).

## Development

```bash
npm install
npm run check     # typecheck + build + 34 unit tests + host-like load check — no network, no real credentials
```

Publishing and listing steps are in [`docs/publish-checklist.md`](docs/publish-checklist.md).

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/cloudbase-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/cloudbase-bridge/issues)。

## License

[MIT](LICENSE)
