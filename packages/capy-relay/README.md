# Capy Relay

[Capy](https://capy.ai) as a provider for magpie, on an OpenAI-compatible endpoint, with the
upstream **chain of thought** forwarded to the client. Unofficial.

Provider id: `capy-relay`.

## What it adds

- Capy's account plan as a subscription provider: sign in by importing the local Capy desktop
  session (read-only, Windows), with the browser sign-in, or by pasting a cookie.
- Capy's model catalog as magpie models, paid and free, with the free ad-supported ones first.
- The model's thinking is returned to the client:
  - `reasoning_content` on the OpenAI Chat Completions stream (and `message.reasoning_content`
    when not streaming), which magpie also turns into Anthropic `thinking` blocks on
    `POST /v1/messages` and reasoning summary events on `POST /v1/responses`;
  - it arrives before the answer, including before a tool call.

Without this plugin, magpie's Capy provider sends the thinking nowhere: Capy's public SSE stream
carries only the answer text.

## How the thinking is found

1. Capy's thread stream (`/api/v1/threads/{id}/stream`) has assistant frames with the answer text
   only.
2. The thinking is stored on the jam's assistant event:
   `payload.blocks[]` entries with `type: "thinking"` (the same data behind
   `usage.reasoningTokens`).
3. When the first assistant frame of a turn arrives, the plugin reads
   `GET /app/orgs/{org}/jams/{jam}/events?limit=50`, matches the event by its text, and emits a
   reasoning event before the answer text. The wait is bounded (about 3 s); a model that does not
   think just answers.

## Install

```sh
magpie plugin add @magpie-community/capy-relay
magpie plugin list                     # capy-relay (Capy Relay, N models)  not signed in
magpie plugin login capy-relay         # pick the local Capy session or a browser sign-in
```

Models are then available as `capy-relay/<model id>`, e.g.
`capy-relay/anthropic/claude-opus-5-5`.

## Limits

- The thinking comes as one block, not token by token: Capy writes it at commit time, and the
  plugin fetches it there.
- Reasoning is attached to text answers and to tool calls. For tool calls it is sent before the
  call.
- The machine (headless device) is the same one `magpie-capy` uses, in
  `%LOCALAPPDATA%\magpie-capy`; running both providers is fine, they share one device session. If
  the device drops, the next request reconnects it.
- It is a non-official client of Capy's app API. The upstream project's own README warns that
  accounts used this way can be suspended. Use an account you can afford to lose.

## 说明（中文）

把 Capy 接成 magpie 的一个 provider（provider id `capy-relay`），并把 Capy 上游的思维链回传给客户端：

- OpenAI Chat Completions：正文前先发 `delta.reasoning_content`，非流式在 `message.reasoning_content`；
- Anthropic Messages：magpie 会转成 `thinking` 块；
- Responses API：会转成 reasoning summary 事件；
- 工具调用前同样带思维链。

原理：Capy 的线程 SSE 只有正文，思维链写在 jam 的 assistant 事件 `payload.blocks[type=thinking]`
里；插件在首个 assistant 帧到达时回查事件，先发思考再发正文，最多等约 3 秒。

设备与 `magpie-capy` 共用 `%LOCALAPPDATA%\magpie-capy` 的 token，两个 provider 可以同时开。
非官方客户端，账号风险与上游一致。

## License

MIT. Derived from [baiz329/magpie-capy-server](https://github.com/baiz329/magpie-capy-server)
(MIT, Copyright (c) 2026 baijiu666, Modifications Copyright (c) 2026 baiz329); the reasoning
forwarding is added here.
