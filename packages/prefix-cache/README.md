# Magpie Prefix Cache

A Magpie gateway hook for Responses API clients such as Codex and Pi. When a new session replays existing conversation history, the hook can reuse the earlier session's `prompt_cache_key`. The client keeps its own session ID, messages and tools. Cache hits depend on the upstream provider, the exact prompt prefix and cache availability.

## Install

```sh
magpie plugin add @magpie-community/gateway-prefix-cache
magpie plugin list
```

For a local checkout, run `magpie plugin add "$PWD"` in the repository. Install only one copy. To disable or remove it, pass the exact spec shown by `magpie plugin list` to `magpie plugin off` or `magpie plugin rm`.

## Matching and limits

A T3 side chat can start with a short handoff summary while the main thread is still running. Without a replayed prefix, the hook cannot reuse the missing history. For the best chance of reuse, fork from a completed turn and check that the new session includes that history.

- Only Responses requests with a model and an existing `prompt_cache_key` of 1–128 characters qualify. Start a fresh conversation after installation to seed the in-memory index.
- On the first request for each key, compare selected message boundaries within the same origin, caller, agent and model. A long user prompt (roughly 2,048 characters) or a user and assistant exchange (roughly 512 characters) can seed an entry. A deeper boundary around 16,384 characters helps distinguish branches. Recognized Codex project instructions alone do not seed the index.
- Prefer matches including instructions and tools. For conversations with replies, allow a history-only match if the configuration changed. Top-level item IDs and status are ignored. Similar templates can select the same route even for unrelated sessions. This is a heuristic, not proof of a fork.
- Keep the selected key on subsequent requests, including those using `previous_response_id`. A short or incremental first request cannot adopt a parent later. A later full request can still seed its own route. Each map holds at most 4,096 entries. Bindings expire after 15 minutes idle or a host restart.
- Only `prompt_cache_key` is rewritten. Magpie may serialize the full request when a key changes. For very large histories this can add latency.

## Privacy and testing

The hook sees request bodies in Magpie's Bun host. It keeps routing keys, caller scope, timestamps and non-cryptographic fingerprints in memory. It does not store prompt text, query a database, write files or make network calls. Use in a trusted gateway where callers are distinguishable. A shared caller identity is not a tenant boundary. Avoid embedding secrets in cache keys.

Run `bun test` locally. Tests use synthetic messages and need no credentials. To check upstream behavior, send a long conversation and then replay it with a new session and cache key under the same caller and model. Inspect `usage.input_tokens_details.cached_tokens` and compare with the hook disabled.

## 中文说明

在 Magpie 网关中按对话前缀复用 `prompt_cache_key`，适用于通过 Responses API 发送历史记录的 Codex、Pi 等客户端。安装后先在主线程发起请求，再开侧聊。只有首次请求会选择缓存键，之后沿用绑定。插件不查 T3 数据库，不保存对话原文。相似模板可能匹配到相同路由，实际命中率取决于上游。仅建议在可信网关中使用。若 T3 在主线程运行期间只传递摘要，插件无法复用省略的历史。建议从已完成的轮次分叉，并确认新会话包含原始历史。

## License

MIT
