# Colab — open-weight models on your Google Colab runtime

Magpie provider `colab`. It signs in with **official
[`google-colab-cli`](https://github.com/googlecolab/google-colab-cli)**, starts or
attaches a Colab runtime, and talks to a **localhost-only** OpenAI-compatible
`/v1` endpoint tunneled from an inference engine on that runtime (llama.cpp,
vLLM, Ollama, or an already-running [colabinet](https://github.com/cdownsimon/colabinet) /
[ColabHive](https://github.com/hexwander/colabhive)-style server).

This is **open-weight models on a runtime you provision**. It is not a
Gemini / Antigravity reverse-engineered path.

## One stack (pinned)

There is one credential and runtime stack:

1. **Runtime CLI:** official `google-colab-cli` (`colab new`, `sessions`, `exec`,
   `ssh`, `usage`, `stop`). Magpie does not vendor colab-ext, colab-api-multi,
   colabinet or ColabHive.
2. **Auth:** Application Default Credentials, the official CLI’s `--auth adc`
   path. Login wraps `gcloud auth application-default login` with Colab’s
   documented scopes (`openid`, `cloud-platform`, `userinfo.email`,
   `colaboratory`). Magpie does not ship a second OAuth client.
3. **Multi-account:** colab-ext / colab-api-multi **style isolation** — a named
   profile with its own ADC and `--config` directory. Magpie owns those
   directories. Official `colab` is single-login; two Magpie accounts must not
   share ADC/token files, so each account is one profile.

[colab-ext](https://github.com/deluxebear/colab-dfs-ext) and
[colab-api-multi](https://github.com/Sunwood-ai-labs/colab-api-multi) are the
patterns this isolation follows. They are optional on the machine; Magpie does
not require them. If colab-ext is installed, `COLAB_ACCOUNT` is set to the
profile name so it does not mix accounts either.

## Account → profile mapping

One Magpie account = one Colab profile name. Each profile is:

```
<config>/magpie-colab/profiles/<slug>/
  gcloud/     CLOUDSDK_CONFIG  (application_default_credentials.json)
  colab-cli/  --config sessions.json
```

`<config>` is `$XDG_CONFIG_HOME`, else `~/.config`. A machine-wide
`CLOUDSDK_CONFIG` or `GOOGLE_APPLICATION_CREDENTIALS` is not inherited; the
subprocess only sees this profile’s paths. Two profile names therefore cannot
share an ADC file.

Sign in again with a **different** profile name to add a second Google account.

## Install and sign in

```bash
uv tool install google-colab-cli   # Linux / macOS; see Platform
# Google Cloud CLI (gcloud) on PATH — ADC login
magpie plugin add @magpie-community/opencode-colab-auth
magpie plugin login colab
```

Two methods:

- **Google Colab CLI (isolated ADC profile)** — Magpie opens Google’s consent
  URL, you paste the code, gcloud writes ADC under that profile, then Magpie
  runs `colab --auth adc`.
- **Attach a local OpenAI-compatible /v1** — for a gateway you already started
  (colabinet, ColabHive, Ollama, vLLM). The URL must be `127.0.0.1` /
  `localhost`; a public bind is refused.

## CLI dependencies

| Tool | Why |
|---|---|
| [`google-colab-cli`](https://github.com/googlecolab/google-colab-cli) | Provision and drive the runtime (`colab new` / `sessions` / `exec` / `ssh`) |
| Google Cloud CLI (`gcloud`) | Per-profile ADC login (`--auth adc`) |
| `ssh` client and an Ed25519 key | Localhost tunnel (`colab ssh --proxy-mode`). Colab rejects RSA keys. |
| `uv` (recommended) | Installing the official Colab CLI |

Override binaries with `MAGPIE_COLAB_BIN` and `MAGPIE_GCLOUD_BIN` if they are
not on `PATH`.

## Session lifecycle

Each preset has its own runtime, `magpie-<profile>-<preset>`
(`magpie-<profile>-t4-small` on a T4, `magpie-<profile>-l4-mid` on an L4). On
the first chat for a preset (and when its local endpoint is down):

1. Attach the runtime if `colab sessions` lists it, else create it
   (`colab new -s magpie-<profile>-<preset> --gpu T4|L4`). Requests that
   arrive while it comes up wait for that one runtime; they never start a
   second.
2. Probe `127.0.0.1:18080/v1` on the VM. A stock Colab image has no engine, so
   Magpie **installs** one (see [What the runtime downloads](#what-the-runtime-downloads))
   and starts it **bound to 127.0.0.1 only**. Colab's own image services occupy
   8080, so the engine uses 18080. The install log comes back
   through `colab exec`.
3. Open an SSH tunnel and wait until local `127.0.0.1:<port>/v1/models` answers
   (the Colab proxy takes a few seconds). A live tunnel is reused. If any step
   fails, Magpie runs `colab stop` on a runtime that this attempt created.
4. Stream `/v1/chat/completions` through Magpie (`@ai-sdk/openai-compatible`).

A runtime is stopped (`colab stop`) after **15 minutes** with no requests.
The idle time counts from the last request, and the install and download in
step 2 do not count as idle. The next request after the stop brings up a new
runtime. Set `idleStopMinutes: 0` in the provider options (or
`MAGPIE_COLAB_IDLE_MINUTES=0`) to leave runtimes up. Idle stop does not depend
on the Magpie process staying alive: a small detached watcher reads the deadline
in `<profile>/runtimes/<session>.json` and runs `colab stop`, so the runtime
stops even if Magpie exits or the request is killed. Attached local gateways
are never auto-stopped.

## Models

The list follows the **session**, not models.dev. Asking for a preset selects
its runtime, its GPU and the GGUF Magpie loads (`llama_cpp.server --model`
needs a file, not a Hugging Face repo id):

- `t4-small` — T4, `Qwen/Qwen2.5-1.5B-Instruct-GGUF` file
  `qwen2.5-1.5b-instruct-q4_k_m.gguf`
- `l4-mid` — L4, `Qwen/Qwen2.5-7B-Instruct-GGUF` shard
  `qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf` (and its `00002` sibling)
- `session-current` — the runtime of the profile's last request (`t4-small`
  when there is none yet)
- plus every id the live endpoint currently reports, served by that same
  runtime

## What the runtime downloads

A new runtime has none of llama.cpp, vLLM or Ollama. `lib/bootstrap.py`
therefore installs, from the VM, only:

| What | From |
|---|---|
| `llama-cpp-python[server]`, a prebuilt wheel only (`--only-binary=llama-cpp-python`) | [abetlen's wheel index](https://abetlen.github.io/llama-cpp-python/whl/cu130): `cu130` / `cu125` on CUDA 13, `cu125` / `cu124` / `cu122` on CUDA 12, `cpu` on a runtime with no GPU |
| The server extra's packages (`uvicorn`, `fastapi`, `sse-starlette`, `starlette-context`, `pydantic-settings`, `PyYAML`) that the image lacks | [PyPI](https://pypi.org/) |
| `huggingface-hub`, if the image lacks it | [PyPI](https://pypi.org/) |
| Preset GGUF weights | Hugging Face: [Qwen/Qwen2.5-1.5B-Instruct-GGUF](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF) and [Qwen/Qwen2.5-7B-Instruct-GGUF](https://huggingface.co/Qwen/Qwen2.5-7B-Instruct-GGUF) |

PyPI has only source tarballs of `llama-cpp-python`. Magpie never builds one:
a build would compile a CPU-only llama.cpp on a billed GPU. When no index has a
wheel, the bootstrap fails and Magpie stops the runtime that it created.

If `ollama` is already on the VM, Magpie starts `ollama serve` with
`OLLAMA_HOST=127.0.0.1:18080` so it matches the tunnel, not Ollama's default
11434. Magpie does not fetch GitHub release binaries of llama.cpp; the
prebuilt wheel is the install path.

## Platform

Official `google-colab-cli` supports **Linux and macOS only**. Windows is out of
v1 (a thin wrapper is not enough: the CLI itself does not run there). You can
still **attach** a localhost `/v1` if some other machine tunnels it to this one.

## Compute units and Colab Terms of Service

Creating a runtime spends **Colab compute units**. Free-tier GPUs 503, paid
SSH often needs a positive CU balance, and sessions die. Magpie surfaces those
as typed errors (503 quota, 409 runtime gone) so group routing can fail over
instead of hanging.

**Defaults that keep this closer to Colab’s intended use:**

- Inference listens on **127.0.0.1 only**. Magpie refuses a non-loopback base
  URL and will not send the account’s requests off loopback.
- Idle-stop is on unless you turn it off.
- Magpie does not claim that pooling several Google accounts into a cluster is
  ToS-compliant. Multi-account here is “two Magpie rows, two ADC directories.”
  Policy is yours.

Read Colab’s [Terms of Service](https://research.google.com/colaboratory/tos_v6.html).
You are responsible for CU spend, each model’s licence, and how you use the
runtime.

## Out of v1

A ColabHive-style console, fine-tuning / ComfyUI / DriveFS, Windows-first
support, and packing third-party credential code into this repo.

## What it keeps where

- **ADC:** `<config>/magpie-colab/profiles/<slug>/gcloud/` — never
  `~/.config/gcloud`, never a shared `CLOUDSDK_CONFIG`.
- **Colab sessions:** `<config>/magpie-colab/profiles/<slug>/colab-cli/sessions.json`.
- **No Google passwords.** Tokens stay in ADC files gcloud writes.

## Disclaimer

Independent community plugin, not affiliated with Google. It uses the official
Colab CLI against **your** runtime to serve **open-weight** models. It does not
call Gemini or Antigravity APIs.
