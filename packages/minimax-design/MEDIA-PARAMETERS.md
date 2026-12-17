# Automatic media parameters

## Version 0.6.0, December 13, 2026

The new profiles use the Magpie 0.1.6297 gateway. The automatic sync still
contacts only the configured gateway. Provider declarations and explicit
options override bundled fields. Model IDs keep their full relay prefixes.
`remainingMediaSlots` counts unused slots in the entire Design store. Automatic
sync reports overflow in `deferredMediaModels` and admits it as slots open.
`pausedMediaProviders` excludes entire prefixes before allocation. A provider
count above 50 still stops the write.

| Model | Canvas and request behavior |
| --- | --- |
| Codex GPT Image 2, 12AI GPT Image, RightAPI async | Pixel presets, quality and format. Codex and 12AI accept an optional final mask. Markup is available on Codex and supported 12AI variants. |
| RightImage and 12AI Gemini | Combined `size` values such as `16:9@2K`. Lite omits high resolution tiers. Nano Banana 3 accepts 1K, 2K and 4K. Both profiles allow up to 14 input references. Right Code returns one image per request. 12AI also offers 8K. |
| AI Studio, Grok and selected OpenRouter images | Send ratio in `size` and a separate `resolution` for supported tiers. OpenRouter routes with explicit image schemas keep their declared options and legacy pixel mapping. The panorama model takes a prompt of up to 600 characters. |
| Ark Seedream | Version-specific tiers, references, local watermark and supported output formats. 5.x uses exact pixels for a ratio at 1.5K. Seedream 5.5 offers 4K at 16:9 (`3840x2160`) and 9:16 (`2160x3840`); 5.0 Pro and Flash keep their lower pixel cap. |
| Ark Seedance | Per-version duration, ratio, resolution, seed and watermark. 2.x offers audio generation, ordered frames, subjects, reference audio and a video URL or asset ID. 2.0 audio requires visual input. |
| 火山 Agent Plan | Short IDs such as `volcengine/doubao-seedream-5.5` and `volcengine/doubao-seedance-2.5` reuse the Ark Seedream and Seedance profiles. The gateway publishes no parameters for these routes, so the plugin supplies them. |
| Bailian | HappyHorse T2V takes no image, I2V takes one first frame and R2V takes 1–9 subjects. Wan 3.0 and HappyWan use `audio` and support ordered frames or subjects. |
| WorkBuddy | Hunyuan image sizes, Kling V3 and H3 duration, resolution, negative prompts and ordered frames. Only Kling has `enable_audio`. |
| Xiaoyunque | Reads enabled creation modes, seed support, per-kind counts and combined limit. A model reporting only media counts can accept those reference types without offering edit or extend. `edit` and `extend` take one clip. Smart framing follows the clip. Smart duration omits the native default and rejects a different duration. A Draft upgrade uses the original `draft_task_id`, inherits source settings and incurs a separate charge. Leave it blank for a preview. |

Design displays Xiaoyunque and Ark Seedance routes as `豆包视频 SD` followed
by the version, variant and provider. The custom model ID remains tied to the
original Magpie route, so saved selections survive refresh. Design stores a
`magpie-video/<custom ID>` alias. The adapter sends the original route,
including any relay prefix. Use the original route in plugin options.

### Xiaoyunque image dimensions

Seedream 5.5 offers 16:9, 21:9, 9:16, 4:3, 3:4 and 1:1 at 1.5K, 2K and 3K.
The updated direct provider also accepts `原始比例` at 1.5K or 2K. The adapter
sends `adaptive` for that explicit choice. `自动` uses the model default.
The relay exposes fixed ratios only for this model because older source plugins
cannot encode the original-ratio selection. Models without published ratios
retain their source defaults. Image byte limits apply before submission.

### SD Draft history in 0.5.2

The two Xiaoyunque Draft routes use Magpie plugin tools for saved previews.
On completion the adapter fetches the video directly from the gateway.
Separately, the companion reads the two newest local Design gateway logs
incrementally. It only indexes tagged SD completion receipts for the current
connection. It checks the first video through the original provider's read-only
result tool. Missing diagnostics or a failed lookup can prevent indexing while
leaving the download intact. Only read-only lookups are retried.
The selector shows the latest 20 saved previews per connection and source,
ordered by local creation time. Reopen the model after the next catalogue sync.
No existing account history is imported. Missing registration leaves the
selector unchanged. Each machine needs the Xiaoyunque plugin tools enabled.
The relay uses the configured `remote-magpie` address and credentials.

Select `saved_draft` to replay a preview. Only
`confirm_upgrade=true` together with the selected preview requests an upgrade.
The companion checks the original task, team and Draft ID, then passes
`source_task_id` and video index zero to Xiaoyunque. The original account
must be enabled. The first upgrade incurs a separate charge. A previously
submitted upgrade reuses its final task. If submission has an unknown outcome,
check the original account before taking further action. The local reservation
blocks repeat submission. A JSON-RPC method-not-found rejection releases the
reservation and requires new confirmation. Manual `draft_task_id` also requires
confirmation. It uses the gateway directly and
does not provide account recovery or duplicate protection.

Private records in `.magpie-media/sd-drafts` retain task identifiers and
account fingerprints for recovery. They exclude prompts, signed links, media
and credentials. Changing gateway credentials or relay hides earlier selections.

HappyWan on `bailian-token-plan/happywan` requires a prompt (up to 25,000
characters) through Magpie. Automatic duration omits `seconds` so Bailian can
pick the length. The gateway rejects an explicit `-1`. Choose 2–45 seconds,
480P/720P/1080P, automatic or six explicit ratios, audio, watermark and MP4/MOV.
One image defaults to first frame. `last-frame` takes one end frame and
`first-last-frame` takes a first frame or an ordered pair. `reference` sends
1–10 images with `reference_task_type=reference`. The Magpie gateway caps
this route at ten images even when a provider or manual setting lists more.
Multiple images default to this mode. Use 图1, 图2 and so on to refer to
subjects in the prompt. For text alone leave the mode on `自动`. Explicit
frame modes require an image before a request can be sent.
Magpie 0.1.6297 forwards reference video and audio fields under `parameters`,
while Bailian expects `input.media`. Clip and audio references, edit, extend
and a separate output frame are unavailable here. HappyWan has no documented
seed control.

For Image Models choose PNG with a transparent background. GIF takes no
references. Place a mask or markup after the original images and choose
`edit_layer`. The final layer uses a separate upload slot. The adapter checks
original images against the source's reference count and counts the layer
toward Design's 16 uploads and any combined limit. WaveSpeed checks the edit
endpoint's allowed ratios and tiers.
The standard Magpie image gateway discarded `frame_count`, `frame_duration_ms`,
`enable_prompt_expansion` and `edit_precision` in a loopback test. Those controls
remain hidden. A fixed `n` range of 1–4 can establish `outputsPerTask`.
Variable counts use Design's existing task count. No batch is enabled solely
because a model supports multiple outputs.

Design's installed parser allows 16 references per kind. Inline assets use
20 MiB per file. The executor test uses small fixture bytes to check token
resolution, without measuring codec validity or large upload throughput.
The gateway lists Seed Audio 1.5 as video. Its native synchronous audio
endpoint differs from the video task protocol. The bridge excludes this route from video discovery.

Profile references include [Ark video](https://www.volcengine.com/docs/ark/create-video-generation-task-api),
[Seedream](https://www.volcengine.com/docs/82379/1541523),
[Seed Audio](https://ark.volcengine.com/region:cn-beijing/docs/generate-audio-api),
[Alibaba Token Plan](https://help.aliyun.com/zh/model-studio/token-plan-video-generation),
[HappyWan](https://help.aliyun.com/en/model-studio/happywan-video-generation-api-reference),
[OpenRouter](https://openrouter.ai/docs/guides/overview/multimodal/image-generation) and
[xAI](https://docs.x.ai/developers/model-capabilities/images/multi-image-editing).

## Discovery and defaults

The bridge discovers models and refreshes their specifications automatically.
Selecting a model loads its options; users do not edit configuration files.
`自动` uses a source's validated, unconditional default when one is declared;
otherwise it omits the override. Optional durations without a declared default
remain unset. No inference is performed during sync.

## Source order

1. Explicit `supported_parameters` on the authenticated gateway model entry,
   when present. The current Magpie catalogue does **not** emit this field.
   This reader accepts the enum/range shape used by OpenRouter: `type: enum`
   with `values`, or `type: range` with `min`/`max`. It is a bridge-supported
   extension, not a claim that Magpie has standardized a capability API.
   Gateway capability arrays fill missing fields before local plugin metadata.
   Within one declaration, an explicit image input ban or zero limit disables
   image references. A lower capability maximum caps the advertised range.
   Explicit ratio and resolution controls replace
   lower-priority pixel presets. An explicit pixel list likewise replaces
   lower-priority dimensions.
2. Source plugin declarations from Magpie's shared `config.provider` object:
   per-model `supported_parameters`, or `capabilities.maxReferences` and
   explicit input modalities. These fill catalogue gaps without introducing
   models absent from the authenticated gateway list. An explicit gateway
   reference limit of zero remains authoritative.
3. Exact routes with verified provider and gateway contracts use bundled
   profiles. Magpie relays reuse known source declarations and profiles
   using `magpie_via` or the literal `remote-magpie/` prefix. If a relay's
history is incomplete, the longest matching path declared by a source plugin
can identify the model beyond the recorded hops.
   `mediaParameters` and `mediaRequests` can target the full routed ID while
   retaining that source profile. Submission always uses the full routed ID.
4. Plugin option `mediaParameters` supplies missing fields using the same
   enum/range schema. Explicit source and gateway fields take precedence.
5. Unidentified routes retain provider defaults and expose only declared,
   transferable options. Known routes whose gateway cannot carry a parameter expose no
   ineffective control. Missing image modality alone does not override an
   explicit reference-count schema.

## Portable configuration

Source reference limits are distinct from this bridge's verified 16-image
budget. A valid source declaration such as 0–30 remains unchanged in model
metadata and is retained as `sourceReferences` in the generated adapter.
Design's spec and request validation use the smaller bridge/mode limit.
A minimum above the usable limit is rejected explicitly. The installed
Design parser rejects 17 references of any one kind.

Capability discovery contacts only the configured Magpie gateway. It does not
query OpenRouter or other vendor hosts. Missing schemas remain unknown unless
provided by source declarations, verified bundled profiles or explicit options.

The current host may omit extended model metadata from `/v1/models`.
When the gateway omits metadata, `config.provider` supplies the declarations.
If that provider's catalogue is empty during startup or a failed refresh,
the bridge reuses its last validated controls for routes still listed by the
same authenticated gateway. `.magpie-media/plugin-capabilities.json` stores
only those projections under hashed keys. Route, input, credential or option
changes invalidate the match. A populated catalogue or an explicit gateway
declaration (including a zero limit) supersedes cached controls. Removing a
route or disconnecting clears the corresponding entries.
`media_request` and combined `size` encodings remain opt-in plugin
extensions. Design interprets the existing native `parameter_config` shape
described below inside this plugin; no Magpie core change or new shared
contract is required. Parameters without a verified request
mapping are not advertised; explicit unrecognized controls are rejected.

Plugin options are persisted by Magpie in `plugins.json` and passed to the
companion's factory. The package declares empty defaults; no routing
replacement or model-specific reference expansion is enabled implicitly.
For a provider whose existing route cannot carry references, install or
configure a source plugin that supports the required protocol first.
An optional `imageRoutes` map then reuses the existing Design identity and
enabled switch while submitting to the explicitly selected replacement.

```json
{
  "imageRoutes": { "old-provider/image": "source-plugin/new-image" },
  "mediaParameters": {
    "source-plugin/new-image": {
      "input_references": { "type": "range", "min": 0, "max": 6 }
    }
  }
}
```

The IDs and limit above are examples, not defaults. Both routes must be in
the authenticated catalogue. Do not raise limits to bypass an unsupported
provider transport. New models with explicit metadata are discovered on the
next refresh without a code change; models lacking such information need a
source declaration or a verified manual supplement.

Speech discovery also accepts a source model's `native_endpoints` declaration
containing `/v1/audio/speech` or `/audio/speech`. The model must already exist
in the authenticated gateway catalogue. Its `supported_parameters` supplies
voice, format and speed controls using the same precedence rules. Audio output
modality alone does not identify speech: ASR, music and chat audio are excluded.
No model-name pattern or user-specific endpoint is needed for this declaration.

Metadata is validated before store writes. Invalid schemas or failed endpoint
discovery keep the previously installed store and report the error. Parameters
are only exposed when their transport mapping is established; unknown fields
are not blindly passed through.

## Verified profiles and transport

| Route | Controls and reference budget | Gateway mapping |
| --- | --- | --- |
| minimax-code/MiniMax-Image | Common ratios within 1:3–3:1; 1K/2K/4K; up to 16 images | ratio → size, resolution → quality low/medium/high |
| minimax-code/MiniMax-H3 | Six ratios; 768P/2K; 4–15 seconds; first/last frames or up to 9 subject images | resolution → size, ratio → ratio, duration → seconds |
| minimax-code/MiniMax-H3-Max | Six ratios; 480P/768P; 5–15 seconds; up to 2 ordered frames | Same mapping; no subject collections |
| minimax-code/MiniMax-Hailuo-2.3 | 768P/1080P; 6s/10s; one first frame | Separate resolution/duration; 1080P with 10s rejected before HTTP |
| minimax or minimax-cn / MiniMax-H3-Image and Highspeed | 1K/2K/4K output area; PNG/JPEG/WebP; up to 16 images | Tier or ratio goes in `size`; choosing both produces a pixel size with the selected ratio and target area |
| minimax or minimax-cn / image-01 and image-01-live | Ratio; one portrait reference | Direct routes also forward `seed`, `prompt_optimizer` and `aigc_watermark`. The generic remote image relay drops these fields. |
| minimax or minimax-cn / H3, Highspeed, Lite and Max | Model-specific resolution and duration; first/last frames or up to nine subject images | `resolution` is an explicit field. Max maps the prompt expansion control to `extra.prompt_expansion_mode`. |
| grok/grok-imagine-video | Seven ratios; 480p/720p; 1–15 seconds; up to 7 subject images | ratio/resolution → pixel size; subjects limited to 10 seconds |
| grok/grok-imagine-video-1.5 | Seven ratios; 480p/720p/1080p; 1–15 seconds; up to 14 subject images | Subjects limited to 720p; no tail-frame control |
| grok image / quality; xai/grok-imagine-image | Thirteen ratios | size → aspect_ratio; catalogue decides reference support |
| qwen-cn or bailian-token-plan/qwen-image-3.0-pro | Verified pixel presets; automatic size | WIDTHxHEIGHT; never send a ratio as size |
| rightimage GPT Image 2, 2.5, 2.6 routes | Verified pixel presets | size; no unverified reference-count or quality expansion |
| rightimage Gemini routes | Provider defaults on the original route; declared ratios/resolutions on a configured image-source route | Source plugin declaring `aspect-resolution` encodes both through size |
| OpenRouter images | Live ratios and reference budget; declared 2K/4K for image-only routes | size; chat image routes expose ratios without resolution controls |

For image models with declared image input but no verified count, the bridge
retains its existing one-image bridge budget; this is not a vendor maximum.
Video reference counts are capped by the verified frame/subject mapping.
Count metadata alone does not establish a new multi-image mode; unknown video
routes accept at most one first frame. A minimum above the mapped maximum
fails synchronization rather than installing an unusable specification.

Generic video sources may explicitly declare `media_request.reference_modes`
using `first-frame`, `last-frame`, `first-last-frame`, and/or `reference`. These correspond to
the existing gateway `input_reference`, `last_frame`, and `reference_images`
fields; they do not enable video editing or reference audio/video. Reference
budgets still come from `input_references` and are capped at 16 by the bridge,
or two for frames alone. An empty mode list disables references.
`media_request.frame_ratio: "auto"` rejects a manual ratio with frame input.
This contract is independent of provider IDs and model names.

Per-route `mediaRequests` fills missing `media_request` fields using the same
precedence as `mediaParameters`. Image routes can set `outputs_per_task` to
1–4 where the gateway provider produces that many images in one request.
The native store and the outgoing `n` use the same value.

For an Ark-compatible video route, declare `video: "ark"` in `mediaRequests`
or source `media_request`. This enables the declared `seed`, `watermark`,
`seconds: -1` and `input_audios` controls. `prompt: "optional"` requires media
when the prompt is empty. A declared `reference_video_url` string accepts a
public HTTP(S) URL or an Ark `asset://` ID. These fields go to `/v1/videos`.
Apply this mapping only to routes that accept Ark `content`. Inline
references have a 20 MiB per-file limit in Design.

## Automatic reference modes and preflight

No images means text generation; one video image defaults to first frame.
Multiple images choose subject references where supported, or first/last
frames for H3 Max. A reference-purpose selector permits an explicit override.
Frames and subjects are never silently mixed or truncated.

Design's custom `spec.json` supports enum dropdowns, defaults, ranges and
reference budgets, but discards cross-field `paramRules`. Hailuo's illegal
resolution/duration pair and other reference-dependent rules
run in `buildSubmit` before any HTTP request, with an actionable message.
First/last-frame H3 requires automatic ratio. For Grok, choosing resolution
with a reference requires an explicit ratio because the gateway encodes both
in `size`; leaving both automatic preserves upstream image-driven framing.
The adapter has no decoded image dimensions and does not claim to infer them.

## Native canvas controls

All media specifications use Design's canonical `aspect_ratio`, `resolution`,
`duration` and `image_mode` keys. String options always have a nonempty enum;
unknown size strings are not exposed as empty text controls. Pixel-only size
lists become ratio and approximate long-edge tiers rounded to the nearest
`0.5K` (`1K` = 1024 pixels), with an exact lookup back to every original size.
Long edges below 512 pixels use their unrounded K value. When presets share a
tier for the same ratio, labels include the original dimensions so each stays
selectable. Pixel-only routes require an explicit ratio when selecting a tier;
leaving both automatic omits size and preserves the upstream default.
Unsupported combinations fail before HTTP.

Sources that can encode independent image ratio and resolution in the standard
image API declare `media_request: { "size": "aspect-resolution" }`. The bridge
sends `size: "16:9@2K"` (or `auto@2K` / `16:9@auto`); the source plugin must
decode it before calling its vendor. This is an explicit plugin contract,
not an upstream provider size format. Pixel routes can declare `"pixels"`.

Declared image `quality`, `complexity`, `background` and `output_format` enums are passed through generic
image routes. An optional nonempty `title` preserves source terminology such
as inference effort without conflating it with resolution. A generic video route can declare `generate_audio` with
`type: "boolean"` and an optional boolean `default`; a declared default gives
Design a switch, while an unspecified default preserves its optional control.
False remains false in the submitted JSON. Specialized transports do not
inherit these fields when their gateway mapping cannot carry them (MiniMax
Image already uses `quality` for resolution). Screenshots establish native
presentation, not another provider's supported values.

## Design-owned defaults and constraints

Validated `supported_parameters` defaults configure native controls and are
also applied by the generated adapter when an option is left automatic or
unset. Explicit selections win. Duration defaults follow the declared step;
pixel-size defaults resolve back to their exact ratio/tier pair. Image
adaptive defaults use `auto@tier`, never `adaptive@tier`. Video adaptive
defaults use the existing `size` field. For smart first/last-frame input,
an automatic ratio omits the source default so framing follows the image;
an explicitly selected incompatible ratio is rejected.

When a source already supplies `capabilities.parameter_config`, the Design
plugin converts its `ratio`, `resolution`, `duration` and `effort` dimensions
to native keys. The source schema's numeric ratio IDs are translated to
their declared protocol meanings; provider IDs and model names do not select
this adapter. `active_when_any` is checked against selected values and known
source defaults, and enabled `available_combinations` are checked before
HTTP. An unknown condition value is left to the source, rather than guessed.
These checks do not make Design's dropdowns dynamically dependent: the
installed native spec parser does not preserve that feature.

An explicit `total_limit` caps the combined image, audio and video count
without rewriting `sourceReferences`. The bridge exposes video and audio
only when the selected transport can carry them.

This is a consumer adaptation of existing source declarations, not a new
Magpie standard. Sources without this schema keep their own submit-time
validation; undeclared defaults and combinations are not invented.

## Evidence

November 14 Design-owned adaptation: all 19 live XiaoYunQue model declarations
passed 43 read-only `spec → buildSubmit → source normalizeRequest` cases using
native defaults, reference images and ordered frames. A further 659-case
single-control matrix passed 647 source checks and rejected 12 incompatible
frame/ratio choices inside Design; none of its accepted requests failed
source validation. The installed Design
parser/executor preserved declared defaults and output format and rejected
invalid source combinations before HTTP. An isolated packaged Magpie gateway
forwarded quality, output format and four exact references through the image
source plugin; all vendor responses were local fixtures. This does not
constitute paid generation or acceptance of the running desktop instance.

November 14 contract alignment: Node passed 65 tests with one Bun-only skip;
Bun passed all 66. Image Models passed 34 tests with
`DESIGN_CONTRACT_ROOT` pointing to this package, including its consumer
contract fixtures. The installed Design runtime parser/executor accepted
the projected 30-image source budget and submitted all 16 permitted
references to a fixture. A read-only XiaoYunQue catalogue check generated
specs for all 19 models and validated requests with declared ratios against
the source normalizer; no uploads or paid requests were made. Some video
models reject an omitted ratio at the source: this is not evidence that
every model's automatic settings were valid at that checkpoint. The Design-owned
adaptation above subsequently verifies automatic settings for the current
19-model catalogue. Dynamic metadata propagation through the host and
conditional dropdown updates remain separate gaps.

- Repository `packages/minimax/matrix-tools.json`: tool schemas checked
  November 3 and November 11, 2026; `packages/minimax/native.mjs`:
  `areaOf`, `startVideo`, `resolutionOf`, `durationOf`.
- Magpie source commit `284152c2773935a2e379c0f11aa88f0d3925dc57`:
  `internal/gateway/gateway.go` (`drawerObjects`, `videomakerObjects`);
  `draw.go` (`drawOpenRouterImages`, `openRouterSize`, `grokAspects`);
  `draw_dashscope.go` (`dashScopeSize`); `video.go` (`grokVideoBody`,
  `videoResolution`, `remoteVideoBody`).
- https://docs.x.ai/developers/model-capabilities/video/generation
- https://docs.x.ai/developers/model-capabilities/video/reference-to-video
- https://docs.qwencloud.com/api-reference/image-generation/qwen-text-to-image
- https://docs.rightapi.ai/docs/rc_draw/openai.html

On November 14, 2026, the installed Xiaoyunque source was queried read-only:
11 image models and eight video models were converted with unrelated provider
IDs, then their generated requests were checked by the source's normalizer.
This covered independent resolution/effort and the declared reference budget.
The native Design executor fixture also preserved 12 subject images, ordered
first/last frames, and a 30-second duration. No paid generation was submitted.
Models with no declared reference count retain the existing conservative
budget; source-specific conditions and combinations still run in Xiaoyunque
before upload. They are not yet dynamic dropdown dependencies in Design.

Tests cover generated adapters, metadata precedence, public-schema intersection,
automatic defaults, reference counts, modes and illegal combinations. The
installed Design runtime parses generated dropdowns/defaults and rejects an
invalid combination before the fixture HTTP handler runs. Fixture success is
not live vendor generation, desktop selection, or canvas acceptance.
