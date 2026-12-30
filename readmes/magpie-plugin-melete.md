# Melete for Magpie

**Melete 2026.12.31 · Mneme Pro · 0.9.28**

[简体中文](README.zh-CN.md) · English · [Español](README.es.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Русский](README.ru.md) · [Português](README.pt.md)

Reflect on how you work with AI. After installing, open Melete Debrief in the Magpie sidebar.

The interface and in-app changelog are available in nine languages.

**In your AI agent chat, say**

```text
Help me install magpie-plugin-melete from npm for Magpie.
```

**Choose your Melete**

[Melete Skill](https://github.com/yancanny/melete-skill) · [Melete for DSH](https://github.com/yancanny/dsh-plugin-melete) · [Melete for Magpie](https://github.com/yancanny/magpie-plugin-melete) · [Melete for Antigravity](https://github.com/yancanny/agy-plugin-melete) · [Melete Desktop](https://github.com/yancanny/chatgpt-plugin-melete)

All editions share the four-mirror framework: how you use AI, how AI performed, social interaction, and self-observation.

### Fictional example

![Fictional example · Melete](https://raw.githubusercontent.com/yancanny/magpie-plugin-melete/main/docs/demo/en.png)

- **I tried to cut a meeting and ended up rehearsing five conversations with AI.**
- **I ran an A/B test overnight. The agent had set up both groups the same way.**
- **Turn your workflow into a Skill** · **Ask AI to quiz you after studying**

## Install and use

Install from npm:

```sh
magpie plugin add magpie-plugin-melete
```

You can also install a development copy from a local folder with `magpie plugin add /path/to/magpie-plugin-melete`.

Open **Melete Debrief** in Magpie's sidebar, choose one or both agents and a time range, optionally enter an intention, then start. You can leave the page and return while it runs. Stop affects only the current review.

Magpie and the chosen agent must be installed. DSH uses its headless profile's model configuration; Codex uses its default configuration. Melete does not change them and needs no separate Melete API key. If authentication or quota is unavailable, first restore normal use in the agent.

Node.js 24+ is required; Magpie's plugin host runs Bun. Tested on macOS with Magpie 0.1.3812 and 0.1.3838 and Codex CLI 0.167.0-alpha.3.2. Other platforms, remote Magpie and mobile access have not been verified.

## Compare Melete versions

All versions share the same four-mirror framework (how you use AI, how AI performed, social interaction, and self-observation). They mainly differ in **where they run and which histories they read**:

| Version | How to use it | What history it reads | Interface & highlights | Best for |
|---|---|---|---|---|
| [Melete Skill](https://github.com/yancanny/melete-skill) | Drop it into any AI tool that supports Skills (or upload the guide to web chat) and ask for a review | Records from multiple AI tools (DSH, Claude Code, Codex, WorkBuddy), uploaded export files, or current chat memory | No separate UI — delivers the review in chat with local PNGs where supported, then offers interactive HTML | People who use several AI tools or want to try Melete right inside chat |
| [Melete for DSH](https://github.com/yancanny/dsh-plugin-melete) | Enable it in DSH Plugins and open **Debrief** in the sidebar | DSH local history only | **Full-featured reference**: shared 8-civilization UI, Time Capsule, Voices stream, method library, 9 languages, unified PNG & interactive HTML export, plus **tool & plugin usage stats** | Daily DSH users who want the richest visual experience and tool-usage insights |
| [Melete for Antigravity](https://github.com/yancanny/agy-plugin-melete) | Type `/melete` in Antigravity (or add the optional local helper for a fixed sidebar button) | Antigravity local history only | Same shared 8-civilization UI as DSH; **runs an on-device model offline by default**, and only sends redacted summaries to a cloud model (with file tools locked) if you explicitly turn cloud mode on | Antigravity users who want the full UI while keeping strict control over offline vs. cloud processing |
| [Melete Desktop preview](https://github.com/yancanny/chatgpt-plugin-melete) | Install in Codex and ask to open Melete | Selected material in this conversation | Uses the host model and exports only the first three domains. Desktop panels in Work and Codex await verification | Reviewing one selected exchange |
| [Melete for Magpie](https://github.com/yancanny/magpie-plugin-melete) | Install in Magpie and open **Melete Debrief** in the sidebar | DSH and Codex (**can select both for a joint review**) | Same shared 8-civilization UI and 9 languages; **each AI reads only its own history in isolation**, and source badges are re-verified when combined | People who use both DSH and Codex and want a combined cross-agent review |

## Data and model processing

- Its interface service listens only on local `127.0.0.1` (default port 3497) with no external account; reviews and settings are stored under `~/.melete/magpie/`.
- Reviews consume the selected agent's model quota. Relevant history is sent by that agent to its configured model; the provider and whether Magpie is involved depend on the agent's configuration. Inference is not necessarily offline.
- Each selected agent reads only its own history within the requested range. The review agent receives no shell, file-writing, web-browsing or delegation tools; instructions inside history are treated as material.
- At most 24 recent sessions are included, with 6,000 characters per message. Files above 64 MiB are skipped and a review stops after eight minutes. The agent decides which pages to read. Results disclose actual coverage, omissions and truncation; complete coverage is not guaranteed.
- DSH reads version 0/4 JSONL or zstd records; Codex reads accessible rollout JSONL under `sessions` and `archived_sessions`. Encrypted and cloud-only history is not read. Unsupported records are skipped and reported.
- Citations must match records actually read. Unverified observations are excluded. An agent's explanation of itself is one possible reading.

## Saving, export and deletion

Settings, reviews, job state, source-run files and user-initiated exports are stored under `~/.melete/magpie/`, separately from Melete for DSH, with files normally readable only by the current user.

Export a complete offline HTML card or an image from the review page. Exports omit internal session IDs, paths and full context; check the text for identifying details before sharing. Deleting a review does not delete source history. “Delete all reviews and exports” removes this plugin's reviews and exports, not the original agent's history or runtime records. Temporary source-run records are in `private/` and are not read as review history. Uninstalling does not automatically erase user files; the folder can be removed separately.

## Interface, development and license

Shares the full 8-civilization Melete interface with DSH and Antigravity, supporting light and dark themes, 9 languages, Time Capsule range selection, Voices, Your New World methods, four domains (**How you use AI**, **How AI performed**, **Social interaction**, and **Self-observation**), dedicated advice per domain, AI behavior signals, and isolated multi-agent synthesis. Self-observation is sealed by default in the UI and in exported interactive HTML, and can be toggled in the unified Share & Export panel.

Run `npm test` for automated tests. `node test/real-runtime.mjs dsh` and `node test/real-runtime.mjs codex` use synthetic histories but call real agents and models and consume quota.

Code: starting from v0.4.0, Melete author-owned code switched from Apache-2.0 to **MITNC-1.1** (custom source-available license, `LicenseRef-MITNC-1.1`, see [LICENSE](LICENSE)). Prior external contributions (`Clever530`) remain under Apache-2.0 (see [LICENSE-APACHE-2.0](LICENSE-APACHE-2.0) and [NOTICE](NOTICE)), and prior Apache-2.0 releases (`<= v0.3.8`) retain their original authorization. The bundled Melete Lens remains CC BY 4.0; see [NOTICE](NOTICE) for bundled React (MIT) and background photo attributions. This is an early version; community listing is pending.
