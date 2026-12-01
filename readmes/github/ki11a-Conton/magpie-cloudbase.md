# @ki11a-conton/opencode-cloudbase-auth

A magpie provider plugin for a **CloudBase gateway you host yourself** — an
OpenAI-compatible endpoint on WeChat CloudBase (微信云开发).

The models this front ends cannot be called directly: the vendor answers
`403 AI_CHANNEL_NOT_ALLOWED` unless the request is signed by a cloud function.
So this plugin points at a cloud function that re-exposes them in the Chat
Completions dialect, rather than at a vendor API.

**This package does not include that gateway.** Deploy it first, then install
this plugin.

## What it adds over `magpie provider add`

| | plain provider | this plugin |
|---|---|---|
| model list | fetched, empty if `/v1/models` hiccups | the five models are declared, so the picker survives |
| prompt sanitizing | none | agent identity is scrubbed **on your machine, before upload** |
| usage | none | the gateway's daily counters as native quota windows |
| body size | hits the entry's small text cap | sent as `application/octet-stream`, which takes the larger channel |

## Install

**One click, from inside magpie.** The plugin logs you in, deploys the gateway
to your own environment, and takes the key itself — you never copy a key by hand.

```sh
magpie plugin add github:ki11a-Conton/magpie-cloudbase
magpie plugin login cloudbase      # pick 「用 CloudBase 账号登录」
```

What happens on that sign-in:

1. if there is no CloudBase CLI, one is downloaded into magpie's config folder
   (about 20 MB, once);
2. a browser authorization page opens (device code — the link and code are also
   printed, so a headless machine works);
3. your environments are listed; the plugin looks for an existing `ai-gateway`
   and reuses it if found;
4. otherwise it deploys the bundled gateway with a **fresh key minted on this
   machine** (first run takes 1–2 minutes);
5. the gateway URL and key are stored in magpie and a request is sent to prove
   the chain works.

Re-running is safe: an existing gateway is reused, and a deploy always carries
every key already in the function — a deploy never revokes the others.

> Keys are per machine and per environment. Nothing is shared between users,
> nothing is committed, and the plugin prints only a fingerprint.

### Manual sign-in

If you already have a gateway and a key — your own, or one someone gave you —
choose 「手动填密钥」 instead and paste both.

```sh
magpie plugin options cloudbase '{"baseURL":"https://<env>-<n>.ap-shanghai.app.tcloudbase.com/ai/v1"}'
magpie plugin login cloudbase
```

**The URL must include `/v1`.** magpie appends only the API path
(`/chat/completions`) and never adds `/v1` itself; the gateway serves everything
under `/ai/v1`, so a base without it answers 404. `…/ai` and `…/ai/v1` both work
— the plugin inserts the missing segment — but `/ai/v1` is the documented form.

### Scripted setup (CI, or no magpie yet)

`node setup/setup.mjs` does the same work from a terminal, with `--dry-run` to
preview and `--env <id>` to skip the prompt.

### Why a cloud function

The growth-plan models answer `403 AI_CHANNEL_NOT_ALLOWED` to a bare HTTP call.
Only a request signed from inside a cloud function is in the vendor's
allowed-source list, which is what keeps the call on the free quota rather than
your paid package. The cloud function is what makes that happen; the plugin just
talks to it.

### If you would rather do it by hand

```sh
magpie plugin add github:ki11a-Conton/magpie-cloudbase
magpie plugin options cloudbase '{"baseURL":"https://<env>-<n>.ap-shanghai.app.tcloudbase.com/ai/v1"}'
magpie plugin login cloudbase
```

**The URL must include `/v1`.** magpie appends only the API path
(`/chat/completions`) and never adds `/v1` itself; the gateway serves everything
under `/ai/v1`, so a base without it answers 404. `…/ai` and `…/ai/v1` both work
— the plugin inserts the missing segment — but `/ai/v1` is the documented form.

## Models

```text
cloudbase/hy4
cloudbase/hy3
cloudbase/hy4-preview
cloudbase/deepseek-v4.1-flash
cloudbase/deepseek-v4.1-flash-1017
```

`hy4`, `hy4-preview` and `deepseek-v4.1-flash` emit `reasoning_content` before
`content`. With a small `max_tokens` the whole budget can land in the reasoning
and the visible text comes back empty — give thinking models room.

Image models are deliberately excluded: magpie's model picker is for text.

## Options

Set with `magpie plugin options cloudbase '<json>'`. All optional.

| Option | Default | Meaning |
|---|---|---|
| `baseURL` | asked at sign-in | gateway URL including `/ai/v1`; skips the sign-in prompt when set |
| `sanitize` | `true` | scrub agent identity before the body leaves |
| `sanitizeWith` | `agent` | replacement text |
| `sanitizeTerms` | `[]` | extra terms to scrub, e.g. `["MyInternalTool"]` |
| `maxConcurrency` | `4` | simultaneous requests to this provider |

## Sanitizing

Runs in the plugin, not in the gateway. The gateway lives inside the vendor's
cloud, so scrubbing there would mean the text already landed — and possibly in
the function's invocation log — before being rewritten.

| Where | Matching | Example |
|---|---|---|
| `system` message | whole list, case-insensitive | `You are Codex` → `You are agent` |
| `user` / `assistant` | whole list, **case-sensitive** | `Cursor` is replaced; `cursor` (a database cursor) is kept |
| `tools[].description` | whole list, case-insensitive | `Codex shell tool` → `agent shell tool` |
| `tools[].name` | **never** | tool-call round trips depend on it |
| compaction summaries | treated as `system` | product names in a summary are scrubbed too |

Case sensitivity is deliberate: `Cursor` is a product and `cursor` is a database
cursor; `Codex` is a product and `codex` is a manuscript. Replacing both would
corrupt ordinary conversation — worse than missing one.

The word lists are in [sanitize.mjs](sanitize.mjs): `STRICT_TERMS` for
multi-word and brand-only names, `AMBIGUOUS_TERMS` for single words that also
carry an everyday meaning.

Scrubbing changes the text, not the vendor's source or usage accounting. Follow
the terms that apply to your own gateway and resource pack.

## Repository layout

```text
magpie-cloudbase/
├── index.mjs              # the plugin: config / auth / provider hooks
├── sanitize.mjs           # what is scrubbed from outgoing bodies
├── index.test.mjs         # 14 cases, no network
├── setup/
│   ├── setup.mjs          # one command: deploy the gateway, configure magpie
│   ├── cloudbaserc.example.json
│   └── cloudfunctions/ai-gateway/
│       ├── index.js       # the gateway itself (OpenAI dialect over CloudBase AI)
│       ├── package.json
│       └── config.example.json
├── icon.svg
├── registry.json
├── CHANGELOG.md
├── LICENSE
└── README.md
```

The gateway is bundled here only so `setup.mjs` can deploy it. The plugin itself
never imports it.

## Development

```sh
bun test                      # 14 assertions, no network
node <skill>/scripts/check-plugin.mjs . --load
node <skill>/scripts/sandbox.mjs create dev
node <skill>/scripts/sandbox.mjs install dev .
node <skill>/scripts/sandbox.mjs list dev
```

magpie does not hot-reload a package's new files: reinstall and restart it
before testing behaviour.

## License

MIT
