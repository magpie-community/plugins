# D.AI for magpie / OpenCode

Use your [D.AI](https://daihub.cc) models — GPT-6, Claude, Grok, DeepSeek,
GLM and Gemini — from any agent that speaks through
[magpie](https://usemagpie.ai) or OpenCode. The same plugin exposes a read-only
catalog of D.AI image, video and audio models to Magpie's plugin-tools MCP.

One `ddsk_…` API key is one account, and magpie keeps several.

## Add it

```sh
magpie plugin add mdddj/d-ai-magpie       # from GitHub
magpie plugin add @d-ai/magpie            # from npm, once published
magpie plugin add ./sdks/d-ai-magpie      # from a folder, for development
magpie plugin login dai oauth             # sign in with a browser
magpie plugin login dai                   # or choose the API key method
magpie provider test dai                  # one tiny call per API
```

Then pick a model anywhere magpie does: `dai/claude-opus-5-5`,
`dai/gpt-6-astra`, `dai/deepseek-v4.1-flash`, …

The browser sign-in uses OAuth 2.1 authorization code with PKCE S256 and a
loopback callback on a random `127.0.0.1` port, so no fixed port is reserved and
the refresh token stays in magpie's auth store. It uses the first-party public
client `ddc_i4mhCndrFLK3LAYBaK8d` by default. The API key remains available as
the fallback; keys come from the D.AI console (`/#/apikeys`). Custom deployments
can point at another host with
`magpie plugin options @d-ai/magpie@latest '{"baseUrl":"https://dai.example"}'`
or `DAI_BASE_URL`. `plugin options` takes the installed plugin spec, not the
provider id (`dai`).

## Chat models

The live catalog currently publishes token-metered chat models, in two APIs:

| API | Models | Path |
| --- | --- | --- |
| OpenAI chat completions | `deepseek-v4.1-flash`, `deepseek-v4.1-flash-1017`, `gemini-3.8-flash`, `glm-5.3-flash`, `gpt-5.6-luna/sol/terra`, `gpt-6-astra/sol`, `gpt-6.1-sol`, `grok-4.6/4.7` | `/v1/chat/completions` |
| Anthropic Messages | `claude-fable-5`, `claude-opus-4-7`, `claude-opus-4-8`, `claude-opus-5`, `claude-opus-5-5` | `/v1/messages` |

The model list and the prices come from D.AI's public catalog on every start
(`GET /api/system/public/capability-docs`), narrowed to the models that key may
call (`GET /v1/models`), so a model you are not entitled to never shows up and a
new model appears without a plugin update. A built-in list is used when D.AI
cannot be reached while the provider is first configured.

Every model reports its context window, its output cap, its USD/1M-token prices
and its thinking levels. Image input is marked for GPT-5/6, Claude, DeepSeek and
GLM, matching the modality table used by `sdks/pi`.

A model D.AI prices at $0 on every rate also carries `free: true`, which is the
only thing magpie accepts as "this model is free" — a zero price alone does not
get the badge.

## Routing groups

A routing group built in the D.AI console (`/console/routing/`) is a chat model
here too. `/v1/models` lists every group the account may call as
`dai/route/<handle>`, with the member models that may serve it; the public
catalog never names a group, so the plugin adds them after narrowing the
catalog. A group answers with one of its members, so it declares only what
every member can do: the smallest context window and output cap among them,
image input only when every member reads images, and no thinking levels or
price of its own (D.AI bills the member that served the turn). A new group
shows up within five minutes, because the plugin reads each account's catalog
at most once every five minutes.

## Decision model: Jev

D.AI also sells a decision model, `jev`
(`systemone_decision`), which answers TypeSafe's System One questions instead of
holding a conversation. The plugin declares `decide: true` on the provider and
`decides: true` on the model, so magpie offers it as a router-group classifier
and hides it from agents — a chat request to `dai/jev` is refused by magpie
itself.

magpie asks a decision model at the provider's own base, `POST /v1/systemone`;
D.AI serves Jev at `POST /api/ai/systemone/v1/decisions`. The loader's `fetch`
moves that one path and leaves every other request as magpie sent it, so the
body and the sign-in headers stay the same:

```sh
curl --request POST https://api.daihub.cc/api/ai/systemone/v1/decisions \
  --header 'Authorization: Bearer ddsk_your_api_key' \
  --header 'Content-Type: application/json' \
  --data '{"model":"jev","state":"用户说：我付了两次钱。","questions":{"billing":{"type":"noul","instructions":"这是账单问题吗？"}}}'
```

One request carries 1–64 questions and up to 30,000 bytes of `state` +
`questions`; it is billed per request (two size tiers), not per token, so the
model shows no token price. D.AI answers `answers.<name>.noul` for a `noul`
question, which magpie reads as a predicate. The model only appears when the
key's tier has a Jev route.

## Image models

D.AI's `openai_image` models (`gpt-image-*`, `flux-*`, `seedream-*`,
`qwen-image-*`, `recraft-*`, `gemini-*-image`, …) are declared as image models:
each answers with an image alone, which is what magpie reads as "this draws",
so the provider's editor lists them under **图像模型** and Settings › 模型 picks
them for 生图. A model is only listed for a tier whose published prices include
it, so a plan without a route never sees it.

magpie draws at the provider's base + `/images/generations`; D.AI keeps the
OpenAI Images API under `/api/image/openai/v1`, so the loader's fetch moves that
one path (and `/images/edits`) as it moves `/systemone`. Everything else — the
body, the key, the returned `b64_json`/`url` — is OpenAI Images' own, which D.AI
speaks as is.

Only the `openai_image` capability is OpenAI Images shaped. Midjourney,
Seedream's own tiers, Gemini's generateContent, NovelAI and Flux's own endpoints
have request bodies of their own and stay in the read-only `media_catalog`
below instead.

## Video models

D.AI's video models are video models here: each answers with a video alone, so
the provider's editor lists them under **视频模型** and Settings › 模型 picks
them for 视频生成. One model is one D.AI model; the resolution and length the
request asks for pick the price, so they travel in the request, not in the id.

| Capability | Models |
| --- | --- |
| `seedance_video` | `doubao-seedance-2-0-260128`, `-fast-`, `-mini-`, `-2-5-` |
| `gemini_video` | `veo-3.1-fast/quality/lite`, `omni-flash`, `omni-1.1-flash`, `omni-1.2-flash` |
| `grok_video` | `grok-imagine-video-1.5`, `grok-imagine-video-1.5-lite` |
| `flux_video` | `flux-3-video` |
| `wan_video` | `wan3.0-video` |
| `happyhorse_video` | `happyhorse-1.0/1.1-t2v`, `-i2v`, `-r2v` (not `-video-edit`) |

magpie asks its vendors' OpenAI-shaped videos API — `POST {base}/videos`, then
`GET /videos/{id}` and `/videos/{id}/content`. D.AI has no such API, so the
plugin's fetch translates all three calls: create becomes the capability's own
submit endpoint, and the job is read at `/api/ai/jobs/{id}`. Every vendor keeps
its own field names, which the plugin writes from D.AI's own docs:

| magpie asks | D.AI gets |
| --- | --- |
| `POST /videos` `{model, prompt, seconds, size, input_reference, reference_images}` | the model's submit endpoint, in its own body |
| `GET /videos/{id}` | `GET /api/ai/jobs/{id}`, `status`/`progress_pct`/`url` → OpenAI's video object |
| `GET /videos/{id}/content` | the job's `url`, downloaded from the asset host |

`seconds` is snapped to what each vendor accepts (Seedance 4–15, Gemini 8 or
4/6/8/10, Flux 5–20, Wan 2–30, HappyHorse 3–15, Grok 1–15); `size` picks the
resolution closest to its short side and the aspect ratio it names; an
`input_reference` becomes the first frame, and `reference_images` the reference
images a vendor takes. `grok-imagine-video-1.5` is image-to-video only, so a
request without an image is refused before D.AI is called.

Two models stay out: `midjourney_video` starts from a Midjourney image or job,
which OpenAI's create has no field for, and `happyhorse-*-video-edit` needs a
source video.

## Web search

The plugin also gives magpie a search API, `dai`, so D.AI's Exa search shows up
beside Tavily and Brave in Settings › 搜索 API. It declares `auth: "dai"`, so it
takes no key of its own: each search spends the D.AI account that is already
signed in, as one fixed-price call to `POST /api/search/exa/v1/search`.

Exa answers titles, URLs and dates by default; the plugin asks for no page
contents, so a hit carries its URL and whatever text Exa returns. Asking for
`contents` would add Exa's per-page charge on top of the fixed price.

A refused key or a run out of credit is thrown with its status, which magpie
treats as it does a built-in API's: it rests that account for search only,
never for its models.

## Media catalog
## Media catalog

The plugin registers one free, read-only Magpie tool, `media_catalog`. Add
Magpie's plugin-tools MCP server to an agent:

```sh
claude mcp add --transport http magpie-tools http://127.0.0.1:3425/mcp/magpie/tools
```

Then ask for models by kind, capability, model code or search text:

```json
{ "kind": "image", "query": "gpt-image", "limit": 10 }
{ "kind": "video", "capabilityCode": "gemini_video" }
{ "kind": "image", "capabilityCode": "midjourney", "serviceCode": "midjourney_imagine" }
{ "kind": "audio", "capabilityCode": "suno_speech", "model": "suno-speech" }
```

It reads `GET /api/system/public/gateway-models`, so it does not need an API key
and does not spend wallet balance. Each result carries the executable
`submitPath`, the optional `fetchPath`, `resultKind`, the complete parameter
schema and the public `tierRates`. Some models (Midjourney, HappyHorse, Gemini
Video and FlowMusic) have several operation variants: filter with
`serviceCode` to choose one.

The short plugin name depends on how it was installed: a folder named
`d-ai-magpie` exposes `d-ai-magpie_media_catalog`; the published
`@d-ai/magpie` package exposes `magpie_media_catalog`.

Paid generation and account-scoped job tools are intentionally not included.
Magpie's tool process does not receive the signed-in `dai` provider's API key,
so adding generation here would require a separate tool-auth design.

For a deployment with its own OAuth registration, add an `oauthClientId` option
next to `baseUrl`; the default remains the first-party
`ddc_i4mhCndrFLK3LAYBaK8d`. A custom client must register a loopback callback
for `http://127.0.0.1:<random port>/callback`, which the deployment's
authorization server accepts under RFC 8252.

## Usage

`magpie quota` shows the account behind either sign-in: the wallet balance and
pending reservation, the tier and its cycle, included USD, the API key's own
reservation and daily limits (if any), and how many calls it made today. That
comes from `GET /api/ai/account`, which accepts both a `ddsk_` API key and an
OAuth access token carrying the `media` scope. OAuth has no key envelope or
key-level daily limits; it spends the same shared wallet.

A D.AI key has no plan window — it spends the account's shared wallet — so the
card reads as a balance, not a quota window. Two keys of one account show the
same balance but their own reservations and call counts.

Free models carry their own limits, and those do show up as windows: when
`GET /api/ai/account` returns `free_quotas`, every quota becomes a window with
its used/limit counts and countdown (`30/30 次 · 22 秒后恢复`). They are marked
`aside: true` because a used-up per-model rate limit must not make magpie treat
the whole account as exhausted for the paid models.

Gift cards get windows of their own: `gift_cards` in the same response lists the
account's active, unspent cards, and each becomes a window with what it has paid
for, what is left, and when it expires — `试用卡 · 已用 120k/1M tokens · 剩余 880k
· 12 天后到期` for a token card, `活动卡 · 已用 $0.80/$5.00 · 剩余 $4.20 · 3 天后
到期` for an amount card. They are `aside: true` too: a spent-out card must not
make magpie treat the wallet as empty. A deployment with gift cards turned off
answers with an empty array, so the card simply shows nothing. When the card's
`rate_limit` reports a cooldown or a running request window, the window carries
`resetsAt` (the cooldown end, or the window end), so Magpie shows its next
refresh time as `重置于 …`; `startsAt` is deliberately omitted so Magpie does
not draw a spend pace across the request window.

Magpie renews OAuth access tokens before they expire through `auth.refresh`;
the rotated refresh token is written back to the same auth store. OAuth requests
send only `Authorization: Bearer <token>` and never `x-api-key`.

## Notes

- Chat models use the provider API. Image, video and audio models are separate
  gateway capabilities; `media_catalog` returns their actual submit/fetch
  paths without pretending they are chat completions. ASR is not in the public
  media gateway today; use the authenticated `/api/audio/asr/v1/transcribe`
  endpoint when a deployment enables Fun-ASR.
- The usage card needs `GET /api/ai/account` on the D.AI deployment. Against an
  older one (404) the plugin falls back to the key's call log and shows call
  counts instead of a balance.
- The plugin never rewrites request bodies. Thinking levels are offered as
  model variants, and the gateway passes `reasoning_effort` through.
- API-key requests go out with `Authorization: Bearer <key>` plus `x-api-key`;
  OAuth requests send only the bearer token. Both carry
  `x-dai-client: magpie/0.3.5`. Gateway requests also carry the stable Magpie
  session as `x-dai-session`.
