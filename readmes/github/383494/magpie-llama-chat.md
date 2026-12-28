# magpie-llama-chat

The chat workflow of `llama.cpp`'s **Llama Chat** reimplemented as a [magpie](https://usemagpie.ai) plugin.

It adds a **Llama Chat** tab under **Plugins** in magpie's sidebar. Inside that tab you chat with magpie's own models, using your magpie MCP servers, custom instructions and skills. The feature set and workflow mirror Llama Chat's composer, message layout, reasoning blocks and branching controls, rendered in a clean, neutral interface with system fonts.

Inspired by [magpie-chat](https://github.com/Magiczerowxy/magpie-chat) (plugin page + local-service concept) and by Llama Chat's chat UX. All source code, stylesheets and icons in this repo are written from scratch.

![Llama Chat light theme](screenshots/chat-light.png)

| Inside magpie (light) | Inside magpie (dark) |
| --- | --- |
| ![In magpie window](screenshots/in-magpie.png) | ![In magpie dark theme](screenshots/in-magpie-dark.png) |

## What works

- **magpie models via magpie's gateway.** Model list comes from `/v1/models` on magpie's OpenAI-compatible gateway, authenticated with magpie's first `caller-keys.json` key. Provider icons (and letter fallbacks) come from magpie's provider config. All requests go through magpie, so routing and failover behave as usual.
- **Model selector and reasoning.** Searchable model dropdown with context size, vision and reasoning badges. Models with `reasoning_levels` get an effort picker (`reasoning_effort`). Streaming `reasoning_content` (or `reasoning`) renders in a collapsible **Reasoning** block that opens while thinking and collapses when the answer begins.
- **Llama-style composer.** Rounded composer card, auto-growing textarea, `+` menu for file upload or a conversation-level system prompt, MCP tools picker, context usage ring, model selector, effort pill and a round send button that becomes a stop button while generating.
- **Markdown, math and code.** GFM tables/lists, KaTeX (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`), syntax-highlighted code blocks with language label and Copy button (highlight.js with light/dark token colors). All JS libraries are bundled locally and UI fonts come from the system; no CDN is used. HTML output is sanitized with DOMPurify.
- **MCP tools and Library.** Tick instructions, skills and MCP servers from magpie's Library (plus magpie's own enabled MCP servers via `/v1/magpie/mcp` and relayed signed-in MCP servers). Both Streamable HTTP and stdio MCP transports work. The service runs an agentic tool loop (up to 8 rounds) and renders collapsible tool cards with arguments, results and error status.
- **Branching.** Regenerating a reply creates a sibling branch with a `1/2` `<` `>` switcher. Editing a user message offers **Save only** or **Save & submit**; editing an assistant reply offers **Save only** or **Save & branch**. Nothing is overwritten on the other branches. You can also **Fork** into a new conversation or delete a message subtree.
- **Conversations on disk.** History is grouped by date in the sidebar (collapsible on desktop, drawer on mobile) with rename, pin, export JSON and delete. **Search** (`Ctrl/Cmd+K`) searches titles and message text on the server. Import/export JSON supports this plugin's format and plain linear `{ messages: [...] }` exports. **Temporary chat** runs without saving to history.
- **Attachments and media.** Pick, drop or paste images (sent as `image_url` for vision models) and text/code files (included inline as labeled file text). Remote `http(s)` images inside model replies are shown as links rather than auto-loaded, so a reply cannot make your browser fetch an arbitrary URL. Data-URI images from replies render inline and open in a lightbox.
- **Settings dialog.** Tabs for General (theme, conversation width, reasoning and stats visibility, sidebar), Model & sampling (system prompt and switch, temperature, top P, max tokens, top K, min P, presence/frequency penalties, seed, stop sequences, Custom JSON Schema structured output), Library & MCP (toggles plus MCP connection/tool check), and Data & import.

## Install into magpie

Requires a recent magpie (tested on `0.1.5211`; manifest declares `>=0.1.1340` for page plugin support). No npm dependencies are installed — the runtime uses only Node/Bun built-ins and bundled static files.

From a local folder:

```sh
magpie plugin add /path/to/magpie-llama-chat
```

Or add the folder path in magpie's **Plugins → Add a plugin** sheet, then turn it on and open **Llama Chat** in the sidebar's Plugins group. (Toggle it off and on after editing files so magpie restarts the plugin host.)

### Options

In `plugins.json` (or the plugin's options sheet):

```json
{ "port": 3489 }
```

- `port` (default `3489`): port of the local HTTP service on `127.0.0.1`. Also declared in `magpie.page.service` and `magpie.options.port` so the launcher and magpie web's service proxy know where to go. Avoid `3477` if you also run `@magpie-community/page-chat`.
- `gateway` (optional): override magpie's gateway base URL (also settable via `MAGPIE_LLAMA_GATEWAY`).

## Run standalone (outside magpie)

You can run the same service with Node 20+ or Bun and open it directly in a browser:

```sh
node serve.mjs --port 3489
# then open http://127.0.0.1:3489/
```

It finds magpie's gateway from `MAGPIE_LLAMA_GATEWAY`, `MAGPIE_ADDR`, `settings.json` port or `http://127.0.0.1:3425`, and uses `caller-keys.json` if magpie's gateway requires a key.

## How it works inside magpie

magpie plugin pages run in `<iframe sandbox="allow-scripts">` with `connect-src 'none'` and an opaque origin — `localStorage`, IndexedDB and direct `fetch` are all unavailable. This plugin follows the local-service architecture of `magpie-chat`:

1. `index.mjs` is an OpenCode v1 plugin (`export default { id, server }`). When magpie's Bun plugin host calls `server(input, options)`, it starts `lib/server.mjs` on `127.0.0.1:<port>` and returns `{}` hooks (it registers no provider and no credentials).
2. `page/index.html` is a tiny launcher loaded with magpie's `_magpie/bridge.js`. `page/boot.js` waits for `magpie.ready` and reads the window theme, `options.port` and `magpie.service` (magpie web's proxy URL for remote browsers). It then navigates its own frame to that service URL, carrying `?theme=` and `&lang=`.
3. The service serves the static SPA in `chat/` and `/api/*`. All frontend `fetch` calls and asset URLs are relative, so they work both directly on `127.0.0.1` and under magpie web's `…/_magpie/service/` proxy prefix. All state (settings, conversations, branches, UI preferences) is stored on disk by the service — never in browser storage.

### Security

- Every response for `index.html` embeds a random per-process token in `<meta name="magpie-llama-token">` and is sent **without CORS headers**. Every `/api/*` endpoint except non-secret `/api/ping`, `/api/fonts.css` and `/api/icon/*` requires that token in `x-magpie-llama-token` (timing-safe comparison).
- `Host` must be a loopback host on the service's bound port (blocks DNS rebinding), and `Origin` must be absent, `"null"` (sandboxed frame) or the service's own origin.
- A strict `Content-Security-Policy` restricts scripts, styles, fonts, images and `connect-src` to loopback origins (plus `'self'`, which magpie web expands with its proxy origin) and blocks objects, forms and iframes. Model HTML is sanitized with DOMPurify; no inline scripts or inline event handlers are used anywhere.
- Reads magpie's config (`settings.json`, `caller-keys.json`, `providers.json`, `library.json`, `library/`) without modifying them. Remote provider icons are never fetched through the browser; missing icons fall back to local letter badges.
- stdio MCP servers run with working directory `<magpie config>/magpie-llama-chat/workspace/` so relative file writes cannot overwrite magpie's config files.

### Data stored on disk

Under magpie's config directory (`$XDG_CONFIG_HOME/magpie` or `~/.config/magpie`) in `magpie-llama-chat/`:

- `settings.json` — global model, effort, system prompt, sampling parameters, Library selections, theme and display preferences.
- `conversations/<id>.json` — conversation trees (`nodes` with `parentId` plus `activeChildren` for branch selection) and metadata.
- `workspace/` — working directory for stdio MCP processes.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Enter` / `Shift+Enter` | Send / new line |
| `Ctrl/Cmd + K` | Search conversations |
| `Shift + Ctrl/Cmd + O` | New chat |
| `Ctrl/Cmd + B` | Toggle sidebar |
| `Ctrl/Cmd + ,` | Open settings |
| `Esc` | Close dialog/popover, or stop the current reply when nothing is open |

## Known limits

- Theme is taken from the magpie window when the tab opens (in `system` mode, or via `?theme=`). Changing magpie's theme afterwards while the tab stays open does not push into the navigated service frame; you can pick Light/Dark immediately in **Settings → General**, or reopen the tab.
- Non-image binary attachments such as PDFs or archives are passed to the model as a name/size note rather than parsed text. Images and text/code files are sent in full (within size caps).
- Mermaid diagrams (```` ```mermaid ````) render as code blocks; Mermaid preview is not bundled.
- Custom JSON Schema output (`response_format`) requires the selected model/provider to support JSON schema responses.

## Development and tests

No build step is needed for `chat/` — it is plain ES modules, CSS and vendored UMD scripts.

A Nix dev shell with Node 24, Bun, Chromium and Python is provided:

```sh
nix-shell
npm test
```

`npm test` runs `node --test --test-concurrency=1 tests/*.test.mjs`, which starts a fake OpenAI gateway and real Streamable HTTP and stdio MCP servers against temporary magpie config directories and verifies:

- token, Origin, Host, CSP and CORS isolation;
- model and Library bootstrap, settings merge/persistence;
- conversation CRUD, metadata patches that preserve nodes, search and linear import;
- SSE streaming with composed system/instructions/skills and sampling/effort parameters;
- MCP tool loop over HTTP and stdio child processes;
- JSON schema `response_format` pass-through and invalid-schema rejection;
- stop endpoint and client disconnect handling.

### Layout

```
package.json       magpie manifest (magpie.page, service proxy, options) + OpenCode main entry
index.mjs          OpenCode v1 entry; starts the local service from server() only
serve.mjs          Standalone runner
page/              Sandboxed launcher frame (index.html + boot.js) and sidebar icon
lib/
  server.mjs       HTTP server, security checks, static SPA, /api routes, SSE tool loop
  store.mjs        Settings and branched conversation persistence, import normalization
  gateway.mjs      magpie gateway discovery, auth header, /v1/models and chat SSE client
  library.mjs      Instructions, skills, MCP config + gateway MCP, system prompt composition
  mcp.mjs          Streamable HTTP + stdio MCP client (including Windows .cmd wrapper handling)
chat/              Static SPA (no build step): base.css + app.css, JS modules, vendor libraries
tests/             Integration tests and stdio MCP fixture
shell.nix          Nix shell for development and testing
```

## License and credits

This project's own source code, stylesheets, icons and logo are licensed under the project's main license (`LICENSE` and `package.json`). Third-party files live only in `chat/vendor/` and keep their own licenses (marked MIT, DOMPurify Apache-2.0 or MPL-2.0, highlight.js BSD-3-Clause, KaTeX MIT) — see `NOTICE` and the license files inside `chat/vendor/`.

Credits (inspiration, no code inclusion): [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) for the Llama Chat chat experience and features; [Magiczerowxy/magpie-chat](https://github.com/Magiczerowxy/magpie-chat) for the magpie plugin page + local-service architecture concept. No affiliation or endorsement is implied.
