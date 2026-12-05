# @magpie-community/agent-minimax-design

[MiniMax Design](https://design.minimax.io) (the local multimodal creation studio, electron app id `@hilo`) as a magpie agent. MiniMax Design supports custom text models over the OpenAI-compatible, OpenAI Responses and Anthropic protocols; magpie's gateway translates all three, so one switch points Design at magpie.

```sh
magpie plugin add @magpie-community/agent-minimax-design
```

**macOS: domestic and Global production editions. Windows: domestic edition.**
Start the intended edition once, then quit it. On macOS the companion looks
for its native configuration file, not the `.app` name or an empty directory:

| Edition | File under `~/Library/Application Support/@hilo/` |
| --- | --- |
| Domestic | `desktop/hub-config.json` |
| Global | `MiniMax Hub Global/hub-config-global.json` |

The `edition` plugin option defaults to `auto`. If both files exist and
there is no previous binding, set `edition` to `domestic` or `global` in
plugin Options before connecting. Wait for the status tool to report
`path: synced` before using `magpie minimax-design provider magpie`: forcing
the CLI while unbound can create an ordinary `~/.minimax-design` directory
instead of editing either edition. Only one edition is managed at a time.
The companion creates `~/.minimax-design` as a directory link to Design's
existing data directory (a junction on Windows). For Global, it also creates
a relative `hub-config.json` link beside `hub-config-global.json`; Magpie
writes through it. No configuration is copied. Occupied paths are never
replaced. Linux is unsupported.

An existing binding stays on its edition even if you install the other one.
To switch, quit Design, withdraw any Library items, disconnect the current
Agent and let cleanup finish. Stop Magpie, verify `~/.minimax-design` is
the old directory **symlink**, and unlink only that link, not its target.
Set `edition` to the new edition before reconnecting. The same procedure
applies if an older plugin bound to the empty domestic folder on a Global Mac.

Quit MiniMax Design, switch the agent on in Magpie's Agents page, then
start Design and pick a model under **Magpie**. Disconnecting restores the
provider entries Magpie replaced and leaves other settings intact.

Magpie's `native_endpoints` declarations determine which text models use
Anthropic Messages or OpenAI Responses. Chat Completions stays preferred
when also declared, and serves models without native endpoint metadata.
`magpie hilo` is an alias for `magpie minimax-design`.

Run `magpie tools` to find the read-only `<plugin>_status` tool. Magpie uses
the directory name as the prefix for local installs. The tool reports model count and
the companion's path, media, Skills and MCP sync states through Magpie's
`/mcp/magpie/tools` server. An MCP change that still needs Design to quit
reports `waiting_for_design_to_quit`. Sync state reflects local writes
and does not indicate that the Design UI has reloaded them.

## Library

Design becomes a target for **Skills** and **MCP servers**, using the same
Library controls as other agents:

- Library stages skills in `~/.minimax-design/library-skills`. The companion
  projects them into `~/Movies/Hub/skills`, with local display metadata and
  linked original files. It never writes metadata through Library source links.
  New skills may need enabling in Design; existing permissions are preserved.
- Library stages OpenCode-format MCP definitions in
  `~/.minimax-design/library-mcp.json`. With Design closed, the companion
  saves them into the native encrypted `customMcpVault` in the selected config.
  Design loads those saved records and manages runtime connections on restart.
  Pending changes wait while Design runs; media refresh continues.
- Native MCP toggles are preserved until Library explicitly changes its
  enabled state. Existing user services, local edits and naming conflicts
  are retained. Withdrawal affects only plugin-owned entries.
  Unless Library supplies a timeout, native MCP discovery uses 60 seconds
  to cover Magpie's 40-second router listing budget.
- Migration backs up the control and runtime files, removes matching old
  direct MCP definitions and removes this installation's runtime bridge.
  It rechecks runtime residue even after a previous migration marked ready.
- Global instructions are not offered: no always-read instruction file
  has been established for this desktop.

## Native image and video models

Connecting the Agent also synchronizes Magpie's image
and video catalogue into Design's native media model store. These are
native model choices, independent of MCP. A companion Bun plugin checks
connection changes every five seconds and refreshes the catalogue every
minute while Magpie is running.
Design's model-access settings have displayed the synchronized image/video
entries and Hailuo's generated parameter options. Restart Design after the
first synchronization if its canvas lists remain stale. Real MCP image generation,
reference editing and speech output insertion have passed on macOS. Live video
output remains unaccepted because the tested accounts returned quota errors;
the automated test covers its native media loader and executor.

The bridge uses explicit image/video kinds from Magpie's authenticated model
list. It automatically builds model-specific dropdowns and reference budgets
from explicit gateway and source plugin metadata or
verified route profiles. `自动` applies a validated source default when
declared, otherwise it retains the selected route's defaults.
Source plugins can publish reference limits in Magpie's shared provider
configuration; the bridge reads these without requiring a model-name match.
Optional `imageRoutes`, `mediaParameters` and `mediaRequests` settings provide
explicit route replacements, parameter schemas and request mappings.
Version 0.5 adds route profiles for Ark, Bailian, WorkBuddy, Codex, Gemini,
12AI, and selected OpenRouter models. Unidentified routes keep provider defaults.
The status tool reports `remainingMediaSlots`, including space used by other providers.

### SD 2.5 previews and upgrades

Choose `豆包视频 SD 2.5 Draft · 小云雀` for a 480p preview. Leave the saved
preview selector on `自动`, the manual ID blank and confirmation off. After
viewing the output, reopen the same model on the same machine or relay.
`选择原样片（本地时间）` appears after the first successful save and sync.
The companion reads tagged completion receipts from the two newest local
Design gateway logs and checks them with the source account. Missing logs
can prevent registration. Video download proceeds independently.
Select the timestamp of a preview with confirmation off to view it again.
Only after reviewing it, enable `已预览，确认升级 1080p（另计费）` and submit
once. Clear references and leave the mode on automatic. If Design requires a
prompt, enter `升级样片`. The upgrade inherits the original creation settings.
Selecting the same saved preview again with confirmation on retrieves its
existing final task. Manually entered IDs go through gateway routing and can
incur a charge on every submission. The standard SD 2.5 model creates a new video.

### Image provider updates

Nano Banana 3 requires a matching Image Models catalog entry for each provider.
Right Code and 12AI accept up to 14 references in the plugin, following
[Google’s recommendation](https://docs.cloud.google.com/gemini/platform/models/gemini/nano-banana-3).
[Right Code](https://docs.rightapi.io/docs/rc_draw/gemini.html) documents multi-image
input without publishing a numeric limit for this model. Its profile offers 1K
through 4K and one output per request. 12AI adds 8K.

Xiaoyunque Seedream 5.5 offers six fixed
ratios and three resolution tiers. On the updated local provider, select
`原始比例` at 1.5K or 2K to request the original ratio. `自动` uses the default.

### Other video and image controls

Select `happywan · Bailian Token Plan` for text or image input with a prompt.
Leave duration on `自动` or choose 2–45 seconds. One image sets the first frame.
For a single end frame choose `last-frame`. For two ordered frames choose
`first-last-frame`. Select `reference` for 1–10 subject images. Multiple
images default to subjects. This Magpie route accepts image references only.

Video references automatically select a first frame, subject collection, or
ordered first/last frames according to the model and image count. Xiaoyunque
models can expose reference clips, audio, seeds, edits and extensions according
to the enabled modes. Ark accepts reference video URLs or asset IDs. For image
models that offer `edit_layer`, put the mask or markup last, after the source
images. Invalid combinations are rejected before HTTP submission.
Design also reads existing source parameter conditions and allowed
combinations inside this plugin, with no modified Magpie build required.
Design's custom specifications do not support dynamic cross-field rules;
see [MEDIA-PARAMETERS.md](MEDIA-PARAMETERS.md) for exact limits, sources and
gateway mappings. Unsupported video/audio references and ineffective
resolution controls are not advertised.

The bridge owns a provider and model entries under `media-models`, preserves
other providers/models and each managed model's enabled setting, and removes
its entries when the Agent disconnects. A failed catalogue request keeps
the previous list. Store version conflicts, ID collisions and the 50-provider
limit stop synchronization with a logged error. At 200 models, automatic sync
keeps existing routes still published by the gateway, then admits new direct
routes before new `remote-magpie` routes. The status tool lists overflow in
`deferredMediaModels`. When a slot opens the next refresh fills it. Disabled
entries still occupy slots.

Set `pausedMediaProviders` to `["remote-magpie"]` to pause all current and
future media routes under that prefix. This removes their managed entries
from Design and frees slots. It leaves text models, the gateway and the
remote machine unchanged. Remove the prefix to resume discovery. Previously
disabled entries remain disabled on the same connection. A mapped image
route is paused if either its displayed or its target prefix is paused.

To reserve space when a provider adds models, set `mediaModelAllowlist` in the
Design plugin options. For example, `{"mediaModelAllowlist":{"image-models/wavespeed":["minimax/h3-image/edit","minimax/h3-image/text-to-image"]}}`
syncs only these two direct WaveSpeed models. Each key is a provider prefix
and its value is a nonempty list of relative IDs. The longest prefix wins.
The filter applies to displayed routes after `imageRoutes` replacements.
Other prefixes, relay routes and Magpie's own catalog are unchanged unless
explicitly listed. Remove a prefix to resume full discovery for that provider.
Do not edit the generated adapters/specifications by hand.

Image outputs and authenticated video downloads go through Design's media
executor. No separate generation service is installed. Changing the model
list does not submit generation jobs or incur inference charges.

On Windows the data directory remains `%APPDATA%\@hilo\desktop`.
Moving the Mac app between `/Applications` and `~/Applications` does not
change the native configuration path.
If Design was first launched after installing the plugin, the running companion
creates the shared entry on its next check.
When upgrading from 0.4.1 or an older local package, quit Design and disconnect
the old Agent before updating, then reconnect. Magpie keys its restoration
record by the configuration path, so the old connection must be restored before
switching to the shared entry.

## Native speech models — 0.4.0

The media bridge synchronizes speech models whose catalogue explicitly
advertises `/v1/audio/speech`, plus the LoomVox speech routes for Ming, Qwen3,
OmniVoice, MiMo, Qwen Cloud and Seed Audio when present in Magpie's catalogue.
Requests use Magpie's gateway. Direct LoomVox discovery and a separate manual
audio catalogue are not enabled. Audio expansion belongs in Magpie's source
providers before models are synchronized into Design.

Speech uses Design's native `speech` model type and its binary media executor.
Ming defaults to automatic voice selection and WAV; format, speed and optional
voice description are available without extra setup. Explicit Magpie parameter
schemas override these defaults. Unknown speech routes require a voice unless
their schema provides a default or voice choices. Raw PCM and SSE are not
offered as playable outputs. Reference audio and voice cloning are not mapped.

The bridge does not start LoomVox or download weights. Start LoomVox before
using a local speech model. Music, including Lyria chat audio, requires a
separate streaming adapter and is not imported by this release.

## How it works

Design keeps custom models in the edition's configuration file at
`config.customModels.<id>`:

```json
{
  "protocol": "openai-compatible",
  "providerName": "Magpie",
  "magpieAgent": "minimax-design",
  "baseUrl": "http://127.0.0.1:3425/v1",
  "apiKey": "magpie-minimax-design",
  "models": [{ "id": "...", "contextWindow": 1000000, "maxOutputTokens": 65536, "reasoningLevels": ["low", "high"] }]
}
```

The agent is a switch: Design picks its model in its own UI. Connecting
writes `config.customModels.user-custom-magpie` as one object, so
disconnect restores/removes the whole entry. Its Design-specific key
attributes requests to this agent in Usage.

Models map `id`, `context`, `output` and `efforts` to `id`, `contextWindow`,
`maxOutputTokens` and `reasoningLevels`. The reasoning array is always
present, filtered to `low`, `medium`, `high`, `xhigh`, `max`. Models without
positive integer context/output limits or valid model IDs are omitted.
IDs containing whitespace/control characters or Design's reserved reasoning
prefix are rejected; duplicate IDs keep the first eligible model. If none remain,
connecting fails. Set accurate limits in Magpie when a source lists none.

Design 4.0 permits 50 models per provider. Larger catalogs are split into
additional `user-custom-magpie-N` entries without dropping eligible models.
Magpie refreshes these on catalog changes, restores obsolete entries after
a shrink, and removes/restores all its entries on disconnect.

## Notes

- Quit Design before switching: a running Design writes its in-memory configuration back over the file. Restart Design after a change.
- Design accepts the non-UUID entry id `user-custom-magpie` (verified on 3.0.17).
- See [COMPATIBILITY.md](COMPATIBILITY.md) for verified versions and platforms.

How agent plugins work: [usemagpie.ai/docs/plugins#agents](https://usemagpie.ai/docs/plugins#agents).

See [MANAGEMENT.md](MANAGEMENT.md) for the verified management scope and the
remaining boundaries for rules, memory, speech and music.

## Verification

```sh
node --test packages/minimax-design/minimax-design.test.mjs
bun scripts/check.mjs minimax-design
MAGPIE_BIN=/Applications/magpie.app/Contents/MacOS/magpie \
  MAGPIE_BUN=/path/to/bun \
  MINIMAX_APP="/Applications/MiniMax Design.app" \
  node packages/minimax-design/acceptance.mjs
```

Native acceptance uses isolated homes, the installed app's real gateway
and agent executables, and localhost model/MCP fixtures. It exercises
Library distribution/removal and an agent model → MCP → model round trip.
See [COMPATIBILITY.md](COMPATIBILITY.md) for versions and limits.

The earlier OpenCode MCP fixture did not cover V3's separate connector proxy.
Use `MINIMAX_APP="/Applications/MiniMax Design.app" node
packages/minimax-design/mcp-native.mjs` to verify native proxy registration,
tool discovery/calls, disabled servers and withdrawal with the installed code.
`mcp-loader.mjs` additionally verifies that bundled OpenCode loads the runtime
plugin from global configuration. The runtime has its own package entry so
OpenCode cannot resolve it to the outer Magpie media companion.
