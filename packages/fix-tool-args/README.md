# fix-tool-args

magpie gateway middleware: repairs tool-call arguments a vendor streams as
invalid JSON, before the agent client parses them.

Some models — small and free ones especially; xfyun `spark-x2.6` is the
confirmed case — drop the quotes around a string value while streaming a
tool call's arguments:

```
{"pattern":**/*fd86512e*}
```

A strict client (pi-ai, which DeepSeek Harness embeds) parses that at
`message_stop`, throws `tool input is invalid JSON`, classifies it
`MALFORMED_RESPONSE` — which is not retryable — and **the whole turn is
lost**, tool call and text alike. The failure is intermittent (a sampling
artifact), so it surfaces as random lost turns in long sessions.

This middleware holds a tool call's argument fragments as they stream,
and at the chunk carrying `finish_reason` emits them as one whole call:

- the joined arguments, when they already parse as a JSON object;
- else a conservative repair, when the repair parses:
  - a bare **key** (a run in an object's key slot that a `:` follows)
    is quoted: `{pattern:**/*x*}` → `{"pattern":"**/*x*"}`;
  - a bare **value** (a run in a value slot that is not exactly
    `true`/`false`/`null` or a JSON number) is quoted up to the next
    structural character — colons and internal spaces belong to it:
    `{"path":C:/x y}` → `{"path":"C:/x y"}`.
    A `,` or closing bracket still ends the value (the run cannot be
    told apart from the next member's), so a command that needs one —
    `ls a, b` — is left broken;
  - a `,` directly before `}` or `]` is dropped (trailing comma);
  - a raw control character inside a string is escaped (the same fix
    pi-ai's own `repairJson` applies client-side);
  - a backslash before an invalid escape inside a string is doubled the
    same way (the shape in deepseek-harness#14676): `{"file_path":"D:\Work"}` → `{"file_path":"D:\\Work"}`.
    **Only invalid escapes are doubled.** An escape that is already valid in
    JSON is kept as written: `\n` stays `\n`, `\u0041` stays `\u0041`.
    That means a Windows path containing `\new.txt` becomes `D:\Work` + a
    newline + `ew.txt`, and `\bar.txt` gets a backspace for `\b` — these
    are valid escapes, not invalid ones. pi-ai's `repairJson` behaves the
    same way, so this is not a regression against the client, but the
    repair is not a general Windows-path fixer. An ambiguous trailing
    backslash before a closing quote is left for the client to handle;
- else the arguments as they came: genuinely broken input is handed over
  unchanged, and the client sees the failure it would have seen without
  the middleware. It never invents values.

Everything else passes untouched: text and reasoning deltas, `[DONE]`,
usage, choices the middleware did not hold fragments for. A chunk that
carries a fragment keeps its `content`, `reasoning_content` and `role`;
only its `tool_calls` are taken out while the call is held, and the chunk
keeps its own fields (`usage`, `id`, `model`) even when its delta held
nothing else. The emitted finish chunk keeps the original `finish_reason`
and the rest of its delta, and each held call keeps the `id` and `name`
its first fragment gave. Clients merge fragments by index, so one
whole-argument fragment per call is exactly what a well-behaved vendor
would have sent. With more than one choice in a chunk, each choice's
calls are keyed by both the choice's `index` and the tool-call `index`:
a choice keeps its own `finish_reason` and receives only the calls its
own fragments built, so two choices that both emit `tool_calls.index 0`
never merge, and one choice finishing never flushes another choice's
unfinished calls. A choice that finishes alone only clears its own held
calls; other choices keep theirs until their own `finish_reason` arrives.

Two stream shapes lose calls, because magpie has no end-of-stream hook:
a stream cut before `finish_reason`, and a stream that ends at `[DONE]`
with no `finish_reason` at all. Both leave the fragments held; a client
that defaults a fragment's missing `index` to 0 would have joined them
without the middleware. A fragment with no `index` and no `id` continues
the last held call, so a vendor that sends `index` only on the first
fragment is not split in two. A new call that carries no `index` is given
one past the highest slot currently held on its own choice, so it never
lands on a slot an explicit index or another choice already took. The
reverse holds too: when a fragment with an explicit `index` lands on a slot
an index-less call was given, and that call is already a complete object,
a fragment that doesn't repeat its `id` (or brings a name or argument text)
is the vendor's own new call. It moves to the next free slot on its choice,
and the vendor's later pieces of that `index` follow it there, so the
emitted `index` of a moved call is not the vendor's. While the index-less
call is still incomplete, the fragment continues it. A
fragment that repeats a call's `id` and
carries no `index` continues that call as well, so a vendor that sends the
id on every argument piece keeps one call; a different `id` is a different
call, and the same `id` on two choices stays two calls. Some relays reuse
one id for several calls: once a hold's joined arguments are already a
complete object (after the same repair this middleware applies at emission),
a further same-id piece with a non-empty argument or a function name starts
a new call. An unnamed piece with no arguments, or only whitespace, still
joins; a normal continuation of an incomplete object also joins.

A piece with text but no name is not assumed to be a continuation: if the
hold it would join is already complete, the text starts a new call and the
missing name stays missing — no name is invented. Where an earlier piece is
an unrecoverable prefix of an object, the middleware cannot tell it apart
from a continuation; it keeps joining pieces and hands the unrepaired text
over unchanged, the same as without the middleware.

All hooks are wrapped: a throw inside the middleware is logged by magpie
and the event passes as it was (fail-open).

## Install

```sh
magpie plugin add @magpie-community/middleware-fix-tool-args
```

## Options

| option | default | what |
|---|---|---|
| `mode` | `"repair"` | `"off"` passes every event untouched |

## Where it sits

It repairs what the vendor streams. It does not touch request history:
arguments that reached the client in a past turn are the client's, and a
model reading its own broken call back sees what it sent.

## Protocols

It acts on OpenAI Chat Completions-style streams only: chunks whose
`choices[].delta` carries `tool_calls`. An Anthropic Messages stream
(`input_json_delta`) and an OpenAI Responses stream pass through
untouched, and so does a non-streaming chat body — only streamed chat
deltas are held and repaired. An agent that talks to magpie in one of
those other protocols gets nothing from this middleware: a Claude Code
or Codex user should not expect it to fix their tool arguments.

## Streaming behavior

Holding the fragments is how the repair works, and it holds every tool
call's arguments — valid ones included — until the chunk carrying
`finish_reason`, then emits them as one whole argument fragment. Tool
arguments therefore do not stream to the client incrementally anymore:
a consumer that renders them as they arrive sees each call's arguments
once, at the end of the turn. That latency is the trade-off for being
able to repair the stream at all; if a vendor never needs the repair,
turn the middleware off (`mode: "off"`).

## Provenance

Built against the real failure of one xfyun spark-x2.6 session
(`{"pattern":**/*fd86512e*}` streamed in two fragments), verified
end-to-end through a real magpie gateway with a real spark-x2.6 upstream
(the corrupt case repaired, an untouched stream byte-equivalent), with
unit cases for bare keys, bare values, trailing commas, parallel calls,
empty arguments, unreparable input and garbage events.

## License

MIT
