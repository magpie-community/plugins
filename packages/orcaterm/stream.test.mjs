// The upstream streams SSE frames whose `content` is this frame's addition
// and whose `fullContent`, when present, is the whole answer so far. Both
// have to come out as OpenAI deltas, with no word repeated and no answer
// cut short — including when a frame is split across TCP chunks.
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

// The suite fires far more than the account's ten-a-minute budget; lift the
// pacer so these tests measure the plugin, not the limiter.
process.env.ORCATERM_NO_PACE = "1"


const sse = (frames) => frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("") + "data: [DONE]\n\n"

const stream = (frames) => {
  const body = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode(sse(frames)))
      c.close()
    },
  })
  return _internal.upstreamToOpenAI(body, { model: "deepseek-chat-latest" })
}

const deltas = async (res) => {
  const text = await res.text()
  const out = []
  for (const line of text.split("\n")) {
    const t = line.trim()
    if (!t.startsWith("data:")) continue
    const p = t.slice(5).trim()
    if (p === "[DONE]") continue
    const j = JSON.parse(p)
    const d = j.choices?.[0]?.delta
    if (d?.content) out.push(d.content)
  }
  return out.join("")
}

test("per-frame additions are joined into the whole answer", async () => {
  const res = stream([{ content: "你" }, { content: "好" }, { content: "，世界" }])
  expect(await deltas(res)).toBe("你好，世界")
})

// Some deployments send the whole answer each time; the deltas must be
// worked out, or the client would see every word again and again.
test("cumulative frames are turned into deltas", async () => {
  const res = stream([
    { fullContent: "你" },
    { fullContent: "你好" },
    { fullContent: "你好，世界" },
  ])
  expect(await deltas(res)).toBe("你好，世界")
})

test("reasoning is streamed apart from the answer", async () => {
  const res = stream([{ reasoningContent: "先想" }, { content: "答案" }])
  const text = await res.text()
  const reasoning = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("data:") && !l.includes("[DONE]"))
    .map((l) => JSON.parse(l.slice(5).trim()))
    .map((j) => j.choices?.[0]?.delta?.reasoning_content ?? "")
    .join("")
  expect(reasoning).toBe("先想")
})

// A stream that stops without [DONE] still has to end the answer, or the
// client waits forever.
test("a stream with no [DONE] is still finished", async () => {
  const body = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('data: {"content":"ok"}\n\n'))
      c.close()
    },
  })
  const text = await _internal.upstreamToOpenAI(body, { model: "m" }).text()
  expect(text).toContain("[DONE]")
  const hasStop = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("data:") && !l.includes("[DONE]"))
    .some((l) => JSON.parse(l.slice(5).trim()).choices?.[0]?.finish_reason === "stop")
  expect(hasStop).toBe(true)
})

// A refusal arriving mid-stream must error the stream, not become answer
// text: as text it would read as a successful reply, and magpie would neither
// fail over nor rest the account.
test("an upstream error frame errors the stream", async () => {
  const body = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode("data: [ERROR]: quota exhausted\n\n"))
      c.close()
    },
  })
  const res = _internal.upstreamToOpenAI(body, { model: "m" })
  await expect(res.text()).rejects.toThrow(/quota exhausted/)
})

// The OpenAI response must not carry the upstream's framing headers: the
// body is rewritten, so a content-length would be wrong.
test("the rewritten stream sets no content-length", async () => {
  const res = stream([{ content: "a" }])
  expect(res.headers.get("content-length")).toBeNull()
  expect(res.headers.get("content-type")).toContain("event-stream")
})

test("createAnswerExtractor scales linearly with and without tools in 7-character frames (#2414)", () => {
  const unit = 'Prose with `code`, {"key": "ls {x}"}, {"action": "SAVE", "content": "ok"} and a < b.\n'
  const spec = _internal.toolsOf({
    tools: [
      {
        type: "function",
        function: {
          name: "exec_command",
          parameters: {
            type: "object",
            properties: { cmd: { type: "string" }, workdir: { type: "string" } },
            required: ["cmd"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "apply_patch",
          parameters: {
            type: "object",
            properties: { input: { type: "string" } },
            required: ["input"],
          },
        },
      },
    ],
  })

  const runOnce = (chars, toolSpec) => {
    const reply = unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars)
    const ex = _internal.createAnswerExtractor(toolSpec)
    let out = ""
    const t0 = performance.now()
    for (let i = 0; i < reply.length; i += 7) {
      out += ex.push(reply.slice(i, i + 7))
    }
    out += ex.finish()
    const elapsed = performance.now() - t0
    expect(out).toBe(reply)
    expect(ex.textCall()).toBe("")
    expect(ex.calls()).toEqual([])
    return elapsed
  }

  // Warm up JIT before measuring size-doubling ratios.
  runOnce(8_000, null)
  runOnce(8_000, spec)

  const medianTime = (chars, toolSpec) => {
    const samples = [
      runOnce(chars, toolSpec),
      runOnce(chars, toolSpec),
      runOnce(chars, toolSpec),
      runOnce(chars, toolSpec),
      runOnce(chars, toolSpec),
    ].sort((a, b) => a - b)
    return samples[2]
  }

  for (const toolSpec of [null, spec]) {
    const t20k = Math.max(medianTime(20_000, toolSpec), 0.5)
    const t40k = medianTime(40_000, toolSpec)
    // Quadratic growth doubles to ~4x; linear growth stays ~2x (bounded under 3.1x).
    expect(t40k / t20k).toBeLessThan(3.1)
  }

  // Verify full 200K-character replies once linearity is established.
  runOnce(200_000, null)
  runOnce(200_000, spec)
})

test("doubled closing fences strip trailing completion and ask envelopes cleanly (#2414)", () => {
  const completion =
    'Here is the summary.\n```json\n{"action": "completion", "ph_1": "--", "taskCompletion": "Done."}\n```\n```'
  const ask =
    'Which file?\n```json\n{"action": "ask", "question": "Which file?", "options": ["a.js", "b.js"]}\n```\n```'

  const streamIn7 = (text) => {
    const ex = _internal.createAnswerExtractor()
    let out = ""
    for (let i = 0; i < text.length; i += 7) out += ex.push(text.slice(i, i + 7))
    out += ex.finish()
    return out
  }

  expect(streamIn7(completion)).toBe("Here is the summary.\n")
  expect(_internal.answerOf(completion)).toBe("Here is the summary.\n")

  const expectedAsk = "Which file?\nWhich file?\n\n- a.js\n- b.js"
  expect(streamIn7(ask)).toBe(expectedAsk)
  expect(_internal.answerOf(ask)).toBe(expectedAsk)
})

test("lines holding only CR or Unicode blanks wait like spaces for JSON tool-call hold (#2414)", () => {
  const tail = " execute the plan step by step with enough trailing characters past the 48-char envelope tail.\n"
  for (const blank of ["\r", "\u00a0", "\u3000"]) {
    const reply = `${blank}\n<${tail}`
    const ex = _internal.createAnswerExtractor()
    const pushed = []
    for (let i = 0; i < reply.length; i += 7) pushed.push(ex.push(reply.slice(i, i + 7)))
    // Frame 6 brings total length to 49 (wantEnd = 1, exposing `blank` alone on line 0):
    // jsonCallHold holds all `\s`, so frame 6 must stay "" rather than releasing `blank` early.
    expect(pushed[6]).toBe("")
    expect(pushed.join("") + ex.finish()).toBe(reply)
  }
})
