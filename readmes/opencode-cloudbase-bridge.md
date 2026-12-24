<p align="center"><img src="https://raw.githubusercontent.com/DaBinBinah/cloudbase-bridge/main/docs/images/logo.png" width="110" alt="CloudBase Bridge logo"></p>

# CloudBase Bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

<p align="center">[English](README.md) | [简体中文](README.zh-CN.md) · **GitHub**: [DaBinBinah/cloudbase-bridge](https://github.com/DaBinBinah/cloudbase-bridge)</p>

In one sentence: use Tencent CloudBase models inside [Magpie](https://usemagpie.ai).

Enter your CloudBase environment ID and API Key, and Magpie offers Hunyuan 4 to your AI clients as ordinary OpenAI-compatible models. **Since 0.3.0 chat calls the CloudBase AI API directly: there is no cloud function to deploy, and replies stream as they are generated.**

> Community project: not affiliated with Magpie or Tencent Cloud, and not reviewed or curated by Magpie. Your API Key stays on your own computer.

### ⚠️ Turn on plan deduction (套餐抵扣) first

Since December 24, 2026, calls through this plugin no longer use the Mini Program growth plan's gift quota. They use your plan's resource points instead (personal plan: **40,000 points a month**). Without the switch, calls fail with 403.

**How:** CloudBase console → AI → 生文模型 → turn on 套餐抵扣 for `hy4-flash` and `hy4`. It takes up to 5 minutes to apply.

![Turning on plan deduction for models in the CloudBase console](https://raw.githubusercontent.com/DaBinBinah/cloudbase-bridge/main/docs/images/plan-deduction.png)

**Roughly how many tokens are 40,000 points?**

| Model | Price (points per 1M tokens) | All input | All output | Typical use (95% input, 5% output) |
| --- | --- | --- | --- | --- |
| `hy4-flash` (recommended) | input 500, output 2,000 | 80M | 20M | **about 70M** |
| `hy4` | input 3,000, output 9,000 | about 13.3M | about 4.4M | **about 12M** |

Based on console prices on 2026-12-24, without cache discounts; `hy4` is at its discounted price. Other CloudBase services in your plan use the same points, so check the console for the actual figure. The personal plan currently covers the Hunyuan models; DeepSeek and image models are hidden by default. See the [official notice](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance).

**中文提醒：** 请先在云开发控制台「AI → 生文模型」打开模型的「套餐抵扣」。12 月 24 日起改为消耗每月 4 万资源点，日常使用约合 `hy4-flash` 7000 万 Token，或 `hy4` 1200 万 Token。[中文说明](https://github.com/DaBinBinah/cloudbase-bridge/blob/main/README.zh-CN.md)

## The short version

1. In the CloudBase console, turn on 套餐抵扣 (plan deduction) for `hy4-flash`, as shown above.
2. Install this plugin in Magpie and enter the environment ID and API Key.
3. Pick `cloudbase/hy4-flash` in Cherry Studio, DSH, or another agent.

**Upgrading from 0.2.x?** Update the plugin and refresh models in Magpie. Your saved environment ID and API Key keep working, so there is no need to sign in again. Chat no longer uses `aiProxy`: keep it until you are happy with 0.3.0, then delete it if nothing else uses it.

## How it works

```
Agent ─► magpie gateway ─► plugin ─► CloudBase AI API ─► model
```

The plugin calls `https://<envId>.api.tcloudbasegateway.com/v1/ai/cloudbase/chat/completions` with your API Key and passes the reply through as it arrives. Tencent's [official notice](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance) allows this kind of call when it is paid with plan resource points.

## Thinking levels (optional)

When a request has no thinking fields, the plugin adds none and the model uses its own default (`hy4-flash` thinks by default). Lower levels answer sooner and use fewer output tokens.

| Model | Available choices |
|---|---|
| `hy4-flash`, `hy4`, `hy4-preview` | Off, Low, High |
| `hy3` | Off, Low, High |
| `deepseek-v4.1-flash`, `deepseek-v4.1-flash-1017` | Off, Low, High, Max |

Turning levels on in Magpie lets users choose them; it does not force one. In DSH, **Off** is sent as `none`. Some custom DSH profiles also send `none` for **Default**; turn off level forwarding in Magpie if you want the model's own default.

## Models

| Model ID | Context | Image input |
| --- | --- | --- |
| `hy4-flash` | 1M | yes |
| `hy4` | 1M | yes |
| `hy4-preview` | 1M | not in the official list; images are forwarded. Marked retired in growth-plan phase 2 (then served as `hy4`); still answered on 2026-12-20 and may stop at any time |
| `hy3` | 256K | no. Per the CloudBase console it goes offline at 00:00 on 2026-12-30; use `hy4-flash` or `hy4` instead |
| `deepseek-v4.1-flash` | 1M | yes. **Hidden by default**: the personal plan cannot turn on plan deduction |
| `deepseek-v4.1-flash-1017` | 1M | yes. **Hidden by default**: the personal plan cannot turn on plan deduction |

If your plan can deduct DeepSeek, or you use a function connected to another image provider, turn on **Show DeepSeek and image models** in the plugin options.

Image input follows the [official model list](https://docs.cloudbase.net/ai/available-models). Images go in user messages as OpenAI `image_url` parts (an `http(s)` link or a `data:image/...;base64` URL). A whole request can be up to about 13 MB, images included.

Availability and billing depend on the environment. In testing, calls through this plugin used the growth-plan gift tokens until the morning of 2026-12-24; from 10:25 that day they were refused with `AI_CHANNEL_NOT_ALLOWED`. Tencent's [official source restrictions](https://docs.cloudbase.net/ai/ai-inspire-plan-usage-governance) limit the gift quota to calls started by a mini program and a few other sources; other calls use plan resource points, so check the actual charges in the CloudBase console.

**Image generation status:** since 2026-12-24 image calls through the plugin cannot use the gift quota, and [plan points do not cover image generation](https://docs.cloudbase.net/ai/ai-inspire-plan), so it is refused and the model is hidden. Image generation always goes through a cloud function. The notes below apply only to functions you have connected to another image provider, with **Show DeepSeek and image models** also on.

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

1. A CloudBase environment on a resource-point plan, with 套餐抵扣 turned on for the models you want;
2. a server-side API Key, created in the console under Environment settings → API Key.

> The API Key carries full admin rights over the environment. It lives only in Magpie's local auth store (`~/.config/magpie/plugin-auth.json`, mode 600) — don't commit it anywhere or hand it to anyone.

## Install & login

**Why it appears as unofficial:** Since 2026-12-19, Magpie only curates packages maintained in `magpie-community`. A plugin kept in the author's own repository is shown under **Plugins → Discover → Unofficial, on GitHub** when the repository has the `magpie-plugin` topic, as this one does. That label is expected; it does not affect installing, signing in, or updates.

```bash
magpie plugin add DaBinBinah/cloudbase-bridge   # or: the npm package opencode-cloudbase-bridge, or ./cloudbase-bridge for a local checkout
magpie plugin login cloudbase
```

Login walks you through the API Key, the environment ID, the region (mainland China / international), and a function name that direct calls do not use (just press Enter). Models then appear as `cloudbase/hy4-flash`, `cloudbase/hy4`, and so on (if the `cloudbase` id is already taken, Magpie renames the provider to `cloudbase-plugin` — both prefixes work). CloudBase has no model-list API, so the plugin shows its built-in list; a model without plan deduction answers with 403.

Sign out with `magpie plugin logout cloudbase`.

## Try it in a sandbox first

None of this touches your real magpie config or logins:

```bash
sb=$(mktemp -d)
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./cloudbase-bridge </dev/null
m plugin login cloudbase
m provider test cloudbase        # or a single model: m provider test cloudbase hy4-flash
```

No CloudBase environment yet? Walk the flow against the bundled mock gateway (it imitates the cloud function, so the option below switches to that mode):

```bash
node scripts/mock-ai-proxy.mjs --port 8787
m plugin options cloudbase-bridge '{"gatewayBaseUrl":"http://127.0.0.1:8787","use_cloud_function":true}'
```

`gatewayBaseUrl` is for testing only — it sends every request, including the API Key header, to that URL. Clear it afterwards with `m plugin options cloudbase-bridge off`.

## Options

| Option | What it does | Default |
| --- | --- | --- |
| `use_cloud_function` | send chat through your own `aiProxy` function, as 0.2.x did. Also the **Chat through the cloud function** toggle in the plugin panel | false |
| `envId` / `region` / `functionName` | fallbacks beyond the login answers (handy under plain OpenCode, where the login prompts may not render) | — / `cn` / `aiProxy` |
| `timeoutMs` | how long to wait for the first data, and then for each next piece of a streamed reply. A long reply that keeps arriving is not cut off | 150000 |
| `maxConcurrency` | chat requests running at once per environment. Keep 1 on the personal plan: in testing a second parallel request was refused at once | 1 |
| `queueTimeoutMs` | how long a request may wait for a free slot before failing fast with `429 LOCAL_QUEUE_BUSY` instead of spinning; `0` means no limit | 90000 |
| `show_restricted_models` | list DeepSeek and image models (refused on the personal plan) | false |
| `rate_limit_fallback` | after two 429s, retry on another version of the same model: `deepseek-v4.1-flash-1017` ⇄ `deepseek-v4.1-flash`, `hy4` → `hy4-flash`, `hy4-preview` → `hy4`. `hy4-flash` never switches to `hy4`, which costs about 5–6 times as much, and `hy3` never switches. Also the **Switch model when rate-limited** toggle in the plugin panel | on |
| `historyImages` | how many screenshots the agent read back through tools stay in the history; older ones become a one-line note. Images you attach yourself are always kept; `0` keeps them all | 2 |
| `gatewayBaseUrl` | testing-only gateway URL override | unset |

## When something goes wrong

Errors come back as OpenAI-style `{ error: { message, code } }`, and the message usually says what to do.

| What you see | What it means |
| --- | --- |
| 403 `AI_CHANNEL_NOT_ALLOWED` | 套餐抵扣 is off for this model. Turn it on and wait up to 5 minutes |
| 401 `INVALID_CREDENTIALS` / `PERMISSION_DENIED` | wrong API Key, or a Key from another environment |
| 403 / 404 `AI_MODEL_NOT_SUPPORTED` | the model is not available in your environment |
| 429 `EXCEED_CONCURRENT_REQUEST_LIMIT` | another request is still running; keep `maxConcurrency` at 1 |
| 429 `EXCEED_TOKEN_QUOTA_LIMIT` | the plan's points are used up |
| 400 `IMAGE_INPUT_NOT_SUPPORTED` | `hy3` is text-only; use `hy4-flash` or `hy4` |

More fixes are in [`docs/troubleshooting.md`](https://github.com/DaBinBinah/cloudbase-bridge/blob/main/docs/troubleshooting.md). Short `429`s are retried automatically (about 1, 2, 4 and 8 s, or the wait CloudBase asks for).

## Known limitations

- The personal plan ran one request at a time in testing, so parallel agents wait in line;
- agent loops resend the whole conversation at every step and use points quickly. Compact long conversations, and ask for a single pass when you do not need screenshot self-checks. The plugin already sends only the 2 newest tool screenshots (`historyImages`);
- no remaining-points display: check the CloudBase console;
- video and file input is not forwarded;
- direct calls were tested on a mainland China personal plan. The international region has not been tested.

## Optional: the aiProxy cloud function

Most people can skip this. Use it only if your function connects to another image provider, or you want the 0.2.x route back. Deploy the [unified ZIP](https://github.com/DaBinBinah/cloudbase-bridge/releases/download/v0.2.15/aiProxy-unified-with-deps.zip) or follow the [function guide](https://github.com/DaBinBinah/cloudbase-bridge/blob/main/cloudfunctions/aiProxy/README.md), then turn on **Chat through the cloud function** in the plugin panel to use it for chat. That route also needs 套餐抵扣, uses extra points for the function itself, and does not stream.

## Development

```bash
npm install
npm run check     # typecheck + build + unit tests + host-like load check — no network, no real credentials
```

Publishing and listing steps are in [`docs/publish-checklist.md`](docs/publish-checklist.md).

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/cloudbase-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/cloudbase-bridge/issues)。

## License

[MIT](LICENSE)
