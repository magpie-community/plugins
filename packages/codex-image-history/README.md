# Codex Image History

A Magpie/Catboss gateway middleware that reduces redundant historical image payload transmission and upstream bandwidth for Codex. It replaces historical image parts with text references, while keeping current-turn uploads, tool reads and root-task images available throughout the turn.

Each request carries its turn identity in `client_metadata`. Individual messages can carry their owning turn in `internal_chat_message_metadata_passthrough`. This middleware compares those identities instead of deduplicating image bytes. Reading the same file again creates a current-turn input, so the image is sent again.

## Install

```sh
magpie plugin add @magpie-community/middleware-codex-image-history
magpie plugin options codex-image-history '{"mode":"observe","log":true}'
```

Catboss uses the equivalent `catboss plugin` commands. Use the plugin name shown by `plugin list` if the installation reports a different identifier.

Observe mode reports candidate counts and sends the original request. After checking representative requests, enable filtering:

```sh
magpie plugin options codex-image-history '{"mode":"enforce"}'
```

## Options

| Option | Default | Behavior |
| --- | --- | --- |
| `mode` | `"observe"` | `observe` returns the original request; `enforce` applies historical image replacement. |
| `sessions` | `[]` | An optional list of thread/session IDs to filter. An empty list covers all matching Codex requests. |
| `legacyTimestamps` | `false` | For older messages missing turn ownership, allow UUIDv7/message creation-time inference before the latest user message, with a five-second protection margin. |
| `log` | `false` | Log counts, mode and estimated removed image-URL bytes. |
| `enabled` | `true` | Enable request processing. |

The default ownership rule keeps the latest user message, current-turn messages, root-turn messages and images with unknown ownership. Historical `input_image` parts become `input_text` placeholders. Existing text, file paths, message IDs, tool-call IDs, tool results, credentials and routing choices are retained. Matching content-kind annotations are updated in place.

Compaction requests retain their full input so the summarizer can extract visual facts. Recognized forms are `compaction_trigger`, a `context_management` compaction entry and the standard Codex checkpoint prompt in the latest user message. Custom checkpoint prompts should retain that standard prefix when this protection is desired.

## Compatibility and image retrieval

The hook runs on `agent=codex`, `protocol=responses` requests with an inline `input` array and a current turn ID. It handles image parts in top-level items' `content` and array-valued `output`. Other shapes and other agents pass through. Exceptions preserve the incoming request.

Turn metadata and `input_image` shapes were verified with Codex CLI `0.174.0-alpha.17` and Catboss `v26.12.09.1155`. Newer clients should first be observed with representative uploads and tool reads. With incomplete metadata, keep the default rule or explicitly opt into timestamp compatibility after inspecting the client's message IDs.

The original attachments remain in the client's local history. Existing local image paths are copied into placeholders where available; the original file must remain accessible for a tool to reread it. Without a file path, the placeholder asks the agent to reload the original attachment. Historical images remain available to the model through this explicit reread workflow rather than being included on every subsequent turn.

The hook runs after the client has sent the request to the local gateway, so savings apply to gateway-to-upstream traffic. Changing historical content can invalidate the affected prompt-cache suffix on the first filtered request. Subsequent identical transformed prefixes can be cached again. Latency also depends on model load and context length.

## Scope compared with existing plugins

`history-trim` primarily reduces textual history. Image compression/deduplication plugins optimize image encoding or repeated image bytes. This package instead uses Codex turn ownership to decide when an image should be sent at all: current uploads and explicit rereads stay, confirmed historical images become text references. It uses a single import-free gateway hook with no network or filesystem access.

## Validation and rollback

```sh
bun test packages/codex-image-history
bun scripts/check.mjs codex-image-history
MAGPIE=/path/to/magpie scripts/try.sh codex-image-history
magpie plugin off codex-image-history
```

The fixtures use synthetic content and exercise uploads, tool reads, rereads, root turns, compaction, missing metadata, optional legacy inference, immutable inputs, call pairing and observe mode. Test installation in a sandbox HOME before enabling it on working sessions.

中文：减少无用的历史图片明细重复传输，降低网关到上游的传输带宽。按 Codex 轮次保留本轮上传、主动读取和父任务图片，将已确认属于旧轮次的图片替换为文字与已有路径。默认观察模式，缺少归属标识的图片继续保留；旧格式时间推断需主动开启。压缩输入保持完整，异常时透传原请求。日志为模式、计数和节省字节估算。使用猫老大时，将上面的 `magpie` 命令替换为 `catboss`。
