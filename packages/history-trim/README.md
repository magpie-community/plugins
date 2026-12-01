# @magpie-community/middleware-history-trim

A request's history, sent smaller, as [magpie](https://usemagpie.ai) gateway middleware. It folds a run of blank lines, drops a system/developer prompt written twice and a message repeated right after itself, and cuts a past tool result longer than `maxToolLength` at a line or word boundary — with prompt-cache guards across Chat, Anthropic, Responses and Gemini requests.

Install it from magpie's **Plugins › Discover**, or with `magpie plugin add @magpie-community/middleware-history-trim`. Set its options under **Plugins › Installed › Options**, or with `magpie plugin options history-trim '<json>'`.

## Options

```json
{ "maxToolLength": 2000 }
```

**`maxToolLength`** (the default, `2000`). A tool result from an earlier turn longer than this many characters is cut to it, at the nearest word boundary within 80 characters, and ends with `\n...[truncated]`. A cut never splits an emoji or another surrogate pair in half, and never emits a result longer than or equal to the original.

- The turn being sent now — every item after the last assistant/model turn (plus `keepRecentTurns` completed turns before it) — is never rewritten by any step. A history with no model turn in it is left whole too.
- Tool outputs are cut in Chat `role: "tool"`, Anthropic `tool_result` blocks (both string and total-budgeted `text` part arrays, preserving non-text parts such as images), Responses `function_call_output`, and Gemini `functionResponse.response` string fields.
- A number below `256` or above `1000000` falls back to `2000`.

**`compressToolResults: false`**. Leaves every tool result whole. The other steps still run.

**`preserveSystemPrompt: true`**. Keeps `system` and `developer` messages (and Anthropic `body.system`) out of all steps: not folded, not deduplicated, not dropped as a repeat.

**`respectCacheControl: true`** (default `true`). Freezes every message at and before the last `cache_control` breakpoint in history (and top-level `body.system` when any history message carries `cache_control`), so cached prompt prefixes are never invalidated. Set to `false` to trim across breakpoints.

**`keepRecentTurns`** (default `0`). Number of most recent completed model turns to keep untouched in addition to the current turn (`0`–`100`).

**`minHistoryChars`** (default `0`). Minimum total payload characters in history before trimming runs (`0`–`10000000`).

**`minSavingsChars`** (default `0`). Minimum total characters a rewrite must save; otherwise the original request goes out unchanged (`0`–`10000000`).

**`truncationMode`** (default `"head"`). `"head"` keeps the beginning; `"head-tail"` keeps 65% head and 35% tail (preferring line boundaries within 80 characters) joined by `\n...[truncated N chars]...\n` so trailing error stacks survive.

**`preserveToolErrors: true`** (default `false`). Leaves Anthropic `tool_result` blocks with `is_error: true` and Gemini `functionResponse.response` carrying a non-empty `error` string untouched.

**`foldContentBlocks: true`** (default `false`). Also folds whitespace inside array-form text blocks (`type: "text"` / `"input_text"` / `"output_text"`), skipping blocks with `cache_control` when `respectCacheControl` is enabled.

Nothing sent once is dropped. Apart from the tool-result cut, every step removes only what is there twice: a second `system`/`developer` message with the same text, and an adjacent message equal to the one before it in every field — role, content, `tool_calls`, `name` — excluding tool results and Gemini `functionCall`/`functionResponse`/`thoughtSignature` items.

**Prompt cache.** Dropping a message or folding whitespace changes the prefix of the request, and a provider caches on that prefix. By default `respectCacheControl` preserves explicit `cache_control` prefixes; on providers with implicit prefix caching, pairing `keepRecentTurns` with `minHistoryChars` and `minSavingsChars` (for example `{"keepRecentTurns": 1, "minHistoryChars": 8000, "minSavingsChars": 500}`) avoids breaking a warm cache for tiny savings.

Supports Chat and Anthropic (`body.messages`, `body.system`), OpenAI Responses (`body.input`, leaving `body.instructions` intact), and Gemini (`body.contents`, leaving `systemInstruction` and `thought`/`thoughtSignature` parts intact). Unrecognized bodies pass unchanged.

Derived from OmniRoute's lite engine (`open-sse/services/compression/lite.ts`, MIT); what was left out and the intentional differences and extensions are listed in `PROVENANCE.json`.

---

中文：把请求的历史发得更小——连续空行折叠成一行空行、逐字重复的 `system`/`developer` 提示与紧挨着重复的消息去掉、历史中超过 `maxToolLength` 的工具结果截断并标上 `[truncated]`，同时提供 Prompt Cache 保护与多协议支持。正在发送的这一轮（最后一条模型回复之后的消息，以及通过 `keepRecentTurns` 额外保留的最近完整轮次）四步都不碰；整段没有模型回复的首轮请求同样原样发出。

- **缓存保护（默认开启 `respectCacheControl: true`）**：历史中最后一个带 `cache_control` 的消息及其之前的所有前缀完全冻结（若历史含 `cache_control`，顶层 `body.system` 也一并冻结）。配合 `keepRecentTurns`、`minHistoryChars` 与 `minSavingsChars`，可避免为省少量字符而击穿前缀缓存。
- **工具结果截断增强**：修复原文本仅略长于 `maxToolLength` 时加后缀反而变长的倒挂问题；Anthropic 数组型 `tool_result` 改为按整块总长度分配预算并保留图片等非文本块；支持 `truncationMode: "head-tail"`（65% 头 + 35% 尾，保留末尾报错堆栈）及 `preserveToolErrors: true`（跳过 `is_error: true` 与 Gemini 含 `error` 字段的报错输出）。
- **多协议与格式覆盖**：除 Chat 与 Anthropic（含 `body.messages`、顶层 `body.system`、`role: "developer"` 及可选 `foldContentBlocks: true` 折叠数组文本块）外，新增支持 OpenAI Responses（`body.input` / `function_call_output`，保持 `body.instructions` 原样）和 Gemini（`body.contents` / `functionResponse`，保持 `systemInstruction` 与 `thought` / `thoughtSignature` 原样）。
