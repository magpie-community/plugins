# @magpie-community/middleware-history-trim

A request's history, sent smaller, as [magpie](https://usemagpie.ai) gateway middleware. It folds a run of blank lines, drops a system prompt written twice and a message repeated right after itself, and cuts a past tool result longer than `maxToolLength` at a word boundary.

Install it from magpie's **Plugins › Discover**, or with `magpie plugin add @magpie-community/middleware-history-trim`. Set its options under **Plugins › Installed › Options**, or with `magpie plugin options history-trim '<json>'`.

## Options

```json
{ "maxToolLength": 2000 }
```

**`maxToolLength`** (the default, `2000`). A tool result from an earlier turn longer than this many characters is cut to it, at the nearest word boundary within 80 characters, and ends with `\n...[truncated]`. A cut never splits an emoji or another surrogate pair in half, and never emits a result longer than or equal to the original.

- The turn being sent now is never cut, and never rewritten by any of the four steps. A message at or after the last assistant message is the history the model has not read yet, so it goes out whole — a patch line, a Markdown hard line break or a trailing tab in it survives; a history with no assistant message in it is left whole too.
- Both shapes are cut: a Chat `role: "tool"` message whose content is a string, and an Anthropic `tool_result` block inside a content array, whether its content is a string or an array of `text` parts (budgeted across the whole `tool_result` while preserving non-text parts such as images).
- A number below `256` or above `1000000` is not a length anyone means, and falls back to the default.

**`compressToolResults: false`**. Leaves every tool result whole. The other three steps still run.

**`preserveSystemPrompt: true`**. Keeps system messages (and `developer` / `body.system` when opted in) out of all four steps: not folded, not deduplicated, not dropped as a repeat.

**`truncationMode`** (default `"head"`). `"head"` keeps the beginning; `"head-tail"` keeps 65% head and 35% tail (preferring line boundaries within 80 characters) joined by `\n...[truncated N chars]...\n` so trailing error stacks survive.

**`preserveToolErrors: true`** (default `false`). Leaves Anthropic `tool_result` blocks with `is_error: true` and Gemini `functionResponse.response` carrying a non-empty `error` string untouched.

**`foldContentBlocks: true`** (default `false`). Also folds whitespace inside array-form text blocks (`type: "text"` / `"input_text"` / `"output_text"`).

**`trimDeveloper: true`** (default `false`). Treats `role: "developer"` as a system role for deduplication and `preserveSystemPrompt`.

**`trimAnthropicSystem: true`** (default `false`). Also folds and deduplicates Anthropic top-level `body.system` (unless `preserveSystemPrompt: true`).

**`trimResponses: true`** (default `false`). Also trims OpenAI Responses requests (`body.input` / `function_call_output`, leaving `body.instructions` intact).

**`trimGemini: true`** (default `false`). Also trims Gemini requests (`body.contents` / `functionResponse.response`, keeping short fields whole and leaving `systemInstruction` and `thought`/`thoughtSignature` parts intact).

Nothing sent once is dropped. Apart from the tool-result cut, every step removes only what is there twice: a second system message with the same text, and a message equal to the one before it in every field — role, content, `tool_calls`, `name` — neither of them a tool result.

**Prompt cache.** Dropping a message or folding whitespace changes the prefix of the request, and a provider caches on that prefix: the request after each change, and every turn of a conversation whose history keeps changing, is billed as uncached input. On a long history read back many times that is a fraction of what the steps save; on a short history that would have been a cache hit every turn it can cost more than it saves.

By default only `body.messages` is read, so a Chat or an Anthropic request acts out of the box and Responses/Gemini/unrecognized requests pass unchanged unless opted in.

Ported from OmniRoute's lite engine (`open-sse/services/compression/lite.ts`, MIT); what was left out, and the places this one deliberately differs or extends, are listed in `PROVENANCE.json`.

中文：把请求的历史发得更小——连续空行折叠成一行空行、逐字重复的 system 提示与紧挨着重复的消息去掉、历史中超过 `maxToolLength` 的工具结果在词边界处截断并标上 `[truncated]`。正在发送的这一轮（最后一条 assistant 之后的消息）四步都不碰：补丁行、Markdown 硬换行、行尾空白原样发出；整段没有 assistant 的首轮请求同样原样发出。默认行为与 0.1.2 保持一致，新增两点通用修复（原文本仅略长于 `maxToolLength` 时不反向变长；Anthropic 数组型 `tool_result` 按整块总长度分配预算并保留图片等非文本块），其余扩展均为 opt-in（默认关闭）：`truncationMode: "head-tail"`（65% 头 + 35% 尾保留末尾堆栈）、`preserveToolErrors: true`（跳过报错输出）、`foldContentBlocks: true`（折叠数组文本块）、`trimDeveloper: true`、`trimAnthropicSystem: true`、`trimResponses: true`（OpenAI Responses `body.input`）及 `trimGemini: true`（Gemini `body.contents`，仅裁剪超长字段、保留短字段与 `systemInstruction`/`thought`）。prompt cache 的账：删一条消息或折叠空白都会改掉请求前缀，提供方按前缀缓存，改动后的那次请求、以及历史一直在变的后续轮次，输入按未缓存价计费——历史长且反复回读时这笔开销只占省下的一小部分，历史短且本来每轮都命中缓存时可能得不偿失。
