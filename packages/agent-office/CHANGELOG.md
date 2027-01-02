# Changelog

## 0.3.30 · 2027-01-03

### Performance

- **The page wakes the computer less often while nobody uses it.** It kept two timers, one that looks every half second whether the page is open and one that brings it up to date every second and a half. Now one timer does both. The page comes alive as soon after you open it as before.

  | Wakeups of the plugin process in a minute, nobody using magpie | 0.3.29 | 0.3.30 | Change |
  | --- | --- | --- | --- |
  | This page alone | 284 | 207 | **−27%** |
  | With 15 other plugins | 300 | 225 | **−25%** |

  Memory and CPU time of the plugin process show no clear change.

## 0.3.29 · 2027-01-02

### Performance

- **Long conversations no longer go through the plugin process twice.** The page follows each request through a hook that reads only the newest message and the list of tools, yet magpie handed it the whole conversation before the request went out, and all of it again after the answer. The page now says what it reads (`"hooksRead": "last"`), and a magpie that knows this sends it just that.

  | Eight requests of 4 MB at once, this page alone | 0.3.28 on magpie v0.1.8268 | 0.3.29 on magpie v0.1.8285 |
  | --- | --- | --- |
  | Plugin process, highest memory | 179 MB | **64 MB** |
  | Plugin process, CPU time for 24 requests | 292 ms | **96 ms** |

Needs magpie v0.1.8285 or newer. With an older one the page works as before.

## 0.3.28 · 2027-01-02

### Performance

- **An update no longer makes the page read every conversation of the last two days again.** What was read is kept between starts, but it was thrown away whenever the plugin's version changed. Now it is thrown away only when the code that reads the conversations changes. With 40 conversations of 1.9 GB together, the first start after an update:

  | | 0.3.27 | 0.3.28 | Change |
  | --- | --- | --- | --- |
  | CPU time | 2.7 s | 0.16 s | **−94%** |
  | Longest time the other plugins had to wait | 2.4 s | 0.04 s | **−99%** |
  | Highest memory | 78 MB | 45 MB | **−42%** |

- **Long conversations are read a part at a time, so the other plugins can answer in between.** All plugins run in one process, and the page held it until everything was read. On the very first start, with nothing kept yet, the longest wait went from 2.4 s to 0.04 s. In exchange the page shows all 40 conversations after 3.7 s instead of 2.4 s. The CPU time and the memory of that first reading are as they were.
- **A start that is cut short keeps what it had read** and goes on from there the next time.

Measured with made-up conversations on an Apple M4 Pro, the middle of three runs each.

## 0.3.27 · 2026-12-31

### Fixes

- **A conversation with thousands of blanks in a request no longer holds the page's readers for seconds.** The pattern that takes the request's text out of its tags went over the blanks again and again.

## 0.3.26 · 2026-12-30

### Performance

- **A long Antigravity history no longer costs a CPU core every five minutes.** Each full walk listed every folder of every conversation to find the one transcript inside. Antigravity, Cursor and Claude Code's subagents keep their files under a folder of a known name, so the walk now goes straight to it. With nobody watching the page, the five-minute look keeps the listings it has instead of walking everything again; the first look after the page opens walks in full, so an old conversation that went on still shows at once ([#3131](https://github.com/magpie-community/plugins/issues/3131)).

### Fixes

- **On Windows the reading positions are kept in the user's own `.cache\agent-office`.** With no HOME set they landed in a `.cache` folder wherever the plugin host was started. The first start after the update reads the last two days once more; the old folder can be deleted.

## 0.3.24 · 2026-12-30

### Fixes

- **The page loads live.js from one address, not a new one every second.** A page kept visible for hours stopped refreshing, and WebView2 had a compiled code-cache entry for every script URL it had run: 30,040 of them in 8 h 22 min, about 60 a minute ([#3032](https://github.com/magpie-community/plugins/issues/3032)). The look every second still happens, with the address `live.js`; both hosts answer it with `no-cache` (magpie revalidates by Last-Modified) or `no-store` (the CLI server), so a changed file is still read within the second, and the code cache holds one entry instead of one a second.

## 0.3.22 · 2026-12-21

### Performance

- **A new plugin host reads on from where the last one stopped.** Each time magpie started, updated or recycled its plugin host, the office read every session file of the last two days again from its first byte. On a test Mac with long Claude Code and Codex sessions that was 25.5 GB of JSONL, 38 s of CPU and an 836 MB peak at every start. The host now keeps a checkpoint per session file of 1 MB or more (where it read to, the reader's state, and the file's identity and edge bytes) in `~/.cache/agent-office/checkpoints.bin`, and a new host reads on from there. A file that was replaced, rewritten or cut short, a checkpoint from another plugin version, or one that can't be read is ignored, and that file is read from the start as before.
- **A long Claude session holds far less.** The usage counted per Claude response was kept for every response of the session (hundreds of thousands in a long one); only the latest 256 are kept now, which is all a response's blocks need.

| Plugin host at magpie's start, a test Mac | Before (0.3.21) | After (0.3.22) |
| --- | --- | --- |
| Session bytes read | 25.5 GB | 2.7 MB |
| CPU | 37.7 s | 0.46 s |
| Peak memory (RSS) | 836 MB | 118 MB |
| Memory 90 s after start (footprint) | 155 MB | 46 MB |

The first start after the update has no checkpoint yet: it reads everything once (peak 442 MB, down from 836 MB) and writes it.

## 0.3.17 · 2026-12-15

### Fixed

- **Slow WorkBuddy / CodeBuddy / Qoder desktop tasks no longer flip to Stopped after 10 seconds.** Desktop and IDE runs write transcripts under `projects/` without creating a per-session `<pid>.json` under `sessions/`. Previously, any stale `<pid>.json` left behind by an earlier CLI run made the scanner treat every other quiet mid-turn session (e.g. a slow local model thinking for more than 10 seconds) as aborted. Those sources now only mark a session aborted when a process file for that specific session has a dead PID or disappears, while Claude Code keeps its strict check. Reported by [@shaliuxin](https://github.com/shaliuxin) ([#2444](https://github.com/magpie-community/plugins/issues/2444)).

## 0.3.15 · 2026-12-13

### Fixed

- **The list keeps finished tasks.** "Leave the office after" (6 hours unless set) took a finished agent out of the list as well as the office, so a task finished this morning or yesterday was gone from both, although the plugin reads the last two days. The list now shows every session the plugin read, finished ones included; the office still lets them leave after the set time. Reported by [@shaliuxin](https://github.com/shaliuxin) ([#2444](https://github.com/magpie-community/plugins/issues/2444)).
- **WorkBuddy AI's tasks show.** The overseas build keeps its sessions in `~/.workbuddy-ai`, which was not read; its tasks now show beside WorkBuddy's ([#2452](https://github.com/magpie-community/plugins/issues/2452)).

## 0.3.14 · 2026-12-13

### Fixed

- **WorkBuddy and CodeBuddy show what they are doing.** Their session files keep Claude Code's folders and title records but write each message and tool call as an OpenAI Agents item (`message`, `reasoning`, `function_call`, `function_call_result`), which the Claude reader passed over, so every WorkBuddy task read as done while it ran. Now a task that is thinking, running a tool, finished, stopped or failed shows as such, with the prompt from `<user_query>`, the model, the running tool's line and today's tokens. Reported by [@shaliuxin](https://github.com/shaliuxin) ([#2444](https://github.com/magpie-community/plugins/issues/2444)).

## 0.3.13 · 2026-12-12

### Fixed

- **Antigravity CLI (`agy`)**: a completed turn with an empty final reply no longer leaves the desk stuck on thinking. Thinking-only steps, pending tools, and terminal errors still retain their state.

## 0.3.12 · 2026-12-12

### Fixed

- **Copy resume command copies.** In a magpie whose page bridge has `magpie.copy`, the click puts the command on the clipboard through magpie and the button says "Copied" for a moment. In an older magpie, or when the clipboard refuses it, the command is shown selected in the button's place and stays until the panel closes; before, the page's refresh each second took it away at once and nothing was copied. Reported by enocxzlw on X ([@cxzlw](https://github.com/cxzlw)).
- The code scrolling on a busy worker's desk monitor stays on its screen in the ISO and 2D views; its longest line ran out past the monitor's edge. Reported by enocxzlw on X ([@cxzlw](https://github.com/cxzlw)).

## 0.3.11 · 2026-12-12

### Added

- **Workers go where the work is.** A worker running a shell command walks to the terminal, one reading or searching files to the bookshelf, one fetching or searching the web to the globe; thinking happens at the whiteboard and a reply goes out at the outbox. Editing, writing and tools with no place of their own stay at the worker's own desk, which is kept for it while it is away. Waiting for you, done and error are where they were. Tool names are sorted for every agent the office reads: Claude Code, Codex (`shell`, `exec_command`, `apply_patch`), Gemini CLI and Qwen Code, Copilot CLI, Kimi Code, Pi and omp, agy, Cursor, Grok Build's titles, and `mcp__` tools.
- Every scene has the five stations: the 3D office and its ten themes (a terminal bank, a globe and an outbox in each theme's materials, the bookshelf moved to the west wall, and a chalkboard, map, parchment, cork or glass board where a theme had no whiteboard), and the ISO and 2D views (a terminal and an outbox with signs in all nine languages, and a globe on the hologram table).
- A worker between two tool calls doesn't run back and forth: a move from one station to another waits until the new activity has held for 1.5 s. With reduced motion on, workers don't walk: in ISO and 2D they fade out and back in at the new spot, in 3D they leave and reappear there after a short cut.

## 0.3.10 · 2026-12-08

### Added

- **Antigravity CLI (`agy`)**: reads `~/.gemini/antigravity-cli/brain/*/.system_generated/logs/transcript.jsonl` (with `AGY_APP_DATA_DIR` / `AGY_HOME` overrides) and cached read-only `conversation_summaries.db` metadata for session titles, workspace `cwd`, subagent lineage, and `agy --resume` commands.

### Fixed

- **`omp` sessions**: recognizes top-level `type: "title"` headers (ignoring empty titles), `session.parentSession` subagent lineage, `message.usage` token/context counts, and depth-2 subagent transcripts while ignoring auxiliary `changes.jsonl` files.
- **agy / omp usage**: daily token counts leave cache reads out, matching the other readers; context still includes them. An agy retry error is cleared when a later planner step lands, and a terminal error stays. `conversation_summaries.db` stays readable after agy exits, and still sees WAL updates while agy is running.
- **Smooth overhead name tags**: removes walking footstep bobbing from 3D tag anchors, caches measured tag dimensions instead of unhiding/reflowing every frame, replaces unstable screen-Y tie-breaking with stable list order, adds continuous obstacle-edge clearance and hysteresis to `layoutTags`, and damps `translate3d` positioning to eliminate flickering and slot jumping when workers cross.

## 0.3.9 · 2026-11-30

### Fixed

- With the office closed, which is most of the time, the session files are read once in five minutes instead of every 1.5 s. The host tells an open page from the moment the page reads `live.js`, which moves the file's access time, so an opened office is current within a second or so of its first load. A page you have left for another of magpie's pages stops loading and drawing until you come back, so the host goes quiet too. A disk that keeps no access times (an HFS+ drive, a noatime mount) reads every 1.5 s as before.

## 0.3.8 · 2026-11-30

### Fixed

- Finding the terminal each session runs in no longer runs `ps` over every process each 10 s. On a Mac with 1,500 processes one run is 0.1 to 0.35 s of CPU. It now runs when a session starts, ends or gets another process, and otherwise once a minute. A jump still looks afresh.

## 0.3.7 · 2026-11-30

### Fixed

- The office no longer lists every session folder and stats every session file each 1.5 s. On a machine with months of Claude Code and Codex history that was thousands of folders and tens of thousands of files a tick, about 4% of a CPU core with nothing open. Between full walks, every 30 s, an unchanged folder keeps its listing and a file older than two days is not looked at again, so a new session still shows at once and a resumed old one within 30 s. plugins.json is parsed again only when it changes.

## 0.3.5 · 2026-11-10

### Added

- Cursor shows in the office: its editor's agent chats as "Cursor" and cursor-agent's as "Cursor CLI", read from `~/.cursor/projects/*/agent-transcripts` (`CURSOR_DATA_DIR`, and cursor-agent's `chats/*/*/meta.json` under `CURSOR_CONFIG_DIR`). What was asked, the tools it calls and its answer show; Cursor's requests go to Cursor's servers, so there are no token counts. The editor writes no end-of-turn line, so its chat counts as done 30 seconds after its last answer. Asked by WaiooT on X.

## 0.3.4 · 2026-11-06

### Fixed

- Settings' Language, Scene and Quality pickers are read with their value ("Scene, Office"), wheeling past the end of a picker's list no longer closes it, and a picker opened from the keyboard near the foot of Settings stays open. The page's scrollbars are magpie's thin rounded thumb. By frederick-wang (#778, #773).

## 0.3.3 · 2026-11-06

### Changed

- Settings' Language, Scene and Quality pickers are in-page menus instead of native `<select>`s: they open below the button, or above it when there is less room, stay inside the window, and work with the arrow keys, Home, End, Enter, Space, Tab and Escape (Escape closes the picker before Settings). The saved options are the same. By frederick-wang (#771, #744).

## 0.3.2 · 2026-11-05

### Added

- Settings has a switch, "Include agents from other computers and gateway keys", for `remote`. It stays off by default. While it is off, an empty office that had such requests says they were ignored because the switch is off, in all nine languages. By frederick-wang, from QingJ01/magpie-agent-office#5 (#741).

### Changed

- The Settings button's chevron is drawn as an SVG that sits on the label's centre line and turns over while the menu is open; the Language, Scene and Quality pickers draw the same chevron. By frederick-wang (#740).

### Fixed

- The page's asset stamps match their files again. Since 0.3.0 four of them were stale, so a same-version cache could pair the new page with an old model.js, scene.js, scene3d.js or app.js.

## 0.3.1 · 2026-11-03

### Fixed

- README says eleven scenes, and lists the five new ones in its 3D feature line.

## 0.3.0 · 2026-11-02

### Added

- Library, cyberlab, greenhouse, arctic and rainy night scenes with themed 3D decorations.

## 0.2.4 · 2026-11-01

### Fixed

- A `jumpRequest.at` ahead of the clock no longer blocks every later jump. A request is acted on only from 15 s old to 5 s ahead; one stamped further ahead is set aside and remembered, so it never fires when the clock gets there. A `last-jump.json` time ahead of now — written by 0.2.3 for such a request, or after the clock stepped back — now blocks only that same request, and every other click jumps; the file is rewritten at the next request. A request already handled is still never replayed across restarts (#583).

## 0.2.3 · 2026-11-01

### Added

- Jump directly to the live macOS terminal tab, multiplexer pane or desktop app window running a session (`lib/jump.mjs`), with single-click panel buttons, multi-host selector when a multiplexer session (`herdr` / `tmux`) is attached in multiple terminals, and double-click on workers, name tags, list rows or side-rail rows (#552).

## 0.2.2 · 2026-11-01

### Fixed

- A Grok `usage.json` or `summary.json` rewritten at the same size within one file-system timestamp tick is read again. On Linux a write is stamped with the coarse kernel clock, so such a rewrite kept size, mtime and ctime, and the old token count stood. A sidecar stamped within the last 2.5 s now also carries a digest of its bytes, and its inode is part of its revision (#580).

## 0.2.1 · 2026-10-31

### Fixed

- Initial and reset scans no longer pass every fragment of a complete image-heavy record through the character framer; only fragments of the record still unfinished at EOF are framed, once (#559).
- Regressions for identical-witness inode replacement, invalidated committed EOF records, exact Codex-title append reads and unchanged summary caching (#559).

## 0.2.0 · 2026-10-31

功能对齐 [whatsmyagentdoing](https://github.com/Charonyuu/whatsmyagentdoing)，并加入真正的 3D 与独立运行方式。

### Added

- Real WebGL 3D office (`page/scene3d.js`, bundled three.js r169): orthographic orbit camera, wheel zoom, lighting, shadows, six procedural scenes (office, station, cafe, castle, pirate, graveyard), animated workers and DOM name-tag anchors.
- ISO canvas view between 2D and 3D: five activity venues (reading, arcade, huddle, ping-pong, coffee), an office cat, day/night window light, drag-pan and wheel/pinch zoom.
- Copilot CLI, Kimi Code and Grok Build readers, Claude Code subagents, OMP profiles, and parent/subagent metadata.
- Workbench: Needs you → Working → Finished groups, agent-mix / subagent / idle filters, grouped side rail.
- Today panel: turns, tokens, top folders and context bars (60% warn, 85% full).
- Recent conversation in the agent panel (last 8 messages), with privacy redaction.
- No-progress badges at 8 minutes thinking and 10 minutes running; completed agents wander the venues and sofa.
- In-page toast for new waiting/error sessions; tab-title need-you count.
- Claude process-liveness check: a session mid-turn with no live process (for example `claude -p` killed from another agent) is **stopped**, not stuck.
- **Clear** removes a finished/stopped/waiting/stuck agent until its session moves again.
- Nine-language UI: English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, with prompt-script, theme and browser fallback.
- Standalone `bin/agent-office.mjs` (`--json`, `--private`, `--hours`, local page server) and `SKILL.md` for Claude Code / Codex skills.

### Fixed

- Narrow the CSP compatibility note to the reproduced Mac Playwright/WebKit build and add a local diagnostic; Linux build 2336 did not reproduce the refusal.

- Secure the standalone server with per-run capability URLs, validated Host and same-origin JSON writes; reject cross-site data/script access.
- Scrub hidden rail, list, conversation and closed-panel DOM when text is disabled.
- Keep stopped 3D renderers stopped across visibility and context restoration; avoid hidden-canvas DPR growth.
- Execute bundled THREE in renderer tests; batch articulated worker meshes with InstancedMesh, preserve crowd capacity and keep six-scene props clear of seating routes.
- Refresh Today usage at local midnight and read Grok's vendor-documented usage sidecar. JSONL now retains per-file byte cursors and reader state; normal polls parse only appended records instead of replaying growing history every 1.5 s.
- Handle partial UTF-8/JSON writes and delayed newlines, reset on truncation/inode replacement/same-size rewrites, and check at most 128 old bytes for truncate-and-regrow. Codex titles use the same incremental framing; unchanged sidecars are not re-parsed or retained as full usage snapshots.
- Preserve incremental tool/stream/usage state, Claude response corrections and metadata removal/fallback precedence; incomplete quoted braces do not trigger repeated full-record parsing. Byte-count regression tests cover 100 MiB logs and fragmented image/text writes.
- Recompute time-based states without new log writes; allow clearing No progress sessions, unify rail/list labels and retain alert history across filters.
- Bound menus and panels to the current CSS viewport; fingerprint static assets to prevent mixing old resources after a same-version update.
- Translate scene/quality/fallback/venue labels and scope camera shortcuts to a focused canvas.

- Inactive canvas is hidden explicitly, so switching between 3D, ISO and 2D never leaves the previous renderer visible.
- The grouped rail and menus no longer sit under the agent detail panel.
- The security test distinguishes the vendored three.js bundle from our own page code; `scene3d.js` still has no network calls.
- Toolbar controls are grouped, so Settings never wraps alone on a second row.
- The page fills the plugin frame without an outer scrollbar; the stage shrinks instead of overflowing.
- Name tags use their laid-out position for collision stacking, stay inside the stage, and are capped by priority so they cannot cover the office.
- The grouped side rail now defaults to **closed** (previous default: open), leaving more space for the office. Open it with **Panel**; an old saved `side:true` is ignored once unless it carries the current preference version.

## 0.1.0 · 2026-10-29

首个公开发布版本。First public release.

### Added

- Live session readers for Claude Code, Codex, DeepSeek Harness, Gemini CLI, Qwen Code, Pi, omp, Qoder, WorkBuddy and CodeBuddy, with a gateway-hook fallback for other agents.
- Isometric 3D and top-down 2D office, live list, per-agent details and resume commands, plus a draggable and resizable in-page floating window.
- Real-time statuses, current tool steps, approval requests, completed and failed sessions.
- Varied idle gestures: stretching, glancing, leg swinging and dozing, with reduced-motion support.
- Front-aisle sofa boarding and exit, collision-safe pathfinding, worker separation and non-overlapping name tags.
- Correct seating orientation, monitor screens, chair backs and sitting legs for every seat.
- Real agent icons for the agents magpie knows, English and Chinese UI, and local-only text privacy controls.
- Furniture and seated-worker compositing, with no workers painted through sofas, cushions, backrests or consoles.
- The page follows magpie's window background without an outer grey ring.
- 44 automated tests covering session parsing, package safety, pathfinding, sofa compositing, orientation and idle gestures.
