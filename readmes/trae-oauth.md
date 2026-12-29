# TRAE-OAuth

Trae CN / Trae Global provider plugin for [Magpie](https://github.com/yetone/magpie) and OpenCode (`trae-oauth`, v0.4.0).

Built on [`@magpie-community/opencode-trae-auth`](https://github.com/magpie-community/plugins/tree/main/packages/trae) (MIT). Uses Trae CN's official encrypted V5 channel (`/api/agent/v5/generate` on `api5-normal.mchost.guru`) with a **hybrid stateful engine** (`context_id` + `history_id_list` + `tool_results` + `user_followup`, backed by bounded active-turn reasoning replay on stateless cold starts), large-context `mode_type=2`, lossless routing-group overflow, delta billing settlement, and hardened agent-v3 fallback.

## Architecture & Capabilities

- **Official Encrypted V5 Primary Channel (No Spoofed Risk Headers)**
  - Consumer Trae CN preset requests go through `POST /api/agent/v5/generate` with AES-256-GCM body sealing and Trae CN 3.4.44 (`20261222`) version headers. No `X-Helios`, `X-Medusa`, or `X-Neptune` headers are sent on `/api/agent/v5/generate` (image turns still upload via `agentv3.mjs:uploadImage` to `/api/ide/v1/get_resource_upload_url`).
  - Enterprise Trae CN seats (`console.enterprise.trae.cn`), enterprise built-in models (`config_source=2`), and Trae Global stay on their native paths and billing pools.
- **Large Context via `mode_type=2` + Lossless `400 context_length_exceeded` Overflow**
  - Sets `run_context.agent.mode_type = 2` (same unit credit cost as `mode_type = 0`, with automatic per-`(model, function)` downgrade to `mode_type = 0` and 1-hour TTL cache if a model rejects it).
  - Keeps `variables.input` and `variables.raw_input` empty on V5 and holds `current_time` to `00:00:00` of the Beijing date for stable KV-cache prefixes.
  - Prompts up to **1,450,000 UTF-8 bytes** ride directly in `user_message.messages[0].text_content`. Prompts between **1.45 MB and 3.8 MB** automatically offload the system + earlier conversation prefix into `variables.environment_context` while keeping the active turn (and any active images) in `user_message`, bypassing Trae's 1.5 MB `4044` single-message gate and reaching **~650k+ tokens** (both English and Chinese) with full KV-cache hits. Requests past **3,800,000 bytes**—or server `4026`/`4044` responses—return HTTP `400` (`type: "invalid_request_error"`, `code: "context_length_exceeded"`) so Magpie routing groups fail over cleanly without cooling down Trae CN accounts.
- **Hybrid Native Stateful V5 Engine + Active-Turn Reasoning Fallback**
  - Maintains a per-plugin-instance LRU checkpoint store (`v5session.mjs`, 1,024 immutable checkpoints, 2-hour idle TTL) indexed by `(account, device, model, function, modeType, sees)` + canonical SHA-256 post-reply prefix hashes.
  - **Same-turn tool loops (`tool_results`)**: reuses `(context_id, history_id_list, turn)` to answer single or parallel `DeferExecuteTool` calls incrementally—preserving Trae's cloud-native interleaved `reasoning_content`, eliminating repeated `ToolSearch` round-trips, supporting inline `ToolResult.images` (`data:image/*;base64,...` up to 1 MB, falling back cleanly to TOS upload for oversized/remote images), and folding trailing `<system-reminder>` user messages without breaking tool chains.
  - **Cross-turn follow-ups (`user_followup`)**: reuses `conversation_id` + `history_id_list` with a fresh `user_message_id` and updated `run_context` (omitting stale `context_id`), keeping full server-side history, zero extra `ToolSearch` rounds, dynamic tool/effort updates, and per-turn billing isolation. Supports native `history_id_list` rollback on client edit/retry.
  - **Transparent self-healing & cold-start reasoning replay**: pre-stream stateful rejections (`5100013`, `4001`, `4026`, `4044`, `5900000`, `missing_history`) invalidate the stale session and retry once as `fresh` before `mode_type=2` downgrade or function-miss caches can be affected. On `fresh` cold starts (account/provider switch or failover), replays bounded active-turn `reasoning_content` (default cap 48,000 chars) strictly after the last real user message.
- **Tool Calling, Sub-Agent Protection & Reasoning Continuation**
  - Handles V5 `ToolSearch → DeferExecuteTool` continuation rounds with nested argument deep-merge (preserving repeated short deltas such as `\n\n`), keyword-filtered tool search, and `declaredCall` mapping for Trae's `Task` to a client's unique sub-agent tool (returning `trae_task_unavailable` instead of looping on raw `Task` when the client has no sub-agent tool).
  - Surfaces a deterministic one-line capability note inside the system prefix when vision is enabled (`sees = true`) and the client declares a built-in local image reader (such as `Read` with image support or `view_image`), compensating for Trae V5's deferred loading hiding tool descriptions on the initial turn without perturbing KV-cache prefixes (disable via `TRAE_V5_VISION_HINT=0`).
  - Recovers router-rejected direct client tool calls (when Trae V5 suppresses `tool_call_delta` and writes `"Tool's name X is not available in given tool list"` into `event: history`) directly from the round's final assistant history message with zero extra round-trips, falls back to server-assembled history arguments when `DeferExecuteTool` deltas break, and retries unrecoverable/undeclared rejections in-context (up to 2 rounds) instead of silently ending with `finish_reason: "stop"`.
  - Continues reasoning-only rounds on the same `context_id` + `history_id_list` (up to 3 rounds) with a buffered prefix deduper and per-round header/stream stall timeouts (`V5_STALL`).
- **Billing & Prompt-Cache Settlement**
  - Reads settled `credits` and `cache_read_token` from `/api/v1/commercial/get_session_usage` keyed by `turn.user_message_id`, populating `usage.credit`, `usage.credits`, and `usage.prompt_tokens_details.cached_tokens`.
- **Hardening & Emergency Fallback**
  - 4 MB UTF-8 line and event cap on both V5 and legacy SSE parsers; non-blocking reader cancel on stall/abort; enterprise direct endpoints restricted to `https:` (or loopback `http:`); diagnostic logs written to `~/.config/trae-oauth/diag.jsonl` on abnormal tool drops.
  - Retains the hardened agent-v3 fallback (`agentv3.mjs`) for `TRAE_TRANSPORT=v3` or endpoints that return 404 on V5.

## Configuration (Environment Variables)

| Variable | Default | Behavior |
|---|---|---|
| `TRAE_V5_OVERFLOW` | `error` | `error`: keep full history up to `MAGPIE_TRAE_V5_MAX_BYTES` and return `400 context_length_exceeded` above it. `clip`: trim oldest turns / head text instead of rejecting. |
| `MAGPIE_TRAE_V5_MAX_BYTES` | `3800000` | Total UTF-8 byte ceiling for V5 prompts (above 1,450,000 bytes the earlier prefix automatically offloads to `variables.environment_context`, avoiding `4044`). |
| `MAGPIE_TRAE_V5_INPUT_TOKENS` | *(unset)* | Optional token cap when clipping; setting a positive value switches overflow handling to `clip`. |
| `TRAE_V5_MODE_TYPE` | `2` | Default `run_context.agent.mode_type` (`2` for Max window, `0` for standard window). |
| `TRAE_V5_VISION_HINT` | `on` | Injects a deterministic system-prefix note naming deferred built-in local image readers (e.g. `Read`, `view_image`) when vision is enabled; set to `0` / `off` to disable. |
| `TRAE_V5_STATEFUL` | `on` | Reuses Trae V5 cloud sessions (`context_id` + `history_id_list` + `tool_results` / `user_followup`); set to `0` / `off` to force stateless mode. |
| `TRAE_V5_REASONING_REPLAY` | `on` | Replays active-turn `reasoning_content` on stateless/cold-start V5 turns; set to `0` / `off` to disable. |
| `TRAE_V5_REASONING_MAX_CHARS` | `48000` | Character budget for active-turn `reasoning_content` replay on stateless/cold-start V5 turns. |
| `MAGPIE_TRAE_V5_STALL_MS` | `120000` | Max stream no-progress wait and continuation header/stream timeout (ms) before returning `400 V5_STALL` (initial Round 0 headers use `askTrae`'s `streamHead`). |
| `TRAE_TRANSPORT` | *(v5)* | Set to `v3` to route consumer Trae CN requests directly through `agentv3.mjs` (3.8 MB prompt limit). |

## Install

```sh
magpie plugin rm @magpie-community/opencode-trae-auth@latest

# pick one
magpie plugin add github:mojingjing-git/TRAE-OAuth
# magpie plugin add trae-oauth      (npm, once published)
# magpie plugin add F:\path\to\this\folder      (local checkout)
```

Existing `trae-cn` / `trae-global` accounts in `~/.config/magpie/plugin-auth.json` are reused directly. Restart Magpie after installing or updating.

## Testing

```sh
node --check v5session.mjs v5bridge.mjs agentv3.mjs index.mjs opencode.mjs opencode2.mjs
bun test v5bridge.test.mjs
```

## Credits

MIT. Based on [`magpie-community/plugins`](https://github.com/magpie-community/plugins) `packages/trae`, © 2026 magpie-community contributors, which ports parts of [`shuishuipingan/trae2api-hub`](https://github.com/shuishuipingan/trae2api-hub). See [`LICENSE`](LICENSE), [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md), and [`UPSTREAM-README.md`](UPSTREAM-README.md).

---

## 中文说明

`trae-oauth`（`0.4.0`）是面向 [Magpie](https://github.com/yetone/magpie) 与 OpenCode 的 Trae CN / Trae Global 供应商插件，默认通过 Trae CN 3.4.44 官方加密 V5 通道（`api5-normal.mchost.guru/api/agent/v5/generate`）提供混合有状态与大上下文服务。

### 当前架构特性

- **官方加密 V5 混合有状态主通道**：
  - 个人版 Trae CN 预设模型默认走加密 V5，`/api/agent/v5/generate` 不发送 `X-Helios` / `X-Medusa` / `X-Neptune` 风控头；企业版席位（`console.enterprise.trae.cn`）、企业内置模型（`config_source=2`）与 Trae Global 保持各自原有通道与计费池。
  - 通过 `v5session.mjs` 维护按 `(account, device, model, fn, modeType, sees)` + 规范化消息后置前缀 SHA-256 索引的不可变 LRU 检查点缓存（1024 项，2 小时活跃 TTL）：
    - **同回合工具循环（`tool_results`）**：复用 `(context_id, history_id_list, turn)` 增量回传单/并行 `DeferExecuteTool` 结果，云端原生延续 `reasoning_content`、免重复 `ToolSearch`、支持 ≤1 MB 工具内联传图（`ToolResult.images`，超限/外链自动退回无状态 TOS 直传）并自动折叠尾部 `<system-reminder>` 消息。
    - **跨用户新回合（`user_followup`）**：复用 `conversation_id` 与 `history_id_list`、生成全新 `user_message_id` 与最新 `run_context`（不带旧 `context_id`），支持动态变更工具与思考强度、独立结算以及编辑重试时的原生 `history_id_list` 回滚。
    - **自愈重试与冷启动兜底**：开流前遇云端状态失效自动作废并透明重发 `fresh`（不污染 `mode_type=2` 降级与 `v5FnMiss` 缓存）；无状态首跳/切账号时自动回传受长度上限保护的当前活跃回合 `reasoning_content`（默认上限 48,000 字符），可通过 `TRAE_V5_STATEFUL=0` / `TRAE_V5_REASONING_REPLAY=0` 关闭。
- **大上下文与无损溢出切换**：
  - V5 默认启用 `mode_type=2`（与 `mode_type=0` 单位积分单价一致，遇模型拒绝自动按 `(model, function)` 降级 `mode_type=0` 并缓存 1 小时），突破 `mode_type=0` 约 190k tokens 的 `4026` 压缩限制。
  - V5 将 `variables.input` 与 `raw_input` 置空，并将 `current_time` 锚定为北京时间当日 `00:00:00`，保持跨轮 KV-Cache 前缀稳定。
  - 提示词 ≤ **1,450,000 UTF-8 字节**时原样放入 `user_message`；处于 **1.45 MB – 3.8 MB** 区间时，自动将系统提示与早期历史分流进 `variables.environment_context`、当前最新轮（及本轮图片）留在 `user_message`，绕过单条消息 1.5 MB 的 `4044` 限制，中英文均可承接约 **650K+ tokens** 且保持缓存命中。超过 **3,800,000 字节**或服务端返回 `4026`/`4044` 时，统一返回 HTTP `400`（`code: "context_length_exceeded"`），交由 Magpie 路由组无损切换，不冷却账号。
- **工具调用、直调恢复与推理续问**：
  - 支持 `ToolSearch → DeferExecuteTool` 续传与嵌套 JSON 参数深度合并（保留 `\n\n` 等短重复增量），对 Trae 内置 `Task` 映射到客户端唯一子代理工具，客户端无子代理工具时返回 `trae_task_unavailable` 防止死循环；启用视觉且客户端声明了内置本地读图工具（如支持图片的 `Read` 或 `view_image`）时，在系统前缀自动附带一行固定能力提示，弥补 V5 延迟加载隐藏工具说明的问题（不破坏 KV-Cache，可通过 `TRAE_V5_VISION_HINT=0` 关闭）。
  - 当长对话中模型直接调用客户端已声明工具（如 `Bash`）而被 Trae V5 路由拦截、不发 `tool_call_delta` 仅写入 `event: history` 时，直接从当轮最终助手 `history` 消息零往返恢复完整工具调用；`DeferExecuteTool` 分片参数解析缺工具名时同样回退到 `history` 组装结果；遇未声明工具或不可解析拦截则在同一上下文内自动续传重试（最多 2 轮），避免被吞成 `finish_reason: "stop"` 导致提前截断。
  - 只输出思考过程、无正文也无工具调用的回合，在同一 `context_id` 与 `history_id_list` 上自动续问（最多 3 轮），配合带确认缓冲区的思考前缀去重与单轮超时保护（`V5_STALL`）。
- **结算与缓存命中回填**：按 `turn.user_message_id` 读取 `/api/v1/commercial/get_session_usage`，回填真实 `credits` 与 `prompt_tokens_details.cached_tokens`。
- **安全加固与应急回退**：V5 与旧版 SSE 解析均强制 4 MB UTF-8 字节上限与非阻塞断流释放；企业直连仅允许 `https:` 或本机回环；支持通过 `TRAE_TRANSPORT=v3` 紧急切回已加固的 agent-v3 通道。

安装、环境变量与测试命令见上方英文部分，架构细项见 [`CHANGELOG-own.md`](CHANGELOG-own.md)。
