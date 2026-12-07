// The tracker, without any network: a fake client stands in for OpenCode, and
// events are fed in by hand in the shapes the real service sends.
import { describe, expect, test } from "bun:test"
import { createTracker } from "../lib/tracker.mjs"

// A client that answers with whatever the test sets, and records what was
// asked for.
function fakeClient({ rows = [], messages: msgMap = {} } = {}) {
  const asked = { sessions: [], messages: [] }
  return {
    asked,
    rows,
    msgMap,
    async discover() {
      return { url: "http://127.0.0.1:1", password: "x", version: "test" }
    },
    async sessions(limit) {
      asked.sessions.push(limit)
      return this.rows
    },
    async messages(id, limit) {
      asked.messages.push([id, limit])
      return this.msgMap[id] || []
    },
    async events() {}
  }
}

function row(id, { busy = 0, idle = 0, title = "", directory = "", model = null } = {}) {
  // Real timestamps are epoch milliseconds; a small number would look like a
  // conversation from 1970 and be dropped as stale.
  const base = Date.now()
  const t = (v) => (v ? base - 10_000 + v : 0)
  return {
    id,
    title,
    location: { directory },
    model: model ? { id: model, providerID: "prov" } : null,
    time: { busy: t(busy), idle: t(idle), updated: Math.max(t(busy), t(idle)) }
  }
}

function ev(type, data) {
  return { type, data }
}

// A tracker with one live conversation already known.
async function oneLive(client, id = "ses_1") {
  client.rows = [row(id, { busy: 1000, idle: 0, title: "T", directory: "/code/site" })]
  const t = createTracker({ client, pollMs: 1e9 })
  await t.poll({ seeds: false })
  return t
}

describe("what the session list says", () => {
  test("busy after idle means the conversation is working", async () => {
    const client = fakeClient()
    const t = createTracker({ client, pollMs: 1e9 })
    client.rows = [
      row("ses_a", { busy: 2000, idle: 1000, title: "working", directory: "/code/a" }),
      row("ses_b", { busy: 1000, idle: 2000, title: "resting", directory: "/code/b" })
    ]
    await t.poll({ seeds: false })
    const snap = t.snapshot()
    expect(snap.live).toBe(1)
    const a = snap.sessions.find((s) => s.id === "ses_a")
    const b = snap.sessions.find((s) => s.id === "ses_b")
    expect(a.live).toBe(true)
    expect(b.live).toBe(false)
    expect(a.dirName).toBe("a")
    expect(a.title).toBe("working")
  })

  test("a conversation that goes idle gets an end time, and drops off later", async () => {
    const client = fakeClient()
    const t = await oneLive(client)
    client.rows = [row("ses_1", { busy: 1000, idle: 3000, title: "T" })]
    await t.poll({ seeds: false })
    const snap = t.snapshot({ keepFinishedMs: 90_000 })
    expect(snap.live).toBe(0)
    expect(snap.sessions[0].live).toBe(false)
    expect(snap.sessions[0].endedAt).toBeGreaterThan(0)
    // older than the window it is kept for: gone
    expect(t.snapshot({ keepFinishedMs: 1 }).sessions.length).toBe(0)
  })

  test("the model, folder and parent are carried through", async () => {
    const client = fakeClient()
    const t = createTracker({ client, pollMs: 1e9 })
    client.rows = [
      { ...row("ses_m", { busy: 5, idle: 1 }), model: { id: "claude", providerID: "anthropic" }, parentID: "ses_p" }
    ]
    await t.poll({ seeds: false })
    const s = t.snapshot().sessions[0]
    expect(s.model).toBe("claude")
    expect(s.provider).toBe("anthropic")
    expect(s.parent).toBe(true)  })
})

describe("filling in a turn that began before the plugin", () => {
  test("a live conversation with no text is seeded from its last assistant message", async () => {
    const client = fakeClient({
      messages: {
        ses_1: [
          {
            id: "msg_1",
            type: "assistant",
            time: { created: 900 },
            content: [
              { id: "p1", type: "reasoning", text: "thinking it over" },
              { id: "p2", type: "text", text: "here is the answer" },
              { id: "p3", type: "tool", name: "shell", state: { input: { command: "ls -la" } } }
            ]
          }
        ]
      }
    })
    const t = await oneLive(client)
    await t.poll({ seeds: true })
    const s = t.snapshot({ truncate: 0 }).sessions[0]
    expect(s.parts.map((p) => p.kind)).toEqual(["reasoning", "text", "tool"])
    expect(s.parts[1].text).toBe("here is the answer")
    expect(s.parts[2].text).toBe("shell · ls -la")
    expect(s.parts[2].name).toBe("shell")
    expect(s.startedAt).toBe(900)
  })

  test("a conversation that already has text is not re-read while the stream is up", async () => {
    const client = fakeClient({ messages: { ses_1: [] } })
    const t = await oneLive(client)
    t.onEvent(ev("server.connected", {}))
    t.onEvent(ev("session.text.delta", { sessionID: "ses_1", assistantMessageID: "m", ordinal: 0, delta: "hi" }))
    await t.poll({ seeds: true })
    expect(client.asked.messages.length).toBe(0)
  })

  test("a conversation is repaired from its messages when the stream was down", async () => {
    const client = fakeClient({
      messages: {
        ses_1: [
          { id: "msg_u", type: "user", text: "make the test pass", time: { created: 500 } },
          {
            id: "msg_a",
            type: "assistant",
            time: { created: 900 },
            content: [{ id: "p1", type: "text", text: "the answer so far" }]
          }
        ]
      }
    })
    const t = await oneLive(client)
    // the stream never connected: the poll fills the window from OpenCode
    await t.poll({ seeds: true })
    const s = t.snapshot({ truncate: 0 }).sessions[0]
    expect(s.parts.map((p) => p.kind)).toEqual(["user", "text"])
    expect(s.parts[0].text).toBe("make the test pass")
    expect(s.parts[1].text).toBe("the answer so far")
  })
})

describe("the live event stream", () => {
  test("text deltas accumulate, and the ended frame repairs a missed delta", async () => {
    const t = await oneLive(fakeClient())
    const base = { sessionID: "ses_1", assistantMessageID: "msg_1", ordinal: 0 }
    t.onEvent(ev("session.text.delta", { ...base, delta: "Hello" }))
    t.onEvent(ev("session.text.delta", { ...base, delta: ", world" }))
    expect(t.snapshot().sessions[0].parts[0].text).toBe("Hello, world")
    // a frame was lost; the whole text arrives at the end and replaces it
    t.onEvent(ev("session.text.ended", { ...base, text: "Hello, world and more" }))
    expect(t.snapshot().sessions[0].parts[0].text).toBe("Hello, world and more")
  })

  test("thinking is kept apart from the answer", async () => {
    const t = await oneLive(fakeClient())
    const base = { sessionID: "ses_1", assistantMessageID: "msg_1", ordinal: 0 }
    t.onEvent(ev("session.reasoning.delta", { ...base, delta: "hmm" }))
    t.onEvent(ev("session.text.delta", { ...base, delta: "answer" }))
    const parts = t.snapshot().sessions[0].parts
    expect(parts.map((p) => p.kind)).toEqual(["reasoning", "text"])
    expect(parts[0].text).toBe("hmm")
  })

  test("a tool keeps its name across the events that do not carry one", async () => {
    const t = await oneLive(fakeClient())
    const id = "call_1"
    // input.started is the only frame that names the tool
    t.onEvent(ev("session.tool.input.started", { sessionID: "ses_1", id, name: "shell" }))
    expect(t.snapshot().sessions[0].parts[0].text).toBe("shell")
    // input.ended sends the input as a JSON string
    t.onEvent(ev("session.tool.input.ended", { sessionID: "ses_1", id, text: '{"command":"git status"}' }))
    let p = t.snapshot().sessions[0].parts[0]
    expect(p.text).toBe("shell · git status")
    expect(p.name).toBe("shell")
    // called sends the input as an object, and no name
    t.onEvent(ev("session.tool.called", { sessionID: "ses_1", id, input: { command: "git diff" }, executed: false }))
    p = t.snapshot().sessions[0].parts[0]
    expect(p.text).toBe("shell · git diff")
    expect(p.name).toBe("shell")
    // a plain success leaves the call line alone, and its output is kept
    t.onEvent(
      ev("session.tool.success", {
        sessionID: "ses_1",
        id,
        metadata: { status: "completed", exit: 0 },
        content: [{ type: "text", text: "diff --git a/x b/x" }]
      })
    )
    p = t.snapshot().sessions[0].parts[0]
    expect(p.text).toBe("shell · git diff")
    expect(p.output).toBe("diff --git a/x b/x")
    expect(p.status).toBe("done")
    // a failure says so, with the error the tool reported
    t.onEvent(ev("session.tool.failed", { sessionID: "ses_1", id, error: { message: "exit 1" } }))
    p = t.snapshot().sessions[0].parts[0]
    expect(p.status).toBe("error")
    expect(p.error).toBe("exit 1")
    expect(p.output).toContain("exit 1")
    expect(p.name).toBe("shell")
  })

  test("a tool's input is shown while it is still being written", async () => {
    const t = await oneLive(fakeClient())
    const id = "c_stream"
    t.onEvent(ev("session.tool.input.started", { sessionID: "ses_1", id, name: "shell" }))
    // the arguments arrive a few characters at a time
    t.onEvent(ev("session.tool.input.delta", { sessionID: "ses_1", id, delta: '{"comm' }))
    t.onEvent(ev("session.tool.input.delta", { sessionID: "ses_1", id, delta: 'and":"bun te' }))
    let p = t.snapshot().sessions[0].parts[0]
    expect(p.text).toBe("shell · bun te")
    t.onEvent(ev("session.tool.input.delta", { sessionID: "ses_1", id, delta: 'st"}' }))
    p = t.snapshot().sessions[0].parts[0]
    expect(p.text).toBe("shell · bun test")
  })

  test("a tool whose input never arrives still shows its name", async () => {
    const t = await oneLive(fakeClient())
    t.onEvent(ev("session.tool.input.started", { sessionID: "ses_1", id: "c", name: "read" }))
    t.onEvent(ev("session.tool.called", { sessionID: "ses_1", id: "c", input: { filePath: "/tmp/a.txt" } }))
    expect(t.snapshot().sessions[0].parts[0].text).toBe("read · /tmp/a.txt")
  })

  test("the interesting part of a tool's input is picked out", async () => {
    const t = await oneLive(fakeClient())
    const cases = [
      ["read", { filePath: "/a/b.ts" }, "read · /a/b.ts"],
      ["grep", { pattern: "TODO" }, "grep · TODO"],
      ["websearch", { query: "bun docs" }, "websearch · bun docs"],
      ["fetch", { url: "https://x.test" }, "fetch · https://x.test"],
      ["todowrite", { todos: [1, 2, 3] }, "todowrite · 3 items"],
      ["mystery", { foo: 1 }, "mystery · foo"],
      ["bare", null, "bare"]
    ]
    let n = 0
    for (const [name, input, want] of cases) {
      const id = `c${n++}`
      // the real stream names the tool once, before the input arrives
      t.onEvent(ev("session.tool.input.started", { sessionID: "ses_1", id, name }))
      t.onEvent(ev("session.tool.called", { sessionID: "ses_1", id, input }))
      const parts = t.snapshot().sessions[0].parts
      const part = parts.at(-1)
      expect(part.text).toBe(want)
      expect(part.name).toBe(name)
    }
  })

  test("a new step starts a new message but the transcript stays whole", async () => {
    const t = await oneLive(fakeClient())
    for (let i = 0; i < 12; i++) {
      t.onEvent(ev("session.tool.input.started", { sessionID: "ses_1", id: "c" + i, name: "shell" }))
    }
    t.onEvent(ev("session.text.delta", { sessionID: "ses_1", assistantMessageID: "m1", ordinal: 0, delta: "first answer" }))
    t.onEvent(ev("session.step.started", { sessionID: "ses_1", agent: "build", model: { id: "m", providerID: "p" }, started: 5000 }))
    const s = t.snapshot().sessions[0]
    expect(s.agent).toBe("build")
    // nothing the earlier step produced is dropped: the card is a transcript
    expect(s.parts.some((p) => p.kind === "text" && p.text === "first answer")).toBe(true)
    expect(s.parts.filter((p) => p.kind === "tool").length).toBe(12)
  })

  test("thinking, errors, retries and compactions are all shown", async () => {
    const t = await oneLive(fakeClient())
    t.onEvent(ev("session.retry.scheduled", { sessionID: "ses_1", assistantMessageID: "m", attempt: 2, at: Date.now() + 5000, error: { message: "rate limited" } }))
    t.onEvent(ev("session.compaction.started", { sessionID: "ses_1", reason: "auto" }))
    t.onEvent(ev("session.compaction.ended", { sessionID: "ses_1", reason: "auto", text: "summary" }))
    t.onEvent(ev("session.step.failed", { sessionID: "ses_1", assistantMessageID: "m", error: { message: "provider went away" } }))
    const s = t.snapshot().sessions[0]
    const kinds = s.parts.map((p) => p.kind)
    expect(kinds).toContain("info")
    expect(kinds).toContain("error")
    expect(s.retry.attempt).toBe(2)
    expect(s.parts.find((p) => p.kind === "info").text).toContain("rate limited")
    expect(s.parts.find((p) => p.kind === "error").text).toContain("provider went away")
    expect(s.error).toContain("provider went away")
    expect(s.outcome).toBe("failed")
  })

  test("idle ends the conversation; an error marks it failed", async () => {
    const t = await oneLive(fakeClient())
    t.onEvent(ev("session.text.delta", { sessionID: "ses_1", assistantMessageID: "m", ordinal: 0, delta: "x" }))
    t.onEvent(ev("session.idle", { sessionID: "ses_1" }))
    let s = t.snapshot().sessions[0]
    expect(s.live).toBe(false)
    expect(s.endedAt).toBeGreaterThan(0)

    const t2 = await oneLive(fakeClient(), "ses_2")
    t2.onEvent(ev("session.error", { sessionID: "ses_2", error: { message: "boom" } }))
    s = t2.snapshot().sessions[0]
    expect(s.live).toBe(false)
    expect(s.outcome).toBe("failed")
  })

  test("an event for an unknown conversation creates it", async () => {
    const t = await oneLive(fakeClient())
    t.onEvent(ev("session.text.delta", { sessionID: "ses_new", assistantMessageID: "m", ordinal: 0, delta: "hi" }))
    const s = t.snapshot().sessions.find((x) => x.id === "ses_new")
    expect(s).toBeTruthy()
    expect(s.title).toBe("ses_new")
    expect(s.parts[0].text).toBe("hi")
  })

  test("a frame with no type or data is ignored", async () => {
    const t = await oneLive(fakeClient())
    t.onEvent({})
    t.onEvent({ type: "session.text.delta" })
    expect(t.snapshot().sessions[0].parts.length).toBe(0)
  })
})

describe("what the page is sent", () => {
  test("the whole conversation is cut to its last N characters, newest kept", async () => {
    const t = await oneLive(fakeClient())
    const base = { sessionID: "ses_1", assistantMessageID: "m", ordinal: 0 }
    t.onEvent(ev("session.reasoning.delta", { ...base, delta: "r".repeat(100) }))
    t.onEvent(ev("session.text.delta", { ...base, delta: "t".repeat(100) }))
    const snap = t.snapshot({ truncate: 120 })
    const s = snap.sessions[0]
    expect(s.chars).toBe(200)
    expect(s.truncated).toBe(true)
    const shown = s.parts.reduce((n, p) => n + p.text.length, 0)
    expect(shown).toBe(120)
    // the newest part survives whole; the older one keeps only its tail
    expect(s.parts.at(-1).text).toBe("t".repeat(100))
    expect(s.parts[0].text).toBe("r".repeat(20))
  })

  test("a conversation shorter than the limit is sent whole", async () => {
    const t = await oneLive(fakeClient())
    t.onEvent(ev("session.text.delta", { sessionID: "ses_1", assistantMessageID: "m", ordinal: 0, delta: "short" }))
    const s = t.snapshot({ truncate: 300 }).sessions[0]
    expect(s.truncated).toBe(false)
    expect(s.parts[0].text).toBe("short")
  })

  test("truncation counts characters, not bytes", async () => {
    const t = await oneLive(fakeClient())
    t.onEvent(ev("session.text.delta", { sessionID: "ses_1", assistantMessageID: "m", ordinal: 0, delta: "一二三四五" }))
    const s = t.snapshot({ truncate: 3 }).sessions[0]
    expect(s.parts[0].text).toBe("三四五")
    expect(s.chars).toBe(5)
  })

  test("a cut in a run of newlines does not leave blank lines on top", async () => {
    const t = await oneLive(fakeClient())
    const base = { sessionID: "ses_1", assistantMessageID: "m", ordinal: 0 }
    // 60 characters of prose, then a long blank run, then the newest words
    t.onEvent(ev("session.text.delta", { ...base, delta: "p".repeat(60) + "\n".repeat(40) + "newest" }))
    const s = t.snapshot({ truncate: 30 }).sessions[0]
    expect(s.truncated).toBe(true)
    // the kept text starts on a real character, not on a newline
    expect(s.parts[0].text.startsWith("newest")).toBe(true)
    expect(s.parts[0].text.includes("\n")).toBe(false)
  })

  test("the kept text stays bounded however much is streamed", async () => {
    const t = await oneLive(fakeClient())
    for (let i = 0; i < 120; i++) {
      t.onEvent(ev("session.text.delta", { sessionID: "ses_1", assistantMessageID: "m", ordinal: i, delta: "x".repeat(1000) }))
    }
    const s = t.snapshot({ truncate: 0 }).sessions[0]
    const kept = s.parts.reduce((n, p) => n + p.text.length, 0)
    expect(kept).toBeLessThanOrEqual(60_000)
    expect(s.parts.length).toBeLessThanOrEqual(240)
    // the newest characters are the ones that survive
    expect(s.parts.at(-1).text.endsWith("x")).toBe(true)
  })

  test("the last-change time and kind follow what happened last", async () => {
    const t = await oneLive(fakeClient())
    t.onEvent(ev("session.text.delta", { sessionID: "ses_1", assistantMessageID: "m", ordinal: 0, delta: "hello" }))
    let s = t.snapshot().sessions[0]
    expect(s.lastChangeKind).toBe("text")
    const first = s.lastChangeAt
    expect(first).toBeGreaterThan(0)
    await Bun.sleep(5)
    t.onEvent(ev("session.reasoning.delta", { sessionID: "ses_1", assistantMessageID: "m", ordinal: 0, delta: "hmm" }))
    s = t.snapshot().sessions[0]
    expect(s.lastChangeKind).toBe("reasoning")
    expect(s.lastChangeAt).toBeGreaterThan(first)
  })

  test("empty parts are not sent", async () => {
    const t = await oneLive(fakeClient())
    t.onEvent(ev("session.text.started", { sessionID: "ses_1", assistantMessageID: "m", ordinal: 0 }))
    expect(t.snapshot().sessions[0].parts.length).toBe(0)
  })

  test("live conversations come first, in the order they started; finished newest first", async () => {
    const client = fakeClient()
    const t = createTracker({ client, pollMs: 1e9 })
    client.rows = [
      row("ses_late", { busy: 900, idle: 0, title: "late" }),
      row("ses_early", { busy: 100, idle: 0, title: "early" })
    ]
    await t.poll({ seeds: false })
    client.rows = [
      row("ses_done_old", { busy: 10, idle: 200, title: "done old" }),
      row("ses_done_new", { busy: 10, idle: 500, title: "done new" })
    ]
    await t.poll({ seeds: false })
    const order = t.snapshot().sessions.map((s) => s.id)
    expect(order.slice(0, 2)).toEqual(["ses_early", "ses_late"])
    expect(order.slice(2)).toEqual(["ses_done_new", "ses_done_old"])
  })

  test("the wall is capped at maxWindows, keeping the live ones", async () => {
    const client = fakeClient()
    const t = createTracker({ client, pollMs: 1e9 })
    client.rows = Array.from({ length: 10 }, (_, i) => row(`ses_${i}`, { busy: 100 + i, idle: 0, title: `t${i}` }))
    await t.poll({ seeds: false })
    expect(t.snapshot({ maxWindows: 3 }).sessions.length).toBe(3)
    expect(t.snapshot({ maxWindows: 0 }).sessions.length).toBe(10)
    // the cap keeps the earliest-started live conversations
    expect(t.snapshot({ maxWindows: 2 }).sessions.map((s) => s.id)).toEqual(["ses_0", "ses_1"])
  })

  test("the snapshot reports the stream's state", async () => {
    const t = await oneLive(fakeClient())
    const snap = t.snapshot()
    expect(snap.connected).toBe(false)
    expect(snap.error).toBe("")
    expect(typeof snap.now).toBe("number")
    t.onEvent(ev("server.connected", {}))
    expect(t.snapshot().connected).toBe(true)
  })

  test("a service that cannot be reached is reported, not thrown", async () => {
    const client = fakeClient()
    client.sessions = async () => {
      throw new Error("connection refused")
    }
    const t = createTracker({ client, pollMs: 1e9 })
    await t.poll()
    expect(t.snapshot().error).toBe("connection refused")
    expect(t.snapshot().sessions).toEqual([])
  })
})
