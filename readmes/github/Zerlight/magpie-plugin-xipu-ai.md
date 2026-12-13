# XIPU AI for Magpie

**macOS only.** Requires macOS 14 or later on Apple Silicon or Intel. Windows and Linux builds are currently unsupported because campus sign-in can stall in Chromium.

A local Magpie provider for XIPU AI. Sign in through the school's aTrust page, select an `xipu-ai/<model ID>` in Magpie, and use the OpenAI Chat Completions or Responses API. Model discovery and chat use the same authenticated browser session.

## Install a release

Download the `darwin-arm64.tar.gz` archive for Apple Silicon or `darwin-x64.tar.gz` for Intel from [GitHub Releases](https://github.com/Zerlight/magpie-plugin-xipu-ai/releases). Each release includes SHA-256 checksums and a detached OpenPGP signature for the checksum file.

Extract the archive to a permanent directory. From the extracted plugin directory, run:

```sh
magpie plugin add .
magpie plugin login xipu-ai
magpie provider models xipu-ai
```

The plugin uses system WebKit. After model discovery, the sign-in window and its Dock icon disappear while the session stays active.

## Install from source

Install Magpie, Apple Command Line Tools, Node.js 22 or newer and Go 1.26 or newer. The repository's `devenv shell` provides the pinned Go and Node.js toolchains. Run these commands in the plugin directory:

```sh
npm ci
npm run build
magpie plugin add .
magpie plugin login xipu-ai
magpie provider models xipu-ai
magpie models
```

Choose **/chat (modern)**, the default, or **/v3/chat (legacy)** when signing in, then complete school authentication in the window that opens. The model list comes from the selected frontend. To change frontends, sign in again and select the other method. Keep the plugin directory in place after adding it. [Magpie plugin documentation](https://usemagpie.ai/docs/plugins)

After a fresh sign-in, `magpie provider models xipu-ai` refreshes the provider catalog. Keep Magpie account discovery enabled for this signed-in provider. The running gateway can load it later than the CLI. Wait until the gateway’s own `GET /v1/models` contains your exact `xipu-ai/…` ID before starting an agent. During this interval the gateway can report `no endpoint configured` before a request reaches XIPU.

## Chat and attachments

On **/chat**, each generation creates a new school conversation. The plugin verifies the new conversation ID and selected model before sending the history supplied by the client. This works when the frontend omits or locks Context Count. Each model call in an agent run can therefore add one entry to the school's conversation list. Those entries remain in school history.

On **/v3/chat**, each login uses a dedicated school conversation named `XIPU AI (Magpie v3) <UUID>`. The plugin creates it on the first generation, pins the school conversation ID and reuses it for later turns. It verifies Context Count 0, an empty system prompt and the selected model. Keep this conversation available while using that login.

Plain text streams as it arrives. Function calls and structured output are validated against their schemas before the bridge emits the result. Each signed-in session handles one school operation at a time. Cancelling the client request stops the local stream and signals cancellation to the browser. If the connection fails after a message reaches XIPU, the provider never automatically resubmits that generation. A manual retry can incur another charge.

A named SSE error, invalid UTF-8, an incomplete SSE frame or a final snapshot that contradicts earlier deltas produces a stream error. Both school frontends also accept a clean connection close after a complete event. When the school omits its completion marker and final snapshot, a clean close at that boundary can leave a partial answer undetected.

| Frontend | Attachments per request |
| --- | --- |
| `/v3/chat` | Up to one image on an image-capable model. |
| `/chat` | Up to ten images and documents combined, subject to model and school limits. |

Counts apply to all attachments retained in the submitted history. The bridge allows up to 10 MiB per item and 16 MiB of decoded attachment data per request, within a 24 MiB JSON body. Earlier images count unless omitted with `omit_historical_images`. Earlier documents count whenever the client resends them.

- Images require an image-capable catalog entry. The bridge accepts PNG, JPEG, single-frame GIF and WebP, up to 16,384 pixels per side and 40 megapixels. Use unbroken base64 in data URLs.
- After uploading attachments, the plugin checks the conversation ID, selected model and legacy context settings again. If they changed, generation stops. Uploaded files may remain in school storage.
- On `/chat`, the bridge accepts PDF and UTF-8 TXT, Markdown and CSV documents with safe ASCII filenames. The school can reject an individual upload. A rejection identifies the attachment and stops generation. Any earlier files in that request may already have reached school storage.
- The plugin uses the school's ordinary chat mode (`intent: "chat"`). The school UI also provides a separate document-parsing mode (`intent: "file"`) with its own options. The modern school composer takes its picker types, count and size from the selected configuration's `extra.upload_limit`. Its fallback accepts images and PDF, up to ten items and 50 MiB per file. The plugin's transport has its own lower byte limits. [School composer](https://tosai-xjtlu-edu-cn-s.xjtlu.edu.cn/jm2026/assets/assets/Chat-ChxTvehD.js) · [School upload component](https://tosai-xjtlu-edu-cn-s.xjtlu.edu.cn/jm2026/assets/assets/Upload-DD3NBScQ.js)

**Model visibility.** In live checks with `gpt-5.6-luna` on `/chat`, a standalone PNG's three colors were identified correctly. A combined PNG and PDF returned the PDF's receipt but missed the image colors. A ten-item request completed with only the first three of nine document receipts reproduced, and a four-TXT request also returned only the first three. When explicitly asked for the fourth TXT receipt, the model returned the third receipt. The school upload service rejected a syntactically valid CSV. Validate individual receipts when complete attachment coverage matters.

## API and agent clients

Configure the client with the base URL and API key from Magpie. Select the full model ID reported by `magpie models`, including the `xipu-ai/` prefix.

| Client operation | Endpoint |
| --- | --- |
| Discover models | `GET /v1/models` |
| Chat messages, function tools and tool results | `POST /v1/chat/completions` |
| Stateless input items, function calls and function outputs | `POST /v1/responses` |

Both generation endpoints support streaming. Send all prior messages or input items with each turn. Chat Completions preserves participant names in the transcript. The bridge accepts reasoning items in replayed history and sends only the visible conversation and tool exchange to the school. Responses clients should use `store: false`. The school does not report per-call token usage, and accepted output-token limit parameters do not impose a spending cap.

For a tool follow-up, include the model's function call and the tool's output with the same call ID. Supply `content` on Chat Completions tool messages and `output` on Responses function results. Use `""` for an empty result. A missing or null result returns HTTP 400.

Responses supports ordinary functions and one-level namespaces of functions. With automatic tool choice (the default), the bridge omits top-level custom grammar tools such as Codex’s `apply_patch` from the functions offered to the model. The bridge lists their names in the `X-XIPU-Unsupported-Tools` response header. With any other tool choice, a request containing a custom tool returns HTTP 400. Raw custom calls, custom outputs and client tool-search items also return HTTP 400.

Responses `metadata` is returned in the JSON response and in streaming events that contain a response object. It stays local to the bridge. Supply up to 16 string pairs, with keys of up to 64 characters and values of up to 512 characters. The separate `client_metadata` field, prompt cache hints, optional reasoning summaries, text verbosity and supported optional output requests are accepted as preferences. The bridge lists unused preferences in `X-XIPU-Ignored-Parameters`. It returns visible text and validated function calls.

## Bridge settings

The plugin reads `~/Library/Application Support/magpie-plugin-xipu-ai/settings.json` when the school browser starts. All fields are optional. Set `MAGPIE_XIPU_CONFIG_DIR` to an absolute path to override the settings directory.

| Fields | Defaults |
| --- | --- |
| `default_model`, `thinking`, `online` | No default model, `minimal`, off |
| `chat_timeout_seconds`, `model_timeout_seconds`, `idle_timeout_seconds` | 300, 30, 90 |
| `include_reasoning`, `omit_historical_images` | On, off |
| `debug_capture_requests`, `debug_web_session` | Both off |

To validate and replace the file, run the built companion with `set-settings` and pipe the JSON object to its standard input. Sign in again to load the changed defaults.

Request capture writes the latest prompt, attachment payloads and diagnostic events to `debug/latest.json` under the settings directory. Treat this file as private. In legacy webpage debugging mode the browser stays visible. The first request supplies a unique conversation name. In the legacy webpage, create a conversation, send one message, then rename it to the supplied name. Select the requested model, set Context Count to 0, clear the system prompt, and clear any draft or pending uploads before retrying.

## Session expiry

A successful login keeps the browser process available in the background. A second login on the same computer takes an exclusive per-user lock while the new browser signs in. The current session remains usable until the replacement is ready. The plugin then retires the previous companion and confirms that its IPC endpoint has closed. A concurrent login reports that sign-in is already in progress.

School credentials stay in that browser. Magpie stores a local session identifier, the sign-in time and a snapshot of the model list. The companion listens on a per-user Unix socket. The user-only `~/.magpie-xipu` directory holds the login lock and local session records. Treat its contents as private.

The school can require authentication again at any time. The plugin caps the session at twelve hours and makes no background school requests to extend it. After school sign-in expires, the browser closes, or the computer restarts, use `magpie plugin login xipu-ai` again. A temporary discovery failure can show the last known model list. An expired session requires a new login even if Magpie previously listed its models.

Run `npm test` for the offline checks. Setting `XIPU_CHROMIUM_EXECUTABLE_PATH` also runs the browser acceptance tests against local fixtures. Add `XIPU_CHROMIUM_TEST_HEADED=1` to exercise the visible window.
