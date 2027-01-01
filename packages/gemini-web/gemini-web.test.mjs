import { test, expect, jest } from "bun:test"
import fs from "node:fs"
import { execFileSync } from "node:child_process"
import { EventEmitter } from "node:events"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { join } from "node:path"
import { FAILURE_TEXTS, Frames, GeminiError, KNOWN, MAX_PROMPT, MODELS, Session, clean, failureText, innerRequest, mayBeFailure, mergeSetCookie, modelHeader, noModels, outcome, pageTokens, parseModels, safeFetch, slug } from "./gemini.mjs"
import { SIGN_IN, browserArgs, browserCandidates, googleCookies, onGemini, profileRoot, renew, signIn } from "./browser.mjs"
import { browserArgs as runtimeArgs, lockProfile } from "./browser-runtime.mjs"
import { _internal as I, cookiesOf, signInFailure } from "./index.mjs"
import { TOOL_LIMIT_CORRECTION, flatten } from "./prompt.mjs"
import { claimsToolLimit } from "./tool-calls.mjs"
import plugin from "./opencode.mjs"

// Creating a file symlink on Windows needs Developer Mode or Administrator. Probe once: the three
// realpath-dedupe tests are skipped where the OS refuses it, and still run everywhere else.
const symlinkAllowed = (() => {
  const dir = mkdtempSync(join(tmpdir(), "gemini-symlink-probe-"))
  try { writeFileSync(join(dir, "a"), ""); symlinkSync(join(dir, "a"), join(dir, "b")); return true }
  catch { return false }
  finally { rmSync(dir, { recursive: true, force: true }) }
})()
const symlinkTest = symlinkAllowed ? test : (name, fn) => test.skip(name, fn)

const executable = (dir, name) => {
  const file = join(dir, name)
  writeFileSync(file, "", { mode: 0o755 })
  return file
}

const dir = path.join(import.meta.dir, "testdata")
// real StreamGenerate replies, read from gemini.google.com on 2026-11-19
// (the location Google guessed from the address is scrubbed): "pong" from
// a signed-in account, served as 4 Hydrogen; a short text about rivers
// from no account, served as 3.5 Flash-Lite, with the chunks as they came
const PONG = fs.readFileSync(path.join(dir, "pong.raw"), "utf8")
const RIVERS = fs.readFileSync(path.join(dir, "rivers.raw"), "utf8")
const RIVER_CHUNKS = JSON.parse(fs.readFileSync(path.join(dir, "rivers.chunks.json"), "utf8")).chunks
// the model picker's list (otAQ7b) for a free account
const OTAQ7B = fs.readFileSync(path.join(dir, "otaq7b.raw"), "utf8")

// reply rewrites the text of every content frame of a real reply,
// keeping the rest of its bytes and the length lines right
function reply(raw, text) {
  const lines = raw.split("\n")
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("[")) continue
    const rows = JSON.parse(lines[i])
    let changed = false
    for (const e of rows) {
      if (e[0] !== "wrb.fr" || typeof e[2] !== "string") continue
      const b = JSON.parse(e[2])
      if (!Array.isArray(b?.[4]?.[0]?.[1])) continue
      b[4][0][1][0] = text
      e[2] = JSON.stringify(b)
      changed = true
    }
    if (changed) {
      lines[i] = JSON.stringify(rows)
      lines[i - 1] = String(lines[i].length + 2)
    }
  }
  return lines.join("\n")
}

const REFUSED = ')]}\'\n\n41\n[["wrb.fr",null,null,null,null,[3]]]\n25\n[["e",4,null,null,141]]\n'

const PAGE = (at = "AJvLN6Mtoken") =>
  `<html><script>WIZ_global_data = {"SNlM0e":"${at}","cfb2h":"boq_assistant-bard-web-server_20261117.06_p0","FdrFJe":"-4096","oPEP7c":"${at ? "someone@example.com" : ""}"};</script></html>`

const enc = new TextEncoder()
const streamOf = (chunks) =>
  new ReadableStream({
    start(c) {
      for (const x of chunks) c.enqueue(enc.encode(x))
      c.close()
    },
  })

// fakeGoogle answers /app, StreamGenerate, batchexecute and RotateCookies
// as Google does, and records what was asked
function fakeGoogle({ page = () => PAGE(), generate = () => [PONG], status = () => 200, setCookie = [], models = OTAQ7B, listStatus = () => 200, rotate = 200, forget = () => 200 } = {}) {
  const calls = []
  const f = async (url, init = {}) => {
    const u = new URL(String(url))
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body
    calls.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), headers: init.headers ?? {}, body })
    const h = new Headers()
    for (const c of setCookie) h.append("set-cookie", c)
    if (u.pathname === "/app") return new Response(page(init), { status: 200, headers: h })
    if (u.pathname === "/RotateCookies") return new Response("", { status: rotate, headers: h })
    if (u.pathname.endsWith("/batchexecute") && u.searchParams.get("rpcids") === "GzXR5e") {
      const s = forget(calls)
      if (s === "throw") throw new TypeError("fetch failed")
      // the reply isn't read; only its status
      return new Response(s === 200 ? ")]}'\n" : "nope", { status: s, headers: h })
    }
    if (u.pathname.endsWith("/batchexecute")) {
      const s = listStatus(calls)
      return new Response(s === 200 ? models : "nope", { status: s, headers: h })
    }
    if (u.pathname.endsWith("/StreamGenerate")) {
      const s = status(calls)
      if (s !== 200) return new Response("nope", { status: s, headers: h })
      return new Response(streamOf(generate(calls)), { status: 200, headers: h })
    }
    return new Response("?", { status: 404 })
  }
  f.calls = calls
  f.generates = () => calls.filter((c) => c.path.endsWith("/StreamGenerate"))
  f.deletes = () => calls.filter((c) => c.query.rpcids === "GzXR5e")
  return f
}

const COOKIES = { "__Secure-1PSID": "psid", "__Secure-1PSIDTS": "ts1", NID: "nid" }

// ---- the reply ----

test("Frames reads a real signed-in reply: text, model, end", () => {
  const f = new Frames()
  f.push(PONG)
  f.end()
  expect(outcome(f)).toEqual({ text: "pong", reasoning: "", model: "4 Hydrogen" })
  expect(f.done).toBe(true)
})

test("Frames reads the same reply however it is cut, and only grows", () => {
  const whole = new Frames()
  whole.push(RIVERS)
  whole.end()
  expect(whole.text.length).toBe(233)
  expect(whole.text.startsWith("Rivers carve winding paths")).toBe(true)
  expect(whole.model).toBe("3.5 Flash-Lite")
  for (const size of [1, 7, 64, 1000, 4096]) {
    const f = new Frames()
    let last = ""
    for (let i = 0; i < RIVERS.length; i += size) {
      f.push(RIVERS.slice(i, i + size))
      expect(f.text.startsWith(last)).toBe(true)
      last = f.text
    }
    f.end()
    expect(f.text).toBe(whole.text)
  }
})

test("Session.ask streams the real chunks as the reply grows", async () => {
  const g = fakeGoogle({ generate: () => RIVER_CHUNKS, page: () => PAGE("") })
  const s = new Session({ fetchImpl: g })
  const seen = []
  const r = await s.ask("Write two sentences about rivers.", { onUpdate: (u) => seen.push(u.text.length) })
  expect(seen).toEqual([83, 226, 233])
  expect(r.text.length).toBe(233)
})

test("a refusal with no content says why, not 'no content'", () => {
  const f = new Frames()
  f.push(REFUSED)
  expect(() => outcome(f)).toThrow(/拒绝了这个请求（错误 3）/)
  const empty = new Frames()
  empty.push(")]}'\n")
  expect(() => outcome(empty)).toThrow(GeminiError)
})

// #1968: what Gemini writes when it failed to answer, word for word as
// github2lj got it from 4 Neon, with HTTP 200 and no error frame
const FAILED = "I encountered an error doing what you asked. Could you try again?"
// an error frame as StreamGenerate sends it: BardErrorInfo in slot 5
const errorFrame = (code) => {
  const row = JSON.stringify([["wrb.fr", null, null, null, null, [8, null, [["type.googleapis.com/assistant.boq.bard.application.BardErrorInfo", [code]]]]]])
  return `)]}'\n\n${row.length + 2}\n${row}\n`
}
const thrown = (fn) => {
  try {
    fn()
  } catch (e) {
    return e
  }
  return null
}

test("Gemini's failure text is an error, not the model's answer (#1968)", () => {
  const f = new Frames()
  f.push(reply(PONG, FAILED))
  f.end()
  const e = thrown(() => outcome(f))
  expect(e).toBeInstanceOf(GeminiError)
  expect([e.status, e.code]).toEqual([502, "gemini_failed"])
  expect(e.message).toContain(FAILED)
  for (const t of FAILURE_TEXTS) expect(failureText(" " + t + "\n")).toBe(true)
  expect(failureText("http://googleusercontent.com/card_content/3")).toBe(true)
  // an answer that only begins like one is an answer
  expect(failureText("I encountered an error doing what you asked: the file is missing.")).toBe(false)
  expect(mayBeFailure("I encountered an err")).toBe(true)
  expect(mayBeFailure("I encountered a bug")).toBe(false)
  expect(mayBeFailure("")).toBe(false)
})

test("an error code in the reply is an error with its status, even after text", () => {
  const cases = [
    [1037, 429, "rate_limited"],
    [1052, 502, "gemini_model_unavailable"],
    [1060, 503, "gemini_blocked"],
    [1013, 502, "gemini_temporary"],
    [1030, 503, "gemini_overloaded"],
    [1031, 400, "gemini_storage_full"],
    [1033, 503, "gemini_verify"],
    [1061, 403, "gemini_model_unsupported"],
    [1234, 502, "gemini_error"],
  ]
  for (const [code, status, type] of cases) {
    for (const raw of [errorFrame(code), reply(PONG, "half an ans") + errorFrame(code)]) {
      const f = new Frames()
      f.push(raw)
      f.end()
      const e = thrown(() => outcome(f))
      expect([e?.status, e?.code]).toEqual([status, type])
    }
  }
})

test("Neon retries a silent generation and ignores late output from the canceled attempt", async () => {
  jest.useFakeTimers()
  try {
    const s = new Session(), seen = [], attempts = []
    s.generate = async (_, { signal, onUpdate }) => {
      attempts.push({ signal, onUpdate })
      if (attempts.length === 1) return new Promise(() => {})
      onUpdate({ text: "pong" })
      return { text: "pong" }
    }
    const result = s.ask("ping", { model: KNOWN["gemini-neon"], onUpdate: (r) => seen.push(r.text) })
    jest.advanceTimersByTime(90_000)
    expect((await result).text).toBe("pong")
    expect(attempts).toHaveLength(2)
    expect(attempts[0].signal.aborted).toBe(true)
    attempts[0].onUpdate({ text: "late" })
    expect(seen).toEqual(["pong"])
  } finally { jest.useRealTimers() }
})

test("two silent generations exhaust the shared first-output budget", async () => {
  jest.useFakeTimers()
  try {
    const s = new Session(), attempts = []
    s.generate = (_, { signal }) => {
      attempts.push(signal)
      return new Promise(() => {})
    }
    const result = s.ask("ping", { model: KNOWN["gemini-neon"] })
    jest.advanceTimersByTime(90_000)
    await Promise.resolve()
    expect(attempts).toHaveLength(2)
    jest.advanceTimersByTime(90_000)
    await expect(result).rejects.toMatchObject({ code: "gemini_first_output_timeout", status: 504 })
    expect(attempts).toHaveLength(2)
    expect(attempts.every((signal) => signal.aborted)).toBe(true)
  } finally { jest.useRealTimers() }
})

// Let the mocked HTTP streams drain and the retry timer be scheduled before
// advancing the clock: a single fixed advance races the timer under CI load.
const nextTurn = () => new Promise((resolve) => setImmediate(resolve))
async function withBackoff(run) {
  jest.useFakeTimers()
  try {
    const result = run()
    let settled = false
    result.then(() => (settled = true), () => (settled = true))
    for (let i = 0; i < 60 && !settled; i++) {
      await nextTurn()
      if (!settled) jest.advanceTimersByTime(3_000)
    }
    if (!settled) throw new Error("withBackoff: the request did not settle within 60 retry steps")
    return await result
  } finally { jest.useRealTimers() }
}

// Gemini can return a Hydrogen answer to a Neon request, even with HTTP 200.
function modelFrame(model, text, reasoning) {
  const b = []
  b[42] = model
  if (text || reasoning) {
    const c = []
    c[1] = [text]
    c[37] = [[reasoning]]
    b[4] = [c]
  }
  return JSON.stringify([["wrb.fr", null, JSON.stringify(b)]]) + "\n"
}

test("Neon withholds unlabeled text and reasoning and retries Hydrogen before output", async () => {
  const g = fakeGoogle({ generate: () => g.generates().length === 1
    ? [modelFrame(null, "wrong", "hidden"), modelFrame("4 Hydrogen High")]
    : [modelFrame("4 Neon", "one"), modelFrame(null, "one two")] })
  const seen = []
  const result = await withBackoff(() => new Session({ fetchImpl: g }).ask("ping", {
    model: KNOWN["gemini-neon"], onUpdate: (r) => seen.push(r),
  }))
  expect(result.model).toBe("4 Neon")
  expect(g.generates()).toHaveLength(2)
  expect(seen).toEqual([{ text: "one", reasoning: "" }, { text: "one two", reasoning: "" }])
})

for (const [label, text, reasoning] of [[null, "pong", ""], [null, "", "thinking"], ["4 Neon", "I", ""]]) {
  test(`held Neon ${label ? "failure prefix" : text ? "text" : "reasoning"} stops the first-output timer without leaking content`, async () => {
    jest.useFakeTimers()
    try {
      const s = new Session(), seen = [], attempts = []
      let stream
      s.retryWithTokens = async (_, { signal }) => {
        attempts.push(signal)
        return { res: new Response(new ReadableStream({ start(controller) { stream = controller } })) }
      }
      const result = s.ask("ping", { model: KNOWN["gemini-neon"], onUpdate: (r) => seen.push(r) })
      stream.enqueue(Buffer.from(modelFrame(label, text, reasoning)))
      await nextTurn()
      jest.advanceTimersByTime(95_000)
      expect(seen).toEqual([])
      expect(attempts[0].aborted).toBe(false)
      const answer = label ? "I agree" : "pong"
      stream.enqueue(Buffer.from(modelFrame("4 Neon", !label && text ? undefined : answer)))
      stream.close()
      expect((await result).text).toBe(answer)
      expect(attempts).toHaveLength(1)
      expect(seen).toEqual([{ text: answer, reasoning }])
    } finally { jest.useRealTimers() }
  })
}

test("a null generation rejection is preserved", async () => {
  const s = new Session()
  s.generate = async () => { throw null }
  await expect(s.ask("ping", { model: KNOWN["gemini-neon"] })).rejects.toBeNull()
})

test("a direct Neon model mismatch is an upstream error", async () => {
  const s = new Session({ fetchImpl: fakeGoogle({ generate: () => [modelFrame("4 Hydrogen", "wrong")] }) })
  await expect(s.generate("ping", { model: KNOWN["gemini-neon"] })).rejects.toMatchObject({ code: "gemini_model_mismatch", status: 502 })
})

for (const [model, text, code] of [
  ["4 Hydrogen High", "wrong", "gemini_model_mismatch"],
  [null, "unverified", "gemini_model_mismatch"],
  ["4 Neon", FAILED, "gemini_failed"],
]) {
  test(`Neon returns 502 with ${code} after four HTTP 200 replies from ${model ?? "an unknown model"}`, async () => {
    const g = fakeGoogle({ generate: () => [modelFrame(model, text)] })
    const seen = []
    const result = withBackoff(() => new Session({ fetchImpl: g }).ask("ping", {
      model: KNOWN["gemini-neon"], onUpdate: (r) => seen.push(r),
    }))
    const error = await result.catch((e) => e)
    expect(error).toMatchObject({ code, status: 502 })
    expect(g.generates()).toHaveLength(4)
    expect(seen).toEqual([])
  })
}

test("a real HTTP rejection does not enter the Neon model retry loop", async () => {
  const g = fakeGoogle({ status: () => 422 })
  await expect(new Session({ fetchImpl: g }).ask("ping", { model: KNOWN["gemini-neon"] })).rejects.toThrow("StreamGenerate 回复 HTTP 422")
  expect(g.generates()).toHaveLength(1)
})

test("Hydrogen retries a canned failure before output and stops after four failures", async () => {
  const model = { name: "4 Hydrogen" }
  for (const recover of [true, false]) {
    const g = fakeGoogle({ generate: () => [recover && g.generates().length === 4 ? PONG : reply(PONG, FAILED)] })
    const result = withBackoff(() => new Session({ fetchImpl: g }).ask("ping", { model }))
    if (recover) expect((await result).text).toBe("pong")
    else expect(await result.catch((e) => e)).toMatchObject({ code: "gemini_failed", status: 502 })
    expect(g.generates()).toHaveLength(4)
  }
})

test("Auto waits before retrying and honors cancellation during backoff", async () => {
  jest.useFakeTimers()
  try {
    const s = new Session(), caller = new AbortController()
    let calls = 0
    s.generate = async () => {
      calls++
      throw new GeminiError("failed", { code: "gemini_failed" })
    }
    const result = s.ask("ping", { model: MODELS["gemini-auto"], signal: caller.signal })
    await nextTurn()
    jest.advanceTimersByTime(2999)
    expect(calls).toBe(1)
    caller.abort()
    await expect(result).rejects.toMatchObject({ name: "AbortError" })
    jest.advanceTimersByTime(1000)
    expect(calls).toBe(1)
  } finally { jest.useRealTimers() }
})

test("Neon never retries after output, caller cancellation or a rate limit", async () => {
  for (const reason of ["text", "reasoning", "cancel", "rate"]) {
    const s = new Session(), caller = new AbortController()
    let calls = 0
    s.generate = async (_, { onUpdate }) => {
      calls++
      if (reason === "cancel") caller.abort()
      else if (reason === "rate") throw new GeminiError("busy", { status: 429, code: "rate_limited" })
      else onUpdate({ [reason]: "partial" })
      throw new GeminiError("failed", { code: "gemini_failed" })
    }
    await expect(s.ask("ping", { model: KNOWN["gemini-neon"], signal: caller.signal })).rejects.toThrow()
    expect(calls).toBe(1)
  }
})

test("Session.ask never streams the failure text, and streams an answer that starts like it", async () => {
  const grow = (texts) => texts.map((t) => reply(PONG, t))
  const g = fakeGoogle({ generate: () => grow(["I encountered", "I encountered an error doing", FAILED]) })
  const seen = []
  const e = await new Session({ cookies: COOKIES, fetchImpl: g }).ask("x", { onUpdate: (u) => seen.push(u.text) }).catch((e) => e)
  expect(e.code).toBe("gemini_failed")
  expect(seen.filter(Boolean)).toEqual([])
  const real = "I encountered a bug: the loop never ends."
  const g2 = fakeGoogle({ generate: () => grow(["I encountered", real]) })
  const seen2 = []
  const r = await new Session({ cookies: COOKIES, fetchImpl: g2 }).ask("x", { onUpdate: (u) => seen2.push(u.text) })
  expect(r.text).toBe(real)
  expect(seen2).toEqual([real])
})

test("code-run artifacts are taken out of the text", () => {
  expect(clean("a\n```python?code_reference&code_event_index=2\nprint(1)\n```\nb")).toBe("a\nb")
  expect(clean("```python\nprint(1)\n```")).toBe("```python\nprint(1)\n```")
})

// ---- the request ----

test("the request is a temporary chat with the prompt inline", () => {
  const r = innerRequest("hello")
  expect(r.length).toBe(99)
  expect(r[0][0]).toBe("hello")
  expect(r[45]).toBe(1)
  expect(r[59]).toMatch(/^[0-9A-F-]{36}$/)
  // 4 Carbon needs the slots the app sends for it
  const c = innerRequest("x", { hex: "95a4c0abcba24364", mode: 8 })
  expect([c[6], c[30], c[49], c[68], c[98]]).toEqual([[1], [], 40, 2, 1])
  expect(modelHeader({})).toBe(null)
  // a picked model's mode and thinking level go in the request too, as
  // the app sends them (#1968); Google's own pick (auto) has neither
  const neon = innerRequest("x", { hex: "e6fa609c3fa255c0", mode: 3 })
  expect([neon[79], neon[80]]).toEqual([3, 1])
  const nh = JSON.parse(modelHeader({ hex: "e6fa609c3fa255c0", mode: 3 }))
  expect([nh[14], nh[15]]).toEqual([neon[79], neon[80]])
  expect([r[79], r[80]]).toEqual([null, null])
  const h = JSON.parse(modelHeader(MODELS["gemini-3.1-pro"]))
  expect([h[4], h[14]]).toEqual(["9d8ca3786ebdfbea", 3])
  // explicit model.think overrides default 1 in both inner[80] and header index 15
  const med = innerRequest("x", { hex: "e6fa609c3fa255c0", mode: 3, think: 4 })
  expect(med[80]).toBe(4)
  const mh = JSON.parse(modelHeader({ hex: "e6fa609c3fa255c0", mode: 3, think: 4 }))
  expect(mh[15]).toBe(4)
})

test("Session.ask sends the page's tokens, cookies and the picked model, and reads /app once", async () => {
  const g = fakeGoogle()
  const s = new Session({ cookies: COOKIES, fetchImpl: g })
  expect((await s.ask("ping", { model: MODELS["gemini-3.6-flash"] })).text).toBe("pong")
  await s.ask("ping again")
  expect(g.calls.filter((c) => c.path === "/app").length).toBe(1)
  const [first, second] = g.generates()
  expect(first.body.at).toBe("AJvLN6Mtoken")
  expect(JSON.parse(JSON.parse(first.body["f.req"])[1])[0][0]).toBe("ping")
  expect(first.query).toMatchObject({ bl: "boq_assistant-bard-web-server_20261117.06_p0", "f.sid": "-4096", rt: "c" })
  expect(first.headers.cookie).toBe("__Secure-1PSID=psid; __Secure-1PSIDTS=ts1; NID=nid")
  expect(first.headers["x-same-domain"]).toBe("1")
  expect(JSON.parse(first.headers["x-goog-ext-525001261-jspb"])[4]).toBe("fbb127bbb056c959")
  expect(second.headers["x-goog-ext-525001261-jspb"]).toBeUndefined()
})

test("no account sends no at and no cookie", async () => {
  const g = fakeGoogle({ page: () => PAGE("") })
  await new Session({ fetchImpl: g }).ask("ping")
  const [r] = g.generates()
  expect(r.body.at).toBeUndefined()
  expect(r.headers.cookie).toBeUndefined()
})

// ---- the chat a request made ----

// PONG's chat, as its reply names it in every entry
const PONG_CID = "c_d3f36400b81a4940"

test("a signed-in request's chat is deleted once its reply has ended, by the id the reply named", async () => {
  const g = fakeGoogle()
  const s = new Session({ cookies: COOKIES, fetchImpl: g })
  expect((await s.ask("ping", { model: KNOWN["gemini-carbon"] })).text).toBe("pong")
  await s.forgotten()
  const dels = g.deletes()
  expect(dels.length).toBe(1)
  const [d] = dels
  expect(g.calls.indexOf(d)).toBeGreaterThan(g.calls.indexOf(g.generates()[0]))
  expect(JSON.parse(d.body["f.req"])).toEqual([[["GzXR5e", JSON.stringify([PONG_CID]), null, "generic"]]])
  expect(d.body.at).toBe("AJvLN6Mtoken")
  expect(d.query).toMatchObject({ rpcids: "GzXR5e", "source-path": "/app", bl: "boq_assistant-bard-web-server_20261117.06_p0", "f.sid": "-4096", rt: "c" })
  expect(d.headers.cookie).toBe("__Secure-1PSID=psid; __Secure-1PSIDTS=ts1; NID=nid")
  // every model, not only 4 Carbon's: Google decides which it lists
  await s.ask("ping")
  await s.ask("ping", { model: MODELS["gemini-3.1-pro"] })
  await s.forgotten()
  expect(g.deletes().length).toBe(3)
})

test("a delete that fails or can't be sent never fails the request", async () => {
  for (const forget of [() => 500, () => "throw"]) {
    const g = fakeGoogle({ forget })
    const s = new Session({ cookies: COOKIES, fetchImpl: g })
    expect((await s.ask("ping")).text).toBe("pong")
    await s.forgotten()
    expect(g.deletes().length).toBe(1)
  }
})

test("a reply cut off or refused after it named the chat still has the chat deleted", async () => {
  // the stream breaks after the first entry, which names the chat
  const first = PONG.slice(0, PONG.indexOf("\n", PONG.indexOf("wrb.fr")) + 1)
  expect(first).toContain(PONG_CID)
  const g = fakeGoogle()
  const broken = async (url, init) => {
    if (!String(url).includes("/StreamGenerate")) return g(url, init)
    g.calls.push({ path: "/StreamGenerate", query: {}, headers: {}, body: {} })
    let n = 0
    const body = new ReadableStream({
      pull(c) {
        if (n++ === 0) c.enqueue(enc.encode(first))
        else c.error(new TypeError("connection reset"))
      },
    })
    return new Response(body, { status: 200 })
  }
  const s = new Session({ cookies: COOKIES, fetchImpl: broken })
  await expect(s.ask("ping")).rejects.toThrow("connection reset")
  await s.forgotten()
  expect(g.deletes().map((d) => JSON.parse(JSON.parse(d.body["f.req"])[0][0][1])[0])).toEqual([PONG_CID])
  // a reply that never named a chat deletes nothing
  const r = fakeGoogle({ generate: () => [REFUSED] })
  const s2 = new Session({ cookies: COOKIES, fetchImpl: r })
  await expect(s2.ask("ping")).rejects.toMatchObject({ code: "gemini_refused" })
  await s2.forgotten()
  expect(r.deletes().length).toBe(0)
})

test("a visitor's chat is not deleted: it is in no account, and there is no token", async () => {
  const g = fakeGoogle({ generate: () => RIVER_CHUNKS, page: () => PAGE("") })
  const s = new Session({ fetchImpl: g })
  expect((await s.ask("rivers")).text.length).toBe(233)
  await s.forgotten()
  expect(g.deletes().length).toBe(0)
})

test("a 400 reads the page again and tries once more", async () => {
  const g = fakeGoogle({ status: (calls) => (calls.filter((c) => c.path.endsWith("/StreamGenerate")).length === 1 ? 400 : 200) })
  const s = new Session({ cookies: COOKIES, fetchImpl: g })
  expect((await s.ask("ping")).text).toBe("pong")
  expect(g.calls.filter((c) => c.path === "/app").length).toBe(2)
  const always = fakeGoogle({ status: () => 429 })
  await expect(new Session({ fetchImpl: always }).ask("ping")).rejects.toMatchObject({ code: "rate_limited", status: 429 })
})

// held answers each /app read only when its gate is opened, so a test sees
// what waits on the page and what doesn't
function gatedPage(g) {
  const gates = []
  const f = async (url, init = {}) => {
    if (new URL(String(url)).pathname === "/app") {
      f.pages++
      if (gates.length) await gates.shift().promise
    }
    return g(url, init)
  }
  f.pages = 0
  f.calls = g.calls
  f.generates = g.generates
  f.hold = () => {
    let open
    const promise = new Promise((r) => (open = r))
    gates.push({ promise })
    return open
  }
  return f
}

const within = (p, ms = 1000) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`still waiting after ${ms}ms`)), ms))])
// the /app reads asked for, answered or not
const apps = (g) => g.pages ?? g.calls.filter((c) => c.path === "/app").length

test("after a pause the page's tokens are sent as they are while the page is read again in the background", async () => {
  let at = "AJvLN6Mtoken"
  let now = 1_000_000
  const g = gatedPage(fakeGoogle({ page: () => PAGE(at) }))
  const s = new Session({ cookies: COOKIES, fetchImpl: g, now: () => now })
  await s.ask("ping")
  // 16 minutes later the page is slow to come; the request doesn't wait for it
  now += 16 * 60_000
  at = "AJvLN6Mnext"
  const open = g.hold()
  expect((await within(s.ask("ping"))).text).toBe("pong")
  expect(g.generates()[1].body.at).toBe("AJvLN6Mtoken")
  expect(apps(g)).toBe(2)
  // the read finishes behind it, and the next request has the new token
  open()
  await within(s.reading ?? Promise.resolve())
  await s.ask("ping")
  expect(g.generates()[2].body.at).toBe("AJvLN6Mnext")
  expect(apps(g)).toBe(2)
  // tokens older than six hours are read again before the request
  now += 7 * 60 * 60_000
  at = "AJvLN6Mlate"
  await s.ask("ping")
  expect(g.generates()[3].body.at).toBe("AJvLN6Mlate")
  expect(apps(g)).toBe(3)
})

test("a stale token Google refuses is sent again as the page read since has it, with one read", async () => {
  let at = "AJvLN6Mtoken"
  let now = 1_000_000
  const g = fakeGoogle({ page: () => PAGE(at), status: (calls) => (calls.at(-1).body?.at === "AJvLN6Mtoken" && calls.filter((c) => c.path.endsWith("/StreamGenerate")).length > 1 ? 400 : 200) })
  const s = new Session({ cookies: COOKIES, fetchImpl: g, now: () => now })
  await s.ask("ping")
  now += 20 * 60_000
  at = "AJvLN6Mnext"
  expect((await s.ask("ping")).text).toBe("pong")
  expect(g.generates().map((c) => c.body.at)).toEqual(["AJvLN6Mtoken", "AJvLN6Mtoken", "AJvLN6Mnext"])
  expect(apps(g)).toBe(2)
})

test("requests that need the page at once read it once, and one going away doesn't stop it for the others", async () => {
  const g = gatedPage(fakeGoogle())
  const s = new Session({ cookies: COOKIES, fetchImpl: g })
  const open = g.hold()
  const gone = new AbortController()
  const a = s.ask("a", { signal: gone.signal })
  const b = s.ask("b")
  const list = s.models()
  await Bun.sleep(5)
  gone.abort()
  await expect(a).rejects.toMatchObject({ name: "AbortError" })
  open()
  expect((await within(b)).text).toBe("pong")
  expect(Object.keys(await within(list))).toEqual(["gemini-auto"])
  expect(apps(g)).toBe(1)
})

test("the account's list asked for twice at once is read once", async () => {
  const g = fakeGoogle()
  const { p } = await load(g, SIGNED_IN)
  const [x, y] = await Promise.all([p.provider.models({}, { auth: SIGNED_IN }), p.provider.models({}, { auth: SIGNED_IN })])
  expect(Object.keys(x)).toEqual(["gemini-auto"])
  expect(Object.keys(y)).toEqual(["gemini-auto"])
  expect(g.calls.filter((c) => c.query.rpcids === "otAQ7b").length).toBe(1)
  expect(apps(g)).toBe(1)
  // and read again when asked again after
  await p.provider.models({}, { auth: SIGNED_IN })
  expect(g.calls.filter((c) => c.query.rpcids === "otAQ7b").length).toBe(2)
})

// A signed-out picker is still HTTP 200. It can finish before the shared page
// read which restores the account, or arrive just after that read finishes.
test("a relist that sees only Auto during renewal checks the restored account before caching", async () => {
  const payload = new Array(16).fill(null)
  payload[15] = [["1111111111111111", "Auto"], ["2222222222222222", "Neon"]]
  const paid = `)]}'\n${JSON.stringify([["wrb.fr", "otAQ7b", JSON.stringify(payload)]])}\n`
  const picks = []
  let expired = false, release, started
  const renewing = new Promise((r) => (started = r))
  const gate = new Promise((r) => (release = r))
  const g = fakeGoogle({ rotate: 401, page: ({ headers }) =>
    !expired ? PAGE() : headers.cookie.includes("ts-fresh") ? PAGE("fresh") : PAGE("") })
  const fetchImpl = async (url, init) => {
    if (new URL(url).searchParams.get("rpcids") !== "otAQ7b") return g(url, init)
    const token = init.body.get("at")
    picks.push(token)
    return new Response(!expired || token === "fresh" ? paid : OTAQ7B)
  }
  const browser = { renew: async () => { started(); await gate; return { "__Secure-1PSIDTS": "ts-fresh" } } }
  jest.useFakeTimers()
  try {
    const { p } = await load(fetchImpl, SIGNED_IN, { browser, cdpURL: "" })
    const list = () => p.provider.models({}, { auth: SIGNED_IN })
    expect(Object.keys(await list())).toContain("gemini-neon")
    expired = true
    jest.advanceTimersByTime(16 * 60_000)
    const both = Promise.all([list(), list()])
    await renewing
    release()
    for (const table of await both) expect(Object.keys(table)).toContain("gemini-neon")
    expect(picks).toEqual(["AJvLN6Mtoken", "AJvLN6Mtoken", "fresh"])
    expect(g.calls.filter((c) => c.path === "/RotateCookies")).toHaveLength(1)
  } finally { release(); jest.useRealTimers() }
})

test("a refreshed picker can really drop to Auto, even if the page wins the race", async () => {
  let now = 0
  const g = fakeGoogle({ page: () => PAGE(now ? "fresh" : "old") })
  const s = new Session({ cookies: COOKIES, now: () => now, fetchImpl: async (url, init) => {
    if (init.body?.get?.("at") === "old") await s.reading
    return g(url, init)
  } })
  await s.tokens()
  now += 16 * 60_000
  expect(Object.keys(await s.models({ previous: MODELS }))).toEqual(["gemini-auto"])
  expect(g.calls.filter((c) => c.query.rpcids === "otAQ7b").map((c) => c.body.at)).toEqual(["old", "fresh"])
  expect(apps(g)).toBe(2)
})

test("canceling an Auto-only recheck leaves the shared page read running", async () => {
  let now = 0
  const g = gatedPage(fakeGoogle({ page: () => PAGE(now ? "fresh" : "old") }))
  const s = new Session({ cookies: COOKIES, now: () => now, fetchImpl: g })
  await s.tokens()
  now += 16 * 60_000
  const open = g.hold(), caller = new AbortController()
  const list = s.models({ previous: MODELS, signal: caller.signal })
  const other = s.tokens({ force: true })
  try {
    await Bun.sleep(0)
    caller.abort()
    await expect(within(list)).rejects.toMatchObject({ name: "AbortError" })
  } finally { open() }
  expect((await within(other)).at).toBe("fresh")
  expect(apps(g)).toBe(2)
  expect(g.calls.filter((c) => c.query.rpcids === "otAQ7b")).toHaveLength(1)
})

test("a failed page refresh does not turn a stale Auto-only reply into a confirmed list", async () => {
  let now = 0
  const g = fakeGoogle({ page: () => PAGE(now ? "" : "old"), rotate: 401 })
  const s = new Session({ cookies: COOKIES, now: () => now, fetchImpl: g })
  await s.tokens()
  now += 16 * 60_000
  await expect(s.models({ previous: MODELS })).rejects.toMatchObject({ code: "gemini_signed_out" })
  expect(g.calls.filter((c) => c.query.rpcids === "otAQ7b")).toHaveLength(1)
})

test("a prompt past what the app reads is refused before it is sent", async () => {
  const g = fakeGoogle()
  await expect(new Session({ fetchImpl: g }).ask("x".repeat(MAX_PROMPT + 1))).rejects.toMatchObject({ status: 413, code: "context_length_exceeded" })
  expect(g.calls.length).toBe(0)
})

// ---- the sign-in ----

test("pageTokens reads SNlM0e, cfb2h, FdrFJe and the account's email", () => {
  expect(pageTokens(PAGE())).toMatchObject({ at: "AJvLN6Mtoken", bl: "boq_assistant-bard-web-server_20261117.06_p0", sid: "-4096", email: "someone@example.com", project: "", models: null })
  expect(pageTokens("<html></html>").at).toBe("")
})

test("mergeSetCookie keeps google.com's renewed cookies and drops others and deletions", () => {
  const c = { ...COOKIES }
  expect(mergeSetCookie(c, ["__Secure-1PSIDTS=ts2; Domain=.google.com; Path=/; Secure; HttpOnly", "x=1; Domain=.youtube.com", "NID=EXPIRED; Domain=.google.com; Max-Age=0"])).toBe(true)
  expect(c).toEqual({ ...COOKIES, "__Secure-1PSIDTS": "ts2" })
  expect(mergeSetCookie(c, ["__Secure-1PSIDTS=ts2; Domain=.google.com"])).toBe(false)
})

test("cookies Google renews on a reply are saved", async () => {
  const saved = []
  const g = fakeGoogle({ setCookie: ["__Secure-1PSIDTS=ts9; Domain=.google.com; Path=/"] })
  const s = new Session({ cookies: COOKIES, fetchImpl: g, onCookies: (c) => saved.push(c) })
  await s.ask("ping")
  expect(saved.length).toBe(1)
  expect(saved[0]["__Secure-1PSIDTS"]).toBe("ts9")
})

test("signed out: the cookies are rotated, then the profile renews them, then it asks for a sign-in", async () => {
  let pages = 0
  // the page is signed out until the profile gives fresh cookies
  const g = fakeGoogle({ page: () => (pages++, g.calls.at(-1).headers.cookie?.includes("ts-fresh") ? PAGE() : PAGE("")), rotate: 401 })
  let renewed = 0
  const s = new Session({ cookies: COOKIES, fetchImpl: g, renew: async () => (renewed++, { "__Secure-1PSIDTS": "ts-fresh" }) })
  expect((await s.ask("ping")).text).toBe("pong")
  expect(renewed).toBe(1)
  expect(g.calls.some((c) => c.path === "/RotateCookies")).toBe(true)
  expect(g.generates()[0].body.at).toBe("AJvLN6Mtoken")

  const dead = fakeGoogle({ page: () => PAGE(""), rotate: 401 })
  await expect(new Session({ cookies: COOKIES, fetchImpl: dead, renew: async () => null }).ask("ping")).rejects.toMatchObject({ signIn: true, status: 401 })
})

test("RotateCookies is sent only the session pair", async () => {
  const g = fakeGoogle({ setCookie: ["__Secure-1PSIDTS=ts3; Domain=.google.com"] })
  const s = new Session({ cookies: COOKIES, fetchImpl: g })
  expect(await s.rotate()).toBe(true)
  const r = g.calls.find((c) => c.path === "/RotateCookies")
  expect(r.headers.cookie).toBe("__Secure-1PSID=psid; __Secure-1PSIDTS=ts1")
  expect(r.body).toBe('[000,"-0000000000000000000"]')
  expect(s.cookies["__Secure-1PSIDTS"]).toBe("ts3")
})

test("googleCookies keeps google.com and gemini.google.com cookies at /", () => {
  expect(
    googleCookies([
      { name: "__Secure-1PSID", value: "a", domain: ".google.com", path: "/" },
      { name: "S", value: "b", domain: "gemini.google.com", path: "/" },
      { name: "LSID", value: "c", domain: "accounts.google.com", path: "/" },
      { name: "x", value: "d", domain: ".youtube.com", path: "/" },
      { name: "y", value: "e", domain: ".google.com", path: "/u/0" },
    ]),
  ).toEqual({ "__Secure-1PSID": "a", S: "b" })
})

test("browserArgs: a private profile, DevTools on loopback, headless for a renewal", () => {
  const a = browserArgs("/p", 9000, "https://x")
  expect(a).toContain("--user-data-dir=/p")
  expect(a).toContain("--remote-debugging-address=127.0.0.1")
  expect(a).toContain("--new-window")
  expect(browserArgs("/p", 9000, "https://x", { headless: true })).toContain("--headless=new")
})

test("the local port transport applies Edge compatibility only to Edge", () => {
  for (const headless of [false, true]) {
    const args = browser => browserArgs("/profile", 0, "about:blank", { browser, headless })
    expect(args("C:\\Edge\\msedge.exe")).toContain("--edge-skip-compat-layer-relaunch")
    expect(args("C:\\msedge-cache\\chrome.exe")).not.toContain("--edge-skip-compat-layer-relaunch")
  }
})

const fakeBrowser = (reads) => async () => {
  let i = 0
  return { exited: false, cookies: async () => reads[Math.min(i++, reads.length - 1)], close: async () => {} }
}

const localJar = Object.entries(COOKIES).map(([name, value]) => ({ name, value, domain: ".google.com" }))

async function withLocalLogin(run, { jar = localJar, fetchImpl = fakeGoogle(), timeout = 2000 } = {}) {
  const root = mkdtempSync(join(tmpdir(), "gemini-local-login-"))
  const browser = executable(root, "test-chrome")
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null })
  const exit = (code = 0, signal = null) => {
    child.exitCode = code
    child.signalCode = signal
    child.emit("exit", code, signal)
  }
  const controller = new AbortController()
  const visible = Promise.withResolvers()
  const steps = [], launches = []
  const noCDP = async () => { throw new Error("CDP called during manual sign-in") }
  const launch = async (options) => {
    launches.push({ ...options, flags: runtimeArgs(options) })
    // The same lock used by openBrowser makes launching the reader before close fail.
    const release = await lockProfile(options.profile)
    if (launches.length === 1) {
      steps.push("visible")
      visible.resolve()
      return {
        child, get exited() { return child.exitCode !== null || child.signalCode !== null },
        cookies: noCDP, pages: noCDP,
        async close() { steps.push("visible closed"); await release() },
      }
    }
    steps.push("reader")
    return {
      cookies: async () => { steps.push("cookies"); return jar },
      async close() { steps.push("reader closed"); await release() },
    }
  }
  const profileRoot = () => join(root, "profiles")
  const plugin = I.createPlugin({
    cdpURL: "",
    fetchImpl: (...args) => { steps.push("validate"); return fetchImpl(...args) },
    browser: { profileRoot, renew, signIn: (profile, options) => signIn(profile, { ...options, launch, timeout }) },
  })
  let result
  try {
    const flow = await plugin.auth.methods[0].authorize({ browser })
    result = flow.callback(undefined, { signal: controller.signal })
    // Surface launch errors instead of waiting indefinitely for the fixture to start.
    await Promise.race([visible.promise, result])
    await run({ browser, exit, controller, launches, steps, flow, result })
  } finally {
    controller.abort()
    try { await result } finally { rmSync(root, { recursive: true, force: true }) }
  }
}

test("local sign-in waits for the dedicated browser to quit before opening its profile for CDP", async () => {
  await withLocalLogin(async ({ browser, exit, launches, steps, flow, result }) => {
    expect(flow).toMatchObject({ method: "auto", instructions: expect.stringContaining("Cmd+Q") })
    expect(steps).toEqual(["visible"])
    const [manual] = launches
    expect(manual).toMatchObject({ browser, url: SIGN_IN, transport: "none", headless: false })
    expect(manual.flags).toContain("--new-window")
    expect(manual.flags.some(arg => /^--(remote-debugging|headless)/.test(arg))).toBe(false)
    // There is no tab inspection or credential validation while the process is still alive.
    await Bun.sleep(10)
    expect(steps).toEqual(["visible"])
    expect(launches).toHaveLength(1)
    steps.push("quit")
    exit()

    const account = await result
    expect(account).toMatchObject({ type: "success", accountId: "someone@example.com", refresh: manual.profile, metadata: { browser } })
    expect(cookiesOf(account)).toEqual(COOKIES)
    const [, reader] = launches
    expect(reader).toMatchObject({ browser, profile: manual.profile, url: "about:blank", transport: "port", headless: true })
    expect(reader.flags).toEqual(expect.arrayContaining([
      "--user-data-dir=" + manual.profile, "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--no-startup-window",
    ]))
    expect(reader.flags.at(-1)).toBe("about:blank")
    expect(steps).toEqual(["visible", "quit", "visible closed", "reader", "cookies", "reader closed", "validate"])
    expect(fs.existsSync(account.refresh)).toBe(true)
  })
})

test.each([
  ["times out with the browser still running", () => {}, "未完全退出"],
  ["is canceled by the host", ({ controller }) => controller.abort(), "已取消登录"],
  ["detects a nonzero exit", ({ exit }) => exit(1), "意外退出"],
  ["detects a signal exit", ({ exit }) => exit(null, "SIGTERM"), "意外退出"],
])("local sign-in %s and never opens a CDP reader", async (_name, finish, error) => {
  await withLocalLogin(async (fixture) => {
    finish(fixture)
    const { result, launches, steps } = fixture
    expect(await result).toEqual({ type: "failed", error: expect.stringContaining(error) })
    expect(launches).toHaveLength(1)
    expect(steps).toEqual(["visible", "visible closed"])
    expect(fs.existsSync(launches[0].profile)).toBe(false)
  }, { timeout: 50 })
})

test.each([
  ["no session", localJar.filter(c => c.name === "__Secure-1PSID"), "未找到已保存", false],
  ["a refused session", localJar, "Gemini 未接受", true],
])("local sign-in quits cleanly but saves no account when it finds %s", async (_name, jar, error, validates) => {
  await withLocalLogin(async ({ exit, result, launches, steps }) => {
    exit()
    expect(await result).toEqual({ type: "failed", error: expect.stringContaining(error) })
    expect(steps).toEqual(["visible", "visible closed", "reader", "cookies", "reader closed", ...(validates ? ["validate"] : [])])
    expect(fs.existsSync(launches[0].profile)).toBe(false)
  }, { jar, fetchImpl: fakeGoogle({ page: () => PAGE("") }) })
})

test("Gemini arrival requires HTTPS and the Gemini hostname", () => {
  expect(onGemini(["https://gds.google.com/web/recoveryoptions", "https://gemini.google.com.evil.example/app", "http://gemini.google.com/app"])).toBe(false)
  expect(onGemini(["chrome://newtab/", "https://gemini.google.com/app/abc"])).toBe(true)
})

test("renew answers once the profile's 1PSIDTS changed", async () => {
  const o = fakeBrowser([{ ...COOKIES }, { ...COOKIES, "__Secure-1PSIDTS": "ts2" }])
  expect((await renew(import.meta.dir, { before: COOKIES, opener: o, poll: 1 }))["__Secure-1PSIDTS"]).toBe("ts2")
  expect(await renew(path.join(dir, "no-such-profile"), { opener: o })).toBe(null)
})

// ---- models ----

test("parseModels reads the picker's list", () => {
  expect(parseModels(OTAQ7B)).toEqual({ "gemini-auto": { name: "Auto", hex: "cf41b0e0dd7d53e5", mode: 6 } })
  expect(slug("3.1 Pro")).toBe("gemini-3.1-pro")
  expect(slug("Gemini 3.6 Flash")).toBe("gemini-3.6-flash")
})

test("parseModels skips null entries in slot 15", () => {
  const payload = new Array(16).fill(null)
  payload[15] = [null, ["fbb127bbb056c959", "Flash"]]
  const raw = `)]}'\n${JSON.stringify([["wrb.fr", "otAQ7b", JSON.stringify(payload)]])}\n`
  expect(parseModels(raw)).toEqual({ "gemini-flash": { name: "Flash", hex: "fbb127bbb056c959", mode: 1 } })
})

test("parseModels reads otAQ7b b[24][1] thinking levels and models() exposes variants only when >1 level exists", () => {
  const payload = new Array(25).fill(null)
  payload[15] = [
    ["1111111111111111", "Helium", ...new Array(15).fill(null), 3],
    ["2222222222222222", "Auto", ...new Array(15).fill(null), 6],
    ["3333333333333333", "Single", ...new Array(15).fill(null), 1],
  ]
  payload[24] = [
    "policy",
    [
      [[null, 3, null, null, "Helium"], [[1, "Low"], [4, "Medium"], [2, "High"]]],
      [[null, 6, null, null, "Auto"], null],
      [[null, 1, null, null, "Single"], [[1, "Low"]]],
    ],
  ]
  const raw = `)]}'\n${JSON.stringify([["wrb.fr", "otAQ7b", JSON.stringify(payload)]])}\n`
  const parsed = parseModels(raw)
  expect(parsed).toEqual({
    "gemini-helium": { name: "Helium", hex: "1111111111111111", mode: 3, thinking: { levels: { 1: "Low", 4: "Medium", 2: "High" } } },
    "gemini-auto": { name: "Auto", hex: "2222222222222222", mode: 6 },
    "gemini-single": { name: "Single", hex: "3333333333333333", mode: 1 },
  })
  const listed = I.models(parsed)
  expect(listed["gemini-helium"].reasoning).toBe(true)
  expect(listed["gemini-helium"].variants).toEqual({ low: {}, medium: {}, high: {} })
  expect(listed["gemini-auto"].reasoning).toBe(false)
  expect(listed["gemini-auto"].variants).toBeUndefined()
})

test("reasoning effort fields map to otAQ7b thinking wire codes in inner[80] and header index 15", async () => {
  const payload = new Array(25).fill(null)
  payload[15] = [
    ["1111111111111111", "Helium", ...new Array(15).fill(null), 3],
    ["2222222222222222", "Partial", ...new Array(15).fill(null), 3],
  ]
  payload[24] = [
    "policy",
    [
      [[null, 3, null, null, "Helium"], [[1, "Low"], [4, "Medium"], [2, "High"]]],
      [[null, 3, null, null, "Partial"], [[1, "Low"], [2, "High"]]],
    ],
  ]
  const rawModels = `)]}'\n${JSON.stringify([["wrb.fr", "otAQ7b", JSON.stringify(payload)]])}\n`
  const g = fakeGoogle({ models: rawModels, generate: () => [modelFrame("Helium", "ok")] })
  const { ask } = await load(g, SIGNED_IN)
  const cases = [
    [{ model: "gemini-helium" }, 1],
    [{ model: "gemini-helium", reasoning_effort: "low" }, 1],
    [{ model: "gemini-helium", reasoning_effort: "none" }, 1],
    [{ model: "gemini-helium", reasoning_effort: "minimal" }, 1],
    [{ model: "gemini-helium", reasoning_effort: "medium" }, 4],
    [{ model: "gemini-helium", reasoning_effort: "high" }, 2],
    [{ model: "gemini-helium", reasoning_effort: "xhigh" }, 2],
    [{ model: "gemini-helium", reasoning_effort: "max" }, 2],
    [{ model: "gemini-helium", reasoning: { effort: "medium" } }, 4],
    [{ model: "gemini-helium", thinking_level: "high" }, 2],
    [{ model: "gemini-helium", thinkingLevel: "medium" }, 4],
    [{ model: "gemini-partial", reasoning_effort: "medium" }, 1],
  ]
  for (const [extra, expected] of cases) {
    const res = await ask({ messages: [{ role: "user", content: "hi" }], ...extra })
    expect(res.status).toBe(200)
    const gen = g.generates().at(-1)
    const inner = JSON.parse(JSON.parse(gen.body["f.req"])[1])
    const hdr = JSON.parse(gen.headers["x-goog-ext-525001261-jspb"])
    expect(inner[80]).toBe(expected)
    expect(hdr[15]).toBe(expected)
  }
})

// ---- the plugin ----

const SIGNED_IN = { type: "oauth", access: JSON.stringify({ cookies: COOKIES }), refresh: "/profile", expires: 0, accountId: "someone@example.com" }
const VISITOR = { type: "oauth", access: "anonymous", refresh: "", expires: 0, accountId: "anonymous" }

async function load(g, auth, extra = {}) {
  const p = I.createPlugin({ fetchImpl: g, newId: () => "call_1", browserList: () => [], ...extra })
  const l = await p.auth.loader(async () => auth)
  const ask = (body) => l.fetch(I.BASE + "/chat/completions", { method: "POST", body: JSON.stringify(body) })
  return { p, l, ask }
}

test("invalid Neon browser config prevents direct fallback and leaves Auto alone", async () => {
  const g = fakeGoogle({ models: "<html>500</html>" })
  const { ask } = await load(g, SIGNED_IN, { neonCdpURL: "http://example.org:9223" })
  const messages = [{ role: "user", content: "ping" }]
  const neon = await ask({ model: "gemini-neon", messages })
  expect(neon.status).toBe(502)
  expect((await neon.json()).error.message).toContain("loopback")
  expect(g.generates()).toHaveLength(0)
  expect((await ask({ model: "gemini-auto", messages })).status).toBe(200)
  expect(g.generates()).toHaveLength(1)
})

test("the plugin streams a chat completion", async () => {
  const { ask } = await load(fakeGoogle(), SIGNED_IN)
  const res = await ask({ model: "gemini-3.6-flash", stream: true, messages: [{ role: "user", content: "ping" }] })
  expect(res.headers.get("content-type")).toBe("text/event-stream")
  const text = await res.text()
  const deltas = text
    .split("\n\n")
    .filter((l) => l.startsWith("data: {"))
    .map((l) => JSON.parse(l.slice(6)))
  expect(deltas.map((d) => d.choices[0]?.delta?.content ?? "").join("")).toBe("pong")
  expect(deltas.some((d) => d.choices[0]?.finish_reason === "stop")).toBe(true)
  expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true)
})

test("the plugin gives tool calls back as tool_calls", async () => {
  const g = fakeGoogle({ generate: () => [reply(PONG, 'Reading it.\n<tool_call>{"name":"Read","arguments":{"path":"a.go"}}</tool_call>')] })
  const { ask } = await load(g, SIGNED_IN)
  const res = await ask({
    model: "gemini-auto",
    messages: [{ role: "user", content: "read a.go" }],
    tools: [{ type: "function", function: { name: "Read", parameters: { type: "object" } } }],
  })
  const j = await res.json()
  expect(j.choices[0].finish_reason).toBe("tool_calls")
  expect(j.choices[0].message.tool_calls[0].function).toEqual({ name: "Read", arguments: '{"path":"a.go"}' })
  expect(JSON.parse(JSON.parse(g.generates()[0].body["f.req"])[1])[0][0]).toContain("## Read")
})

test("a visitor gets the visitor's model and no picker header", async () => {
  const g = fakeGoogle({ page: () => PAGE("") })
  const { ask, p } = await load(g, VISITOR)
  expect((await ask({ model: "gemini-3.1-pro", messages: [{ role: "user", content: "x" }] })).status).toBe(404)
  const res = await ask({ model: "gemini-auto", messages: [{ role: "user", content: "ping" }] })
  expect((await res.json()).choices[0].message.content).toBe("pong")
  expect(g.generates()[0].headers["x-goog-ext-525001261-jspb"]).toBeUndefined()
  expect(Object.keys(await p.provider.models({}, { auth: VISITOR }))).toEqual(["gemini-auto"])
})

test("a refusal goes back as an HTTP error, not a 200 stream", async () => {
  const { ask } = await load(fakeGoogle({ generate: () => [REFUSED] }), SIGNED_IN)
  const res = await ask({ model: "gemini-auto", stream: true, messages: [{ role: "user", content: "ping" }] })
  expect(res.status).toBe(502)
  expect((await res.json()).error.type).toBe("gemini_refused")
})

test("the failure text goes back as an HTTP error, streamed or not (#1968)", async () => {
  for (const stream of [true, false]) {
    const { ask } = await load(fakeGoogle({ generate: () => [reply(PONG, FAILED)] }), SIGNED_IN)
    const res = await withBackoff(() => ask({ model: "gemini-auto", stream, messages: [{ role: "user", content: "ping" }] }))
    expect(res.status).toBe(502)
    const j = await res.json()
    expect(j.error.type).toBe("gemini_failed")
    expect(j.error.message).toContain(FAILED)
  }
  const { ask } = await load(fakeGoogle({ generate: () => [errorFrame(1037)] }), SIGNED_IN)
  const res = await ask({ model: "gemini-auto", stream: true, messages: [{ role: "user", content: "ping" }] })
  expect(res.status).toBe(429)
})

test("an error that isn't a usage limit is worded so magpie doesn't take it for one", () => {
  // magpie's gateway reads these words (usedUpWords, plannedWords) as the
  // account out of quota; ModelUnserved's 模型…不支持 rests the model only
  const quota = /quota|usage.?limit|limit.?reached|额度|用量|套餐|上限|限额|exceeded|频繁/i
  for (const code of [1030, 1031, 1033, 1061]) {
    const f = new Frames()
    f.push(errorFrame(code))
    f.end()
    const e = thrown(() => outcome(f))
    expect(e.message).not.toMatch(quota)
    expect(e.message).toContain(`（${code}）`)
  }
  const f = new Frames()
  f.push(errorFrame(1061))
  f.end()
  expect(thrown(() => outcome(f)).message).toMatch(/模型.{0,12}不支持/)
  const busy = new Frames()
  busy.push(errorFrame(1030))
  busy.end()
  expect(thrown(() => outcome(busy)).message).toMatch(/服务器?(?:繁忙|忙碌)/)
})

// what 4 Neon answered in a tool loop instead of the next call, word for
// word as reported (Hermes agent through a Gemini web relay, gemini-4-neon)
const TOOL_LIMIT_TEXTS = [
  '本轮可用工具调用次数已耗尽，无法直接代为执行脚本。请回复"继续"，下一轮我立刻执行',
  "当前回合工具调用额度已耗尽（剩余 0 次）",
  "由于本轮可用工具呼叫额度已达上限（剩余 0 次），无法直接读取 `~/.hermes/config.yaml` 或向 Provider 查询最新模型列表。请回覆任意讯息让我继续...",
  "由于目前系统设定为『可用工具呼叫次数为 0』，我无法在这一轮直接执行终端机指令去抓取最新的动态数据。",
  "由于本轮可用工具呼叫额度已达上限（剩余 0 次），无法直接执行指令",
]

test("claimsToolLimit reads a reply saying its tool calls are used up, and nothing else", () => {
  for (const t of TOOL_LIMIT_TEXTS) expect(claimsToolLimit(t)).toBe(true)
  // the same in Traditional characters, and in English
  expect(claimsToolLimit("本輪可用工具呼叫額度已達上限（剩餘 0 次）")).toBe(true)
  expect(claimsToolLimit("I've reached the tool call limit for this turn, so I can't run it.")).toBe(true)
  expect(claimsToolLimit("There are no more tool calls available in this turn.")).toBe(true)
  for (const t of [
    "我来读取 config.yaml。",
    "OpenAI 的 API 额度用完后，请求会返回 429。",
    "这个工具会读取文件并返回内容。",
    "The weather API returned a quota error for Osaka.",
    "Tokyo is 18°C. Now checking Osaka.",
    "",
  ])
    expect(claimsToolLimit(t)).toBe(false)
})

test("the prompt tells the model the client's tools have no limit, naming no one", () => {
  const tools = [{ type: "function", function: { name: "get_weather", parameters: { type: "object" } } }]
  const messages = [{ role: "user", content: "先查东京天气，再查大阪天气" }]
  const on = flatten({ messages, tools })
  expect(on).toContain("No quota, budget or limit on tool calls applies to them in any turn.")
  const line = on.split("\n\n").find((l) => l.includes("No quota"))
  expect(line).not.toMatch(/magpie|gemini|google/i)
  expect(TOOL_LIMIT_CORRECTION).not.toMatch(/magpie|gemini|google/i)
  expect(flatten({ messages, tools, tool_choice: "none" })).not.toContain("No quota")
  expect(flatten({ messages })).not.toContain("No quota")
})

const WEATHER = {
  model: "gemini-neon",
  messages: [
    { role: "user", content: "先查东京天气，再查大阪天气" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "get_weather", arguments: '{"city":"Tokyo"}' } }] },
    { role: "tool", tool_call_id: "c1", content: "Tokyo: 18°C, exit 0" },
  ],
  tools: [{ type: "function", function: { name: "get_weather", parameters: { type: "object" } } }],
}
const OSAKA = 'Now Osaka.\n<tool_call>{"name":"get_weather","arguments":{"city":"Osaka"}}</tool_call>'

test("a reply saying its tool calls are used up is asked for again, once, and never shown (#91's texts)", async () => {
  for (const said of TOOL_LIMIT_TEXTS) {
    for (const stream of [false, true]) {
      const g = fakeGoogle({ generate: (calls) => [reply(PONG, g.generates().length === 1 ? said : OSAKA)] })
      const { ask } = await load(g, SIGNED_IN)
      const res = await ask({ ...WEATHER, model: "gemini-auto", stream })
      expect(res.status).toBe(200)
      const text = await res.text()
      expect(text).not.toContain(said.slice(0, 8))
      expect(text).toContain("get_weather")
      expect(text).toContain("Osaka")
      expect(g.generates().length).toBe(2)
      const prompts = g.generates().map((c) => JSON.parse(JSON.parse(c.body["f.req"])[1])[0][0])
      expect(prompts[0].endsWith(TOOL_LIMIT_CORRECTION)).toBe(false)
      expect(prompts[1]).toBe(prompts[0] + "\n\n" + TOOL_LIMIT_CORRECTION)
    }
  }
})

test("only once: a second such reply goes back as it is", async () => {
  const said = TOOL_LIMIT_TEXTS[1]
  const g = fakeGoogle({ generate: () => [reply(PONG, said)] })
  const { ask } = await load(g, SIGNED_IN)
  const j = await (await ask({ ...WEATHER, model: "gemini-auto" })).json()
  expect(j.choices[0].message.content).toBe(said)
  expect(g.generates().length).toBe(2)
})

test("nothing is asked again without tools, for a reply with a call, or for a long answer", async () => {
  const said = TOOL_LIMIT_TEXTS[0]
  const cases = [
    // no tools: the words are the answer
    [{ model: "gemini-auto", messages: [{ role: "user", content: "x" }] }, said],
    [{ ...WEATHER, model: "gemini-auto", tool_choice: "none" }, said],
    // it called the tool anyway
    [{ ...WEATHER, model: "gemini-auto" }, said + "\n" + OSAKA],
    // a long answer that mentions it on the way
    [{ ...WEATHER, model: "gemini-auto" }, "Tokyo is 18°C. ".repeat(100) + said],
  ]
  for (const [body, text] of cases) {
    for (const stream of [false, true]) {
      const g = fakeGoogle({ generate: () => [reply(PONG, text)] })
      const { ask } = await load(g, SIGNED_IN)
      expect((await ask({ ...body, stream })).status).toBe(200)
      expect(g.generates().length).toBe(1)
    }
  }
})

test("while a reply is held, its thinking still streams, and an answer past the hold streams as it comes", async () => {
  const updates = []
  const replies = [
    { text: "", reasoning: "think" },
    { text: "Tokyo", reasoning: "think" },
    { text: "Tokyo is 18°C. ".repeat(20), reasoning: "think" },
  ]
  const fake = async (prompt, { onUpdate }) => {
    for (const r of replies) onUpdate?.(r)
    return { ...replies.at(-1), model: "4 Neon" }
  }
  await I.askOnce(fake, "p", { tools: true, onUpdate: (r) => updates.push(r) })
  expect(updates.map((u) => u.text.length)).toEqual([0, 0, replies[2].text.length])
  expect(updates[0].reasoning).toBe("think")
})

test("models: the account's picker list, or the built-in list marked as a fallback", async () => {
  const { p } = await load(fakeGoogle(), SIGNED_IN)
  const read = await p.provider.models({}, { auth: SIGNED_IN })
  expect(Object.keys(read)).toEqual(["gemini-auto"])
  expect(read[Symbol.for("magpie.fellBack")]).toBeUndefined()
  const broken = fakeGoogle({ models: "<html>500</html>" })
  const { p: p2 } = await load(broken, SIGNED_IN)
  const fell = await p2.provider.models({}, { auth: SIGNED_IN })
  expect(Object.keys(fell)).toEqual(Object.keys(MODELS))
  expect(fell[Symbol.for("magpie.fellBack")]).toBe(true)
})

// #1968: github2lj's browser, on 4 Neon, sent this header (from its
// batchexecute call, word for word; the hex is 4 Neon's, slot 14 its mode)
const NEON_HEADER =
  '[1,null,null,null,"e6fa609c3fa255c0",null,"zh-CN",null,[4,33,22,5,6,8,16,19,20,38],null,null,null,null,null,3,4,"CADEB949-483F-4BE1-8BC7-040441DB2B9A",["boq_gemini-web-uiserver_20261203.08_p0"],null,null,null,null,null,null,null,null,null,"Etc/GMT-8"]'

test("a list that can't be read lets a model the plugin knows through, as the app picks it (#1968)", async () => {
  const app = JSON.parse(NEON_HEADER)
  for (const broken of [{ models: "<html>500</html>" }, { listStatus: () => 500 }]) {
    const g = fakeGoogle({ ...broken, generate: () => [modelFrame("4 Neon", "pong")] })
    const { ask } = await load(g, SIGNED_IN)
    const res = await ask({ model: "gemini-neon", messages: [{ role: "user", content: "ping" }] })
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("pong")
    const sent = JSON.parse(g.generates()[0].headers["x-goog-ext-525001261-jspb"])
    expect([sent[4], sent[14]]).toEqual([app[4], app[14]])
    const inner = JSON.parse(JSON.parse(g.generates()[0].body["f.req"])[1])
    expect(inner[79]).toBe(app[14])
    // a model the plugin doesn't know is refused, and the refusal says why
    // the account's own list isn't known
    const no = await ask({ model: "gemini-nope", messages: [{ role: "user", content: "x" }] })
    expect(no.status).toBe(404)
    const msg = (await no.json()).error.message
    expect(msg).toContain("没能读到这个账号的模型列表")
    expect(msg).toContain("otAQ7b")
    expect(msg).toContain("gemini-neon")
  }
  expect(KNOWN["gemini-neon"]).toMatchObject({ hex: app[4], mode: app[14] })
})

// #1983, measured on 2026-12-25. On a paid account Google answers a Gemini 4
// request with 3.5 Flash-Lite, HTTP 200, unless slot 49 is 40. It refuses a
// visitor's request that has the slot (1061), with no text and no chat id.
const PICKER = `)]}'\n\n${JSON.stringify([["wrb.fr", "otAQ7b", JSON.stringify(Object.assign([], { 15: [
  ["8c46e95b1a07cecc", "Auto", 6], ["56fdd199312815e2", "Helium", 1], ["e6fa609c3fa255c0", "Neon", 3], ["95a4c0abcba24364", "Carbon", 8], ["fbb127bbb056c959", "3.6 Flash", 1], ["9d8ca3786ebdfbea", "3.1 Pro", 3],
].map(([hex, name, mode]) => Object.assign([hex, name], { 17: mode })) }))]])}\n`
const slot49 = (call) => JSON.parse(JSON.parse(call.body["f.req"])[1])[49]
// a 1061, until so many were sent that the resend must have lost its bound: then an
// answer, so the test fails instead of hanging
const refusal = (calls, error = 1061) => calls.length > 20 ? PONG : errorFrame(error)
const answered = async (res) => { const b = await res.json(); return [res.status, b.choices?.[0].message.content ?? b.error.type] }
const ping = (model) => ({ model, messages: [{ role: "user", content: "ping" }] })

test("signed in, every Gemini 4 model is asked for so that Google serves Gemini 4 (#1983)", async () => {
  const generate = (calls) => [slot49(calls.at(-1)) === 40 ? modelFrame("Neon", "gemini 4") : modelFrame("3.5 Flash-Lite", "downgraded")]
  const g = fakeGoogle({ models: PICKER, generate }), { ask } = await load(g, SIGNED_IN)
  for (const model of ["gemini-auto", "gemini-helium", "gemini-neon", "gemini-carbon"])
    expect([model, ...(await answered(await ask(ping(model))))]).toEqual([model, 200, "gemini 4"])
  expect(g.generates()).toHaveLength(4)
  for (const model of ["gemini-3.6-flash", "gemini-3.1-pro"]) {
    await ask(ping(model))
    expect([model, slot49(g.generates().at(-1))]).toEqual([model, null])
  }
  // the built-in Auto, used while the account's list can't be read
  const unread = await load(fakeGoogle({ models: "<html>500</html>", generate }), SIGNED_IN)
  expect(await answered(await unread.ask(ping("gemini-auto")))).toEqual([200, "gemini 4"])
}, 60_000)

test("a visitor's request goes without slot 49, which Google refuses", async () => {
  const g = fakeGoogle({ generate: (calls) => [slot49(calls.at(-1)) == null ? modelFrame("3.5 Flash-Lite", "visitor") : errorFrame(1061)] })
  expect(await answered(await (await load(g, VISITOR)).ask(ping("gemini-auto")))).toEqual([200, "visitor"])
  expect(g.generates()).toHaveLength(1)
})

test("Auto is still answered on an account Google refuses slot 49 for, and not asked with it again while the page's tokens last", async () => {
  let now = 0
  const g = fakeGoogle({ models: PICKER, generate: (calls) => [slot49(calls.at(-1)) == null ? modelFrame("3.5 Flash-Lite", "pong") : refusal(calls)] })
  const s = new Session({ cookies: COOKIES, fetchImpl: g, now: () => now }), table = await s.models()
  const sent = async (id) => { const from = g.generates().length; const { text } = await s.ask("ping", { model: table[id] }); return [text, ...g.generates().slice(from).map(slot49)] }
  expect(await sent("gemini-auto")).toEqual(["pong", 40, null])
  expect(await sent("gemini-auto")).toEqual(["pong", null])
  // Auto's refusal doesn't send a picked model without the slot
  await expect(s.ask("ping", { model: table["gemini-helium"] })).rejects.toMatchObject({ code: "gemini_model_unsupported" })
  expect(slot49(g.generates().at(-1))).toBe(40)
  // an account that was upgraded gets Gemini 4 without a restart
  now = 7 * 60 * 60_000
  expect(await sent("gemini-auto")).toEqual(["pong", 40, null])
})

test("Auto is sent again only for a 1061, and only once", async () => {
  for (const [error, code, slots] of [[1061, "gemini_model_unsupported", [40, null]], [1037, "rate_limited", [40]]]) {
    const g = fakeGoogle({ generate: (calls) => [refusal(calls, error)] })
    await expect(new Session({ cookies: COOKIES, fetchImpl: g }).ask("ping", { model: MODELS["gemini-auto"] })).rejects.toMatchObject({ code })
    expect(g.generates().map(slot49)).toEqual(slots)
  }
})

// resent answers Auto's first request with a 1061 and leaves the second one's
// reply open, so a test decides what comes and when
async function resent(options) {
  const s = new Session({ cookies: COOKIES }), signals = []
  let stream
  s.tokens = async () => ({ at: "at", bl: "bl" })
  s.rpc = async (url, _t, _query, _fReq, _headers, signal) => {
    if (!url.endsWith("/StreamGenerate")) return new Response("")
    signals.push(signal)
    return new Response(signals.length === 1 ? errorFrame(1061) : new ReadableStream({ start(controller) { stream = controller } }))
  }
  const result = s.ask("ping", { model: MODELS["gemini-auto"], ...options })
  result.catch(() => {})
  for (let i = 0; i < 20 && !stream; i++) await nextTurn()
  return { result, signals, stream }
}

test("the request Auto is sent again with streams, and held text stops its first-output timer", async () => {
  jest.useFakeTimers()
  try {
    const seen = [], { result, signals, stream } = await resent({ onUpdate: (r) => seen.push(r.text) })
    stream.enqueue(Buffer.from(modelFrame("3.5 Flash-Lite", "I")))
    await nextTurn()
    jest.advanceTimersByTime(95_000)
    expect([seen, signals[1].aborted]).toEqual([[], false])
    stream.enqueue(Buffer.from(modelFrame(null, "I agree")))
    await nextTurn()
    expect(seen).toEqual(["I agree"])
    stream.close()
    expect((await result).text).toBe("I agree")
    expect(signals).toHaveLength(2)
  } finally { jest.useRealTimers() }
})

test("canceling stops the request Auto is sent again with", async () => {
  const caller = new AbortController(), { result, signals } = await resent({ signal: caller.signal })
  caller.abort()
  await expect(result).rejects.toMatchObject({ name: "AbortError" })
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true])
})

test("Auto is sent again without slot 49 even when the page's tokens were replaced meanwhile", async () => {
  const g = fakeGoogle({ generate: (calls) => {
    if (slot49(calls.at(-1)) == null) return [modelFrame("3.5 Flash-Lite", "pong")]
    s.tok = { ...s.tok }
    return [refusal(calls)]
  } })
  const s = new Session({ cookies: COOKIES, fetchImpl: g })
  expect((await s.ask("ping", { model: MODELS["gemini-auto"] })).text).toBe("pong")
  expect(g.generates().map(slot49)).toEqual([40, null])
})

test("a refused request for a picked model fails at once instead of being answered by another model", async () => {
  for (const model of ["gemini-helium", "gemini-neon", "gemini-carbon"]) {
    const g = fakeGoogle({ models: PICKER, generate: (calls) => [refusal(calls)] }), { ask } = await load(g, SIGNED_IN)
    expect(await answered(await ask(ping(model)))).toEqual([403, "gemini_model_unsupported"])
    expect(g.generates()).toHaveLength(1)
  }
})

test("a refusal that comes after output is not answered twice", async () => {
  for (const [text, reasoning] of [["half an answer", ""], [undefined, "thinking"]]) {
    const g = fakeGoogle({ models: PICKER, generate: () => [modelFrame("Helium", text, reasoning), errorFrame(1061)] }), seen = []
    const s = new Session({ cookies: COOKIES, fetchImpl: g }), model = MODELS["gemini-auto"]
    await expect(s.ask("ping", { model, onUpdate: (r) => seen.push(r) })).rejects.toMatchObject({ code: "gemini_model_unsupported" })
    expect([seen.length, g.generates().length]).toEqual([1, 1])
  }
})

test("an account whose list was read and has no Neon is told so, without it going to Google", async () => {
  const g = fakeGoogle()
  const { ask } = await load(g, SIGNED_IN)
  const res = await ask({ model: "gemini-neon", messages: [{ role: "user", content: "x" }] })
  expect(res.status).toBe(404)
  expect((await res.json()).error.message).toBe("没有模型 gemini-neon。这个账号的 Gemini 网页版模型有：gemini-auto。")
  expect(g.generates().length).toBe(0)
})

test("the list is read again with fresh page tokens after a 400, and an empty reply says what it held", async () => {
  const g = fakeGoogle({ listStatus: (calls) => (calls.filter((c) => c.path.endsWith("/batchexecute")).length === 1 ? 400 : 200) })
  expect(Object.keys(await new Session({ cookies: COOKIES, fetchImpl: g }).models())).toEqual(["gemini-auto"])
  expect(g.calls.filter((c) => c.path === "/app").length).toBe(2)
  // the real free account's reply with its list taken out
  const empty = OTAQ7B.split("\n")
    .map((l) => {
      if (!l.startsWith("[[\"wrb.fr\"")) return l
      const rows = JSON.parse(l)
      const b = JSON.parse(rows[0][2])
      b[15] = null
      rows[0][2] = JSON.stringify(b)
      return JSON.stringify(rows)
    })
    .join("\n")
  const e = await new Session({ cookies: COOKIES, fetchImpl: fakeGoogle({ models: empty }) }).models().catch((e) => e)
  expect(e).toBeInstanceOf(GeminiError)
  expect(e.message).toContain("账号状态 null，第 15 位 null")
  expect(noModels("<html>500</html>")).toBe("16 字节，没有 otAQ7b 条目")
})

test("renewed cookies are written back to the account", async () => {
  const sets = []
  const client = { auth: { set: async (x) => void sets.push(x) } }
  const g = fakeGoogle({ setCookie: ["__Secure-1PSIDTS=ts7; Domain=.google.com; Path=/"] })
  const { ask } = await load(g, SIGNED_IN, { client })
  await ask({ model: "gemini-auto", messages: [{ role: "user", content: "ping" }] })
  expect(sets.length).toBeGreaterThan(0)
  const last = sets.at(-1)
  expect(last.path).toEqual({ id: "gemini-web" })
  expect(last.body).toMatchObject({ type: "oauth", refresh: "/profile", accountId: "someone@example.com" })
  expect(cookiesOf(last.body)["__Secure-1PSIDTS"]).toBe("ts7")
})

// Real Chromium CDP end-to-end tests (opt-in via BROWSER_TEST=1 or path to Chromium binary).
const realBrowser = typeof process.env.BROWSER_TEST === "string" && process.env.BROWSER_TEST !== "1" && process.env.BROWSER_TEST !== "true"
  ? process.env.BROWSER_TEST
  : browserCandidates()[0]
const runRealBrowser = !!process.env.BROWSER_TEST && !!realBrowser
test.skipIf(!runRealBrowser)("real Chromium CDP isolates two accounts, switches accounts, cancels on close, renews both after restart, and rejects foreign sessions", async () => {
  const { openBrowser } = await import("./browser-runtime.mjs")
  const { connectCDP } = await import("./browser.mjs")
  const dir = mkdtempSync(join(tmpdir(), "gemini-real-cdp-"))
  // Throwaway test profile only: macOS Chrome blocks Storage.setCookies on an unreachable sandbox login keychain without --use-mock-keychain.
  const extraArgs = process.platform === "darwin" ? ["--use-mock-keychain"] : []
  const launch = (args) => openBrowser({ browser: realBrowser, profile: dir, headless: true, args: [...extraArgs, "--no-proxy-server", ...args], timeout: 30_000 })
  let runtime = await launch(["--host-resolver-rules=MAP * ~NOTFOUND"])
  let site, requireRotation = false, rejectNext = false
  let signedOutPage = false
  let beforeReply
  const seenCookies = []
  const httpServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/app": async (req) => {
        await beforeReply?.()
        if (signedOutPage) return new Response(PAGE(""))
        const cookie = req.headers.get("cookie") ?? ""
        if (requireRotation && !cookie.includes("__Secure-1PSIDTS=fresh-")) return new Response(PAGE(""))
        const who = cookie.includes("psid-a") ? "a@example.com" : cookie.includes("psid-b") ? "b@example.com" : "someone@example.com"
        return new Response(`<html><script>WIZ_global_data = {"SNlM0e":"AJvLN6Mtoken","cfb2h":"boq_assistant-bard-web-server_20261117.06_p0","FdrFJe":"-4096","oPEP7c":"${who}"};</script></html>`)
      },
      "/RotateCookies": { POST: () => new Response("", { status: 401 }) },
      "/_/BardChatUi/data/batchexecute": {
        POST: (req) => new Response(new URL(req.url).searchParams.get("rpcids") === "GzXR5e" ? ")]}'\n" : OTAQ7B),
      },
      "/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate": {
        POST: (req) => {
          if (rejectNext) { rejectNext = false; return new Response(null, { status: 401 }) }
          seenCookies.push(req.headers.get("cookie") ?? "")
          return new Response(PONG)
        },
      },
    },
  })
  const localFetch = (url, init) => fetch(new URL(new URL(url).pathname + new URL(url).search, httpServer.url), init)
  const waitForNewLoginTarget = async (ctl, beforeTargets, beforeCtx) => {
    for (let i = 0; i < 80; i++) {
      const { browserContextIds } = await ctl.send("Target.getBrowserContexts")
      const newCtx = new Set((browserContextIds ?? []).filter((id) => !beforeCtx.has(id)))
      if (newCtx.size) {
        const { targetInfos } = await ctl.send("Target.getTargets")
        const hit = (targetInfos ?? []).find((t) => t.type === "page" && !beforeTargets.has(t.targetId) && newCtx.has(t.browserContextId))
        if (hit) return hit
      }
      await new Promise((r) => setTimeout(r, 25))
    }
    throw new Error("timed out waiting for new BrowserContext login target")
  }
  const signInAccount = async (ctl, pluginInst, psid, ts, closeDuringRead = false) => {
    const beforeCtx = new Set((await ctl.send("Target.getBrowserContexts")).browserContextIds ?? [])
    const beforeTargets = new Set(((await ctl.send("Target.getTargets")).targetInfos ?? []).map((t) => t.targetId))
    const flow = await pluginInst.auth.methods[0].authorize()
    const pending = flow.callback()
    const tab = await waitForNewLoginTarget(ctl, beforeTargets, beforeCtx)
    await ctl.send("Storage.setCookies", {
      browserContextId: tab.browserContextId,
      cookies: [
        { name: "__Secure-1PSID", value: psid, domain: ".google.com", path: "/", secure: true },
        { name: "__Secure-1PSIDTS", value: ts, domain: ".google.com", path: "/", secure: true },
        { name: "__Host-GAPS", value: "host-only", url: "https://gemini.google.com/", path: "/", secure: true, httpOnly: true },
        { name: "SAPISID", value: "script-readable", domain: ".google.com", path: "/", secure: true },
        { name: "__Secure-1PAPISID", value: "script-readable", domain: ".google.com", path: "/", secure: true },
      ],
    })
    if (closeDuringRead) beforeReply = async () => {
      beforeReply = undefined
      await ctl.send("Target.closeTarget", { targetId: tab.targetId })
      const deadline = Date.now() + 5000
      while ((await ctl.send("Target.getTargets")).targetInfos.some(t => t.targetId === tab.targetId)) {
        if (Date.now() >= deadline) throw new Error("Login tab did not close")
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    }
    const { sessionId } = await ctl.send("Target.attachToTarget", { targetId: tab.targetId, flatten: true })
    await ctl.send("Page.navigate", { url: "https://gemini.google.com/app" }, sessionId).catch(() => {})
    const saved = await pending
    return { saved, tab }
  }
  const endpoint = () => "http://127.0.0.1:" + fs.readFileSync(join(dir, "DevToolsActivePort"), "utf8").split(/\r?\n/)[0]
  try {
    let cdpURL = endpoint()
    let ctl = await connectCDP(cdpURL, { timeout: 30_000 })
    try {
      // Seed default context with another account's cookies and an unrelated Gemini tab.
      await ctl.send("Storage.setCookies", {
        cookies: [
          { name: "__Secure-1PSID", value: "default-psid", domain: ".google.com", path: "/", secure: true },
          { name: "__Secure-1PSIDTS", value: "default-ts", domain: ".google.com", path: "/", secure: true },
        ],
      })
      const { targetId: unrelatedId } = await ctl.send("Target.createTarget", { url: "https://gemini.google.com/app" })
      expect(unrelatedId).toBeTruthy()

      // Sign in two isolated accounts through the plugin, switch between them, and verify recorded HTTP replies.
      const cdpPlugin = I.createPlugin({
        cdpURL, fetchImpl: localFetch,
        browser: { profileRoot, renew, signIn: (p, opts) => signIn(p, { ...opts, poll: 20, settle: 10, recheck: 0 }) },
      })
      const a = await signInAccount(ctl, cdpPlugin, "psid-a", "ts-a1")
      expect(a.saved).toMatchObject({ type: "success", refresh: "", accountId: "a@example.com", metadata: { browserContextId: a.tab.browserContextId } })
      expect(cookiesOf(a.saved)).toMatchObject({ "__Secure-1PSID": "psid-a", "__Secure-1PSIDTS": "ts-a1" })

      const b = await signInAccount(ctl, cdpPlugin, "psid-b", "ts-b1")
      expect(b.saved).toMatchObject({ type: "success", refresh: "", accountId: "b@example.com", metadata: { browserContextId: b.tab.browserContextId } })
      expect(cookiesOf(b.saved)).toMatchObject({ "__Secure-1PSID": "psid-b", "__Secure-1PSIDTS": "ts-b1" })
      expect(b.saved.metadata.browserContextId).not.toBe(a.saved.metadata.browserContextId)

      let active = a.saved
      const client = await cdpPlugin.auth.loader(async () => active)
      for (const [acct, expectedPsid] of [[a.saved, "psid-a"], [b.saved, "psid-b"]]) {
        active = acct
        const models = await cdpPlugin.provider.models({}, { auth: acct })
        expect(models[Symbol.for("magpie.fellBack")]).toBeUndefined()
        const res = await client.fetch(client.baseURL + "/chat/completions", {
          method: "POST",
          body: JSON.stringify({ model: "gemini-auto", messages: [{ role: "user", content: "ping" }] }),
        })
        expect(res.status).toBe(200)
        expect((await res.json()).choices[0].message.content).toBe("pong")
        expect(seenCookies.at(-1)).toContain(`__Secure-1PSID=${expectedPsid}`)
      }

      // Unrelated Gemini tab must not satisfy sign-in; closing login tab with cached cookies cancels and disposes context.
      const beforeCtx = new Set((await ctl.send("Target.getBrowserContexts")).browserContextIds ?? [])
      const beforeTargets = new Set(((await ctl.send("Target.getTargets")).targetInfos ?? []).map((t) => t.targetId))
      let readyCalled = 0
      const closing = signIn("", { cdpURL, poll: 20, settle: 10, recheck: 0, timeout: 20_000, ready: async () => { readyCalled++; return { email: "should-not-succeed@example.com" } } })
      const tabC = await waitForNewLoginTarget(ctl, beforeTargets, beforeCtx)
      await ctl.send("Storage.setCookies", {
        browserContextId: tabC.browserContextId,
        cookies: [
          { name: "__Secure-1PSID", value: "psid-c", domain: ".google.com", path: "/", secure: true },
          { name: "__Secure-1PSIDTS", value: "ts-c", domain: ".google.com", path: "/", secure: true },
        ],
      })
      await new Promise((r) => setTimeout(r, 80))
      expect(readyCalled).toBe(0)
      await ctl.send("Target.closeTarget", { targetId: tabC.targetId })
      const cancelled = await closing
      expect(cancelled).toEqual({ state: "none", closed: true })
      expect(readyCalled).toBe(0)
      const afterCtx = (await ctl.send("Target.getBrowserContexts")).browserContextIds ?? []
      expect(afterCtx.includes(tabC.browserContextId)).toBe(false)

      const interrupted = await signInAccount(ctl, cdpPlugin, "psid-d", "ts-d", true)
      expect(interrupted.saved.type).toBe("failed")
      expect(interrupted.saved.error).toContain("关闭")
      expect((await ctl.send("Target.getBrowserContexts")).browserContextIds).not.toContain(interrupted.tab.browserContextId)

      await ctl.send("Storage.setCookies", {
        browserContextId: a.saved.metadata.browserContextId,
        cookies: [{ name: "__Secure-1PSIDTS", value: "ts-a2", domain: ".google.com", path: "/", secure: true }],
      })
      const renewedA = await renew("", { before: { "__Secure-1PSID": "psid-a", "__Secure-1PSIDTS": "ts-a1" }, cdpURL, browserContextId: a.saved.metadata.browserContextId, poll: 20, timeout: 2000 })
      expect(renewedA).toMatchObject({ "__Secure-1PSID": "psid-a", "__Secure-1PSIDTS": "ts-a2" })
      expect(await renew("", { before: { "__Secure-1PSID": "psid-a", "__Secure-1PSIDTS": "ts-a1" }, cdpURL, browserContextId: b.saved.metadata.browserContextId, poll: 20, timeout: 250 })).toBe(null)
      expect(await renew("", { before: { "__Secure-1PSID": "psid-a", "__Secure-1PSIDTS": "ts-a1" }, cdpURL, poll: 20, timeout: 250 })).toBe(null)
      // Unsetting GEMINI_WEB_BROWSER_CDP never launches a local browser for a CDP account.
      signedOutPage = true
      const prevBrowserEnv = process.env.GEMINI_WEB_BROWSER
      process.env.GEMINI_WEB_BROWSER = "/nonexistent/local-browser-must-not-be-launched"
      try {
        const noCdpPlugin = I.createPlugin({ cdpURL: "", browserList: () => [], fetchImpl: localFetch })
        const loader = await noCdpPlugin.auth.loader(async () => a.saved)
        await expect(
          loader.fetch(I.BASE + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-auto", messages: [{ role: "user", content: "hi" }] }) }),
        ).rejects.toMatchObject({ signIn: "expired" })
      } finally {
        if (prevBrowserEnv === undefined) delete process.env.GEMINI_WEB_BROWSER
        else process.env.GEMINI_WEB_BROWSER = prevBrowserEnv
      }

      await ctl.close()
      expect((await runtime.close()).forced).toBe(false)
      const key = join(dir, "key.pem"), cert = join(dir, "cert.pem")
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=gemini.google.com", "-keyout", key, "-out", cert], { stdio: "ignore" })
      const navigations = []
      site = Bun.serve({
        hostname: "127.0.0.1", port: 0, tls: { key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
        fetch(req) {
          if (new URL(req.url).pathname !== "/app") return new Response(null, { status: 204 })
          const cookie = req.headers.get("cookie") ?? ""
          const id = /__Secure-1PSID=psid-([ab])(?:;|$)/.exec(cookie)?.[1]
          if (cookie.includes("__Secure-1PSID=default-psid")) return new Response(PAGE(""))
          navigations.push(cookie)
          if (cookie.includes("__Secure-1PSIDTS=switched")) {
            const headers = new Headers()
            headers.append("Set-Cookie", "__Secure-1PSID=psid-b; Domain=.google.com; Path=/; Secure; HttpOnly")
            headers.append("Set-Cookie", "__Secure-1PSIDTS=fresh-b; Domain=.google.com; Path=/; Secure; HttpOnly")
            return new Response(PAGE(), { headers })
          }
          if (!id || !cookie.includes(`__Secure-1PSIDTS=ts-${id}1`)) return new Response(PAGE(""))
          return new Response(PAGE(), { headers: { "Set-Cookie": `__Secure-1PSIDTS=fresh-${id}; Domain=.google.com; Path=/; Secure; HttpOnly` } })
        },
      })
      runtime = await launch(["--ignore-certificate-errors", `--host-resolver-rules=MAP gemini.google.com 127.0.0.1:${site.port}, MAP * ~NOTFOUND`])
      cdpURL = endpoint()
      ctl = await connectCDP(cdpURL)
      const contexts = async () => (await ctl.send("Target.getBrowserContexts")).browserContextIds.sort()
      expect(await contexts()).toEqual([])
      await ctl.send("Storage.setCookies", { cookies: [
        { name: "__Secure-1PSID", value: "default-psid", domain: ".google.com", secure: true },
        { name: "__Secure-1PSIDTS", value: "default-ts", domain: ".google.com", secure: true },
      ] })
      const unrelated = await ctl.send("Target.createTarget", { url: "https://gemini.google.com/app" })
      signedOutPage = false
      requireRotation = true
      const stored = join(dir, "auth.json")
      const resumed = I.createPlugin({
        cdpURL, fetchImpl: localFetch,
        client: { auth: { set: async ({ body }) => writeFileSync(stored, JSON.stringify(body)) } },
        browser: { profileRoot, signIn, renew: (p, opts) => renew(p, { ...opts, poll: 20, timeout: 1500 }) },
      })
      const ask = async (account) => {
        const loader = await resumed.auth.loader(async () => account)
        return loader.fetch(I.BASE + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-auto", messages: [{ role: "user", content: "ping" }] }) })
      }
      const accountA = (cookies) => ({ ...a.saved, access: JSON.stringify({ cookies }) })
      const switched = accountA({ ...cookiesOf(a.saved), "__Secure-1PSIDTS": "switched" })
      // Without an accountId only the PSID guard can reject a complete, rotated foreign session.
      await expect(ask({ ...switched, accountId: undefined })).rejects.toMatchObject({ signIn: "expired" })
      expect(navigations.at(-1)).toContain("__Secure-1PSIDTS=switched")
      expect(await contexts()).toEqual([])
      for (const cookies of [
        cookiesOf(b.saved),
        { ...cookiesOf(a.saved), "__Secure-1PSIDTS": "expired" },
        { "__Secure-1PSID": "psid-a" },
        { ...cookiesOf(a.saved), "invalid;name": "invalid" },
      ]) {
        await expect(ask(accountA(cookies))).rejects.toMatchObject({ signIn: "expired" })
        expect(await contexts()).toEqual([])
      }
      expect(fs.existsSync(stored)).toBe(false)
      fs.mkdirSync(stored)
      await expect(ask(a.saved)).rejects.toMatchObject({ signIn: "expired" })
      expect(await contexts()).toEqual([])
      fs.rmdirSync(stored)
      const ids = []
      for (const [account, id] of [[a.saved, "a"], [{ ...b.saved, accountId: undefined }, "b"]]) {
        const result = await ask(account)
        expect(navigations.at(-1)).toContain(`__Secure-1PSID=psid-${id}`)
        expect(navigations.at(-1)).toContain(`__Secure-1PSIDTS=ts-${id}1`)
        expect(result.status).toBe(200)
        expect(seenCookies.at(-1)).toContain(`__Secure-1PSIDTS=fresh-${id}`)
        const saved = JSON.parse(fs.readFileSync(stored, "utf8"))
        expect(saved.accountId).toBe(account.accountId)
        expect(cookiesOf(saved)).toMatchObject({ "__Secure-1PSID": `psid-${id}`, "__Secure-1PSIDTS": `fresh-${id}` })
        const { browserContextId } = saved.metadata
        expect(browserContextId).toBeTruthy()
        expect(browserContextId).not.toBe(account.metadata.browserContextId)
        ids.push(browserContextId)
        expect(await contexts()).toEqual(ids.sort())
        const jar = (await ctl.send("Storage.getCookies", { browserContextId })).cookies
        expect(googleCookies(jar)).toMatchObject(cookiesOf(saved))
        expect(jar).toContainEqual(expect.objectContaining({ name: "__Host-GAPS", domain: "gemini.google.com", secure: true, path: "/" }))
        for (const name of ["SAPISID", "__Secure-1PAPISID"]) expect(jar.find(c => c.name === name)).toMatchObject({ secure: true, httpOnly: false })
        const psid = jar.find(c => c.name === "__Secure-1PSID")
        expect(psid).toMatchObject({ domain: ".google.com", path: "/", secure: true, httpOnly: true })
        expect(psid.expires).toBeGreaterThan(Date.now() / 1000)

        // The next request can use the cached tokens even when the auth entry has no accountId.
        signedOutPage = true
        expect((await ask(saved)).status).toBe(200)
        signedOutPage = false
        await ctl.send("Storage.setCookies", { browserContextId, cookies: [
          { name: "__Secure-1PSIDTS", value: `fresh-next-${id}`, domain: ".google.com", path: "/", secure: true, httpOnly: true },
        ] })
        rejectNext = true
        expect((await ask(saved)).status).toBe(200)
        expect(seenCookies.at(-1)).toContain(`__Secure-1PSIDTS=fresh-next-${id}`)
        expect(JSON.parse(fs.readFileSync(stored, "utf8")).metadata.browserContextId).toBe(browserContextId)
        expect(await contexts()).toEqual(ids)
      }
      expect((await ctl.send("Target.getTargetInfo", unrelated)).targetInfo.url).toBe("https://gemini.google.com/app")
      expect(googleCookies(await runtime.cookies())).toMatchObject({ "__Secure-1PSID": "default-psid", "__Secure-1PSIDTS": "default-ts" })
    } finally {
      await ctl.close()
    }
  } finally {
    site?.stop(true)
    httpServer.stop(true)
    const closed = await runtime.close()
    rmSync(dir, { recursive: true, force: true })
    expect(closed.forced).toBe(false)
  }
}, 60_000)

test("external CDP renewal retries past five seconds only when configured, then gives up", async () => {
  const saved = process.env.GEMINI_WEB_CDP_CONNECT_TIMEOUT_MS, realFetch = globalThis.fetch
  const configure = (value) => {
    if (value === undefined) delete process.env.GEMINI_WEB_CDP_CONNECT_TIMEOUT_MS
    else process.env.GEMINI_WEB_CDP_CONNECT_TIMEOUT_MS = value
  }
  const retryWindow = async (value) => {
    configure(value)
    let first, last
    globalThis.fetch = async () => {
      first ??= Date.now()
      last = Date.now()
      throw new Error("Chromium is still starting")
    }
    const attempt = () => renew("", { cdpURL: "http://127.0.0.1:9222", browserContextId: "previous" })
    await expect(withBackoff(attempt)).rejects.toMatchObject({ code: "cdp_unreachable" })
    return last - first
  }
  try {
    // withBackoff advances the clock in three-second steps.
    const normal = await retryWindow(undefined)
    expect(normal).toBeGreaterThanOrEqual(5000)
    expect(normal).toBeLessThan(8000)
    for (const bad of ["499", "60001", "18000ms", "1234.5"]) expect(await retryWindow(bad)).toBe(normal)
    for (const ms of [500, 18_000, 60_000]) {
      const elapsed = await retryWindow(String(ms))
      expect(elapsed).toBeGreaterThanOrEqual(ms)
      expect(elapsed).toBeLessThan(ms + 3000)
    }
  } finally {
    globalThis.fetch = realFetch
    configure(saved)
  }
})

test("shared CDP URL validation rejects invalid schemes and embedded credentials", async () => {
  for (const bad of ["ftp://127.0.0.1:9222", "http://user:pass@127.0.0.1:9222", "not-a-url"]) {
    const p = I.createPlugin({ cdpURL: bad })
    const flow = await p.auth.methods[0].authorize()
    expect(await flow.callback()).toMatchObject({ type: "failed", error: expect.stringContaining("GEMINI_WEB_BROWSER_CDP") })
  }
})

test("a host without a browser directs operators to GEMINI_WEB_BROWSER_CDP or names a bad GEMINI_WEB_BROWSER path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gemini-no-browser-"))
  const prev = process.env.GEMINI_WEB_BROWSER
  try {
    delete process.env.GEMINI_WEB_BROWSER
    await expect(signIn(dir, { browser: "" })).rejects.toThrow(/GEMINI_WEB_BROWSER_CDP.*GEMINI_WEB_BROWSER/)
    process.env.GEMINI_WEB_BROWSER = "/no/such/browser-bin"
    await expect(signIn(dir, { browser: "" })).rejects.toThrow(/\/no\/such\/browser-bin/)
  } finally {
    if (prev === undefined) delete process.env.GEMINI_WEB_BROWSER
    else process.env.GEMINI_WEB_BROWSER = prev
    rmSync(dir, { recursive: true, force: true })
  }
})

test("only GEMINI_WEB_* env vars are read for browser discovery", () => {
  expect(browserCandidates("linux", { MAGPIE_BROWSER: "/custom/chrome" }, { exists: (p) => p === "/custom/chrome" })).toEqual([])
  expect(browserCandidates("linux", { GEMINI_WEB_BROWSER: "/custom/chrome" }, { exists: (p) => p === "/custom/chrome" })).toEqual(["/custom/chrome"])
})

test("GEMINI_WEB_LOGIN_TIMEOUT_MIN sets the sign-in window (8 min, under magpie's 10, 1-60 override)", () => {
  expect(I.loginTimeout("http://127.0.0.1:9222", "")).toBe(8 * 60_000)
  expect(I.loginTimeout("", "")).toBe(8 * 60_000)
  expect(I.loginTimeout("http://127.0.0.1:9222", "30")).toBe(30 * 60_000)
  expect(I.loginTimeout("", "2")).toBe(2 * 60_000)
  expect(I.loginTimeout("http://127.0.0.1:9222", "0")).toBe(8 * 60_000)
  expect(I.loginTimeout("", "61")).toBe(8 * 60_000)
  expect(I.loginTimeout("", "soon")).toBe(8 * 60_000)
  expect(signInFailure({ state: "none", closed: false }, 20)).toContain("20 分钟")
  expect(signInFailure({ state: "none", closed: false }, 5)).toContain("5 分钟")
})

test("browser discovery runs on the first prompt read, not at construction", () => {
  const folder = mkdtempSync(join(tmpdir(), "gemini-lazy-"))
  try {
    const chrome = executable(folder, "chrome"), edge = executable(folder, "msedge")
    let reads = 0
    const p = I.createPlugin({ browserList: () => (reads++, [chrome, edge]) })
    expect(reads).toBe(0)
    expect(p.auth.methods[0].prompts[0].options[0]).toEqual({ label: "自动选择", value: "__gemini_auto__", hint: "" })
    expect(reads).toBe(1)
    expect(p.auth.methods[0].prompts).toHaveLength(1)
    expect(reads).toBe(1)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("automatic sign-in stores no browser, while an explicit pick is stored for renewal", async () => {
  const browser = { profileRoot: () => "/root", renew: async () => null, signIn: async (_p, opts) => {
    const t = await opts.ready({ ...COOKIES })
    return t ? { cookies: { ...COOKIES }, ready: t } : { state: "refused", error: "" }
  } }
  const folder = mkdtempSync(join(tmpdir(), "gemini-auto-"))
  try {
    const p = I.createPlugin({ fetchImpl: fakeGoogle(), browser, browserList: () => [executable(folder, "chrome"), executable(folder, "msedge")] })
    const auto = await (await p.auth.methods[0].authorize({})).callback()
    expect(auto.metadata).toBeUndefined()
    const sentinel = await (await p.auth.methods[0].authorize({ browser: "__gemini_auto__" })).callback()
    expect(sentinel.metadata).toBeUndefined()
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("the sign-in opens the browser the user picked", async () => {
  const g = fakeGoogle()
  const seen = []
  const browser = {
    profileRoot: () => "/root",
    renew: async () => null,
    signIn: async (_p, opts) => {
      seen.push(opts.browser)
      return { state: "none", closed: false }
    },
  }
  const folder = mkdtempSync(join(tmpdir(), "gemini-pick-"))
  try {
    const chrome = executable(folder, "chrome")
    const edge = executable(folder, "msedge")
    const p = I.createPlugin({ fetchImpl: g, browser, browserList: () => [chrome, edge] })
    expect(p.auth.methods[0].prompts?.[0]).toMatchObject({ type: "select", key: "browser" })
    expect(p.auth.methods[0].prompts[0].options).toEqual([
      { label: "自动选择", value: "__gemini_auto__", hint: "" },
      { label: "Chrome", value: chrome, hint: chrome },
      { label: "Edge", value: edge, hint: edge },
    ])
    const flow = await p.auth.methods[0].authorize({ browser: edge })
    expect(flow.type).toBeUndefined()
    const saved = await flow.callback()
    expect(saved.type).toBe("failed") // fake signIn returns no cookies
    expect(seen).toEqual([edge])
    await (await p.auth.methods[0].authorize({})).callback()
    expect(seen[1]).toBeUndefined()
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("an automatic choice is not treated as a browser path", async () => {
  const seen = []
  const browser = { profileRoot: () => "/root", renew: async () => null, signIn: async (_p, opts) => { seen.push(opts.browser); return { state: "none", closed: false } } }
  const p = I.createPlugin({ fetchImpl: fakeGoogle(), browser, browserList: () => [] })
  await (await p.auth.methods[0].authorize({ browser: "__gemini_auto__" })).callback()
  expect(seen).toEqual([undefined])
})

test("a picked local browser that is gone fails with its path instead of another browser", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gemini-picked-gone-"))
  try {
    const p = I.createPlugin({ fetchImpl: fakeGoogle(), browserList: () => [] })
    const missing = join(dir, "removed-chrome")
    const saved = await (await p.auth.methods[0].authorize({ browser: missing })).callback()
    expect(saved).toEqual({ type: "failed", error: expect.stringContaining(missing) })
    expect(saved.type).toBe("failed")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("renewal follows the picked local browser and refuses one that was removed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gemini-picked-renew-"))
  const picked = join(dir, "edge")
  writeFileSync(picked, "", { mode: 0o755 })
  const seen = []
  const browser = {
    profileRoot: () => dir,
    signIn: async (_p, opts) => {
      seen.push(opts.browser)
      const t = await opts.ready({ ...COOKIES })
      return t ? { cookies: { ...COOKIES }, ready: t } : { state: "refused", error: "" }
    },
    renew: async (_p, opts) => {
      seen.push(opts.browser)
      return { "__Secure-1PSIDTS": "ts-fresh" }
    },
  }
  const p = I.createPlugin({ fetchImpl: fakeGoogle(), browser, browserList: () => [picked, join(dir, "chrome")] })
  const saved = await (await p.auth.methods[0].authorize({ browser: picked })).callback()
  expect(saved.metadata).toEqual({ browser: picked })
  const client = await p.auth.loader(async () => saved)
  const ask = (c) => c.fetch(c.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-auto", messages: [{ role: "user", content: "ping" }] }) })
  await ask(client)
  expect(seen).toContain(picked)
  rmSync(picked)
  const later = I.createPlugin({ fetchImpl: fakeGoogle({ page: () => PAGE("") }), browser })
  const failed = await ask(await later.auth.loader(async () => saved)).catch(e => e)
  expect(failed.signIn).toBe("expired")
  expect(failed.message).toContain(picked)
})

test("renew passes the stored browser to its opener", async () => {
  const seen = []
  const opener = async (_profile, _url, opts) => {
    seen.push(opts?.browser)
    return { exited: false, cookies: async () => ({}), close: async () => {} }
  }
  // renew returns null for a missing profile, so use a real temp dir
  const dir = mkdtempSync(join(tmpdir(), "gemini-renew-"))
  try {
    await renew(dir, { opener, browser: "/opt/edge/msedge", timeout: 20, poll: 1 })
    expect(seen).toEqual(["/opt/edge/msedge"])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the sign-in method signs in through the browser and names the account by its email", async () => {
  const g = fakeGoogle()
  // a browser whose window Gemini's read ends, as signIn's does
  const signedIn = async (_p, { ready }) => {
    const t = await ready({ ...COOKIES })
    return t ? { cookies: { ...COOKIES }, ready: t } : { state: "refused", error: "" }
  }
  const browser = { profileRoot: () => "/root", signIn: signedIn, renew: async () => null }
  const p = I.createPlugin({ fetchImpl: g, browser })
  const [google, visitor] = p.auth.methods
  const ok = await (await google.authorize()).callback()
  expect(ok).toMatchObject({ type: "success", accountId: "someone@example.com" })
  expect(path.dirname(ok.refresh)).toBe(path.normalize("/root"))
  expect(cookiesOf(ok)).toEqual(COOKIES)
  const none = I.createPlugin({ fetchImpl: g, browser: { ...browser, signIn: async () => ({ state: "none", closed: false }) } })
  expect((await (await none.auth.methods[0].authorize()).callback()).type).toBe("failed")
  const out = I.createPlugin({ fetchImpl: fakeGoogle({ page: () => PAGE("") }), browser })
  expect(await (await out.auth.methods[0].authorize()).callback()).toMatchObject({ type: "failed" })
  expect(await (await visitor.authorize()).callback()).toMatchObject({ type: "success", access: "anonymous" })
})

test("the package's default export is the plugin", async () => {
  const p = await plugin({ client: {} })
  expect(p.auth.provider).toBe("gemini-web")
  const cfg = {}
  await p.config(cfg)
  expect(cfg.provider["gemini-web"].api).toBe(I.BASE)
})

symlinkTest("browser select deduplicates alternatives and suffixes same-name entries", async () => {
  const dirA = mkdtempSync(join(tmpdir(), "browser-a-"))
  const dirB = mkdtempSync(join(tmpdir(), "browser-b-"))
  try {
    const chromeA = executable(dirA, "chrome")
    const chromeLink = join(dirA, "google-chrome")
    const chromeB = executable(dirB, "chrome")
    symlinkSync(chromeA, chromeLink)
    const p = I.createPlugin({ browserList: () => [chromeA, chromeLink, chromeB] })
    const m = p.auth.methods.find((m) => m.prompts?.[0]?.key === "browser")
    expect(m).toBeTruthy()
    expect(m.prompts[0].options).toEqual([
      { label: "自动选择", value: "__gemini_auto__", hint: "" },
      { label: "Chrome 1", value: chromeA, hint: chromeA },
      { label: "Chrome 2", value: chromeB, hint: chromeB },
    ])
  } finally {
    rmSync(dirA, { recursive: true, force: true })
    rmSync(dirB, { recursive: true, force: true })
  }
})

symlinkTest("browser select resolves two names of one real binary to the first candidate", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-realpath-"))
  const other = mkdtempSync(join(tmpdir(), "browser-other-"))
  try {
    const chromium = executable(dir, "chromium")
    const googleChrome = join(dir, "google-chrome")
    const edge = executable(other, "msedge")
    symlinkSync(chromium, googleChrome, "file")
    expect(I.browserName(googleChrome)).toBe("Chrome")
    expect(I.browserName(chromium)).toBe("Chromium")
    // google-chrome and chromium are one file: one candidate, so no prompt.
    const one = I.createPlugin({ browserList: () => [googleChrome, chromium] })
    expect(one.auth.methods.filter((m) => m.prompts?.[0]?.key === "browser")).toEqual([])
    // With another browser installed, the first name is the one kept.
    const two = I.createPlugin({ browserList: () => [googleChrome, chromium, edge] })
    const methods = two.auth.methods.filter((m) => m.prompts?.[0]?.key === "browser")
    expect(methods[0].prompts[0].options).toEqual([
      { label: "自动选择", value: "__gemini_auto__", hint: "" },
      { label: "Chrome", value: googleChrome, hint: googleChrome },
      { label: "Edge", value: edge, hint: edge },
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})

test("the stored browser reaches silent renewal", async () => {
  // renewProfile is only reachable through Session.tokens when the page
  // reports signed out; the plugin wires it from auth.metadata.browser.
  const seen = []
  const g = fakeGoogle({ page: () => PAGE("") })
  const browser = {
    profileRoot: () => "/root",
    signIn: async () => ({ state: "none", closed: false }),
    renew: async (_profile, opts) => {
      seen.push(opts?.browser)
      return { "__Secure-1PSIDTS": "ts-fresh" }
    },
  }
  const folder = mkdtempSync(join(tmpdir(), "gemini-renew-pin-"))
  try {
    const edge = executable(folder, "msedge")
    const auth = { type: "oauth", access: JSON.stringify({ cookies: COOKIES }), refresh: "/root/prof", metadata: { browser: edge } }
    const p = I.createPlugin({ fetchImpl: g, browser })
    // the missing page token ends in a sign-in error: that part is expected,
    // the renewal browser is the thing under test
    await p.provider.models({}, { auth }).catch(() => {})
    expect(seen).toContain(edge)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("a dead session opens the browser once, then waits", async () => {
  const seen = []
  const g = fakeGoogle({ page: () => PAGE("") })
  const browser = {
    profileRoot: () => "/root",
    signIn: async () => ({ state: "none", closed: false }),
    renew: async () => { seen.push(1); return null },
  }
  const folder = mkdtempSync(join(tmpdir(), "gemini-renew-hold-"))
  try {
    const edge = executable(folder, "msedge")
    const auth = { type: "oauth", access: JSON.stringify({ cookies: COOKIES }), refresh: "/root/prof", metadata: { browser: edge } }
    const p = I.createPlugin({ fetchImpl: g, browser })
    await p.provider.models({}, { auth }).catch(() => {})
    await p.provider.models({}, { auth }).catch(() => {})
    expect(seen).toEqual([1])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("sign-in stores the picked browser in the result metadata", async () => {
  const g = fakeGoogle()
  const browser = {
    profileRoot: () => "/root",
    renew: async () => null,
    signIn: async (_p, opts) => {
      const t = await opts.ready({ ...COOKIES })
      return t ? { cookies: { ...COOKIES }, ready: t } : { state: "refused", error: "" }
    },
  }
  const folder = mkdtempSync(join(tmpdir(), "gemini-pin-"))
  try {
    const chrome = executable(folder, "chrome"), edge = executable(folder, "msedge")
    const p = I.createPlugin({ fetchImpl: g, browser, browserList: () => [chrome, edge] })
    const saved = await (await p.auth.methods[0].authorize({ browser: edge })).callback()
    expect(saved.type).toBe("success")
    expect(saved.metadata).toEqual({ browser: edge })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})


test("cookie write-back keeps metadata.browser beside the cookies", async () => {
  // the host replaces the oauth entry wholesale on auth.set; if the renewal
  // write-back drops metadata, the next magpie restart renews via default
  // browser (yetone round 3). Drive a session whose page rotates cookies.
  const writes = []
  const g = fakeGoogle({ page: () => PAGE(), rotate: 200, setCookie: ["__Secure-1PSIDTS=ts-rotated; Domain=.google.com"] })
  const browser = { profileRoot: () => "/root", renew: async () => null }
  const client = { auth: { set: async (opts) => { writes.push(opts.body); } } }
  const auth = { type: "oauth", access: JSON.stringify({ cookies: COOKIES }), refresh: "/root/prof", expires: 0, accountId: "a@b.c", metadata: { browser: "/opt/edge/msedge" } }
  const p = I.createPlugin({ client, fetchImpl: g, browser })
  await p.provider.models({}, { auth })
  expect(writes.length).toBeGreaterThan(0)
  for (const body of writes) expect(body.metadata).toEqual({ browser: "/opt/edge/msedge" })
})

test("browserName recognises the four Chromium browsers on every platform's path", () => {
  const sep = path.win32.sep
  const win = (...parts) => parts.join(sep)
  const names = {
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome": "Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge": "Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium": "Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser": "Brave",
    [win("C:", "Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe")]: "Edge",
    [win("C:", "Program Files", "Google", "Chrome", "Application", "chrome.exe")]: "Chrome",
    [win("C:", "Program Files", "BraveSoftware", "Brave-Browser", "Application", "brave.exe")]: "Brave",
    "/usr/bin/google-chrome": "Chrome",
    "/usr/bin/microsoft-edge": "Edge",
    "/usr/bin/chromium": "Chromium",
    "/usr/bin/brave-browser": "Brave",
  }
  for (const [p, name] of Object.entries(names)) expect(I.browserName(p)).toBe(name)
  expect(I.browserName("/usr/bin/vivaldi-stable")).toBe("vivaldi-stable")
  expect(I.browserName("/opt/knowledge/bin/knowledge")).toBe("knowledge")
})

test("Brave is discovered at all three Windows install scopes", () => {
  const env = {
    PROGRAMFILES: "C:" + path.win32.sep + "Program Files",
    "PROGRAMFILES(X86)": "C:" + path.win32.sep + "Program Files (x86)",
    LOCALAPPDATA: "C:" + path.win32.sep + "Users" + path.win32.sep + "Ada" + path.win32.sep + "AppData" + path.win32.sep + "Local",
  }
  const brave = [
    path.win32.join(env.PROGRAMFILES, "BraveSoftware/Brave-Browser/Application/brave.exe"),
    path.win32.join(env["PROGRAMFILES(X86)"], "BraveSoftware/Brave-Browser/Application/brave.exe"),
    path.win32.join(env.LOCALAPPDATA, "BraveSoftware/Brave-Browser/Application/brave.exe"),
  ]
  const existsIn = (paths) => (p) => paths.includes(p)
  expect(browserCandidates("win32", env, { exists: existsIn(brave) })).toEqual(brave)
  expect(browserCandidates("win32", env, { exists: existsIn([brave[2]]) })).toEqual([brave[2]])
  expect(browserCandidates("win32", {}, { exists: () => true })).toEqual([])
})

test("macOS discovery covers the system and user Brave installs beside Chrome, Edge and Chromium", () => {
  const env = { HOME: "/Users/ada" }
  const app = (name) => `/Applications/${name}.app/Contents/MacOS/${name}`
  const all = [
    app("Google Chrome"),
    "/Users/ada/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    app("Microsoft Edge"),
    app("Chromium"),
    app("Brave Browser"),
    "/Users/ada/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  ]
  const existsIn = (paths) => (p) => paths.includes(p)
  expect(browserCandidates("darwin", env, { exists: existsIn(all) })).toEqual(all)
  const userBrave = "/Users/ada/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
  expect(browserCandidates("darwin", env, { exists: existsIn([userBrave]) })).toEqual([userBrave])
})

test("Linux discovery covers Brave's three packaged locations and nothing that is not installed", () => {
  const env = { HOME: "/home/ada" }
  const existsIn = (paths) => (p) => paths.includes(p)
  const brave = ["/usr/bin/brave-browser", "/usr/bin/brave", "/opt/brave.com/brave/brave"]
  expect(browserCandidates("linux", env, { exists: existsIn(brave) })).toEqual(brave)
  expect(browserCandidates("linux", env, { exists: existsIn([]) })).toEqual([])
  expect(browserCandidates("linux", env, { exists: existsIn(["/usr/bin/firefox"]) })).toEqual([])
})

test("the browser select asks only when the installed browsers are two or more, Brave included", () => {
  const folder = mkdtempSync(join(tmpdir(), "gemini-select-"))
  try {
    const chrome = executable(folder, "google-chrome")
    const brave = executable(folder, "brave-browser")
    const edge = executable(folder, "microsoft-edge")
    const promptsFor = (paths) => {
      const p = I.createPlugin({ browserList: () => paths })
      return p.auth.methods[0].prompts ?? []
    }
    expect(promptsFor([brave])).toEqual([])
    expect(promptsFor([])).toEqual([])
    const two = promptsFor([brave, chrome])
    expect(two[0]).toMatchObject({ type: "select", key: "browser" })
    expect(two[0].options.map((o) => o.label)).toEqual(["自动选择", "Brave", "Chrome"])
    expect(two[0].options.map((o) => o.value)).toEqual(["__gemini_auto__", brave, chrome])
    const three = promptsFor([brave, edge, chrome])
    expect(three[0].options.map((o) => o.label)).toEqual(["自动选择", "Brave", "Edge", "Chrome"])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

symlinkTest("two symlinks to one Brave binary count as one browser, so no prompt", () => {
  const d = mkdtempSync(join(tmpdir(), "brave-"))
  try {
    const brave = executable(d, "brave")
    const link = join(d, "brave-browser")
    symlinkSync(brave, link)
    const p = I.createPlugin({ browserList: () => [brave, link] })
    expect(p.auth.methods[0].prompts ?? []).toEqual([])
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test("Brave's wrapper and its own binary in one install directory count as one browser", () => {
  const d = mkdtempSync(join(tmpdir(), "brave-install-"))
  try {
    const wrapper = join(d, "brave-browser")
    const binary = join(d, "brave")
    writeFileSync(wrapper, "")
    writeFileSync(binary, "")
    const p = I.createPlugin({ browserList: () => [wrapper, binary] })
    expect(p.auth.methods[0].prompts ?? []).toEqual([])
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test("the signed-in card opens Google's monthly credit instructions independently of the check-in", async () => {
  const { auth } = await plugin({ magpie: { cardActions: true } })
  const account = async () => SIGNED_IN
  const card = await auth.usage(account)
  expect(card.signIn).toBe("kept")
  expect(card.user).toBe(SIGNED_IN.accountId)
  expect(card.actions).toHaveLength(1)
  const [credits] = card.actions
  expect(credits.label).toContain("AI Studio")
  expect(credits.confirms.zh).toContain("自动应用")
  expect(await auth.action(account, {}, { id: credits.id })).toEqual({
    message: "In AI Studio, select Claim monthly credits and keep Auto-apply checked.",
    messages: { zh: "在 AI Studio 中选择「Claim monthly credits」，保留自动应用选项。" },
    url: "https://aistudio.google.com/docs/google-ai-plans",
  })
  expect((await auth.checkin(async () => VISITOR)).outcome).toBe("inactive")
})

test("a credit action cannot be reused after switching to the visitor account", async () => {
  const { auth } = await plugin({ magpie: { cardActions: true } })
  const { actions: [credits] } = await auth.usage(async () => SIGNED_IN)
  const visitor = async () => VISITOR
  expect((await auth.usage(visitor)).actions).toEqual([])
  await expect(auth.action(visitor, {}, { id: credits.id })).rejects.toThrow()
  await expect(auth.action(async () => SIGNED_IN, {}, { id: "unknown" })).rejects.toThrow()
})

test("hosts without card actions retain the web-only provider", async () => {
  const { auth } = await plugin()
  expect(auth.provider).toBe("gemini-web")
  expect(auth.usage).toBeUndefined()
  expect(auth.action).toBeUndefined()
})

test("streaming JSON tool_calls emits tool_calls delta and stops with tool_calls", async () => {
  const raw = reply(PONG, 'Checking.\n{"tool_calls":[{"name":"lookup","arguments":{"q":"rivers"}}]}')
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/app": new Response(PAGE()),
      "/_/BardChatUi/data/batchexecute": { POST: () => new Response(")]}'\n") },
      "/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate": { POST: () => new Response(raw) },
    },
  })
  try {
    const p = I.createPlugin({ fetchImpl: (url, init) => fetch(new URL(new URL(url).pathname + new URL(url).search, server.url), init), newId: () => "call_json_1", browserList: () => [] })
    const { fetch: call } = await p.auth.loader(async () => SIGNED_IN)
    const res = await call(I.BASE + "/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-auto", stream: true, messages: [{ role: "user", content: "check" }], tools: [{ type: "function", function: { name: "lookup", parameters: {} } }] }),
    })
    expect(res.status).toBe(200)
    const events = (await res.text()).split("\n\n").filter((x) => x.startsWith("data: ") && !x.includes("[DONE]")).map((x) => JSON.parse(x.slice(6)))
    const content = events.map((e) => e.choices[0]?.delta?.content ?? "").join("")
    const calls = events.flatMap((e) => e.choices[0]?.delta?.tool_calls ?? [])
    expect(content).toBe("Checking.\n")
    expect(calls).toEqual([{ index: 0, id: "call_json_1", type: "function", function: { name: "lookup", arguments: '{"q":"rivers"}' } }])
    expect(events.some((e) => e.choices[0]?.finish_reason === "tool_calls")).toBe(true)
  } finally {
    server.stop(true)
  }
})

test("non-streaming completion flattens tool history, tool_choice and json_schema response_format", async () => {
  let sentPrompt = ""
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/app": new Response(PAGE()),
      "/_/BardChatUi/data/batchexecute": { POST: () => new Response(")]}'\n") },
      "/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate": {
        POST: async (req) => {
          const form = await req.formData()
          sentPrompt = JSON.parse(JSON.parse(String(form.get("f.req")))[1])[0][0]
          return new Response(reply(PONG, '{"ok":true}'))
        },
      },
    },
  })
  try {
    const p = I.createPlugin({ fetchImpl: (url, init) => fetch(new URL(new URL(url).pathname + new URL(url).search, server.url), init), browserList: () => [] })
    const { fetch: call } = await p.auth.loader(async () => SIGNED_IN)
    const res = await call(I.BASE + "/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-auto",
        tool_choice: { type: "function", function: { name: "ping" } },
        response_format: { type: "json_schema", json_schema: { schema: { type: "object" } } },
        tools: [{ type: "function", function: { name: "ping", description: "Ping", parameters: { type: "object" } } }],
        messages: [
          { role: "system", content: "Be concise." },
          { role: "user", content: [{ type: "text", text: "hi" }, { type: "image_url", image_url: { url: "https://x" } }] },
          { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "ping", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "c1", content: "pong" },
        ],
      }),
    })
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.choices[0].message.content).toBe('{"ok":true}')
    expect(data.choices[0].finish_reason).toBe("stop")
    expect(sentPrompt).toContain("You must call the tool ping now.")
    expect(sentPrompt).toContain("[image omitted: only text reaches this model]")
    expect(sentPrompt).toContain("[tool result of ping]\npong")
    expect(sentPrompt).toContain('It must match this JSON Schema: {"type":"object"}')
  } finally {
    server.stop(true)
  }
})

test("invalid route or malformed JSON body returns 404 or 400", async () => {
  const p = I.createPlugin({ browserList: () => [] })
  const { fetch: call } = await p.auth.loader(async () => SIGNED_IN)
  expect((await call(I.BASE + "/models", { method: "GET" })).status).toBe(404)
  expect((await call(I.BASE + "/chat/completions", { method: "POST", body: "{not json" })).status).toBe(400)
})

test("safeFetch never repeats a delivered POST and remembers a large page on the next read", async () => {
  const requests = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      requests.push([req.method, await req.text()])
      return new Response("ok")
    },
  })
  // Undici reports the overflow after the server has received the request.
  const error = new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_OVERFLOW" } })
  const overflow = async (url, init) => {
    await (await fetch(url, init)).text()
    throw error
  }
  try {
    const page = new URL("/app", server.url).href
    const generate = new URL("/StreamGenerate", server.url).href
    const post = { method: "POST", body: "prompt" }
    await expect(safeFetch(generate, post, overflow)).rejects.toBe(error)
    expect(requests).toEqual([["POST", "prompt"]])
    requests.length = 0
    for (let i = 0; i < 2; i++) expect(await (await safeFetch(page, { redirect: "manual" }, overflow)).text()).toBe("ok")
    expect(requests).toEqual([["GET", ""], ["GET", ""], ["GET", ""]])
    requests.length = 0
    await expect(safeFetch(generate, post, overflow)).rejects.toBe(error)
    expect(requests).toEqual([["POST", "prompt"]])
  } finally {
    server.stop(true)
  }
})

test("safeFetch retries Node's header overflow through node:http and keeps other fetch errors", async () => {
  const big = "a".repeat(40_000)
  let posted = null
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/ok": () => new Response("normal"),
      "/big": {
        GET: () => new Response("hello", { headers: { "x-big": big } }),
        POST: async (req) => {
          posted = { cookie: req.headers.get("cookie"), body: await req.text(), length: req.headers.get("content-length") }
          const headers = new Headers()
          headers.append("set-cookie", "one=1; Path=/")
          headers.append("set-cookie", "two=2; Path=/")
          return new Response(streamOf(["one", "two"]), { status: 201, headers })
        },
      },
      "/redirect": () => new Response(null, { status: 302, headers: { location: "https://example.com/next" } }),
    },
  })
  const overflow = async () => {
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error("Headers Overflow Error"), { name: "HeadersOverflowError", code: "UND_ERR_HEADERS_OVERFLOW" }),
    })
  }
  try {
    const url = (path) => new URL(path, server.url).href
    // a working native fetch is left alone
    expect(await (await safeFetch(url("/ok"), {}, globalThis.fetch)).text()).toBe("normal")

    // the overflow is retried with node:http, headers above 16 KiB included
    const bigRes = await safeFetch(url("/big"), {}, overflow)
    expect(bigRes.status).toBe(200)
    expect(bigRes.ok).toBe(true)
    expect(bigRes.headers.get("x-big")).toBe(big)
    expect(await bigRes.text()).toBe("hello")

    // Without native fetch, node:http handles the POST on the first attempt.
    const postRes = await safeFetch(url("/big"), { method: "POST", headers: { cookie: "psid=abc" }, body: new URLSearchParams({ f: "req" }) }, null)
    expect(postRes.status).toBe(201)
    expect(postRes.ok).toBe(true)
    expect(postRes.headers.getSetCookie()).toEqual(["one=1; Path=/", "two=2; Path=/"])
    expect(posted).toEqual({ cookie: "psid=abc", body: "f=req", length: "5" })
    let chunks = ""
    for await (const chunk of postRes.body) chunks += new TextDecoder().decode(chunk)
    expect(chunks).toBe("onetwo")

    // redirects stay manual when asked, as fetch does
    const moved = await safeFetch(url("/redirect"), { redirect: "manual" }, overflow)
    expect(moved.status).toBe(302)
    expect(moved.headers.get("location")).toBe("https://example.com/next")

    // an already aborted signal rejects with its reason
    const aborted = new AbortController()
    aborted.abort(Object.assign(new Error("timed out"), { name: "TimeoutError" }))
    await expect(safeFetch(url("/ok"), { signal: aborted.signal }, overflow)).rejects.toMatchObject({ name: "TimeoutError", message: "timed out" })

    // other network errors are not retried
    const refused = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) })
    await expect(safeFetch(url("/ok"), {}, async () => { throw refused })).rejects.toBe(refused)

    expect(new Session({ cookies: COOKIES }).fetch).toBe(safeFetch)
  } finally {
    server.stop(true)
  }
})
