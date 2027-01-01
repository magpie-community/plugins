# @magpie-community/inferyard

[OpenCode](https://opencode.ai) and [magpie](https://usemagpie.ai) provider plugin for [InferYard Studio](https://github.com/evolocal/inferyard) (`v0.0.55+`).

Discovers running local model services and active remote-node local tunnels from InferYard Studio's loopback MCP server, exposes them as zero-cost OpenAI-compatible models under the `inferyard` provider, and dynamically routes each request to the matching local engine port.

## Requirements

- **InferYard Studio v0.0.55 or later** running on this machine (which starts its loopback MCP server and writes `mcp-endpoint.json`).
- At least one model service started in InferYard Studio (local or a remote node service with an active local tunnel).

## Install and Connect

In **magpie**:

```sh
magpie plugin add @magpie-community/inferyard
magpie plugin login inferyard
magpie provider refresh inferyard
```

In **OpenCode** (`opencode.json`):

```json
{
  "plugin": ["@magpie-community/inferyard"]
}
```

Then run `opencode auth login` and select **InferYard**.

### Sign-in Methods

1. **Auto-discover local InferYard Studio (recommended)**: Zero-input connection. Verifies the local `mcp-endpoint.json` file and pings Studio's MCP server. Does **not** persist Studio's rotating per-launch bearer token; instead stores a lightweight `"auto"` marker and reads the current `mcp-endpoint.json` on demand, so restarting InferYard Studio never requires signing in again.
2. **Custom InferYard Studio `mcp-endpoint.json` path**: Connects to a non-standard discovery file path (for custom config directories or isolated profiles).

## Discovery & Security Boundaries

- **Read-only discovery**: Reads only `InferYard Studio/mcp-endpoint.json` and never creates directories or modifies Studio files.
- **Resolution order** (matches InferYard Studio's `os.UserConfigDir()`):
  1. Explicit custom path configured at sign-in
  2. `INFERYARD_STUDIO_MCP_ENDPOINT` environment variable
  3. OS default:
     - macOS: `~/Library/Application Support/InferYard Studio/mcp-endpoint.json`
     - Windows: `%APPDATA%\InferYard Studio\mcp-endpoint.json` (fallback: `%USERPROFILE%\AppData\Roaming\InferYard Studio\mcp-endpoint.json`)
     - Linux / other: `$XDG_CONFIG_HOME/InferYard Studio/mcp-endpoint.json` (fallback: `~/.config/InferYard Studio/mcp-endpoint.json`)
- **Strict loopback & symlink checks**:
  - Checks `lstat` before reading and refuses symlinks or non-regular files.
  - Accepts only plain `http://` loopback URLs (`127.0.0.1`, `localhost`, `[::1]`) with no embedded credentials (`userinfo`).
  - Never sends Studio's MCP bearer token to any non-loopback address or to inference engines, never logs or exposes the token in errors, and disables HTTP redirects (`redirect: "error"`).

## Model Naming & Routing

- **Local running services** (`state === "running"`):
  - Normalizes `0.0.0.0` / `[::]` endpoints (when LAN access is enabled in Studio) to `127.0.0.1` and ensures `/v1`.
  - Uses `served_model || model_name || model` as the model ID when unique; appends `@<engine>` (and `@<port>` if still colliding) when multiple running services serve the same model name.
  - Display name: `<model> (<engine>)`.
- **Remote tunneled services**:
  - Includes services on online paired remote nodes only when an active local loopback tunnel matches `(node_id, service_id)`. Remote services without an active local tunnel are skipped.
  - Model ID: `<node-slug>/<model>` (with `@<engine>` / `@<port>` disambiguation when needed).
  - Display name: `[<nodeName>] <model> (<engine>)`.
- **`current`** (needs an InferYard Studio release after v0.0.69):
  - A fixed model ID for whichever model is current in Studio. Pick it once and keep it when you start or select another model there.
  - Requests go through Studio's loopback gateway, so `current` works only while Studio is open. Its context size is read when the model list is fetched.
  - Older Studio versions list only the running models, as before.
- **Dynamic per-service routing**:
  - Each inference request is rewritten to the target service's local `/v1/...` endpoint with `body.model` restored to the engine's real served model identifier, preserving streaming, tools, reasoning, and all other request fields.
  - If a newly started service is missing from cache, or a cached port refuses connections after a service restart, the plugin refreshes Studio's live service list once. If the service is stopped, it returns an OpenAI-formatted HTTP `503` error locally without sending prompts to the wrong port.

## License

MIT
