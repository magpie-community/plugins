# p2mcp

<!-- readmeter:views -->
![README](https://github.com/LIghtJUNction/gh-readmeter/releases/download/portfolio-readmeters/repo-1484999208.gif)![README views (estimated)](https://img.shields.io/github/downloads/LIghtJUNction/gh-readmeter/portfolio-readmeters/repo-1484999208.gif.svg?label=README+%E6%9F%A5%E7%9C%8B%E6%AC%A1%E6%95%B0%EF%BC%88%E4%BC%B0%E7%AE%97%EF%BC%89&style=flat-square&labelColor=24292f&color=087f70&displayAssetName=false)
<!-- /readmeter:views -->

English · [简体中文](README.zh-CN.md)

p2mcp connects an external AI to coding harnesses such as Codex and Claude Code. The harness sends requests to p2mcp as a model API. The external AI receives those requests and supplies model responses over MCP.

```text
External AI  ↔  MCP  ↔  p2mcp  ↔  AI API  ↔  Harness
```

## Installation

Binaries are available for Linux and macOS on x86_64 and aarch64 (Apple Silicon on macOS). Linux builds link musl statically.

```bash
curl -fsSL https://github.com/LIghtJUNction/p2mcp/releases/latest/download/install.sh | sh
```

The installer puts the binary in `~/.local/bin` by default and installs the example configuration and licenses. It checks the archive's SHA-256, the binary version, and whether the binary runs before replacing an existing executable. Reinstalling preserves your configuration and user service. The installer prints the PATH and service commands.

To pin a version or choose a different install prefix, pass the following options.

```bash
curl -fsSL https://github.com/LIghtJUNction/p2mcp/releases/download/v0.1.9/install.sh |
  sh -s -- --version 0.1.9 --prefix "$HOME/.local"
```

On Arch Linux, install from the AUR.

```bash
paru -S p2mcp
if [ ! -e ~/.config/p2mcp/p2mcp.toml ]; then
  install -Dm600 /usr/share/doc/p2mcp/p2mcp.example.toml ~/.config/p2mcp/p2mcp.toml
fi
systemctl --user enable --now p2mcp.service
```

When using the install script on Linux, start the user service explicitly.

```bash
systemctl --user daemon-reload
systemctl --user enable --now p2mcp.service
```

The service reloads the configuration when you save it. Use `journalctl --user -u p2mcp.service -f` to follow the logs. If a listener uses `token_env`, set the referenced environment variable in the configuration directory's `environment` file.

To run in the foreground, use the following command.

```bash
p2mcp
```

The service, `--stdio`, `wrap`, and `config reset` all use `$XDG_CONFIG_HOME/p2mcp/p2mcp.toml` by default, falling back to `~/.config/p2mcp/p2mcp.toml`. Use `p2mcp --config /path/to/p2mcp.toml` to select a different file.

To run from source, use `cargo run --locked -- -c p2mcp.example.toml` with Rust 1.99.1 or later. Include `contrib/codex/LICENSE` and `contrib/codex/NOTICE` when distributing or installing the binary. Both the installer and the AUR package include them.

## Magpie plugin

Install the [p2mcp plugin](contrib/magpie) from GitHub.

```bash
magpie plugin add github:LIghtJUNction/p2mcp#main
```

This tracks the current plugin on `main`. To keep a particular revision, replace `main` with its full commit SHA. Re-run `magpie plugin add` with the desired reference to update this plugin; some Magpie versions update every plugin when `plugin update` is used, even with a package name.

For annotated Git tags, Bun may record the tag object's SHA while Magpie compares the commit it points to. If Magpie reports different hashes after a successful update, install the desired commit SHA or `#main` explicitly. For example, the `v0.1.15` tag object `5160e80` points to commit `0df59c4`; both identify the same release. Clearing the package cache is unnecessary.

1. In Magpie, open **Providers → p2mcp** and choose **Import local virtual models**. The models appear in Magpie's model picker. After changing the p2mcp configuration, use **Fetch models** on the provider page to refresh the list.
2. In **Usage → p2mcp**, click **Open configuration file** to open the TOML file with your system's default application. This requires a Magpie version that supports plugin card actions, such as v0.1.5840. The plugin uses `xdg-open` on Linux and `open` on macOS.

Magpie needs access to p2mcp 0.1.15 or later and uses the same user configuration by default. If the service uses a custom file, set `P2MCP_CONFIG=/path/to/p2mcp.toml` before starting Magpie. Use `P2MCP_BIN` to point Magpie to a binary built from source. Import reads the configuration directly. Sending model requests requires a running p2mcp service and an MCP client to handle the requests. If a model listener uses `token_env`, pass the referenced variable to the Magpie process as well.

## TOML configuration

The [example configuration](p2mcp.example.toml) uses local port `7330` for the following endpoints.

| Port | Purpose | URL |
| --- | --- | --- |
| 7330 | MCP Streamable HTTP | `http://127.0.0.1:7330/mcp` |
| 7330 | Codex | `http://127.0.0.1:7330/v1` |
| 7330 | Claude Code | `http://127.0.0.1:7330` |
| 7330 | Native Gemini API | `http://127.0.0.1:7330/v1beta` |

The top-level `models` list registers unique model IDs. Each `[apis.NAME]` selects a protocol, a default model, and an optional list of models. Multiple protocols can serve the same model ID. The default routes use the native protocol paths `/v1/responses`, `/v1/chat/completions`, and `/v1/messages`. Legacy `[[models]]` entries and their custom prefixes still work. During migration, set `compatibility_prefixes` on an API to keep its old URLs working. The `wrap` command uses the native path.

You can set `model_id`, `host`, and `port` at the top level. Each field inherits independently and the more specific value takes precedence.

| Field | Precedence, highest first |
| --- | --- |
| MCP address and port | `[mcp]` → top-level `host` / `port` |
| API address and port | `[apis.NAME.listen]` or `[[models]]` → `[listen]` → top-level `host` / `port` |
| Legacy `[[models]]` ID | Entry `id` → top-level `model_id` |
| Default model for `wrap` | `--model-id` → API `default_model` or legacy `codex_model` / `claude_model` → top-level `model_id` if served by the API → the API's only model |

The default host is `127.0.0.1`. Each listener must resolve to a port. An empty `[mcp]` enables MCP over HTTP on the top-level address and port. Listeners inherit `host` and `port` and use their own `token_env` for authentication. With `[apis.NAME]`, omitting the top-level `models` list registers `model_id` as the sole model.

```toml
response_timeout_secs = 300
model_id = "p2mcp-codex"
host = "127.0.0.1"
port = 7330

[mcp]

[apis.responses]
protocol = "openai_responses"

[apis.messages]
protocol = "anthropic_messages"
```

All protocols in this example share the virtual model ID `p2mcp-codex`. Change the top-level `model_id` to use another name.

`p2mcp config reset` replaces the user configuration at `$XDG_CONFIG_HOME/p2mcp/p2mcp.toml` (default `~/.config/p2mcp/p2mcp.toml`) with the full example embedded in the running binary. Select another file with `p2mcp -c /path/to/p2mcp.toml config reset`. The command creates a missing file and skips the write if its contents already match. A running service picks up the replacement through its normal configuration reload.

When multiple client types share `/v1/models`, requests with `anthropic-version` select the Anthropic catalog. Other requests use the protocol specified by `catalog_api` or `default_api`. A Responses API can expose a separate Codex catalog with `catalog_path`. See [the bundled Codex instructions and license](contrib/codex/README.md).

The Codex catalog defaults to compacting history at an estimated 244,800 tokens, matching the generic fallback model in Codex 0.174.0. This is the client's compaction budget. Existing `model_auto_compact_token_limit` settings or CLI flags take precedence. OpenAI shortcut replies use `null` for unknown `usage` so they do not distort the client's estimates with zero counts. Native JSON and SSE replies keep the counts supplied by the caller.

An MCP client can connect to the Streamable HTTP URL or start p2mcp over stdio.

```json
{
  "mcpServers": {
    "p2mcp": {
      "command": "p2mcp",
      "args": ["--config", "/absolute/path/p2mcp.toml", "--stdio"]
    }
  }
}
```

With `--stdio` and `[mcp]` enabled together, both transports share the same process and request buffer. Omit `[mcp]` for stdio only. A user can run one p2mcp instance across foreground, background, and stdio modes. If it is already running, connect over HTTP. A p2mcp process started by a stdio client exits when the client disconnects.

A listener can reference an environment variable via `token_env`. Clients then send `Authorization: Bearer <token>` or `x-api-key`. For access from another machine, bind the listener to a reachable address, set a token, and connect through an HTTPS reverse proxy.

After you save the configuration, p2mcp reloads its models, protocols, timeout, and listener addresses. It keeps serving the previous configuration if the new file fails to parse or a new port cannot be bound. Accepted requests keep their original protocol and timeout. Their `request_id` or previously issued `session_hash` still works after a model ID or port changes. Removed models appear in `list_models` with `configured: false` until their buffered and active requests clear.

## Connect a harness

The default configuration ships with these launch profiles. Arguments and environment overrides apply to the launched process. The wrapper preserves existing user settings.

| Harness | Default protocol | Launch command |
| --- | --- | --- |
| Codex | OpenAI Responses | `p2mcp wrap codex` |
| Claude Code | Anthropic Messages | `p2mcp wrap claude` |
| OpenCode 2.x | OpenAI Chat | `p2mcp wrap opencode` |
| pi | OpenAI Chat | `p2mcp wrap pi` |
| Aider | OpenAI Chat | `p2mcp wrap aider` |
| Qwen Code | OpenAI Chat | `p2mcp wrap qwen` |
| Goose | OpenAI Chat | `p2mcp wrap goose session` |
| Continue CLI | OpenAI Chat | `p2mcp wrap continue` |

OpenCode uses a standalone server so the per-launch provider configuration takes effect. pi uses the bundled provider extension and forwards its actual session ID and working directory. The extension lives in p2mcp's cache, outside pi's model and authentication configuration. Continue uses a bundled configuration template that gets the model, address, and token from the process environment. The cached template excludes the actual token and leaves `~/.continue/config.yaml` intact. Install the harness and make its executable available on PATH. Continue's executable is `cn`.

Google GenerateContent uses the native `/v1beta/models/{model}:generateContent` and `:streamGenerateContent?alt=sse` endpoints. p2mcp reads the model ID from the URL and passes the full request body to MCP. The catalog, text, tool calls, tool results, and streamed replies use Google's format. SSE keepalives contain an empty `candidates` array. The `:countTokens` endpoint returns an unimplemented error.

Google's terminal client has moved to Antigravity CLI (`agy`). [Migration guide](https://antigravity.google/docs/cli/gcli-migration/)

The wrapper chooses the API from `--api`, the harness's `default_api`, or the global `default_api`, in that order. It uses the API's `default_model` unless you pass `--model-id`. If the saved default has been renamed and the API serves only one model, the wrapper reports the change and uses that model.

```bash
p2mcp wrap codex
p2mcp wrap codex --api responses exec "Inspect the current directory"
p2mcp wrap claude
p2mcp wrap codex import <OLD_SESSION_ID>
```

In the example Codex configuration, `import` aliases `fork`. Codex forks the old conversation history into a new session using p2mcp as its provider. Use `resume` to continue with the same provider.

Before launching Codex, `p2mcp wrap codex` registers the selected Responses endpoint in Codex's `[model_providers.p2mcp]` so `codex resume` recognizes those sessions. The Codex configuration is `$CODEX_HOME/config.toml`, defaulting to `~/.codex/config.toml`. Repeated launches skip the write when the endpoint and authentication settings match. For an authenticated endpoint, the wrapper stores the token's environment variable name. Supply that variable when running `codex resume` directly. Codex keeps its configured default model and other providers.

If a running Codex daemon still cannot find the provider, run `codex resume <SESSION_ID> --no-daemon` on a version that supports the flag so the resume reads the configuration from disk.

To add a harness, set `program` and optionally `default_api` in `[harnesses.NAME]`. Set `args`, `env`, `unset_env`, and optionally `cwd` in `[harnesses.NAME.adapters.PROTOCOL]`. The wrapper launches the executable directly with the supplied arguments. A standalone `{args}` item in the configured arguments inserts the user's arguments at that position. Any remaining configured options go before the user's `--` delimiter so arguments after it stay literal. Placeholders include `{base_url}`, `{origin}`, `{catalog_url}`, and `{model_id}`. Add a `.toml` or `.json` suffix to produce an escaped string for that format. `{pi_extension}` points to the bundled pi provider extension, and `{continue_config}` points to the bundled Continue template. Use `{api_token}` only in the child process's environment.

The wrapper reads `~/.config/p2mcp/p2mcp.toml` by default and also supports `XDG_CONFIG_HOME` and `p2mcp --config FILE wrap NAME`. See the complete Codex launch options, Claude environment cleanup, and model catalogs in the [example configuration](p2mcp.example.toml).

## Connect through SSMCP

### Use the SSMCP plugin preset

On a publisher running a build of SSMCP that includes the [plugin manager](https://github.com/LIghtJUNction/ssmcp/blob/main/docs/plugins.md), the official `p2mcp` preset is available for a separately running, unauthenticated MCP listener at `http://127.0.0.1:7330/mcp`. It creates a managed fragment in the SSMCP configuration's sibling `.d` directory and publishes `/p2mcp` through the normal global mounts.

```bash
ssmcp plugin search p2mcp
ssmcp plugin inspect p2mcp
ssmcp plugin install p2mcp
ssmcp plugin enable p2mcp --yes
ssmcp shell 'ls /p2mcp'
```

Use the same `-F FILE` prefix for those SSMCP commands if you publish from an explicitly selected configuration. The preset does not start p2mcp or a coding harness, install software, sign in, or grant new relay permissions. For an authentication-enabled listener, a non-default port, or only one selected relay/host, use the existing host-specific installer below instead. Do not install the preset alongside an existing `/p2mcp` mount: the manager rejects collisions and leaves your old port, token environment reference, and host mounts unchanged. If you elect to migrate, first back up and review the existing configuration, and retain the host-specific method whenever it is needed.

### Host-specific installer (custom endpoint and authentication)

`install ssmcp` registers p2mcp's local HTTP MCP endpoint as an SSMCP resource and mounts it at `/p2mcp` for a specific host. The command reads the `[mcp]` listener address and port and merges the resource and mount into the SSMCP configuration. Use the respective commands or services for startup, authentication, and process management.

```bash
p2mcp -c ~/.config/p2mcp/p2mcp.toml install ssmcp \
  --host user@ssmcp.example.com
```

Replace `user@ssmcp.example.com` with the full destination used by your SSMCP publisher. The `--host` value selects `[hosts."user@server"]` and must match that publisher's destination. Run the command again for another `user@server` to publish there. Both hosts can share the same local resource.

The SSMCP configuration defaults to `$XDG_CONFIG_HOME/ssmcp/config.toml`, or `~/.config/ssmcp/config.toml` when `XDG_CONFIG_HOME` is not an absolute path. If the publisher uses `ssmcp -F FILE`, give the same file to `--ssmcp-config`.

```bash
p2mcp -c /path/to/p2mcp.toml install ssmcp \
  --host user@ssmcp.example.com \
  --ssmcp-config /path/to/ssmcp/config.toml
```

With a p2mcp MCP listener at `127.0.0.1:7330`, a fresh installation produces the following configuration. Existing resources, hosts, mounts, and comments are preserved.

```toml
[resources."/local/p2mcp"]
url = "http://127.0.0.1:7330/mcp"

[hosts."user@ssmcp.example.com".mounts]
"/p2mcp" = "resource:/local/p2mcp"
```

If the resource and a valid mount already exist, rerunning the command leaves the file untouched. The command reports a conflict and keeps the original file if `/local/p2mcp` points to a different URL or transport, or if `/p2mcp` mounts a different resource. An existing shared `[mounts]` entry for the same resource can be reused.

When p2mcp's `[mcp]` sets `token_env = "P2MCP_MCP_TOKEN"`, the installer saves the same environment variable reference in the resource. SSMCP reads the variable from its process environment or `ssmcp.env` and sends it as a bearer token when connecting to p2mcp.

```toml
[resources."/local/p2mcp"]
url = "http://127.0.0.1:7330/mcp"
bearer_token_env_var = "P2MCP_MCP_TOKEN"

[hosts."user@ssmcp.example.com".mounts]
"/p2mcp" = "resource:/local/p2mcp"
```

Once p2mcp is running and you publish with `ssmcp user@ssmcp.example.com`, SSMCP forwards requests to the local `/mcp` endpoint. External clients can connect to `https://ssmcp.example.com/mcp/p2mcp` through the publisher serving the account's root endpoint. To select a specific device on that account, use `https://ssmcp.example.com/mcp/_users/<owner>/DEVICE/p2mcp`.

From SSMCP's root `shell`, select the mount and reuse its returned `context`.

```text
exec /p2mcp
resume CONTEXT call list_sessions {"workspace":"/absolute/workspace","active":true}
resume CONTEXT call receive {"request_id":"REQUEST_ID"}
```

Replace `CONTEXT` with the context from `exec` and `REQUEST_ID` with the target session's current request ID. Reply with `resume CONTEXT call respond {...}` using the formats in the next section. The SSMCP `context` identifies the selected mount, while the p2mcp `session_hash` identifies one model request. The first `receive` gets tool definitions. Subsequent calls can reuse the returned `cursor` for deltas, which include any changed tool definitions.

For multiple devices on the same account, run `ls /_users` to find a device, then select it with `exec /_users/<owner>/DEVICE/p2mcp`. Use the returned `DEVICE:context` verbatim in later commands. SSMCP 0.30.7 and later support the explicit `publisher_name = "${HOSTNAME}"` marker, which resolves the publisher's operating-system hostname at startup. To keep a device path fixed independently of its hostname, explicitly choose a unique `publisher_name` (supported since 0.12.18). Device listing and naming require an SSMCP version that supports them. [SSMCP device documentation](https://github.com/LIghtJUNction/ssmcp/blob/main/README.zh-CN.md)

Foreground and regular `ssmcp --background` publishers reload mounts after reading the same configuration in two consecutive polls. An `--system-background` publisher that uses systemd credentials requires a service restart. Changes to the destination, port, CA, device name, or `tunnel_connect` also require a publisher restart. If the mount is missing, verify the running publisher's configuration path, destination, and version, then check the logs for `reloaded mounts` or `reload rejected`. Older binaries may reject fields introduced in newer configuration formats.

Restarting an SSMCP publisher invalidates its old `context`. Run `exec` again, then use `list_sessions` with the workspace or `conversation_id` to find requests from a harness that is still running. If p2mcp and the harness run as separate services or terminals, they can keep running while SSMCP restarts. p2mcp's request timeout continues to apply.

## MCP tools

HTTP and stdio expose the same five tools. MCP's `tools/list` returns each tool's description and JSON input schema.

| Tool | Arguments | Result |
| --- | --- | --- |
| `list_models` | None. Pass `{}`. | `models` with IDs, configuration status, protocols, and counts for buffered and active requests |
| `list_sessions` | The five optional filters below | `sessions` with request IDs, protocol, streaming status, receive time, session metadata, and workspace metadata |
| `receive` | A request selector or `conversation_id`, with optional `cursor` and `include_tools` | Full or incremental `requests`, plus `view`, `cursor`, and `session_hash` |
| `inspect_request` | A fixed request selector, with optional `path`, `offset`, and `limit` | Bounded JSON text, `next_offset`, `total_bytes`, and `session_hash`; preserves the unread buffer |
| `respond` | A request selector and one response format | Delivers the response to the active request and returns `delivered: true` and `session_hash` |

| Tool | Argument | Type | Purpose |
| --- | --- | --- | --- |
| `list_sessions` | `model_id` | String | Filter by model ID |
| `list_sessions` | `conversation_id` | String | Filter by harness session ID |
| `list_sessions` | `workspace` | String | Match the working directory or a workspace root exactly |
| `list_sessions` | `active` | Boolean | `true` selects requests awaiting a reply. `false` selects ended requests that remain buffered. |
| `list_sessions` | `buffered` | Boolean | `true` selects unread buffered requests. `false` selects active requests that have been read. |
| `receive`, `inspect_request`, `respond` | `request_id` | UUID string | Per-request ID returned by `list_sessions` |
| `receive`, `inspect_request`, `respond` | `session_id` | UUID string | Compatibility alias for `request_id` |
| `receive`, `inspect_request`, `respond` | `session_hash` | String | Previously returned 11-character request hash |
| `receive`, `inspect_request`, `respond` | `model_id` | String | Optional check that the request UUID belongs to the specified model |
| `inspect_request` | `path` | String | JSON Pointer within the native request; defaults to `""` for the whole body |
| `inspect_request` | `offset` | Integer | UTF-8 byte offset in that value's compact JSON; defaults to `0` |
| `inspect_request` | `limit` | Integer | Maximum page text bytes; defaults to `16384`, accepts `1` through `65536` |
| `receive` | `conversation_id` | String | Select the session's sole active request. May be combined with `model_id` or a request UUID assertion. Omit when using `session_hash`. |
| `receive` | `cursor` | String | Optional cursor from the previous response for an incremental read |
| `receive` | `wait_ms` | Integer | Wait up to 20,000 ms for an active request in the selected conversation |
| `receive` | `include_tools` | Boolean | `true` includes tool definitions. `false` omits them. By default, the cursor determines which definitions to omit. |
| `respond` | `text` | String | Assistant text encoded for the request's protocol and streaming mode |
| `respond` | `tool_calls` | Array of objects | Tool calls with unique, nonempty IDs and nonempty names. Use an `arguments` object for function calls. OpenAI Responses also supports `namespace` and `type: "custom"` with raw string `input`. |
| `respond` | `response_json` | Object | Complete native JSON response to a non-streaming request |
| `respond` | `response_sse` | String | Complete native SSE frames for a streaming request, including the protocol's terminal event. End each frame with a blank line. |

To select a specific request, pass one of `request_id`, `session_id`, or `session_hash` to `receive`, `inspect_request`, or `respond`. Omit `model_id` and `conversation_id` with the short hash. `receive` can also use `conversation_id` alone to select the only active request in that session. `respond` requires a per-request UUID or short hash.

Use `respond` with shortcut text or tool calls, or send a complete native response. Anthropic Messages and OpenAI Responses allow `text` and `tool_calls` in the same reply. Anthropic emits a `text` block before the tools, and Responses emits `commentary`. Use `response_json` and `response_sse` on their own.

### Inspect a large request in pages

Use `inspect_request` to read selected parts of an active request without marking it as received. Select its `request_id` from `list_sessions`, then choose a JSON Pointer such as `/input`, `/messages`, or `/tools/0`. An omitted or empty path selects the entire native request.

```json
{"request_id":"REQUEST_ID","path":"/input","limit":16384}
```

Each page includes `text`, `offset`, `next_offset`, `total_bytes`, the request identity, and a reusable `session_hash`. Keep the same request and path, pass `next_offset` as `offset`, and stop when it is `null`. Concatenate the text before parsing JSON. The default limit is 16 KiB of UTF-8 text, with a 64 KiB maximum; the surrounding response also contains metadata and JSON escaping.

Offsets must fall on UTF-8 character boundaries. Unknown paths, out-of-range offsets, and limits too small for the next character return errors. An offset equal to `total_bytes` returns an empty final page. Inspection returns `view: "partial"` and `cursor: null`, preserves unread buffers, and permits a later `receive` or `respond`. Ended, unread requests remain available through `receive`.

Read the required instructions and conversation context before responding. For nested tool namespaces, select the exact tool pointer and preserve its advertised name and namespace.

### Receive the next turn of the same conversation

Use `list_sessions` once to identify the harness's `conversation_id`. Then call `receive` directly on each turn. If you kept the previous context, pass its `cursor`. If you already have the tool definitions, you can set `include_tools: false`. SSMCP versions with absolute mount calls support the following command.

```text
call /p2mcp receive {"conversation_id":"CONVERSATION_ID","cursor":"PREVIOUS_CURSOR","include_tools":false}
```

`conversation_id` matches a stable session ID exactly and selects only requests still awaiting a reply. You can reread an active request. If there are no active matches or several active matches, `receive` returns an error. Use `model_id` to narrow the results or `list_sessions` to find the specific `request_id`. If the same model has multiple active requests in one session, supply the request UUID.

When you pass `conversation_id`, `model_id`, and a request UUID together, all supplied selectors must match. A failed assertion leaves the request available. An explicit UUID can still retrieve an unread request that has ended. To reply, use the `request_id` or `session_hash` returned for that request.

For a Claude Code Bash call, you can send the input below. Use tool names and arguments from the current harness definitions and generate an independent ID for every call. p2mcp preserves the supplied IDs and generates the corresponding JSON or SSE, including terminal events.

```json
{"session_hash":"QkUjpfUTjLg","tool_calls":[{"id":"call_0f58f5945b844b6c9bffb4ce2aaf41c5","name":"Bash","arguments":{"command":"printf P2MCP_OK","description":"Check the bridge"}}]}
```

### Drive Codex's tool loop

Filter active requests by the full working directory, call `receive`, and keep the tool definitions. Codex's `tools` can include top-level functions, namespaces, and custom tools. To call a namespaced tool, put the outer `name` in `namespace` and the inner tool name in `name`. Pass both values as supplied.

Shortcut `tool_calls` support these formats.

| Type | Fields | Encoding |
| --- | --- | --- |
| Function | `id`, `name`, and `arguments`. Omit `type` or set it to `"function"`. | `function_call` with arguments encoded as a JSON string |
| Custom tool | `id`, `name`, `type: "custom"`, and `input` | `custom_tool_call` preserving line breaks, quotes, and Unicode in `input` |
| Namespaced tool | Add `namespace` to the call | Preserves the native namespace field |

Use `arguments` for functions and `input` for custom tools. Choose only one per call. OpenAI Responses supports namespaces and custom tools. Other protocols reject those extensions with an error and keep the active request available for correction. Both Anthropic Messages and OpenAI Responses support combined text and tool calls.

A single reply can report progress and invoke Codex's current `exec_command`.

```json
{
  "session_hash": "QkUjpfUTjLg",
  "text": "I'll check the current working directory first.",
  "tool_calls": [
    {
      "id": "call_pwd",
      "name": "exec_command",
      "arguments": {"cmd": "pwd"}
    }
  ]
}
```

A namespaced call can look like `{"id":"call_inspect","namespace":"mcp__example","name":"inspect","arguments":{"path":"."}}`. Replace the example names with the definitions from the current `receive` result. For Codex's custom `apply_patch` tool, pass the patch as raw text.

```json
{
  "session_hash": "QkUjpfUTjLg",
  "tool_calls": [
    {
      "id": "call_patch",
      "type": "custom",
      "name": "apply_patch",
      "input": "*** Begin Patch\n*** Add File: note.txt\n+hello\n*** End Patch\n"
    }
  ]
}
```

Codex sends another model request after running the tools. Find the active request in the same conversation, call `receive`, and check its history for matching `function_call_output` or `custom_tool_call_output` entries by `call_id`. Continue based on the actual results and send a text-only reply when the task is done. Use the new request's `request_id` or `session_hash` on each turn. The original Codex session handles tool permissions and approvals.

These fields follow Codex 0.174.0's native response types and tool declarations. Shortcut replies generate JSON or SSE with terminal events. Use `response_sse` when you need other native events. [Response types](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/protocol/src/models.rs) · [Tool declarations](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/tools/src/responses_api.rs)

### Drive Claude Code's tool loop

`p2mcp wrap claude` uses native Anthropic Messages. Explicit headers take precedence for identifying a session. p2mcp also handles the JSON envelope in `metadata.user_id` observed in Claude Code 2.1.334 and extracts a valid `session_id` UUID from it. User and account IDs are ignored for session matching. Without a reliable session ID, `receive` returns a full view without a cursor. Keep the tool definitions and `cursor` from the first `receive`. The current Claude Code request determines tool names, arguments, and permissions.

Generate an independent UUID-based ID for each Claude Code tool call and keep IDs unique throughout the session. For example, use `call_p2mcp_` followed by a fresh `uuid.uuid4().hex`. Create each ID independently of all previous IDs. The IDs below are examples. One `respond` can send progress text followed by multiple independent tool calls.

```json
{
  "session_hash": "QkUjpfUTjLg",
  "text": "I'll check the working directory and repository status first.",
  "tool_calls": [
    {"id":"call_p2mcp_9e26850020fb40899a21fbee64789900","name":"Bash","arguments":{"command":"pwd","description":"Read the working directory"}},
    {"id":"call_p2mcp_a3cd6bdff149405892cb4d2d7c4f0afc","name":"Bash","arguments":{"command":"git status --short","description":"Read repository status"}}
  ]
}
```

p2mcp preserves each call's `id`, `name`, and argument object. It emits ordered `text` and `tool_use` blocks and ends with `stop_reason: "tool_use"`. Streamed replies include `message_start`, content block events, `input_json_delta`, `message_delta`, and `message_stop`. [Anthropic tool-use flow](https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works) · [Streaming protocol](https://platform.claude.com/docs/en/build-with-claude/streaming)

After Claude Code runs the tools, read the new request from the same session. Match each user-message `tool_result` by `tool_use_id` and check `is_error`. Use a fresh request ID each turn and reuse the `cursor` to omit unchanged history, system prompts, and tool definitions. For a full reread, omit the cursor and pass `include_tools: true`. End the turn with a text-only reply. Anthropic's required usage fields are zero in shortcut replies because p2mcp has no usage figures to report. Use a full native response to supply actual usage or additional native blocks.

To run only the Claude Code tool round-trip test, use the following command.

```sh
python3 tests/harnesses.py target/debug/p2mcp --harnesses claude
```

If a version manager's shim tries to reinstall Claude in the temporary XDG directory, find the already installed executable and pass `--claude-bin /absolute/path/to/claude`. The option changes `program` only in the temporary test configuration, and the version check and launch use that same executable.

The test runs two independent Bash commands with the installed Claude CLI. It checks progress text, tool result IDs, partial stream events, cursor delta size, and the exit code. A local MCP test client provides all replies. The CLI uses a temporary configuration, and the test checks that the wrapper leaves that file intact.

The default `--claude-tool-mode parallel` sends both calls in one native reply and requires two successful results in the next API request. Serial mode uses a separate round trip for each tool.

```sh
python3 tests/harnesses.py target/debug/p2mcp --harnesses claude --claude-tool-mode serial
```

Claude Code 2.1.334 passed both CLI tests. Parallel mode completed both Bash calls in one turn and serial mode completed them in two. Both tests verified matching native tool results, `is_error`, progress text, stream events, final output, and exit code 0. Parallel mode emitted 18 partial events, and serial mode emitted 24. The following measurements are UTF-8 JSON byte counts for full and incremental `receive` replies from one run with independent UUID-based IDs.

| Mode | `history_offset` | Full `receive` bytes | Incremental `receive` bytes |
| --- | ---: | ---: | ---: |
| Parallel, two tools in one turn | 2 | 15,502 | 2,229 |
| Serial, first turn | 2 | 15,087 | 1,814 |
| Serial, second turn | 4 | 15,650 | 1,822 |

In an earlier test, deriving the second ID by appending `_2` to the first caused Claude Code 2.1.334 to replace the second result with `[Tool result missing due to internal error]` in both modes, even though both Bash commands completed. Both modes passed once the second ID changed to an independent UUID-based ID of the same length. p2mcp preserves caller-supplied IDs, and the tests require successful results in the native API payload.

Use `--claude-debug-log` to diagnose client-side result handling. The test writes the log to its temporary directory and prints only fixed diagnostic labels, message roles, and test tool IDs on failure.

`request_id` identifies an individual model request. `session_id` is its compatibility alias. For a per-request `receive` or `respond`, pass the ID returned by `list_sessions`. To follow a known conversation, you can pass its `conversation_id` directly to `receive`.

```json
{"request_id":"89b13d6e-a71f-4e58-a1ba-bda7268d35de"}
```

The response includes an 11-character `session_hash`. To refer to the same request later, use the hash with the tool's other arguments. For example, pass `{"session_hash":"QkUjpfUTjLg","text":"Got it."}` to `respond`. The hash expires after the request ends and its buffered copy is consumed. Only requests still awaiting a reply accept responses.

Keep the default full output on the first `receive`. If you already have the current tool definitions, set `"include_tools": false` on subsequent calls to omit the native `tools` field and keep the full input history and other fields. Each request then has an outer `tools_count` with the number of native tool entries. A namespace counts as one entry. You can reread the full request while it is active. Take a new full reading when changing plugins, changing MCP configuration, or resuming into a new session. The same count can refer to different tool definitions.

Omitting `include_tools` lets the cursor omit tool definitions it already covers. Setting it to `true` forces their inclusion. Setting it to `false` omits them and removes them from the new cursor's known fields. Without a recognized session ID, `receive` always returns a full view with `cursor: null`.

If you kept the previous turn's complete context, pass its `cursor` to the next `receive`. p2mcp checks the conversation, protocol, and full history prefix, then returns `view: "delta"`, `history_offset`, and new messages. Reuse previous values only for fields listed in `omitted_fields`. The current response supplies every other field. Changed tools or instructions are sent again. Compacted or rewritten history, a different conversation, or an invalid cursor yields `view: "full"` and a `reset_reason`. If you lose your local context, omit the cursor for a full read. While the request is active, you can also reread the tools using the same `session_hash` without a cursor and with `include_tools: true`.

Anthropic history fingerprints ignore the `cache_control` hint on each `messages[].content[]` block itself. This allows Claude Code to move a cache breakpoint to newer messages without invalidating the delta. Text, tool IDs, arguments, results, and error flags remain part of validation, as do fields named `cache_control` inside tool arguments or nested data. A full read returns the original request. Omit the cursor if you need the exact current breakpoint positions. [Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)

`conversation_id` connects requests across turns of the same harness session. p2mcp checks the `X-P2MCP-Conversation-Id` header first, then Codex's `thread-id` and `session-id`. It also accepts the legacy `session_id` and Claude Code session headers. When no valid header is available, it checks `client_metadata` for `thread_id`, `session_id`, or JSON-encoded `x-codex-turn-metadata`. It skips invalid identifiers and identifiers longer than 256 bytes. Each request in the conversation has its own `request_id`.

A native Responses SSE completion event must contain a string `response.id`. A malformed reply returns an MCP error and keeps the request active for a corrected reply. On timeout, Codex receives a `response.failed` event with the reason.

An identical streaming Responses retry within 60 seconds of a disconnect or timeout reopens the buffered request with its original ID and hash. Call `receive` with `conversation_id` and `wait_ms` to wait for a retry or the next turn. Through SSMCP, use the device path `/_users/<owner>/DEVICE/p2mcp` to reach the same inbox. An active controller still needs to reply.

p2mcp buffers requests in memory. An unread request remains available through `receive` with `active: false` after a harness disconnects or times out. Set `response_timeout_secs` to change the default 300-second timeout. Each model can buffer up to 64 requests, with up to 32 awaiting responses. Pending and unread requests share a 16 MiB raw-body budget, and each request body is limited to 4 MiB. When a new request needs space, the oldest ended requests are evicted first. If active requests leave too little space, the new request receives HTTP 429. Reading an active request keeps its body available for rereading and continues to count it toward the budget.

## Multiple projects and conversations

`list_sessions` gives the working directory, workspace roots, and a user-text excerpt for each pending request. Use them to find the current project when multiple conversations use the same model. `request_id` identifies the individual request and `conversation_id` connects requests from the same harness session.

| Field | Meaning |
| --- | --- |
| `cwd` | Working directory supplied by the request, or `null` if unavailable |
| `cwd_source` | Source of the working directory, one of `header`, `client_metadata`, `codex_turn_metadata`, or `environment_context` |
| `workspace_roots` | Sorted, deduplicated workspace root paths, up to 32 |
| `preview` | Length-limited excerpt of the latest user text with collapsed whitespace. Skips tool results, images, and environment notes. |
| `active` | The request is still awaiting a reply |
| `buffered` | The raw request body is still in the unread queue |

For the working directory, p2mcp checks `X-P2MCP-Cwd`, `client_metadata.cwd`, the `cwd` in Codex turn metadata, and then `<cwd>` in a standalone environment block. Codex can send `client_metadata.x-codex-turn-metadata` as a JSON string. Its `workspaces` keys become workspace roots. The session list omits repository URLs and commit information from the values. It lists each root independently of the working directory.

`workspace` matches an exact full path in `cwd` or `workspace_roots`. This example lists only requests still awaiting a reply for the p2mcp project.

```json
{"workspace":"/work/p2mcp","active":true}
```

All supplied filters must match, including `model_id`, `conversation_id`, `workspace`, `active`, and `buffered`. No matches produce an empty list. Use full paths to distinguish directories with the same name, such as `/work/customer-a/app` and `/work/customer-b/app`.

Reading an active request sets `active: true, buffered: false`. You can still reread or reply using its `session_hash`. An unread request that disconnected, timed out, or received a reply may show `active: false, buffered: true`. Paths and excerpts help you find the request. For a per-request read or reply, use its `request_id` or `session_hash`.

Across turns, p2mcp checks the cursor against the model, protocol, conversation, and project context. With the same project and conversation and an unchanged history prefix, you can keep receiving deltas. Changes to the model, working directory, workspace roots, or conversation return a full view. Without a conversation ID, you get a full view and `cursor: null`. Keep context and cursors separately for each conversation. Omit the cursor whenever you need a full reread after losing the context.

## Local verification

```bash
cargo build --locked
P2MCP_TEST_BIN="$(cargo metadata --format-version 1 --no-deps | jq -r .target_directory)/debug/p2mcp"
cargo test --locked
python tests/smoke.py "$P2MCP_TEST_BIN"
python tests/gemini.py "$P2MCP_TEST_BIN"
python tests/profiles.py "$P2MCP_TEST_BIN"
python tests/install.py "$P2MCP_TEST_BIN"
```

`tests/smoke.py` covers OpenAI Responses, OpenAI Chat, Anthropic Messages, HTTP and stdio, conversation and project filters, cursor isolation between projects, incremental and full rereads, parallel tool calls, large arguments and escaped text, correction of malformed replies, timeouts, and configuration reloads. It prints UTF-8 byte counts for repeated-context request bodies and incremental responses so you can compare their wire sizes.

`tests/gemini.py` checks the native Google model catalog, authentication, text and parallel tools, JSON and SSE reply correction, keepalives, and timeouts. `tests/profiles.py` checks arguments and environment variables for eight launch profiles, JSON escaping, literal arguments after `--`, and caching of the pi extension. It runs without the harness CLIs. `tests/install.py` uses the real commands to check configuration reset, first-time installation, idempotent content and modification times, conflicts, and invalid configuration. `cargo test --locked` also checks rereads, body budgets, project metadata extraction, and installation cases such as permissions and symlinks.

Install the corresponding harnesses before running their native tool round-trip tests.

```bash
python tests/harnesses.py "$P2MCP_TEST_BIN" --harnesses \
  codex claude opencode pi pi:responses pi:messages qwen goose continue aider
```

The tests use isolated services, temporary configurations, and deterministic replies from a local MCP client. Codex, Claude Code, OpenCode, pi, Qwen Code, Goose, and Continue run tools, report results, print the final answer, and exit successfully. pi is checked with Chat, Responses, and Anthropic. Aider edits a temporary file using its native text edit format, then reads the result back in the next turn. All model replies come from the local test client.

The [0.1.9 verification record](docs/validation-0.1.9.json) includes versions and results for nine harnesses and eleven protocol cases on Linux x86_64. Each case prints the actual CLI version, protocol, tool result or file edit, and exit code. The test exits nonzero if a CLI is missing or a round trip fails. Use `--harnesses` to select the programs affected by a change. When using a version manager such as mise, install the required version first and use an executable path that works with a temporary configuration directory.

To check distribution and installation, run the following tests.

```bash
python tests/distribution.py
python tests/distribution.py --release-archive /path/to/p2mcp-x86_64-unknown-linux-musl.tar.gz
```

The first command uses offline fixtures to test all four platform mappings, repeated installs, configuration preservation, checksum failures, and AUR metadata. The second installs a real release archive and runs its binary.

`python tests/interactive.py PATH_TO_P2MCP` starts a native Claude Code terminal with a temporary configuration and a local test plugin. It checks plugin slash commands, ToolSearch, MCP tools, Bash calls after `/compact`, and the model, plugin, and MCP menus. It removes the temporary instances and configuration when it finishes.

`python tests/compaction.py PATH_TO_P2MCP` starts an isolated Codex session. It uses a low test threshold and large real command output to trigger automatic compaction. The test checks that the same turn continues with a summary, retains the original task, and drops large portions of old output.

## Releases and AUR

The [release workflow](.github/workflows/release.yml) runs when a `v*` tag is pushed. It can also run manually for an existing tag. A source push alone does not trigger a release. The tag must match the version in `Cargo.toml`. Run the local checks above before committing.

The workflow builds on native runners for Linux x86_64, Linux aarch64, macOS Intel, and macOS Apple Silicon. Each runner installs and executes its archive. After all four targets pass, the workflow publishes a GitHub Release containing the archives, installer, and `SHA256SUMS`. It uploads to a draft and makes it public after the upload completes. Published assets are immutable in the release workflow.

Automatic AUR updates require the `AUR_SSH_PRIVATE_KEY` and `AUR_KNOWN_HOSTS` repository secrets. With both configured, a successful release updates the version, source SHA-256, PKGBUILD, and .SRCINFO for the `p2mcp` package. The workflow prints the manual command when those secrets are unavailable.

```bash
python3 scripts/release.py aur \
  --version 0.1.9 \
  --checkout /path/to/p2mcp-aur
```

The updater requires an existing, clean AUR checkout. It validates the repository URL and the version in the downloaded source before generating package metadata. Review the diff, then commit and push from that AUR repository. To reuse an existing source archive for the tag, pass `--source-archive FILE`.
