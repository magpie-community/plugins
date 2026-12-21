# magpie-modelscope-videogen

[English](README.md) | [简体中文](README.zh-CN.md)

Bring ModelScope's free and magicube video generation capabilities into [Magpie](https://github.com/MisonL/magpie-plugin-msmoli) (the OpenCode ecosystem). Generate videos from text or images, interpolate between first and last frames, estimate magicube costs, and search for LoRAs and Checkpoints directly in chat.

## Supported models

| Model ID | Input modes | Highlights |
| --- | --- | --- |
| `minimax-h3` | Text-to-video / image-to-video / first-and-last-frame | Default text-to-video model; supports LoRA acceleration (4 steps) and custom sampling steps |
| `ltx-2.3` | Text-to-video / image-to-video / first-and-last-frame | Lightweight and fast, suitable for storyboards and rapid iteration |
| `wan2.2-i2v-a14b` | Image-to-video | Default image-to-video model; supports custom Checkpoint, LoRA, and VAE |
| `wan2.2-ti2v-5b` | Text-to-video / image-to-video | Lightweight WAN 2.2 5B text and image generation |
| `wan2.2-t2v-a14b` | Text-to-video | WAN 2.2 14B text-to-video |
| `wan2.1-flf2v-14b` | First-and-last-frame / image-to-video | Default first-and-last-frame model, suitable for shot transitions |
| `wan2.1-i2v-14b` | Image-to-video | WAN 2.1 14B image-to-video |
| `wan2.1-t2v-14b` | Text-to-video | WAN 2.1 14B text-to-video |
| `wan2.1-t2v-1.3b` | Text-to-video | Fast WAN 2.1 1.3B text-to-video |

For current limits such as resolution, duration, and first/last-frame support, see the runtime response from `videogen_get_models`.

## Why a local service and headless Chrome?

ModelScope AIGC video generation does not currently provide an inference API. Requests and status checks must use a signed-in browser session, and a video often takes several minutes to generate—longer than Magpie's single-tool-call timeout.

The plugin therefore has two cooperating parts:

1. **Local Python service (`magpie-videogen-service`)**: binds to `127.0.0.1:8765` by default, launches headless Chrome only when a job, login, or quote needs it, queues jobs, persists state in SQLite, and downloads results. Idle sessions are reaped automatically.
2. **Magpie plugin (`index.mjs`)**: exposes 15 `videogen_*` tools for generation, status checks, downloads, estimates, account refresh, and LoRA search. A submission immediately returns a job ID, so the conversation is not blocked while generation runs.

Logging in briefly opens a Chrome window for SMS or slider verification. After verification, the window closes and the service returns to headless mode; there is no need to copy cookies manually.

## Quick start in 3 steps

Requirements: Node.js 20+, Python 3.11+, and Chrome or Chromium installed locally.

### Step 1: Install and initialize the local service

```bash
# Clone the repository and install the Python service
git clone https://github.com/tviber/magpie-modelscope-videogen.git
cd magpie-modelscope-videogen
python3 -m venv .venv
source .venv/bin/activate
pip install -e .

# Create an image directory, generate startup instructions, and check the environment
magpie-videogen-service init --media-dir ~/videogen-inputs
magpie-videogen-service doctor
```

After `doctor` passes, start the local service using the environment variables printed by `init`:

```bash
export VIDEOGEN_MEDIA_ROOTS=~/videogen-inputs
magpie-videogen-service
```

### Step 2: Install the plugin in Magpie

```bash
magpie plugin add /path/to/your/local/magpie-modelscope-videogen
# Or install the published package name:
# magpie plugin add magpie-modelscope-videogen
```

### Step 3: Sign in to your ModelScope account

In Magpie settings, open **ModelScope VideoGen** and click **Log in / re-login account**:

1. The plugin opens a Chrome login window.
2. Complete ModelScope's SMS and slider verification.
3. After verification, the window closes and the account status and available magicube balance appear in Magpie.

To add multiple accounts, repeat **Log in / re-login account**. After authentication, the service automatically detects the identity: a new account is saved, while an existing account is refreshed without duplicating it or moving its jobs. **Balanced VideoGen routing** is enabled by default; it prioritizes accounts with more remaining magicubes and shorter queues. Expired accounts can also use **Re-login this account** on their row.

## Using it in chat

Tell Magpie what you want in natural language. For example:

* **Text-to-video**: `Generate a 5-second video with minimax-h3: neon reflections on a rainy Tokyo street, slow dolly-in`
* **Image-to-video / first and last frames**: `Make a 5-second transition video from /Users/me/videogen-inputs/start.png to end.png with wan2.1-flf2v-14b`
* **Estimate before generating**: `Estimate the magicube cost for a 5-second 720p video with wan2.2-i2v-a14b; do not submit it`
* **Use a LoRA**: `Search for a cinematic LoRA compatible with wan2.2-i2v-a14b, then generate from the first frame`
* **Check progress and get the result**: after submission, you receive a `job_id`. Ask Magpie to check its progress or download the result. The download includes the MP4, keyframe previews, and an HTML preview page.

## Frequently asked questions

| Issue | What to check |
| --- | --- |
| Browser not found | Run `magpie-videogen-service doctor` and confirm Google Chrome or Chromium is installed |
| Image is outside the allowed directories | The service only reads files under `VIDEOGEN_MEDIA_ROOTS`; move the image there or set `copy_to_media_root=true` in the call |
| Account expired or balance unavailable | Click **Re-login this account** for an expired row, or **Retry** when only the balance is temporarily unavailable; run `videogen_diagnose` if the issue persists |
| Port conflict or service is not running | Check whether `127.0.0.1:8765` is occupied. Set `VIDEOGEN_SERVICE_PORT` to use another port and point the plugin's `serverUrl` to the same address |
| Existing accounts are missing after an upgrade | The internal provider ID is fixed as `modelscope-wan`; changing the package name does not remove accounts. See the advanced guide if you changed the data directory |

## What this project intentionally does not do

* **No cloud hosting or proxying**: account sessions, image inputs, and generated results stay on your computer and do not pass through a third-party server.
* **No CAPTCHA bypass**: you must complete login verification yourself in the Chrome window.
* **No blind automatic retries after failures**: if the network disconnects during submission (`unknown_submission`), the service pauses the job instead of resubmitting and risking a duplicate charge. Check the job on ModelScope before linking it to an existing task or resubmitting it.

## Advanced documentation and privacy

* Advanced configuration (manual CDP port handoff, multi-account routing, full reference for all 15 tools, `unknown_submission` reconciliation, architecture, and modules): see [ADVANCED.md](ADVANCED.md).
* Local data and privacy: see [PRIVACY.md](PRIVACY.md).
* License: MIT, see [LICENSE](LICENSE).
