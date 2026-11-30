# @magpie-community/opencode-opendesign-auth

Open Design (open-design.ai) Cloud as a magpie / OpenCode provider: sign in
with the Open Design account, use the models its **Design Plan** entitles the
account to, generate videos with **Seedance 2.5 / 2.5 Flash / 2.0, Wan 2.7
and MAGI-2**, and watch the plan's **5-hour and 7-day allowance** and wallet
balance where every other subscription's usage shows.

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
| **Open Design account** | the account's control + runtime keys | 5-hour and 7-day windows, wallet balance, plan |
| **Open Design API key** | a pasted `sk-amr-…` key | not readable: `amr-api` doesn't take API keys |

The account sign-in is the one that shows the allowance; the API key one
is there for a machine that can't open the approval page.

## Models

Nothing is listed per account at request time from anywhere but the vendor:
magpie calls the plugin's `provider.models`, which reads `amr-link`'s live
`/v1/models` at that account's key on every listing, so what a signed-in
account is offered is what its plan entitles it to right now. Limits and
input modalities come from that same catalog; the quota multiplier (`rate`)
comes from `rates.mjs`, the plan's own table (below). What the catalog leaves
out of a model `models.mjs` knows is the seed's: its limits, and every input
kind the seed declares (#829: the catalog left image out of DeepSeek V4.1
Flash Eco, which takes images). A kind the catalog adds is added; a kind is
removed only by changing `models.mjs`.

Reasoning levels are not in the catalog, so `models.mjs` records the ones
measured against `amr-link` (#137): every model took `reasoning_effort`
`low` and `high`, and all but GPT-6 Luna thought at them, the ones the
catalog calls `standard` too. Those models reason at `low` and `high`;
GPT-6 Luna has no levels. A model the seed doesn't know reasons when its
vendor tier is `advanced`, with no levels until it is measured.

`deepseek-v4.1-flash-eco` is the same model on the low-priority, high-quota
schedule (the vendor's announcement: 模型效果完全无损), so `models.mjs` gives
it DeepSeek V4.1 Flash's limits, input kinds and levels; only the quota
multiplier differs (0.27× against 0.5×).

### Quota multipliers

`rate` is the plan's deduction multiplier — what one dollar of model spend
takes out of the Design Plan allowance — not the catalog's cost word. The
table in `rates.mjs` is the vendor's published one,
[模型额度与使用说明](https://open-design.ai/zh/model-credits/) (read
2026-11-06; Go, Plus, Pro and Max carry the same table):

| Model | Rate |
| --- | --- |
| DeepSeek V4.1 Flash | 0.5× |
| DeepSeek V4.1 Flash Eco | 0.27× |
| DeepSeek V4 Flash, DeepSeek V4 Flash Vision Exp, DeepSeek V4 Pro, GLM-5.3 Flash, Hy4 Preview, Kimi K2.7 Code, MiMo V2.6 Flash, MiMo V2.6 Pro, MiniMax M3.1 Flash | 1× |
| Claude Haiku 5.5, GLM-5.3 Flash-X | 2× |
| GPT-6 Luna | 4× |

The catalog's own cost words stay as the fallback for a model the table
doesn't name yet; they disagree with the plan for most models (Claude Haiku
5.5 and GPT-6 Luna are "low" there but 2× and 4× here). DeepSeek V4.1
Flash's 0.25× "限时谷价" row is a time-limited promotional price, not a
second model id, so the model keeps 0.5×.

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
offers. `input_reference` supplies a first frame; `reference_images`
supplies additional references. An image uploaded in magpie arrives as a
data URL, and a multipart body can carry one as a file. The plugin uploads
the image with `POST /uploads`, a PUT of the bytes and `/commit` before the
task is submitted. An image URL (`http://` or `https://`) gets a 400 and is
never downloaded, so a request can't have this computer fetch an address
on its network and upload what it answers. That includes a URL a client
sends through magpie: upload the image instead. A caller that uses the
plugin directly, not through magpie, can also pass the id of an asset it
has already committed. Seedance and Wan accept one first frame; MAGI-2
accepts up to five references. MAGI-2 always produces audio, so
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

Since Open Design falls back to the wallet balance once the Design Plan
allowance is out, an exhausted window holds the account rather than spending
the wallet. Set the account to spend its credits, or cap the windows, to
choose which of the two magpie does.
