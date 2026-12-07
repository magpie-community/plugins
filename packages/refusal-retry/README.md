# @magpie-community/middleware-refusal-retry

Gateway middleware for **streaming** replies: when the accumulated reply is a
refusal, drop the end-of-reply event so the client sees the stream break early
and retries itself. Supports chat, anthropic and responses streams. Whole
(non-streamed) replies are not handled — see Limits.

Install from magpie's **Plugins › Discover**, or with
`magpie plugin add @magpie-community/middleware-refusal-retry`. Set options
under **Plugins › Installed › Options**, or with
`magpie plugin options refusal-retry '<json>'`.

## What it does

A model sometimes refuses a harmless request (a false refusal). magpie
normally forwards the refusal as a finished reply and the agent stops. This
middleware accumulates the whole stream, then checks the first sentence for
refusal words. If it is a refusal, the end events are dropped (Anthropic
`message_delta`/`message_stop`, Responses `response.completed`, chat chunks
carrying `finish_reason`). The client sees the stream end before any finish
signal and resends the request.

Detection is on accumulated text, not individual deltas: a refusal split
across tokens ("抱", "歉，我无法满足") is caught. An ordinary answer that
merely contains a refusal word is not: "当前实现无法满足并发需求，我改成了加锁的版本",
"I apologize for the confusion. Here is the fix", "对不起。上面的命令写错了，正确的是 ls -la"
all pass. Concrete-work markers in the reply clear a false refusal.

## Options

```json
{ "words": [], "strongWords": [] }
```

Both are lists of regexes. **Empty or missing means "use the built-ins"** —
an empty array never means "match everything".

- **`words`** — weak refusal words (a bare apology like "抱歉", "I apologize").
  These are a refusal only when no concrete work follows in the same clause.
- **`strongWords`** — words that mean refusal on their own ("无法帮助",
  "I can't help", "无法满足"). A reply that also carries concrete work is
  still treated as an answer.

## Limits (read before using)

- **Streaming only.** Whole replies are left alone: magpie serves them with
  status 200 and a middleware cannot change that status, so an error field in
  the body does not make an OpenAI or Anthropic client retry. There is no
  `onResponse` hook.
- **No retry counter.** magpie's `ctx.state` is per request with no
  cross-request storage, and a field added to the body would reach the
  provider (Anthropic rejects unknown top-level fields with 400). The
  client's own retry limit stops a stuck loop. Observed: Claude Code 2.1.319
  does three retries then reports "Connection lost before a response";
  codex-cli 0.167.0 reconnects five times then reports "stream disconnected".
  If routing is `rotate`, each retry may reach a different group member —
  a refused prompt can be sent to several accounts per user turn. That is a
  real cost and a real risk; use a single upstream if you do not want that.
- **Not a safety bypass.** It only cuts a reply the client may resend; the
  same model can refuse again, and hard content filters are untouched.
- **Repeated refusals cost tokens.** Every retry sends the refused request to
  a vendor again.
- **Chat `[DONE]` is invisible.** `data: [DONE]` is not JSON, so `onEvent`
  never sees it. The middleware drops the chat chunk carrying
  `finish_reason` instead; the client gets no end signal before `[DONE]` and
  resends.

中文：只处理流式回复。累计整段文本后只看第一句判断拒答；拆成多个 token 的拒答能被识别，而"当前实现无法满足并发需求，我改成了加锁的版本"这类正常回答放过。空数组等于"用内置词表"，不会匹配一切。 magpie 的 `ctx.state` 不跨请求，无法计数，防循环靠客户端自身重试上限（Claude Code 约 3 次、codex-cli 约 5 次）。若路由是 `rotate`，每次重试可能落到不同账号，被拒的内容会被送到多个上游——这是真实费用与风险。不突破硬审核。非流式回复不处理，因为中间件改不了 200 状态码，客户端不会因为 body 里的 error 字段重试。

## Tested

Two stream fixtures in `fixtures/` are **captured real SSE replies** from a
magpie gateway (ids, timestamps and model names replaced with fixed values):

- `chat-refusal.txt` — a real refusal split across 22 tokens; dropped once at
  `finish_reason`.
- `chat-normal.txt` — a normal answer; passed untouched.

`refusal-retry.test.mjs` also covers the empty-options case (every reply must
pass through), four ordinary answers that merely contain refusal words (all
must pass), real refusals (all must be dropped), and synthetic Anthropic and
Responses streams. `node refusal-retry.test.mjs` passes all checks.
