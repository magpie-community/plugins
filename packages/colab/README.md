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

On the first chat (and when the local endpoint is down):

1. Create or attach `magpie-<profile>` (`colab sessions` / `colab new --gpu T4|L4|…`).
2. Probe `127.0.0.1:8080/v1` on the VM; if nothing is there, start llama.cpp,
   vLLM or Ollama **bound to 127.0.0.1 only**.
3. Open an SSH tunnel: local `127.0.0.1:<port>` → remote `127.0.0.1:8080`.
4. Stream `/v1/chat/completions` through Magpie (`@ai-sdk/openai-compatible`).

An idle runtime is stopped after **15 minutes** with no requests (`colab stop`).
Set `idleStopMinutes: 0` in the provider options (or
`MAGPIE_COLAB_IDLE_MINUTES=0`) to leave it up. Attached local gateways are never
auto-stopped.

## Models

The list follows the **session**, not models.dev:

- `session-current` — whatever the local `/v1/models` already serves
- `t4-small` — small GGUF preset aimed at a free-tier T4
- `l4-mid` — mid-size GGUF preset aimed at L4
- plus every id the live endpoint currently reports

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
