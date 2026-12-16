// An ask that never becomes an answer is asked again, and one that does is
// never asked twice: Trae's edge's own 502/503/504, a request that didn't
// reach it at all, and a stream that stays quiet before its first event all
// come and go on Trae's side, while a stream that already wrote something is
// one answer the agent is reading. These are the bounds on both.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin, _internal } from "./index.mjs"
import { fakeTrae, json, signedIn, sse } from "./fake.mjs"

let f
afterEach(() => f?.close())

async function ask(body, init = {}) {
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => signedIn())
  return opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify(body), ...init })
}

const turns = () => f.seen.filter((r) => r.path === "/api/agent/v3/llm_utils_chat")

async function chunks(res) {
  const out = []
  for (const line of (await res.text()).split("\n")) {
    if (!line.startsWith("data: ")) continue
    const d = line.slice(6)
    out.push(d === "[DONE]" ? d : JSON.parse(d))
  }
  return out
}

const textOf = (c) =>
  c.filter((x) => x !== "[DONE]" && x.choices?.length).map((x) => x.choices[0].delta.content ?? "").join("")

const errorsOf = (c) =>
  c.filter((x) => x !== "[DONE]" && x.error).map((x) => String(x.error.message ?? ""))

const saying = (events) => sse(events)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// withEnv sets these for one test and puts the environment back afterwards:
// the waits are read where they are used, so a test can hold them to
// milliseconds instead of the minutes a real ask allows
async function withEnv(values, run) {
  const was = {}
  for (const [k, v] of Object.entries(values)) {
    was[k] = process.env[k]
    process.env[k] = v
  }
  try {
    return await run()
  } finally {
    for (const [k, v] of Object.entries(was)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

const HELLO = { model: "glm-5", stream: true, messages: [{ role: "user", content: "hi" }] }

test("a 502 from Trae's edge is asked again, on the same conversation, and the answer comes", async () => {
  f = fakeTrae()
  let n = 0
  f.route("POST /api/agent/v3/llm_utils_chat", () => {
    n++
    if (n === 1) return new Response("bad gateway", { status: 502 })
    return saying([["output", { response: "hi" }], ["done", {}]])
  })
  const res = await withEnv({ MAGPIE_TRAE_ASK_TRIES: "3" }, () => ask(HELLO))
  expect(res.status).toBe(200)
  expect(textOf(await chunks(res))).toBe("hi")
  const seen = turns()
  expect(seen.length).toBe(2)
  // the retried ask is the same request: one conversation to Trae, not two.
  // A fresh session_id per attempt is what its usage detail shows as extra
  // rows, and what its rate limit counts against the account.
  expect(seen[1].json.session_id).toBe(seen[0].json.session_id)
  expect(seen[1].json.messages).toEqual(seen[0].json.messages)
})

test("a 502 that doesn't clear stops at the asks it is allowed, and the turn gets Trae's failure", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => new Response("bad gateway", { status: 502 }))
  const res = await withEnv({ MAGPIE_TRAE_ASK_TRIES: "2" }, () => ask(HELLO))
  expect(res.status).toBe(502)
  expect(turns().length).toBe(2)
})

test("one ask when the retries are turned off", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => new Response("bad gateway", { status: 502 }))
  const res = await withEnv({ MAGPIE_TRAE_ASK_TRIES: "1" }, () => ask(HELLO))
  expect(res.status).toBe(502)
  expect(turns().length).toBe(1)
})

test("a 429 is the account's rate limit, not the edge's failure: it is not asked again", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => json({ code: 4011, message: "too many users, retry later" }, 429))
  const res = await withEnv({ MAGPIE_TRAE_ASK_TRIES: "3" }, () => ask(HELLO))
  expect(res.status).toBe(429)
  // asking a rate limit again is what builds the run refusedLong counts
  expect(turns().length).toBe(1)
})

test("a stream that breaks after its first event is not asked again", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => {
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('event: output\ndata: {"response":"half"}\n\n'))
        setTimeout(() => c.error(new Error("socket closed")), 10)
      },
    })
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
  })
  const res = await withEnv({ MAGPIE_TRAE_ASK_TRIES: "3" }, () => ask(HELLO))
  expect(res.status).toBe(200)
  const c = await chunks(res)
  // the half that was read goes on, and the turn ends with the break: a
  // second ask would send the agent the same reply twice, and Trae would bill
  // the turn twice
  expect(textOf(c)).toBe("half")
  expect(c[c.length - 1]).toBe("[DONE]")
  expect(turns().length).toBe(1)
})

test("a request whose headers never come is given up and asked again", async () => {
  f = fakeTrae()
  const was = globalThis.fetch
  let asked = 0
  // the connection is taken and the answer never starts: nothing can be read
  // of a body that has no headers, so this wait is the request's own
  globalThis.fetch = async (input, init) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (!u.includes("/llm_utils_chat")) return was(input, init)
    asked++
    return new Promise((_, no) => {
      init?.signal?.addEventListener("abort", () => no(init.signal.reason ?? new Error("aborted")), { once: true })
    })
  }
  try {
    const began = Date.now()
    const e = await withEnv({ MAGPIE_TRAE_STREAM_HEAD_MS: "60", MAGPIE_TRAE_ASK_TRIES: "2" }, () => ask(HELLO)).catch((x) => x)
    expect(String(e?.message ?? "")).toContain("no answer started")
    expect(asked).toBe(2)
    expect(Date.now() - began).toBeLessThan(5_000)
  } finally {
    globalThis.fetch = was
  }
})

test("a stream that never writes an event is given up and asked again, not waited on", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => new Response(new ReadableStream({ start() {} }), { status: 200, headers: { "content-type": "text/event-stream" } }))
  const began = Date.now()
  const e = await withEnv({ MAGPIE_TRAE_STREAM_HEAD_MS: "60", MAGPIE_TRAE_ASK_TRIES: "2" }, () => ask(HELLO)).catch((x) => x)
  expect(String(e?.message ?? "")).toContain("no answer started")
  expect(turns().length).toBe(2)
  // the wait is bounded by streamHead, not by the host's own patience
  expect(Date.now() - began).toBeLessThan(5_000)
})

test("a stream that goes quiet after its first event ends with the stall, not a hang", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('event: output\ndata: {"response":"start"}\n\n'))
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    ))
  const res = await withEnv({ MAGPIE_TRAE_STREAM_HEAD_MS: "5000", MAGPIE_TRAE_STREAM_IDLE_MS: "60", MAGPIE_TRAE_ASK_TRIES: "3" }, () => ask(HELLO))
  const c = await chunks(res)
  expect(textOf(c)).toBe("start")
  expect(errorsOf(c).some((m) => m.includes("the answer stopped"))).toBe(true)
  expect(c[c.length - 1]).toBe("[DONE]")
  // what was written is one answer: it is ended, not asked for again
  expect(turns().length).toBe(1)
})

test("a cancelled turn doesn't wait out the next ask", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => new Response("bad gateway", { status: 502 }))
  const ctl = new AbortController()
  const began = Date.now()
  setTimeout(() => ctl.abort(), 30)
  const e = await withEnv({ MAGPIE_TRAE_ASK_TRIES: "3" }, () => ask(HELLO, { signal: ctl.signal })).catch((x) => x)
  expect(e).toBeInstanceOf(Error)
  // the first wait alone is 400ms, the second 1200ms: a cancelled ask is not
  // held to either
  expect(Date.now() - began).toBeLessThan(900)
  expect(turns().length).toBe(1)
})

test("a stream that sends a usage event and then goes quiet is not asked again", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () =>
    new Response(
      new ReadableStream({
        start(c) {
          // an event before the answer: first reads past a usage event, so a
          // wait that runs out now is the stream's own and not the answer's
          // start. Trae has begun this answer, and asking again would be it
          // twice
          c.enqueue(new TextEncoder().encode('event: token_usage\ndata: {"prompt_tokens":3}\n\n'))
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    ))
  const e = await withEnv({ MAGPIE_TRAE_STREAM_HEAD_MS: "5000", MAGPIE_TRAE_STREAM_IDLE_MS: "60", MAGPIE_TRAE_ASK_TRIES: "3" }, () => ask(HELLO)).catch((x) => x)
  expect(String(e?.message ?? "")).toContain("the answer stopped")
  expect(turns().length).toBe(1)
})

test("a continuation round's ask is held to the header wait, though it reads no head", async () => {
  const was = globalThis.fetch
  let asked = 0
  // the shape more() asks in: open is left off, so the first event is read by
  // the answer's stream, not here. A header that never comes is still waited
  // on by the request itself.
  globalThis.fetch = async (input, init) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (!u.includes("/llm_utils_chat")) return was(input, init)
    asked++
    return new Promise((_, no) => {
      init?.signal?.addEventListener("abort", () => no(init.signal.reason ?? new Error("aborted")), { once: true })
    })
  }
  try {
    const began = Date.now()
    const e = await withEnv({ MAGPIE_TRAE_STREAM_HEAD_MS: "60", MAGPIE_TRAE_ASK_TRIES: "2" }, () =>
      _internal.askTrae("http://127.0.0.1:9/api/agent/v3/llm_utils_chat", { method: "POST" })).catch((x) => x)
    expect(String(e?.message ?? "")).toContain("no answer started")
    expect(asked).toBe(2)
    expect(Date.now() - began).toBeLessThan(5_000)
  } finally {
    globalThis.fetch = was
  }
})

test("a usage event inside the head wait lets the answer go on past it, with one ask", async () => {
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () =>
    new Response(
      new ReadableStream({
        async start(c) {
          const enc = new TextEncoder()
          // the head wait belongs to the headers and is over once they are in:
          // a token_usage at 0ms and the answer at 150ms is inside streamIdle
          // (500ms), though it is past streamHead (80ms). A head timer still
          // running through first() would abort this body and retry it
          c.enqueue(enc.encode('event: token_usage\ndata: {"prompt_tokens":3}\n\n'))
          await sleep(150)
          c.enqueue(enc.encode('event: output\ndata: {"response":"done"}\n\n'))
          c.enqueue(enc.encode('event: done\ndata: {}\n\n'))
          c.close()
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    ))
  const res = await withEnv({ MAGPIE_TRAE_STREAM_HEAD_MS: "80", MAGPIE_TRAE_STREAM_IDLE_MS: "500", MAGPIE_TRAE_ASK_TRIES: "3" }, () => ask(HELLO))
  expect(res.status).toBe(200)
  const c = await chunks(res)
  expect(textOf(c)).toBe("done")
  expect(turns().length).toBe(1)
})

test("a request that never left this machine is asked again, and its failure is the last one thrown", async () => {
  // nonet fails every fetch with no fake in place: nothing is sent, and the
  // turn is not told a model refused it
  const was = globalThis.fetch
  let asked = 0
  globalThis.fetch = async () => {
    asked++
    throw new TypeError("fetch failed: ECONNREFUSED")
  }
  try {
    const e = await withEnv({ MAGPIE_TRAE_ASK_TRIES: "2" }, () => ask(HELLO)).catch((x) => x)
    expect(String(e?.message ?? "")).toContain("ECONNREFUSED")
    expect(asked).toBeGreaterThanOrEqual(2)
  } finally {
    globalThis.fetch = was
  }
})
