# magpie-dtmaas-video

A [Magpie](https://github.com/yetone/magpie) provider plugin that brings **MiniMax H3 video generation on Ant Digital DTMaaS** ([maas.antdigital.com](https://maas.antdigital.com)) to Magpie's OpenAI-compatible **Videos API**.

Once installed and signed in with a DTMaaS API key, `dtmaas-video/minimax-h3` (and `minimax-h3-fast`) show up among Magpie's video models, and any client or agent that can reach Magpie's gateway can generate videos:

```bash
curl http://127.0.0.1:3425/v1/videos \
  -H 'Authorization: Bearer magpie' -H 'Content-Type: application/json' \
  -d '{"model":"dtmaas-video/minimax-h3","prompt":"a magpie on a snowy branch, cinematic light","seconds":"5","size":"1280x720"}'
```

- Provider id: `dtmaas-video` → model ids look like `dtmaas-video/minimax-h3`
- Gateway: `POST /v1/videos` → `GET /v1/videos/{id}` → `GET /v1/videos/{id}/content`
- Upstream: `POST https://maas-api.antdigital.com/v2/video_generation` → `GET /v2/query/video_generation/{task_id}`

---

## Why a plugin (and not a custom provider)

Magpie already knows how to relay video models of custom providers — but only if the provider

1. marks the model `"kind": "video"` in its model list, and
2. implements OpenAI's Videos API (`POST /videos`, `GET /videos/{id}`, `GET /videos/{id}/content`).

DTMaaS does neither: its model list carries no `kind` field, and `/v1/videos` answers `404 path_not_allowed`. Its real video API is MiniMax's asynchronous style (`/v2/video_generation` + `/v2/query/video_generation/{task_id}`).

Magpie *does* let a **plugin's** model be a video model: when a plugin model says it gives video (`modalities.output: ["video"]` or `capabilities.output.video: true`), Magpie sends the three OpenAI-shaped calls through the plugin's own `fetch` (see `customVideomakers` / `TestPluginMakesVideos` in Magpie's `internal/gateway/video.go`). This plugin uses exactly that hook: it declares the H3 models as video models and translates between the two APIs.

## How it works

```
client / agent
   │  POST /v1/videos  {model, prompt, seconds, size, input_reference…}
   ▼
Magpie gateway ──► plugin fetch (this repo, index.mjs) ──► DTMaaS
   │                                                          │
   │  POST /v1/videos            →  POST /v2/video_generation
   │     ← {id: h3_<b64>, status: "queued"}   ← {task_id}
   │                                                          │
   │  GET /v1/videos/{id}        →  GET /v2/query/video_generation/{task_id}
   │     ← {status: queued|in_progress|completed|failed}  ← {task: {status, content.url…}}
   │                                                          │
   │  GET /v1/videos/{id}/content →  GET  task.content.url  (the MP4)
   ▼
video bytes
```

| OpenAI Videos API (what Magpie exposes) | DTMaaS (what actually runs) |
|---|---|
| `POST /v1/videos` `{model, prompt, seconds, size, input_reference, last_frame, reference_images}` | `POST /v2/video_generation` `{model, content:[{type:"text",…},{type:"image_url",image_url:{url},role:"first_frame"\|"last_frame"\|"reference_image"}], duration, resolution, ratio}` |
| `GET /v1/videos/{id}` | `GET /v2/query/video_generation/{task_id}` |
| `GET /v1/videos/{id}/content` | `GET task.content.url` (pre-signed MP4 URL) |
| statuses `queued` / `in_progress` / `completed` / `failed` | task statuses `queued` / `running` / `succeeded` / `failed` |

The id Magpie hands back (`video_dtmaas-video.<base64url>.<ts>.<account>`) carries this plugin's id `h3_<base64url({"t":task_id,"m":model})>`, so polls and downloads are stateless — no local task table to lose on restart.

## Install

Requires Magpie **v0.1.1152 or newer** (plugin video models landed 2026-10-29; tested on v0.1.6929).

From GitHub:

```bash
magpie plugin add github:appergb/magpie-dtmaas-video
```

From a local checkout:

```bash
git clone https://github.com/appergb/magpie-dtmaas-video
magpie plugin add ./magpie-dtmaas-video
```

Or in the Magpie window: **Plugins → Discover → Unofficial plugins · GitHub** (the repo is tagged `magpie-plugin`), or open <https://usemagpie.ai/p/github/appergb/magpie-dtmaas-video>.

## Sign in

Use a **DTMaaS API key** (`sk-…`): [maas.antdigital.com](https://maas.antdigital.com) console → **API Key**. A *Token Plan for Agent* key already includes `minimax-h3` and `minimax-h3-fast`.

```bash
magpie plugin login dtmaas-video api
```

or in the window: **Providers → 蚂蚁数科 DTMaaS 视频 → DTMaaS API Key** and paste the key.

The key is stored by Magpie with the account's sign-in (same store as other plugin providers); this plugin never writes it anywhere else.

Check that Magpie sees the models:

```bash
curl 'http://127.0.0.1:3425/v1/models?kind=video'
```

## Use it

### OpenAI Videos API through Magpie

```bash
BASE=http://127.0.0.1:3425/v1

# 1. start
JOB=$(curl -s $BASE/videos -H 'Authorization: Bearer magpie' -H 'Content-Type: application/json' \
  -d '{"model":"dtmaas-video/minimax-h3","prompt":"a magpie on a snowy branch, slow push-in","seconds":"5","size":"1280x720"}')
echo "$JOB"          # {"id":"video_dtmaas-video.…","status":"queued",…}
ID=$(echo "$JOB" | python3 -c 'import sys,json;print(json.load(sys.stdin)["id"])')

# 2. poll (status: queued → in_progress → completed | failed)
curl -s $BASE/videos/$ID -H 'Authorization: Bearer magpie'

# 3. download
curl -s $BASE/videos/$ID/content -H 'Authorization: Bearer magpie' -o out.mp4
```

Python:

```python
import time, requests

base, h = "http://127.0.0.1:3425/v1", {"Authorization": "Bearer magpie"}
job = requests.post(f"{base}/videos", headers=h, json={
    "model": "dtmaas-video/minimax-h3",
    "prompt": "a magpie on a snowy branch, slow push-in",
    "seconds": "5", "size": "1280x720",
}).json()
while True:
    st = requests.get(f"{base}/videos/{job['id']}", headers=h).json()
    if st["status"] in ("completed", "failed"):
        break
    time.sleep(5)
if st["status"] == "completed":
    open("out.mp4", "wb").write(requests.get(f"{base}/videos/{job['id']}/content", headers=h).content)
else:
    print(st.get("error"))
```

### From agents (Magpie Image MCP)

Magpie's built-in **Magpie Image** MCP server exposes `generate_image`, `generate_video` and `generation_result` to agents. Pick `dtmaas-video/minimax-h3` as the video model in **Settings → Models → Images** (video generation), and agents can make videos without calling the gateway themselves.

## Models and parameters

Resolutions, durations and ratios come from DTMaaS's public model metadata (`/api/v1/model-service/public/page-list` → `extInfo.supportedParametersDefaultValue`) and from DTMaaS's own validation messages.

| Model | Resolutions | Duration | Ratios | Notes |
|---|---|---|---|---|
| `minimax-h3` | `768P` (default), `480P`, `2K` | 4–15 s, default 5 | `16:9` (default), `4:3`, `1:1`, `3:4`, `9:16`, `21:9` | Token Plan for Agent; text / first frame / first+last frame / reference images |
| `minimax-h3-fast` | `768P` (default), `480P` | 4–15 s, default 5 | same | Token Plan for Agent; DTMaaS **requires** `style` (`style1`, `style2`, …) — the plugin sends `style1` unless you pass one |
| `minimax-h3-lite` | `480P`, `768P` (default) | 4–15 s | same | pay-as-you-go: appears when the key's model list includes it; may need a pay-as-you-go balance |
| `minimax-h3-max` | `480P`, `768P` (default) | 5–15 s | same | pay-as-you-go |
| `minimax-h3-highspeed` | `480P`, `768P` (default) | 4–15 s | same | pay-as-you-go |

The plugin asks DTMaaS for the key's model list (`GET /v1/models`, falling back to `/compatible-mode/v1/models`) and exposes **only** the MiniMax H3 video models that list contains — the H3 *image* models (`minimax-h3-image`, `minimax-h3-image-highspeed`) are not video models and are left out. A Token Plan for Agent key currently lists `minimax-h3` and `minimax-h3-fast`; `minimax-h3-lite`, `-max` and `-highspeed` are pay-as-you-go models on DTMaaS's price list and appear when the key's list includes them. The list is read live, so whatever DTMaaS offers the key is what shows up. Other DTMaaS video families (Wan, HappyHorse, Kling, …) use DashScope-style APIs and are out of scope.

### Request fields

| Field | Type | Meaning |
|---|---|---|
| `model` | string | `dtmaas-video/minimax-h3` (or another H3 model above) |
| `prompt` | string | what to film |
| `seconds` | string / number | 4–15 (clamped to the model's range); default 5 |
| `size` | string | OpenAI-style `WxH`, e.g. `1280x720`. Maps to the nearest resolution (`1920x1080` → `2K`, `1280x720` → `768P`, `854x480` → `480P`) and aspect ratio (`16:9`, `9:16`, …) |
| `resolution` | string | explicit override: `768P`, `480P`, `2K` (whatever the model supports) |
| `ratio` | string | explicit override: `16:9`, `4:3`, `1:1`, `3:4`, `9:16`, `21:9`, `adaptive` |
| `input_reference` | data URL / URL | first frame (`first_frame`). With a frame the video takes the image's shape; `ratio` is not sent |
| `last_frame` | data URL / URL | last frame (`last_frame`); send together with `input_reference` for first+last-frame mode |
| `reference_images` | array | up to 9 reference images (`reference_image`) for subject-reference videos — cannot be combined with first/last frame |
| `style` | string | `style1`, `style2`, … — required by DTMaaS for `minimax-h3-fast` (defaults to `style1`) |

Unknown fields are ignored; `generate_audio` is passed through but DTMaaS currently has audio generation disabled for H3.

## Limitations

- **Images only as input.** Magpie's video request reads `input_reference`, `last_frame` and `reference_images`; DTMaaS also accepts reference videos and reference audio, which Magpie's gateway does not forward.
- **No credits display.** This plugin only signs in with an API key and does not report the Token Plan balance (see the separate `magpie-maas` plugin for that).
- **H3 family only.** Other DTMaaS video models use a different (DashScope-style) API.
- **Video size** is capped by Magpie at 512 MB per download; H3 output is far below that.
- The content URL is a pre-signed MiniMax CDN URL; the plugin fetches it without the API key and streams it back.

## Development

No dependencies, plain ESM, Node 18+ / Bun.

```bash
node --test test.mjs        # unit tests, mocked DTMaaS
node smoke-live.mjs         # live smoke test — needs DTMAAS_API_KEY, makes one paid 5 s video
```

`smoke-live.mjs` drives the plugin's own fetch directly; set `DTMAAS_URL=http://127.0.0.1:3425/v1` to go through a running Magpie gateway instead (the plugin must be installed and signed in there).

Environment variables for `smoke-live.mjs`: `DTMAAS_API_KEY` (required), `DTMAAS_MODEL` (default `minimax-h3-fast`), `DTMAAS_PROMPT`, `DTMAAS_URL`, `DTMAAS_OUT` (default `out.mp4`).

See [AGENTS.md](AGENTS.md) for the plugin contract, invariants and a map of the code.

## License

[MIT](LICENSE)
