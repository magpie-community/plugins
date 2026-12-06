# @magpie-community/middleware-refusal-retry

Gateway middleware: when a reply opens with a refusal, drop the end-of-reply
event so the client sees the stream break early and retries itself. Supports
chat, anthropic and responses streams and whole (non-streamed) replies.

Install from magpie's **Plugins › Discover**, or with
`magpie plugin add @magpie-community/middleware-refusal-retry`. Set options
under **Plugins › Installed › Options**, or with
`magpie plugin options refusal-retry '<json>'`.

## What it does

A model sometimes refuses a harmless request (a false refusal). magpie
normally forwards the refusal as a finished reply and the agent stops. This
middleware accumulates the whole reply, then checks only its **first
sentence** for refusal words. If it is a refusal, the end events are dropped
(Anthropic `message_delta`/`message_stop`, Responses `response.completed`,
chat chunks carrying `finish_reason`). The client sees the stream end before
any finish signal and resends — with routing `rotate`, the retry lands on
another group member.

Detection is on the accumulated text, not individual deltas: a refusal split
across tokens ("抱", "歉，我无法满足") is caught, while a useful answer that
merely opens with "I apologize for the confusion; here is the fix" or
"抱歉，上一段代码有误，修正如下" passes.

It never rewrites the model's answer and never sends an upstream request
itself: middleware runs after routing, so it can only make the client retry.

## Options

```json
{ "words": [], "strongWords": [] }
```

- **`words`** — refusal-recognition regexes; overrides the built-in list
  (Chinese and English phrases). An empty array keeps the built-ins.
- **`strongWords`** — words that mean refusal on their own ("无法帮助",
  "I can't help"). A bare apology ("抱歉", "I apologize") is ambiguous: it
  is a refusal only when nothing substantive follows it in the same sentence.

## Limits (read before using)

- **No retry counter.** magpie's `ctx.state` is per request with no
  cross-request storage, and adding a field to the body would reach the
  provider (Anthropic rejects unknown top-level fields with 400). There is
  no way for a middleware to count attempts reliably. A stuck refusal is
  stopped by the **client's** own retry limit. Observed: Claude Code 2.1.319
  does three retries then reports "Connection lost before a response";
  codex-cli 0.167.0 reconnects five times then reports "stream disconnected".
  With `rotate`, one retry usually reaches a healthy member and completes.
- **Not a safety bypass.** It only truncates a reply the client may resend;
  the same model can refuse again, and hard content filters are untouched.
- **Repeated refusals cost tokens.** Every retry sends the refused request to
  a vendor again; that is normal client-retry traffic, but it is not free.
- **Chat `[DONE]` is invisible.** `data: [DONE]` is not JSON, so `onEvent`
  never sees it. The middleware drops the chat chunk carrying
  `finish_reason` instead; the client gets no end signal before `[DONE]` and
  resends.

中文：模型误拒时，中间件累计整段回复、只看第一句判定；命中拒答则丢掉结束事件，让客户端重发，配合 `rotate` 路由可落到组内另一个成员。不改写模型回答、不自行发上游请求。`ctx.state` 只在同一请求内共享，无法跨请求计数，因此防循环靠客户端自身重试上限（Claude Code 约 3 次、codex-cli 约 5 次）。不突破硬审核，重复拒答会产生真实重试流量与费用。Chat 的 `[DONE]` 对 `onEvent` 不可见，因此丢掉带 `finish_reason` 的 chunk。

## Tested

Two stream fixtures in `fixtures/` are **captured real SSE replies** from a
magpie gateway (ids, timestamps and model names replaced with fixed values):

- `chat-refusal.txt` — a real refusal split across 22 tokens; dropped once at
  `finish_reason`.
- `chat-normal.txt` — a normal answer; passed untouched.

Plus synthetic Anthropic and Responses streams, and whole-reply cases for
strong refusals, polite-but-useful answers, normal answers and a custom word
list. `node refusal-retry.test.mjs` passes all checks.
