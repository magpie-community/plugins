# @magpie-community/opencode-opendesign-auth

Open Design (open-design.ai) Cloud as a magpie / OpenCode provider: sign in
with the Open Design account, use the models its **Design Plan** entitles the
account to, generate and edit images with the plan's **Seedream, Nano Banana
and GPT Image** models, generate videos with **Seedance 2.5 / 2.5 Flash / 2.0,
Wan 2.7 and MAGI-2**, and watch the plan's **5-hour and 7-day allowance** and
wallet balance where every other subscription's usage shows.

Works in [magpie](https://usemagpie.ai) (which runs OpenCode provider plugins)
and in OpenCode.

```
magpie plugin add @magpie-community/opencode-opendesign-auth
magpie plugin login opendesign
```

In OpenCode, `opencode.json`:

```json
{ "plugin": ["@magpie-community/opencode-opendesign-auth"] }
```

then `opencode auth login`.

## Two sites: `opendesign` and `opendesign-cn`

This package serves two separate Open Design services. Install it once and
magpie / OpenCode shows two provider ids, each with its own sign-in, API host
and model catalog:

| Provider id | Site | Sign-in here | This package offers |
| --- | --- | --- | --- |
| `opendesign` | Open Design Cloud — open-design.ai (international) | account device sign-in, or a pasted API key | chat and image/video models, the plan's allowance windows and reset cards |
| `opendesign-cn` | OpenDesign Router — opendesign.cn (China) | China account device sign-in, or a pasted China-site API key | its own 24 text models over OpenAI-compatible Chat Completions, 3 Seedream text-to-image models and 7 video models; Coding Plan windows, wallet balance and reset cards from the account sign-in |

The two sites' accounts, keys, balances and model catalogs are independent: a
key from either site answers HTTP 401 on the other. The plugin never guesses a
site from a key — use the provider id of the site the key came from.

### Open Design 中国站 (`opendesign-cn`)

The China site is its own service: its own accounts, keys, prices and model
catalog. Two sign-in methods exist, the same two the international provider
has:

1. **Account device sign-in** (recommended): `magpie plugin login opendesign-cn`
   chooses the account flow and opens https://opendesign.cn/cloud/cli/activate.
   Approve the CLI request on that page with the China account; the plugin
   receives a runtime key (`sk-…`, for models) and a control key
   (`vela_ctrl_…`, for the account's allowance) and saves both. The token is
   one-time: approving twice does not issue it again; sign in again instead.
   An account with plans in more than one workspace signs in once more per
   workspace with the third method, **Open Design 中国站账号，指定工作区**,
   naming it by name or ID; that account is shown as `email · workspace` and
   sends `x-vela-workspace-id` on the model catalog and the allowance reads.
2. **API key**: paste a China-site key created at
   [opendesign.cn/cloud/api-keys](https://opendesign.cn/cloud/api-keys) (the
   console lets an account create one only when its API wallet has credit or
   a Coding Plan is available). An API-key sign-in can use models but has no
   control key, so it cannot read the allowance — the same limit as the
   international provider.

Then call `opendesign-cn/<model>` in OpenCode, or pick this provider in magpie.
The base URL is `https://api.opendesign.cn/v1`.

The model tables are China's own (`models-cn.mjs`), never the international
ones: the live `GET /v1/models` at the China host answered 34 rows for a free
account — 24 text rows (including `deepseek-v4.1-flash-1214`), 3 Seedream
image models (`seedream-5.5`, `seedream-5.0-pro`, `seedream-5.0-flash`) and 7
video models (`doubao-seedance-2-6-261215`, `-2-5-260628`,
`-2-5-flash-261115`, `-2-0-260128`, `wan3.0-video`, `wan-2.7`, `magi-2`). The
seed ids are those tables before a sign-in; with a key the provider reads
`GET /v1/models` and serves what that account's catalog lists (text rows keep
the gateway's `context_length` / `max_completion_tokens` as limits and the
China model pages' reasoning levels; image and video rows are served only for
ids in the China tables). Text is OpenAI-compatible Chat Completions; China's
`/v1/responses` and `/v1/messages` are not declared (the plugin does not
advertise them). The China model pages also list `minimax-m4` (text),
`byteplus-tts-2` (speech) and `tripo-3.0` (3D); none is in the live catalog
this package was written against, so none is served.

Media: **text-to-image** goes straight through China's own
`POST /v1/images/generations` (Bearer). **Text-to-video** has no `/v1/videos`
at the China gateway, so the plugin translates the OpenAI-shaped
`POST /v1/videos` (`prompt`, `seconds` or `duration`, `size` as a ratio, a
resolution or WIDTHxHEIGHT, `ratio`/`aspect_ratio`, `resolution`,
`generate_audio`) into `POST /api/v1/media/videos/tasks` (duration 4–30s for
Seedance / MAGI-2, 2–30s for Wan; each model's own resolutions and ratios),
polls `GET /v1/videos/{id}` and streams `GET /v1/videos/{id}/content`. This
first media cut does **not** wire image edits (reference uploads) or
reference images/videos for video: the served models do not advertise those
inputs, and a video request carrying them is refused with 400 instead of
being sent without them. (The China pages document edits, up to 10 reference
images for Seedream and `images[].role` for video, but those flows need the
upload/commit steps and have not been exercised with a key that can pay.)

Allowance: an account sign-in's usage hook reads the China control plane —
`/api/v1/workspaces/current`, `/api/v1/workspaces/{id}/billing/preflight`,
`/api/v1/billing/summary` and `/api/v1/reset-cards` — and returns the Coding
Plan's 5-hour and 7-day windows, wallet balance, period end and reset cards,
the same shape as the international provider. A free plan with no allowance
reads as `$0.00` with a note that its requests draw on the wallet balance.
Reset cards: where magpie offers card actions (`magpie.cardActions`), the
account's usage card carries the same buttons as the international provider —
`Use a reset card · 用一张重置卡` (spends the soonest-expiring card for the active
workspace; the operation id is written under `~/.magpie/opendesign/` before the
POST so an ambiguous outcome is settled on the next click, never by spending a
second card), `Settle the last reset · 结算上一笔重置` while a spend is
unconfirmed, and `Get reset cards · 获取重置卡` (opens the China dashboard's
reset-card panel; spends nothing). Older magpie builds and OpenCode get the
readout only and no spend action.

An account's `/v1/models` on the China site is not a plan-entitlement list.
A live Go Coding Plan (2026-12-24) saw 35 rows there — 26 text, 3 image and
6 video (no `magi-2`) — while `GET /api/v1/media/models` answered
`{ "models": [] }`. This provider follows the media catalog, so a Go account
is served its text rows only. Of those 26 text ids the Go plan's Coding Plan
allowed 10 in a live probe: `deepseek-v4.1-flash`, `deepseek-v4.1-flash-1214`,
`deepseek-v4.1-flash-eco`, `deepseek-v4-pro`, `glm-5.4`, `hy4`, `hy4-flash`,
`kimi-k2.7-code`, `mimo-v2.6-flash`, `mimo-v2.6-pro`. The other 16 answered HTTP
402 `insufficient_balance` (`first_recharge_required`) until the API wallet
has a balance; image and video need Plus or higher (or a wallet): a Go key
gets 402 on `/v1/images/generations` and 403 `tier_request_kind_not_entitled`
on the native media task API. The provider serves `/v1/models` as it answers,
so on a Go account it lists those 26 text ids; the 16 the plan does not cover
are the site's own 402 answer, not hidden by this plugin.

Verified with live China accounts (2026-12-24): a free account — device
authorization and token exchange, control-plane workspace / billing /
preflight / reset-card reads, `GET /v1/models` (34 rows), and the error paths
(text chat 402, image generation 402, video task submission 403); a Go
Coding Plan — its usage readout (5-hour 330k credits and 7-day 1M credits
windows, `Design Plan Go`, period end), a streaming chat that returned text,
and all 26 text ids probed for plan eligibility (10 answered 200, 16 answered
402). The paid media success path (submission → `succeeded` → content
download) has not been exercised because Go does not include image or video.

The rest of this README documents `opendesign`, the international provider.

## What it signs in to

Open Design's cloud is two planes:

| Plane | Host | Key | Used for |
| --- | --- | --- | --- |
| Control | `amr-api.open-design.ai` | `vela_ctrl_…` | plan, wallet balance, the Design Plan's allowance windows, the workspace |
| Model | `amr-link.open-design.ai/v1` | `sk-amr-…` | `/models`, `/chat/completions`, `/responses`, `/messages` |
| Media | `amr-link.open-design.ai/api/v1/media` | `sk-amr-…` | `/models`, `/videos/tasks`, reference-image uploads |

A sign-in is the same device authorization the Open Design CLI
(`vela login`) runs:

1. the plugin POSTs `/api/v1/cli/device-authorizations` and gets a code
   (`4HYFNA`) and an activation page (`open-design.ai/cloud/cli/activate?…`);
2. magpie opens that page; approving it says the CLI is signing in;
3. the plugin polls it and receives both keys for that account, with the
   account's email and id.

Nothing else is needed, and nothing of the desktop app's own sign-in
(`~/.amr/config.json`, a different machine-issued pair of keys) is read or
written.

## Sign-in methods

| Method | What it stores | Allowance |
| --- | --- | --- |
| **Open Design 国际站账号（设备码登录）** | the account's control + runtime keys | 5-hour and 7-day windows, wallet balance, plan |
| **Open Design 国际站 API Key** | a pasted `sk-amr-…` key | not readable: `amr-api` doesn't take API keys |
| **Open Design 国际站账号，指定工作区** | the same keys and the workspace named | that workspace's windows, wallet balance, plan |

The account sign-in is the one that shows the allowance; the API key one
is there for a machine that can't open the approval page.

### Workspaces

The account sign-in uses the account's active workspace. An account with a
plan in more than one workspace signs in once more per workspace with
**Open Design account, another workspace**, naming it by name or ID. Each
is an account of its own, shown as `email · workspace`. Its model and media
requests, its allowance and its reset cards go to that workspace: every
request carries `x-vela-workspace-id`, the header Open Design's console and
`vela` CLI send for a workspace. (`X-Open-Design-Workspace-Id` is not sent:
Open Design takes it only with an Open Design app run's ID, and refuses it
alone with 409 `open_design_run_id_required`.) Nothing is switched on
Open Design's side, so the app and the console keep the workspace they had.
A name the account doesn't have is refused with the list of its workspaces.

## Models

Nothing is listed per account at request time from anywhere but the vendor:
magpie calls the plugin's `provider.models`, which reads `amr-link`'s live
`/v1/models` at that account's key on every listing, so what a signed-in
account is offered is what its plan entitles it to right now. Limits and
input modalities come from that same catalog; the quota multiplier (`rate`)
comes from `rates.mjs`, the plan's own table (below). What the catalog leaves
out of a model `models.mjs` knows is the seed's: its limits, and every input
kind the seed declares (#829: the catalog left image out of DeepSeek V4.1
Flash Eco, which takes images; its `-1214` id is listed text only as well and
is given image like the other three V4.1 Flash ids, not measured). A kind the catalog adds is added; a kind is
removed only by changing `models.mjs`.

The catalog leaves out reasoning levels. `models.mjs` records the levels
measured against `amr-link` (#137, #141). Even models the catalog calls
`standard` can reason. GPT-6 Luna has no levels. A model the seed doesn't
know reasons when its vendor tier is `advanced`, with no levels until it is
measured.

For DeepSeek V4.1 Flash and Flash Eco, including both `-1214` ids, send
`"reasoning_effort": "none"` on Chat Completions to turn thinking off.
The other levels are `low`, `high` and `max`. Without `none` in the model's
variants, magpie can raise the request to `low`, which still thinks.

`deepseek-v4.1-flash-eco` is the same model on the low-priority, high-quota
schedule (the vendor's announcement: 模型效果完全无损), so `models.mjs` gives
it DeepSeek V4.1 Flash's limits, input kinds and levels; its quota multiplier
is 0.27× (against 0.42× for the current DeepSeek V4.1 Flash 1214). The live
catalog also carries the 1214 eco id `deepseek-v4.1-flash-eco-1214`; the
vendor's official X gives the current Eco rate as 0.27×, so it is 0.27× too
(named here, because its catalog `low` word would say 0.5×).

### Quota multipliers

`rate` is the plan's deduction multiplier — what one dollar of model spend
takes out of the Design Plan allowance — not the catalog's cost word. The
table in `rates.mjs` is the vendor's published one,
[模型额度与使用说明](https://open-design.ai/zh/model-credits/) (read
2026-12-24; one table under Go, Plus, Pro and Max). It applies only to Coding Plan
allowance; the vendor says the current multipliers are limited-time ones and
may change:

| Model | Rate |
| --- | --- |
| DeepSeek V4.1 Flash 1214 (`deepseek-v4.1-flash`, `deepseek-v4.1-flash-1214`) | 0.42× |
| DeepSeek V4.1 Flash Eco (`deepseek-v4.1-flash-eco`, `deepseek-v4.1-flash-eco-1214`) | 0.27× |
| Kimi K3.2 Flash (`kimi-k3.2-flash`) | 0.6× |
| DeepSeek V4 Flash, DeepSeek V4 Flash Vision Exp, DeepSeek V4 Pro, GLM-5.3 Flash, Hy4 Preview, Hunyuan 4 Flash, `hy4.1-flash`, Kimi K2.7 Code, MiniMax M3.1 Flash, MiniMax M4 | 1× |
| Claude Haiku 5.5, GPT-6 Luna, MiMo V2.6 Flash, MiMo V2.6 Pro | 4× |

The catalog's own cost words stay as the fallback for a model the table
doesn't name; they disagree with the plan for most models (Claude Haiku 5.5,
GPT-6 Luna and MiMo V2.6 Flash are "low" there but 4× here). DeepSeek V4.1
Flash was upgraded to the 1214 version, and the vendor's pricing page lists
the unsuffixed id under that name, so `deepseek-v4.1-flash` is 0.42× too; its
"限时谷价" row is a time-limited promotional price, not a model id.
`glm-5.3-flashx` is no longer named, so it falls back to its catalog word.
Kimi K3.2 Flash is 0.6× in the vendor's table; its catalog word "low" would
fall back to 0.5×, so the table names it.

### Video generation

The five video models appear in magpie's video settings and use its native
video API. They are video-only models, not additional chat models. Before
sign-in, or if the media catalog is temporarily unavailable, these models
are available:

| Model | ID | Duration | Resolution |
| --- | --- | --- | --- |
| Seedance 2.5 | `doubao-seedance-2-5-260628` | 4–30 s | 480p / 720p / 1080p |
| Seedance 2.5 Flash | `doubao-seedance-2-5-flash-261115` | 4–30 s | 480p / 720p |
| Seedance 2.0 | `doubao-seedance-2-0-260128` | 4–30 s | 480p / 720p / 1080p / 4K |
| Wan 2.7 | `wan-2.7` | 2–15 s | 720p / 1080p |
| MAGI-2 | `magi-2` | 4–5 s | 1080p, with native synchronized audio |

After sign-in, `GET /api/v1/media/models` selects the video models the
account's workspace offers; image and audio rows are not added. The task API
takes only the models that catalog lists: it answers any other with
`unknown or unavailable model`, so a model the public models page shows but
the account's catalog leaves out is not offered, and it appears once the
catalog lists it. The ordinary
chat catalog remains independent: a media catalog that refuses the key
(401/403) leaves the account no video models, one that can't be read keeps
the five above, and neither changes the chat models. `refresh-models.mjs`
still refreshes only the chat seed in `models.mjs`.

amr-link's chat catalog (`/v1/models`) also lists video models, with
`output_modalities: ["video"]`. Those are served as video models only, never
as chat models that take tools.

Magpie's OpenAI-shaped `POST /v1/videos`, `GET /v1/videos/{id}` and
`GET /v1/videos/{id}/content` are translated to Open Design's unified media
task API, from a JSON or multipart body. `seconds`/`duration`, `size`,
`ratio` and `resolution` are mapped to its task fields. For the five models
above, an explicit `ratio`, `resolution` or duration must be one the model
offers, while a `size` such as `1024x1792` picks the closest ratio it
offers. `input_reference` supplies a first frame, `last_frame` a last
frame, and `reference_images` additional references. An image uploaded in magpie arrives as a
data URL, and a multipart body can carry one as a file. The plugin uploads
the image with `POST /uploads`, a PUT of the bytes and `/commit` before the
task is submitted. An image URL (`http://` or `https://`) gets a 400 and is
never downloaded, so a request can't have this computer fetch an address
on its network and upload what it answers. That includes a URL a client
sends through magpie: upload the image instead. A caller that uses the
plugin directly, not through magpie, can also pass the id of an asset it
has already committed. Seedance and Wan accept one first frame (Open
Design hasn't opened their last frame); MAGI-2 accepts up to five images:
a first frame, a last frame and references. MAGI-2 always produces audio, so
`generate_audio:false` is refused. Every check runs before an image is
uploaded or a paid task is created.

Every new task gets its own idempotency key, or the `Idempotency-Key` the
request carries. A submission that fails on the network or with 502, 503
or 504 is sent at most three times, with the same key and body, so Open
Design starts one task for it; polling and downloading never submit
another. Open Design's 4xx answers reach magpie as they are (a 401 also
marks the sign-in expired), with the fields its validation rejected; its
5xx answers become 502. The returned video
id keeps both the model and task id, so status and MP4 content can be read
later without maintaining local state.

The account's key goes to `amr-link.open-design.ai` only: the presigned
upload URL and a download redirected to storage never receive it.

### Seedance 2.6 reference videos

`doubao-seedance-2-6-261215` accepts a JSON `videos` array with one to ten data URLs, direct-plugin byte/file values, or already committed asset IDs. Data and direct bytes are uploaded in order through `POST /uploads`, the presigned PUT, and `/commit`, then the task uses `videos: [{"asset_id":"…"}]`. Existing `input_reference`, `last_frame`, and `reference_images` fields remain valid alongside videos.

Caller-supplied URL values are never fetched. A URL string or URL envelope is rejected before any upstream call with `reference video URLs are unsupported; send a data URL or asset_id`. Magpie does not deliver multipart video files. Toonflow's canvas path sends base64 workspace bytes instead.

A missing `@Video 1` marker is appended for one video. Requests with multiple videos need a valid `@Video N` marker, where `N` is 1 through 10. `omni_reference_task_type` accepts `auto`, `reference`, `edit`, or `extend` and defaults to `reference` when videos are present. Declared video MIME types are passed through without a local allowlist.

Decoded video bytes are capped at 8,000,000 per item and 16,000,000 in total. Inline video values require Magpie redaction to be disabled because they are carried in `Extra`.

### Image generation and edits

The nine image models are native magpie image models, not chat models. They
use the same `opendesign.access` runtime key as chat and video; no separate,
metered Cloud API key is needed. Before sign-in, or while the media catalog is
temporarily unavailable, these models and reference-image limits are seeded:

| Model | ID | Reference images |
| --- | --- | --- |
| Seedream 5.5 | `seedream-5.5` | 1 |
| Seedream 5.0 | `seedream-5.0` | 5 |
| Seedream 5.0 Pro | `seedream-5.0-pro` | 5 |
| Seedream 5.0 Flash | `seedream-5.0-flash` | 10 |
| Nano Banana 2 | `nano-banana-2` | 5 |
| Nano Banana 2 Lite | `nano-banana-2-lite` | 5 |
| GPT Image 2 | `gpt-image-2` | 5 |
| GPT Image 2.6 Flare | `gpt-image-2.6-flare` | 16 |
| GPT Image 2.6 Sunburst | `gpt-image-2.6-sunburst` | 16 |

After sign-in, the account's `GET /api/v1/media/models` rows with
`kind: "image"` decide which image models and profiles are offered. A row is
advertised as `image-edit` and admitted by the edit handler only when it has
both `capabilities.edits: true` and a positive integer `max_input_images`.
The seed table above is the fallback only when no successful account catalog
exists; a successful empty catalog, a missing row, or `edits: false` is
authoritative and is never re-authorized from the seed. An uncapped dynamic
row is refused before an upload rather than defaulted to five. The named
1/5/5 limits stay hard even if a later catalog reports a larger number.
Every edit accepts one output per request. Accepted: omitted `n`; in
direct JSON, `n:""`, `n:"1"`, or `n:1` as a number; in multipart, omitted,
empty (`n=`), or the string `"1"`. Refused before upload in either shape:
booleans, arrays, objects, `null`, numbers other than `1`, strings other
than `""` or `"1"`, and any other value.

Text-to-image uses the ordinary OpenAI shape:

```http
POST /v1/images/generations
Content-Type: application/json

{"model":"seedream-5.0-flash","prompt":"A ceramic cup on a wooden table","size":"1024x1024"}
```

The upstream response body is returned unchanged, normally
`{"created":…,"data":[{"url":"…"}]}`. At the direct plugin boundary,
`/v1/images/generations` is text-only: any `image`, `images`, `image_url`,
`input_image`, `input_reference`, `reference_images`, `mask` or `markup`
field, or a multipart file, gets a 400 that names `/v1/images/edits` before
any upstream call. Magpie v0.1.4916 rewrites an image-bearing public
`POST /v1/images/generations` to multipart `/images/edits` before invoking
the plugin, so the public generations 400 is host-owned and this package
cannot produce it; public callers get the edit behavior instead.

A public edit can arrive as multipart with one file under `image` and any
additional files under repeated `image[]` parts; core accepts that mixed
form:

```http
POST /v1/images/edits
Content-Type: multipart/form-data; boundary=…

model=gpt-image-2
prompt=Replace the background with white
n=1
size=16:9
image=@reference.png
image[]=@second-reference.png
```

Core forwards one reference as `image`; for two or more it sends repeated
`image[]` parts instead. It also forwards `model`, `prompt`, `n`, `size`,
`quality`, and those image parts. It drops standalone `ratio`,
`aspect_ratio` and `response_format` on this path, so a public caller must
put a ratio in `size`, for example `size:"16:9"`. A direct plugin caller may
instead send JSON with strict JPEG/PNG/WebP data URLs; `image` may be a
string or array, and `images` and `reference_images` add more references:

```json
{
  "model": "nano-banana-2",
  "prompt": "Put the cup on a blue table",
  "size": "16:9",
  "quality": "standard",
  "images": ["data:image/png;base64,..."]
}
```

At the direct plugin boundary, each image is limited to 50 MiB and the whole
request to 64 MiB; plain HTTP(S) references and local paths are refused, not
fetched. On the public route, core fetches an HTTP(S) reference before
invoking the plugin; a local path is still rejected. The object form is
direct-only: `image.mjs` accepts an object whose `data` field is a data: URL,
such as `{"type":"base64","data":...}`, but core's `imageSources()` ignores
an object without `url` or `image_url` and returns 400 `an edit needs the
image to edit`; public callers should send a string or array of strings
instead. Masks, markup, empty references and malformed data URLs are refused
before upload. The plugin then uploads every reference through
`POST /api/v1/media/uploads`, a credential-free PUT to the presigned URL,
and `/commit`, submits
`{model,prompt,images:[asset_id…]}` to `/api/v1/media/images/edits`, polls
the image task, and returns `{"created":…,"data":[{"url":"…"}]}`. A direct
caller may request `response_format:"b64_json"` to have the asset
downloaded bounded to 50 MiB and returned as base64; the default is `url`.
After a task id is known, any polling failure, including a 4xx, 5xx, or
network error, returns 502 with the task id and says the edit was submitted
and may still finish; the adapter never submits it again. The one exception
is the edit budget below, which answers 504. A validation error
before submission keeps the upstream status.

The adapter polls the edit task for magpie's Image generation timeout
(`imageTimeout` in settings.json, minutes; 5 when unset, at most 60) less
30 seconds, so its own 504 with the task id arrives before magpie stops
waiting. The budget starts when the request arrives and covers the
reference uploads too: if the uploads use it up, the adapter answers 504
`OpenDesign edit budget ran out while uploading references; nothing was
submitted or charged.` before `POST /images/edits`, so no paid edit is
created. When settings.json can't be read, `OPENDESIGN_EDIT_BUDGET_MS`
(milliseconds) sets the budget, else it is 270 seconds. Polls are never more
than 5 seconds apart. When that budget runs out the answer is 504
`OpenDesign edit was submitted and may still finish. Task ID …`.

Geometry is sent upstream as the nested `output:{aspect_ratio,resolution}`
object for every model that publishes edit profiles. A public caller puts a
pixel size, ratio or tier in `size`; a direct caller may also use `ratio`,
`aspect_ratio` or `resolution`. A pixel size such as `1024x1024` resolves to
a published edit profile within 1% and up to a 2K longest side, and is sent
as `output`, never as the pixel string. For `gpt-image-2`,
`1024x1024` becomes `{aspect_ratio:"1:1",resolution:"1K"}`. A model with
tiers but no edit profiles, such as `seedream-5.0-flash`, keeps the legacy
`size` tier (`1K`, `1.5K` or `2K`); at the direct plugin boundary a ratio or
pixel size on that kind of model gets a 400. No geometry input sends neither
`output` nor `size`.

At the direct plugin boundary, a size sent with a conflicting ratio or
resolution is refused with a 400 before upload rather than silently dropping
one value; conflicting aliases and unsupported standalone ratio/resolution
pairs also get a 400. Public core instead accepts those extra fields and
resolves or drops them before the plugin runs: a size tier plus a different
resolution can become a pixel `size`, a ratio beside a recognized `size` is
dropped, and conflicting ratio aliases can leave no geometry.
`gpt-image-2` accepts `low`/`medium`/`high`; quality-only edits on an
otherwise editable 2.6 catalog row are allowed and reach upstream without a
size profile. `standard` is the default-equivalent and omitted for Seedream
and Nano. The `output` wire shape is verified by the vendor CLI capture and
the zero-cost live schema probe, with mocked transport tests; the resulting
pixel dimensions of a paid edit, and the visual effect of `quality`, remain
live-unverified.

The model rows set boolean `capabilities.input.image` and
`capabilities.output.image`, image-only `modalities`, and add
`image-edit` to `supported_endpoint_types` only for entries the shared
predicate admits, so `?kind=image` can list them while a bare `/v1/models`
chat listing does not. They also carry a
top-level numeric `max_input_images` for direct plugin consumers. Magpie's
model serializer does not currently expose that numeric field; the boolean
image input/output capabilities are the public edit signal.

`models.mjs` is the seed the provider has *before* anyone signs in. Refresh
it from the live catalog with:

```bash
magpie plugin login opendesign            # once, so the key is on hand
bun refresh-models.mjs                    # or OPENDESIGN_KEY=sk-amr-… bun …
```

The script keeps the names and measured levels already there — the catalog
carries neither — and, as the plugin does, the input kinds, limits and words
the catalog leaves out. It prints each kind it kept that way. It reads nothing
else: no secret is written to the file or printed.

Requests go to `https://amr-link.open-design.ai/v1`, each model on the API
amr-link answers its thinking on (measured, plugins#141): chat completions
(`@ai-sdk/openai-compatible`) for most, the Responses API (`@ai-sdk/openai`)
for `claude-haiku-5.5` and `deepseek-v4-pro`, and Anthropic's messages
(`@ai-sdk/anthropic`) for `glm-5.3-flash`. Every model reasons at `low`,
`high` and `max`.

That API is each model's default, not the only one: amr-link serves every
model on all three (keyblues, plugins#888). A request for a model on another
of them is signed as that API takes the key — `x-api-key` on `/messages`,
`Authorization: Bearer` on `/chat/completions` and `/responses` — whatever
the model is declared on, so a model set to another API in magpie's model
editor works there too.

## Claude Code's billing line

Claude Code opens its system prompt with a billing line
(`x-anthropic-billing-header: …`) whose `cch` and turn fields change every
turn, and magpie hands it on to a Claude model (`claude-haiku-5.5`). The
plugin's `fetch` leaves it out of every model request, on each of the three
APIs (#1782): at the head of the instructions it made every turn's request
differ from its first characters on, so a prefix cache could not match. Open
Design's own clients send no such line. Text after it, and the cache marks,
stay; a request without it goes byte for byte.

## Thinking blocks on Anthropic's messages

`amr-link` streams a thinking turn on `/v1/messages` as a
`redacted_thinking` block and then puts `signature_delta`s into it. Claude Code
reads a `redacted_thinking` block that receives deltas as a malformed stream:
it aborts the request and re-asks without streaming, which the routing log
shows as `499`/`canceled` — a third of OpenDesign's requests ended that way
(#1607). A `signature_delta` is legal on a standard `thinking` block, so the
plugin's own `fetch` renames amr-link's block to `thinking` as the stream
passes and leaves its `signature_delta`s alone: the id amr-link gave the block
is the one sent back on the next turn. The plain-text `thinking_delta`s are
left as they came.

Only amr-link's block is renamed. Anthropic's own `redacted_thinking` carries
`data` and nothing else; amr-link's also carries `thinking` and `signature`,
which is what tells them apart — every model is served on `/messages`,
Claude's included, and a real redacted block must keep its encrypted `data`.
The rewrite is streaming and per event, and touches only a streaming
`/messages` response.

## Relay failures in routing

`amr-link` answers a request it, or the vendor behind it, turned away with
`400 "[code=upstream_error] …"`. That is the relay's failure, not the
request's, so the plugin's own `fetch` marks it with magpie's
`X-Magpie-Shape-Refused` header (#5219): a routing group's next member is
asked once and this account doesn't rest, as for a relay's own "Upstream
request failed". The request's own 400 stays the request's, and the header
never reaches the vendor or the client.

## Request shapes amr-link refuses

`amr-link`'s chat completions turn away some ordinary shapes with a `400
"[code=upstream_error]"` that names no field (#2330). The plugin sends each
in a shape it answers that means the same:

| Sent | Goes as |
| --- | --- |
| a tool with no `parameters`, `null` or `{}` | `{"type":"object","properties":{}}` |
| a root with `properties` and no `type` | the same with `"type":"object"` |
| `"OBJECT"`, `"STRING"` … anywhere in a tool's schema | lower case |
| a root `oneOf` / `anyOf` of objects | one object: every branch's properties, required where all require them |
| two tools of one name | the first |
| `response_format` `json_object` | `json_schema` of any object |
| an empty text part; a message with nothing in it | left out (an assistant's or tool's says `""`) |

A tool whose root is another type (`string`, `array`) has nothing it could
be sent as, so it goes as given and its 400 fails over (above). Responses
and Anthropic's messages go as they came.

## Where the sign-in is kept

magpie's `plugin-auth.json` (mode 600), as an oauth account:
`{ type: "oauth", access: <runtime key>, control: <control key>, accountId:
<email>, uid: <account id> }`. Neither key expires, so there is nothing to
renew and `refresh` is empty.

## Use

```
magpie plugin                         # opendesign (Open Design, chat + video) signed in
magpie provider test opendesign
magpie quota                          # opendesign · Design Plan Go · 5h 32% ↻3h
```

For the China-site provider:

```
magpie plugin login opendesign-cn     # account device sign-in, or paste a China-site API key
magpie provider test opendesign-cn
magpie quota                          # opendesign-cn · Coding Plan windows and wallet balance
```

### Replacing a custom provider

The plugin signs in to the provider id `opendesign`. A **custom provider**
of that same id (Providers → the host and key by hand) takes the id first,
so the plugin's provider is then listed as `opendesign-plugin`, with no
models of its own. Delete the custom provider — `magpie provider rm
opendesign` — and the plugin's provider takes the plain id, so agent
configs pointing at `opendesign/<model>` keep working, now with the
allowance card.

## The allowance in routing

The windows are gating windows (magpie's `aside` is left off), so magpie's
own routing reads them like any subscription's:

* a window magpie reads as used up makes the account count as used up, so
  routing groups skip it and a direct call to `opendesign/<model>` is refused
  with a 429 until that window renews;
* `magpie provider account-cap opendesign <account> [percent|off]` holds the
  account at a share of each window, and `--window "5 hours" 70` caps one
  window alone, which is how to leave headroom instead of spending the plan
  to the last credit.

Open Design bills a request to the wallet balance once a Design Plan window
is used up. magpie (from v0.1.7063) never spends that wallet on its own: an
account with a window used up is held till the window renews, even when it
is the only Open Design account or every account is used up, and the
request gets the usual all-used-up 429. To let one account go on past the
plan on its wallet, turn on *Use wallet balance* on its Usage card or menu
bar card (off by default). A cap on the windows still holds the account
before 100%, wallet or not.

Each window also tells its exact count, `amount` of `limit` in `credits`
(16251 of 50000, where the card rounds to 16.3k / 50k), whenever both of the
preflight's figures are real numbers and the limit is above zero; a figure
that isn't one leaves the window its share and text as before. The
preflight's `funding` is not passed on: it forecasts what would pay the next
request rather than what paid the calls made, and what it says for a read
with no model hasn't been checked against a real account (plugins#2221).

## Reset cards

A reset card clears the plan's usage windows once; the answer to a spend names
the windows it cleared, and that is what is reported. The account earns cards
from the invite campaign (open-design.ai/cloud/reset: a friend's first paid
subscription within 48 hours of registering gives both sides one) and from the
vendor's own grants. A card stops being usable 30 days after it was issued.

The plugin reads the cards the control plane lists in its "available" tab and
whose expiry has not passed, and shows how many it holds, and when the soonest
one runs out, on the account's allowance card. The tab is the vendor's own
answer to "may this be spent", so the plugin keeps no whitelist of state names:
a state it has not seen is shown, not hidden, or a card the console offers
would vanish from magpie the day the vendor names a state something new. Only
a state that says the card is over — used, expired, revoked, cancelled,
rejected — is dropped. The count is shown even when it is none: magpie renders
it as "0 resets", and an account that holds no card is better told that than
shown nothing, which reads as a plugin that has no such feature. A card read
that fails reports no count at all, so a failed read never looks like an empty
account.

The count on the card is the spendable cards only. A front end that draws its
own card gets the same facts structurally under `usage.resets`: `count` is the
spendable cards, `until` the expiry of the soonest, and `each` one entry per
spendable card, soonest expiry first, as `{ id, until? }` — `id` is the card a
use action is bound to. When the card read itself failed, `resets` is absent
altogether, as before: a failed read must not look like an empty account.

On a magpie that shows card actions (v0.1.5169 and later) the card always carries
**Get reset cards**, which opens open-design.ai/cloud/reset — what a card is, and
how one is earned — and spends nothing. When the account holds a card the card
also carries **Use a reset card**, which magpie asks you to confirm before
running. `--yes` on the command below skips that question, so the command is the
one place a card can be spent without being asked.

magpie does not localize a card action, and hands a plugin no locale to localize
by, so each label and confirm carries both languages in one string, English
first and the Chinese after a "·".

Spending goes to `POST /api/v1/reset-cards/{cardId}/use` with the workspace
whose windows it clears. That is the `workspaceId` the console's own reset page
uses (not the app's `activeWorkspaceId`, which can be a different tab); the
older field is read only when the selected one is absent. The card spent is the
one that runs out first, so none that lasts longer goes before it.

The operation id is the whole of the retry safety, and it outlives the click
that started it — and the host that ran it. magpie runs one plugin host per
`magpie quota action` while the window's host lives on, so the three values are
also kept in `opendesign-reset-pending.json` in a directory of this plugin's
own, `~/.magpie/opendesign/` under the user's home — not in the project, and not
in magpie's config directory (`$XDG_CONFIG_HOME/magpie`, by default
`~/.config/magpie`), which the Dock app and the command line can resolve
differently. The `directory` a host hands a plugin is the directory that host
was started in, so a record kept there would land in whatever repository the
reader happened to be in, and the command line's directory is usually not the
window's (the vendor's console keeps the same three in `sessionStorage`, for the
same reason). Reading the file does not create the directory: a machine that
never spent a card has neither the file nor the directory.
That file is read at the start of every click, not once when the plugin is
created: a long-lived host would otherwise miss, and then overwrite, what a
command line's host wrote. A lock file beside it makes one spend at a time true
across both, and it is one lock for the whole file, not one for each account:
that file holds every account's entries, and a write by one account rewrites all
of it, so while any spend holds the lock every other click is refused — another
account's included — rather than queued behind it.

A card cannot be given back, so the rules about what a lost answer means are
deliberately blunt:

* a spend that gets no answer is asked again at the same id — never a new one,
  which would spend a second card to clear windows already cleared;
* a click that follows an unresolved spend asks `GET /api/v1/reset-operations/{id}`
  first. `state: "used"` naming this card, operation and workspace is the reset
  having landed; a 404 is the control plane having no record of it, which is the
  one reading that allows the same spend to be asked again, at that same id;
* a refusal the control plane means (400, 401, 402, 403, 404, 409, 422) is
  final when it answers the *first* ask of a fresh spend, and clears what was
  kept. A refusal to a re-ask or a resume is not final: a 409 there may be the
  vendor saying "that card is already used" about the very operation being
  asked, so it is settled by the operation record instead;
* anything else — a dropped connection, a gateway 5xx, a record still settling,
  a body in a shape this plugin does not know — leaves the outcome unknown, and
  it is reported as unknown. The card may already be spent, so it is never
  reported as refused, and the next click resumes that same spend rather than
  starting another;
* a record that cannot be read, or cannot be written, stops the click before
  anything is spent, and the message names the file. Only "there is no file"
  means an account has nothing pending;
* a record holding an entry this plugin cannot place — one missing its ids, its
  card id, its operation id or its workspace — also stops the click before
  anything is spent, and leaves the file exactly as it is. Dropping such an
  entry would erase the only record of a spend that may already have landed, and
  filling the missing part in from the account's current cards would ask a
  *different* card at the old operation id, which spends a second card.

Only an answer that says `state: "used"` and names this card, this operation and
this workspace is a success. The vendor's console also asks for `windows`, but a
card it has marked used is spent whether or not the answer lists what cleared;
treating a missing list as "not settled" would leave the record, and every later
use, blocked. The windows are reported when the answer carries them. A click
reads that success from two places only: the answer to its own spend, or the
operation record read at the start of the click. It never decides "settled" from
a record consulted after a refusal, because a wrong guess there is what spends
the next card. The cost is one extra click when an answer was lost: that click
reports unconfirmed, and the click after it reads the record. That read settles
the operation; it re-asks the same card only when the control plane never
received it, and it never reaches for a different card.

One spend runs at a time, across the window's host and a command line's, so two
clicks cannot both spend a card. A second click inside the same host, for the
same account, is handed the first click's own result instead of starting
anything, so it answers without a second spend. Every other overlap — another
host, or another account in the same host — is told at once that another reset
is running: it does not wait for the lock and it does not run once the lock is
free, because by then the holder has settled and emptied the record, and a click
that ran afterwards would read that emptiness as "nothing pending" and pick a
second card. A lock left by a host that died is taken over once it is older than
three times a click's own time budget. An entry is dropped once it
settles, and nothing is dropped on age — an old record is the one thing that
stops a spend whose answer was lost from being repeated, so getting rid of one
is a deliberate act, not a timer. The record names an account by every id its
sign-in answers to, plus a hash of its key; no key is ever written to disk.

```
# the reading prints the id of the one card it would spend; copy that id
magpie quota action opendesign <that id>
magpie quota action opendesign/<account> <that id>   # when the provider holds more than one account
```

Nothing is spent on a timer, on a reading, or on a request: only when the **Use a
reset card** button (or the command above) is run. **Get reset cards** just opens
a page, and spends nothing. A signing in with an API key is told it needs the
account sign-in, since the control plane takes no API key.

Two things this has not been checked against, because the account it was written
on held no card: a spend that really lands, and the exact body
`/api/v1/reset-operations/{id}` answers. The shapes above are the ones the
vendor's console reads. If the real body is a different shape, every click will
report unconfirmed and keep the record — it would rather stop and be looked at
than read an unknown body as "not spent" and spend another card. Deleting that
account's entry from `opendesign-reset-pending.json` clears it, but check the
account first: the entry may be the record of a card that really was spent, and
once it is gone the next click has nothing left to stop it spending another.

One known limitation, and it can spend a second card. A record is found by the
names a sign-in answers to, and a pasted control key is known only by a hash of
itself. Sign the same OpenDesign account in once through OAuth (which gives an
email or account id) and once by pasting a different control key under a second
magpie account, and the two have no name in common: a spend whose answer was
lost under one is not seen from the other, and a click there spends the next
card. The same blind spot covers another OS user, a different home directory and
WSL, because the record lives in one user's own directory. The file holds no
plain key: the account names, the card, workspace and operation ids, and the
first 16 hex digits of a hash.

## 中文：两个站点

本包同时提供两个互不相同的 provider；安装一次，按凭据所属站点各自登录：

| provider id | 站点 | 登录方式 | 本包提供 |
| --- | --- | --- | --- |
| `opendesign` | Open Design Cloud（open-design.ai，国际站） | 账号设备码登录，或粘贴 API Key | 聊天与图像/视频模型、套餐额度窗口与重置卡 |
| `opendesign-cn` | OpenDesign Router 中国站（opendesign.cn） | 中国站账号设备码登录，或粘贴中国站 API Key | 自己的 24 个文本模型（OpenAI 兼容 Chat Completions）、3 个 Seedream 文生图模型、7 个视频模型；账号登录后可读 Coding Plan 额度窗口、钱包余额和重置卡 |

两站的账号、API Key、余额和模型目录互不互通：任一站点的 key 打到另一站都会得到 HTTP 401。插件不会按 key 猜站点。

中国站：登录都在 `magpie plugin login opendesign-cn` 里选，三种方式跟国际站一致。账号设备码登录会打开 https://opendesign.cn/cloud/cli/activate，用中国站账号确认后插件保存两把钥匙：runtime key（`sk-…`，发模型请求）和 control key（`vela_ctrl_…`，读账号额度）。这个 token 只能用一次，重复确认不会再发；要换账号请重新登录。一个账号在多个工作区有套餐时，用第三项「Open Design 中国站账号，指定工作区」按名称或 ID 再登录一次，该账号显示为 `邮箱 · 工作区`，模型目录和额度读取都会带 `x-vela-workspace-id`。也可以在 https://opendesign.cn/cloud/api-keys 创建中国站 API Key 后粘贴（需要 API 钱包有余额或可用套餐）：API Key 能用模型，但没有 control key，读不到额度，这点和国际站一样。

模型表是中国站自己的 `models-cn.mjs`：实测中国站 `GET /v1/models` 对免费账号返回 34 行——24 个文本（含 `deepseek-v4.1-flash-1214`）、3 个 Seedream 图像（`seedream-5.5`、`seedream-5.0-pro`、`seedream-5.0-flash`）和 7 个视频（`doubao-seedance-2-6-261215`、`-2-5-260628`、`-2-5-flash-261115`、`-2-0-260128`、`wan3.0-video`、`wan-2.7`、`magi-2`）。登录后用该账号的 `/v1/models` 返回为准（文本的上下文与输出上限取网关的 `context_length` / `max_completion_tokens`，思考档位取中国站模型页的说明；图像和视频只保留中国站表里的 id）。文本走 OpenAI 兼容 Chat Completions，不声明 Responses / Messages。公开目录里还有 `minimax-m4`（文本）、`byteplus-tts-2`（语音）、`tripo-3.0`（3D），实测 live 目录没有它们，本包不提供。

媒体：文生图直接走中国站的 `POST /v1/images/generations`（Bearer）。文生视频中国站网关没有 `/v1/videos`，插件把 OpenAI 形状的 `POST /v1/videos`（`prompt`，`seconds` 或 `duration`，`size` 可以是比例、分辨率或 WIDTHxHEIGHT，`ratio`/`aspect_ratio`，`resolution`，`generate_audio`）翻译成 `POST /api/v1/media/videos/tasks`（Seedance / MAGI-2 时长 4–30 秒，Wan 2–30 秒，分辨率和比例按各模型的中国站规格校验），轮询 `GET /v1/videos/{id}`，下载 `GET /v1/videos/{id}/content`。这版媒体还没接图像编辑（参考图上传）和视频的参考图/参考视频：对外不声明这些输入，带参考内容的视频请求会返回 400，而不是悄悄去掉参考再发。

额度：账号登录后的 usage 读中国站控制面 `/api/v1/workspaces/current`、`/api/v1/workspaces/{id}/billing/preflight`、`/api/v1/billing/summary`、`/api/v1/reset-cards`，返回 Coding Plan 的 5 小时 / 7 天窗口、钱包余额、周期结束时间和重置卡，形状与国际站一致。免费或没有额度的账号显示 `$0.00` 并提示走钱包余额。重置卡：当 magpie 提供卡片操作（`magpie.cardActions`）时，中国站额度卡上会有和国际站一样的按钮——「用一张重置卡」（花最早到期的那张，清空当前工作区的套餐窗口；operation id 在 POST 前写入 `~/.magpie/opendesign/`，结果不确定时下次点击只结算同一笔，不会多花一张）、待结算时的「结算上一笔重置」，以及「获取重置卡」（打开中国站 dashboard 的重置卡面板，不花卡）。旧版 magpie 或 OpenCode 只有读数，不会出现花卡操作。

中国站账号的 `/v1/models` 不是套餐权益表：实测 Go 套餐（2026-12-24）在 `/v1/models` 看到 35 行（26 文本、3 图像、6 视频，没有 `magi-2`），而 `GET /api/v1/media/models` 返回 `{ "models": [] }`。本插件按媒体目录过滤，所以 Go 账号只显示文本模型。这 26 个文本 id 里，Go 套餐的 Coding Plan 实测只有 10 个能用：`deepseek-v4.1-flash`、`deepseek-v4.1-flash-1214`、`deepseek-v4.1-flash-eco`、`deepseek-v4-pro`、`glm-5.4`、`hy4`、`hy4-flash`、`kimi-k2.7-code`、`mimo-v2.6-flash`、`mimo-v2.6-pro`；其余 16 个在 API 钱包有余额之前都会返回 HTTP 402 `insufficient_balance`（`first_recharge_required`）。图像和视频要 Plus 及以上（或钱包有钱才按量）：Go 的 key 打 `/v1/images/generations` 得 402，打原生媒体任务接口得 403 `tier_request_kind_not_entitled`。插件按 `/v1/models` 的实际返回列模型，所以 Go 账号会列出这 26 个文本 id，套餐不覆盖的 16 个由站点自己回 402，插件不隐藏它们。

已用真实中国站账号验证（2026-12-24）：免费账号——设备码授权与 token 换取、控制面 workspace / billing / preflight / 重置卡读取、`GET /v1/models`（34 行）及错误路径（文本 402、图像生成 402、视频任务提交 403）；Go 套餐——额度读数（5 小时 330k / 7 天 1M credits 窗口，`Design Plan Go`，到期时间）、返回正文的流式对话，以及 26 个文本 id 的逐个探测（10 个 200，16 个 402）。付费媒体的成功路径（提交 → `succeeded` → 下载内容）没有实测，因为 Go 不含图像和视频。

## 中文

重置卡可以清空一次 Design Plan 的用量窗口，具体清了哪几个由接口返回的
`windows` 决定，本插件照实转述，不替它下结论。卡来自邀请活动
（open-design.ai/cloud/reset：好友注册后 48 小时内完成首次付费订阅，双方各得
一张）以及厂商自己的发放；发卡后 30 天失效。

账号卡片上会显示“可用”tab 里、且未过期的那几张卡，以及最早一张什么时候到期。
“可用”是厂商自己对“这张能不能花”的回答，所以插件不维护状态名白名单：没见过的
state 照常显示，不隐藏——否则厂商哪天给可用状态换个名字，magpie 里的卡就会
消失。只有明确表示“已经结束”的状态（已用、已过期、已撤销、已取消、已拒绝）才
会被排除。一张都没有时也会显示 `0 resets`，并保留 **Get reset cards · 获取重置卡**
这个按钮，点了打开 open-design.ai/cloud/reset，说明重置卡是什么、怎么获得，不会
花掉任何卡；读到卡列表失败时则完全不显示张数，免得和“确实没有”混成一件事。

每张能花的卡在 `resets.each` 里各占一条，最早到期在前，形如 `{ id, until? }`：
`id` 就是花卡操作要绑定的那张，`until` 是它的到期时间。读卡失败时 `resets` 仍然
整个不出现，和原来一样：读失败不能看起来像「确实没有卡」。

有卡时同一张卡上会多一个 **Use a reset card · 用一张重置卡** 按钮，点了先弹确认。
`--yes` 会跳过这个确认，所以命令行是唯一能不问就用掉卡的地方。

花卡请求发到 `POST /api/v1/reset-cards/{cardId}/use`，带上要清空的那个工作区。
用掉的永远是最早过期的那张，免得先花掉能放更久的。

重试安全全靠 `operationId`，而且它活得比一次点击、也比跑它的宿主久。
magpie 每跑一次 `magpie quota action` 都是一个独立的插件宿主进程，而窗口里的宿主
是常驻的，所以 `cardId`、`operationId`、`workspaceId` 三个值还会写到本插件自己的
一个目录里：`~/.magpie/opendesign/opendesign-reset-pending.json`，位于用户主目录下，
**不写进项目目录**，也不是 magpie 的配置目录（那是 `$XDG_CONFIG_HOME/magpie`，默认
`~/.config/magpie`，Dock 应用和命令行可能解析出不同的值）：宿主交给插件的
`directory` 就是它启动时的工作目录，写在那里会落进用户当时碰巧打开的
仓库里，而命令行的工作目录通常跟窗口的不一样（官方控制台存在 sessionStorage，理由
一样）。读这个文件不会创建这个目录：从没花过卡的机器上，目录和文件都不存在。这个
文件**每次点击开始时都会重读**，不是插件创建时读一次——常驻宿主否则就
会看不到命令行宿主写进去的记录，回写时还会把它整个覆盖掉。旁边另有一个锁文件，
它是整个文件一把锁、不是每个账号一把：这个文件装着所有账号的记录，改一个账号就会
重写整份，所以只要有一笔在跑，别的点击（包括另一个账号的）都会被直接拒绝，而不是
排队等着。

卡花掉就退不回来，所以「答复丢了算什么」这件事上的规矩故意定得很笨：

* 没收到答复的花卡请求，会用**同一个** id 再问一次，绝不新开一个——新开就等于
  再花一张卡去清已经清过的窗口；
* 上一次悬着没结算时再点，会先读 `GET /api/v1/reset-operations/{id}`。返回
  `state: "used"` 且卡、操作、工作区三项都对得上，就是已经生效；返回 404 表示控
  制面没有这笔记录，这是**唯一**允许用同一个 id 重发的情形；
* 控制面明确拒绝（400、401、402、403、404、409、422）只在它回答**第一次**发出的
  新花卡请求时算终局，会清掉记录。重发或续跑时收到的拒绝不算终局：那里的 409 很
  可能就是厂商在说「这张卡已经被用掉了」，指的正是这笔操作，所以要改由操作记录来
  判定；
* 其余情况——连接断开、网关 5xx、记录还没结算、返回形状对不上——一律当作「结果
  未知」，如实报告，不会说成「被拒绝」，因为卡可能已经花掉了。下一次点击会续上同
  一笔，不会另起一笔；
* 记录读不出来、或者写不进去，都会在花卡之前停下，并在报错里给出文件路径。只有
  「文件不存在」才等于「这个账号没有悬着的记录」；
* 记录里有一条本插件认不出来的条目——缺了身份、卡号、操作号、工作区里任意一项——
  同样在花卡之前停下，而且**文件原样不动**。丢掉这种条目会抹掉一笔可能已经落地的
  记录；用账号当前的卡去补全更糟：那张卡的命运正是未知的，补上的会是**另一张**卡，
  却沿用旧的操作号，于是又花掉一张。

只有同时满足 `state: "used"` **且** `cardId`、`operationId`、`workspaceId` 三项
都对得上，才算成功（官方控制台校验的也是这四项）。官方控制台还要求 `windows`
非空，但卡已经被标成 used 时，缺 `windows` 只是没列出清了哪几个窗口；把它当成
未结算会让记录和之后的用卡一直卡住。有 `windows` 时照实转述。一次点击只在两个
地方认定成功：它自己那笔花卡请求的回答，或者点击开头读到的操作记录。**它绝不在
拒绝之后回头补读记录来判定已结算**——在那里猜错一次，下一次点击就会花掉第二张
卡。代价是答复丢失时要多点一次：那一次报「未确认」，再下一次读记录结算，全程不
多花卡。

同一时间只允许一笔在跑，跨窗口宿主和命令行宿主都成立，所以两次点击不会各花一张
卡。同一个宿主里、同一个账号的第二次点击，直接拿到第一次的结果，不另起一笔；其余
的重叠——换一个宿主，或者在同一个宿主里换一个账号——都会**当场**被告知还有一笔在
进行，既不排队，也不花卡。排队是行不通的：等锁释放时，那一笔已经把记录结算清空，
排队进来的点击会把空读成「没有悬着的记录」，于是再花一张。宿主进程死掉留下的锁，
只要老过三次点击的时间预算就会被接管。记录在结算后删除，且**不会因为过期而自动
丢弃**——一条旧记录正是阻止「答复丢失的那笔被重复花掉」的唯一凭据，所以清掉它必须
是人主动做的事，不能交给定时器。记录里的账号名用这家登录方式能提供的全部身份（id、
邮箱、uid）再加上密钥的哈希；磁盘上不会出现密钥本身。

```
# 读数会打印它这次会选择的那张卡的 id；原样复制
magpie quota action opendesign <那个 id>
magpie quota action opendesign/<账号> <那个 id>   # 这个供应商下有多个账号时
```

不会因为定时、读用量或任何请求自动花卡，只有点 **用一张重置卡** 或敲上面这条
命令时才会花。**获取重置卡** 只是打开一个页面，不花卡。用 API key 登录的账号会
被告知需要账号登录，因为控制面不接受 API key。

有两件事没有验证过，因为写这个插件的账号手上没有卡：一次真正成功的花卡，以及
`/api/v1/reset-operations/{id}` 的真实响应体。上面的形状是从官方控制台读出来的。
如果真实返回体是另一种形状，插件会一直报「未确认」并保留记录——它宁可卡在这里让
人去查，也不会把读不懂的当「没花掉」再花一张。要恢复，删掉
`opendesign-reset-pending.json` 里对应那条即可——但删之前先去控制台核对：那条记录
可能就对应一张**确实已经用掉**的卡，删掉之后，下一次点击就没有东西拦着它再花一张
了。


另有一条已知限制，它会真的多花一张卡。记录是按「这次登录有哪几个名字」去找的，而粘贴的控制密钥只有它自己的哈希当名字。同一个 OpenDesign 账号先用 OAuth 登录（有邮箱或账号 id），再用另一把控制密钥登进第二个 magpie 账号，两边名字没有交集——在一边丢了答复的那一笔，另一边看不见，点下去就花掉下一张。换一个操作系统用户、换一个 home 目录、或者走 WSL，也是同一个盲区，因为记录只存在某个用户自己的目录里。文件里没有任何明文密钥：存的是账号名、卡号、工作区号、操作号，以及一段哈希的前 16 位。
