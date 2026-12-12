import { test, expect } from "bun:test"
import fs from "node:fs"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { join } from "node:path"
import { FAILURE_TEXTS, Frames, GeminiError, KNOWN, MAX_PROMPT, MODELS, Session, clean, failureText, innerRequest, mayBeFailure, mergeSetCookie, modelHeader, noModels, outcome, pageTokens, parseModels, slug } from "./gemini.mjs"
import { browserArgs, browserCandidates, googleCookies, onGemini, renew, signIn } from "./browser.mjs"
const B = { signIn, renew }
import { _internal as I, cookiesOf, signInFailure } from "./index.mjs"
import { TOOL_LIMIT_CORRECTION, claimsToolLimit, flatten } from "./prompt.mjs"
import plugin from "./opencode.mjs"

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

test("a prompt past what the app reads is refused before it is sent", async () => {
  const g = fakeGoogle()
  await expect(new Session({ fetchImpl: g }).ask("x".repeat(MAX_PROMPT + 1))).rejects.toMatchObject({ status: 413, code: "context_length_exceeded" })
  expect(g.calls.length).toBe(0)
})

// ---- the sign-in ----

test("pageTokens reads SNlM0e, cfb2h, FdrFJe and the account's email", () => {
  expect(pageTokens(PAGE())).toEqual({ at: "AJvLN6Mtoken", bl: "boq_assistant-bard-web-server_20261117.06_p0", sid: "-4096", email: "someone@example.com" })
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

const fakeBrowser = (reads) => {
  let closed = 0
  const opener = async () => {
    let i = 0
    return { exited: false, cookies: async () => reads[Math.min(i++, reads.length - 1)], close: async () => void closed++ }
  }
  opener.closed = () => closed
  return opener
}

test("signIn waits for the session cookies and closes the window; it gives up at the timeout", async () => {
  const o = fakeBrowser([{}, { NID: "n" }, { ...COOKIES }])
  expect((await signIn("/p", { opener: o, poll: 1, settle: 1, timeout: 10_000 })).cookies).toEqual(COOKIES)
  expect(o.closed()).toBe(1)
  const never = fakeBrowser([{}])
  expect(await signIn("/p", { opener: never, poll: 1, timeout: 20 })).toEqual({ state: "none", closed: false })
  expect(never.closed()).toBe(1)
})

// The way from Google's sign-in to Gemini, as the window's tabs show it
// (#1837). Assumed from Google's sign-in flow, not recorded: the session
// pair is set on accounts.google.com (the CheckCookie hop), then Google
// may stop on a page of its own (a "speedbump": recovery options on
// gds.google.com, passkey enrollment) before it follows continue= to
// gemini.google.com. What the fake Google below assumes is that the
// cookies are taken as signed in only once Gemini has loaded with them
// (here: the 1PSIDTS the jar holds by then); the reporter's case is that
// cookies read on the way were not.
const CONTINUE = encodeURIComponent("https://gemini.google.com/app")
const PAIR = { "__Secure-1PSID": "psid", "__Secure-1PSIDTS": "ts-signin", NID: "nid" }
const CHAIN = [
  { url: `https://accounts.google.com/v3/signin/identifier?continue=${CONTINUE}&flowName=GlifWebSignIn`, cookies: { NID: "nid" } },
  { url: `https://accounts.google.com/v3/signin/challenge/pwd?continue=${CONTINUE}`, cookies: { NID: "nid" } },
  { url: `https://accounts.google.com/CheckCookie?continue=${CONTINUE}&chtml=LoginDoneHtml`, cookies: PAIR },
  ...Array(6).fill({ url: `https://gds.google.com/web/recoveryoptions?c=0&continue=${CONTINUE}`, cookies: PAIR }),
  ...Array(6).fill({ url: `https://accounts.google.com/v3/signin/speedbump/passkeyenrollment?continue=${CONTINUE}`, cookies: PAIR }),
  { url: "https://gemini.google.com/app", cookies: { ...PAIR, "__Secure-1PSIDTS": "ts-gemini" } },
]

// chainBrowser walks CHAIN one step per cookie read; stop ends the walk at
// that step, and close: "exit" or "tabs" ends the window after it, as
// Windows and Linux (the process exits) or macOS (no tab left) do
function chainBrowser(chain = CHAIN, { stop = chain.length - 1, close } = {}) {
  let closed = 0
  let i = 0
  let step = chain[0]
  let gone = false
  const opener = async () => ({
    get exited() {
      return gone && close === "exit"
    },
    cookies: async () => {
      if (close && i > stop) gone = true
      if (gone && close === "exit") throw new Error("DevTools connection failed")
      step = chain[Math.min(i++, stop)]
      return { ...step.cookies }
    },
    pages: async () => (gone && close === "tabs" ? [] : [step.url]),
    close: async () => void closed++,
  })
  opener.closed = () => closed
  return opener
}

// Gemini takes the cookies as signed in only with the 1PSIDTS of its own load
const geminiTakes = (ts = "ts-gemini") => fakeGoogle({ page: (init) => PAGE(String(init?.headers?.cookie ?? "").includes(`__Secure-1PSIDTS=${ts}`) ? "AJvLN6Mtoken" : "") })

test("signIn keeps the window open past Google's pages on the way until Gemini takes the sign-in (#1837)", async () => {
  const o = chainBrowser()
  const seen = []
  const r = await signIn("/p", {
    opener: o,
    poll: 1,
    settle: 1,
    recheck: 0,
    timeout: 10_000,
    ready: async (c) => (seen.push(c["__Secure-1PSIDTS"]), c["__Secure-1PSIDTS"] === "ts-gemini" ? { at: "x" } : null),
  })
  expect(r.cookies["__Secure-1PSIDTS"]).toBe("ts-gemini")
  expect(r.ready).toEqual({ at: "x" })
  // no read of Gemini was made with the cookies of a page on the way
  expect(seen).toEqual(["ts-gemini"])
  expect(o.closed()).toBe(1)
  expect(onGemini(["https://gds.google.com/web/recoveryoptions?continue=" + CONTINUE])).toBe(false)
  expect(onGemini(["https://gemini.google.com.evil.example/app", "http://gemini.google.com/app"])).toBe(false)
  expect(onGemini(["chrome://newtab/", "https://gemini.google.com/app/abc"])).toBe(true)
})

test("the plugin's sign-in through Google's pages on the way ends signed in, not 'expired' (#1837)", async () => {
  const g = geminiTakes()
  const p = I.createPlugin({
    fetchImpl: g,
    browser: { profileRoot: () => "/root", renew: async () => null, signIn: (profile, o) => signIn(profile, { ...o, opener: chainBrowser(), poll: 1, settle: 1, recheck: 0, timeout: 10_000 }) },
  })
  const ok = await (await p.auth.methods[0].authorize()).callback()
  expect(ok).toMatchObject({ type: "success", accountId: "someone@example.com" })
  expect(cookiesOf(ok)["__Secure-1PSIDTS"]).toBe("ts-gemini")
  // the read that ended the window rotated nothing
  expect(g.calls.some((c) => c.path === "/RotateCookies")).toBe(false)
})

test("a window that reached Gemini but whose cookies Gemini doesn't take says so, not that the sign-in expired", async () => {
  const o = chainBrowser()
  const p = I.createPlugin({
    fetchImpl: geminiTakes("never"),
    browser: { profileRoot: () => "/root", renew: async () => null, signIn: (profile, opts) => signIn(profile, { ...opts, opener: o, poll: 1, settle: 1, recheck: 1, timeout: 200 }) },
  })
  const r = await (await p.auth.methods[0].authorize()).callback()
  expect(r.type).toBe("failed")
  expect(r.error).toContain("已打开 Gemini")
  expect(r.error).not.toContain("失效")
  expect(o.closed()).toBe(1)
})

test("a window closed on a page on the way still signs in when Gemini takes its cookies, and names the page when not", async () => {
  // step 4 is the recovery-options speedbump: the pair is already set
  for (const close of ["exit", "tabs"]) {
    const o = chainBrowser(CHAIN, { stop: 4, close })
    const r = await signIn("/p", { opener: o, poll: 1, settle: 1, timeout: 10_000, ready: async () => ({ at: "x" }) })
    expect(r.cookies["__Secure-1PSIDTS"]).toBe("ts-signin")
    expect(o.closed()).toBe(1)
    const no = await signIn("/p", { opener: chainBrowser(CHAIN, { stop: 4, close }), poll: 1, settle: 1, timeout: 10_000, ready: async () => null })
    expect(no).toMatchObject({ state: "away", url: CHAIN[4].url })
    expect(signInFailure(no)).toContain("gds.google.com")
    expect(signInFailure(no)).not.toContain("失效")
    const none = await signIn("/p", { opener: chainBrowser(CHAIN, { stop: 0, close }), poll: 1, timeout: 10_000 })
    expect(none).toEqual({ state: "none", closed: true })
    expect(signInFailure(none)).toContain("关闭")
  }
  expect(signInFailure({ state: "none", closed: false })).toContain("5 分钟")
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

// ---- the plugin ----

const SIGNED_IN = { type: "oauth", access: JSON.stringify({ cookies: COOKIES }), refresh: "/profile", expires: 0, accountId: "someone@example.com" }
const VISITOR = { type: "oauth", access: "anonymous", refresh: "", expires: 0, accountId: "anonymous" }

async function load(g, auth, extra = {}) {
  const p = I.createPlugin({ fetchImpl: g, newId: () => "call_1", ...extra })
  const l = await p.auth.loader(async () => auth)
  const ask = (body) => l.fetch(I.BASE + "/chat/completions", { method: "POST", body: JSON.stringify(body) })
  return { p, l, ask }
}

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
    const res = await ask({ model: "gemini-auto", stream, messages: [{ role: "user", content: "ping" }] })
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
    const g = fakeGoogle(broken)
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

// Real local HTTP + WebSocket server speaking the Chromium DevTools Protocol subset used by connectCdp.
function startCdpServer({ cookies = () => [], pages = () => [], versionWsHost = null } = {}) {
  const created = [], closed = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, srv) {
      const { pathname } = new URL(req.url)
      if (pathname === "/devtools/browser/test") return srv.upgrade(req) ? undefined : new Response("upgrade failed", { status: 400 })
      if (pathname === "/json/version") {
        const host = versionWsHost ?? `127.0.0.1:${srv.port}`
        return Response.json({ webSocketDebuggerUrl: `ws://${host}/devtools/browser/test` })
      }
      if (pathname === "/json/list") return Response.json(pages())
      return new Response("not found", { status: 404 })
    },
    websocket: {
      message(ws, raw) {
        const msg = JSON.parse(String(raw))
        if (msg.method === "Target.createTarget") {
          const targetId = `tab-${created.length + 1}`
          created.push({ targetId, url: msg.params?.url })
          ws.send(JSON.stringify({ id: msg.id, result: { targetId } }))
        } else if (msg.method === "Target.closeTarget") {
          closed.push(msg.params?.targetId)
          ws.send(JSON.stringify({ id: msg.id, result: { success: true } }))
        } else if (msg.method === "Storage.getCookies") {
          ws.send(JSON.stringify({ id: msg.id, result: { cookies: cookies() } }))
        } else {
          ws.send(JSON.stringify({ id: msg.id, error: { message: "unknown method " + msg.method } }))
        }
      },
    },
  })
  return { server, url: `http://127.0.0.1:${server.port}`, created, closed }
}

test("shared CDP browser signs in via Target.createTarget and closes only the login tab", async () => {
  let step = 0
  // Advertise a container-local 127.0.0.1:9222 WS URL to verify host/port rewriting against the configured endpoint.
  const cdp = startCdpServer({
    versionWsHost: "127.0.0.1:9222",
    cookies: () => (++step >= 2 ? [{ domain: ".google.com", path: "/", name: "__Secure-1PSID", value: "psid" }, { domain: ".google.com", path: "/", name: "__Secure-1PSIDTS", value: "ts-shared" }] : []),
    pages: () => [{ type: "page", url: step >= 2 ? "https://gemini.google.com/app" : "https://accounts.google.com/ServiceLogin" }],
  })
  const google = fakeGoogle()
  try {
    const p = I.createPlugin({
      fetchImpl: google,
      cdpURL: cdp.url,
      browser: {
        profileRoot: () => "/config/magpie/gemini-web-browser",
        signIn: (profile, opts) => signIn(profile, { ...opts, poll: 5, settle: 5, recheck: 0 }),
        renew: (profile, opts) => renew(profile, { ...opts, poll: 5 }),
      },
    })
    expect(p.auth.methods[0].prompts ?? []).toEqual([])
    const flow = await p.auth.methods[0].authorize()
    expect(flow.method).toBe("auto")
    const result = await flow.callback()
    expect(result.type).toBe("success")
    expect(result.accountId).toBe("someone@example.com")
    expect(cookiesOf(result)["__Secure-1PSIDTS"]).toBe("ts-shared")
    expect(cdp.created).toHaveLength(1)
    expect(cdp.created[0].url).toContain("accounts.google.com")
    expect(cdp.closed).toEqual([cdp.created[0].targetId])
  } finally {
    cdp.server.stop(true)
  }
})

test("shared CDP browser renews expired cookies without spawning a local binary", async () => {
  const cdp = startCdpServer({
    cookies: () => [
      { domain: ".google.com", path: "/", name: "__Secure-1PSID", value: "psid" },
      { domain: ".google.com", path: "/", name: "__Secure-1PSIDTS", value: "ts-renewed" },
    ],
  })
  try {
    const fresh = await renew("", { before: { "__Secure-1PSIDTS": "ts-old" }, cdpURL: cdp.url, poll: 5, timeout: 1000 })
    expect(fresh?.["__Secure-1PSIDTS"]).toBe("ts-renewed")
    expect(cdp.created).toHaveLength(1)
    expect(cdp.created[0].url).toBe("https://gemini.google.com/app")
    expect(cdp.closed).toEqual([cdp.created[0].targetId])
  } finally {
    cdp.server.stop(true)
  }
})

test("shared CDP endpoint validation rejects unsupported schemes and embedded credentials", async () => {
  for (const bad of ["ftp://browser:9222", "http://user:pass@127.0.0.1:9222", "not-a-url"]) {
    const p = I.createPlugin({ cdpURL: bad })
    const flow = await p.auth.methods[0].authorize()
    expect(await flow.callback()).toMatchObject({ type: "failed", error: expect.stringContaining("CDP") })
  }
})

test("after shared CDP sign-in, a fresh plugin reads the account picker and gets a signed-in reply", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/app": new Response(PAGE()),
      "/_/BardChatUi/data/batchexecute": { POST: () => new Response(OTAQ7B) },
      "/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate": {
        POST: async (req) => {
          if (!req.headers.get("cookie")?.includes("__Secure-1PSID=psid")) return new Response(null, { status: 401 })
          const form = await req.formData()
          if (!form.get("at") || !form.get("f.req")?.includes("ping")) return new Response(null, { status: 400 })
          return new Response(PONG)
        },
      },
    },
  })
  try {
    const p = I.createPlugin({
      cdpURL: "http://127.0.0.1:9222",
      fetchImpl: (url, init) => fetch(new URL(new URL(url).pathname, server.url), init),
    })
    const models = await p.provider.models({}, { auth: SIGNED_IN })
    expect(models[Symbol.for("magpie.fellBack")]).toBeUndefined()
    expect(Object.keys(models)).toEqual(["gemini-auto"])
    const client = await p.auth.loader(async () => SIGNED_IN)
    const response = await client.fetch(client.baseURL + "/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-auto", messages: [{ role: "user", content: "ping" }] }),
    })
    expect(response.status).toBe(200)
    expect((await response.json()).choices[0].message.content).toBe("pong")
  } finally {
    server.stop(true)
  }
})

test("a host without a browser directs operators to shared CDP or browser configuration", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gemini-no-browser-"))
  try {
    await expect(signIn(dir, { browser: "" })).rejects.toThrow(/MAGPIE_BROWSER_CDP|GEMINI_WEB_BROWSER/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a shared CDP sign-in window stays open longer than a local one, and says which", async () => {
  const opened = []
  const browser = {
    profileRoot: () => "/root",
    renew: async () => null,
    signIn: async (_profile, opts) => {
      opened.push(opts.timeout)
      return { state: "none", closed: false }
    },
  }
  const remote = I.createPlugin({ browser, cdpURL: "http://browser:9222" })
  const failed = await (await remote.auth.methods[0].authorize()).callback()
  expect(opened.at(-1)).toBe(15 * 60_000)
  expect(failed.error).toContain("15 分钟")
  const local = I.createPlugin({ browser, browserList: () => ["/opt/chromium/chrome"] })
  await (await local.auth.methods[0].authorize()).callback()
  expect(opened.at(-1)).toBe(5 * 60_000)
})

test("GEMINI_WEB_LOGIN_TIMEOUT_MIN sets the sign-in window, within an hour", async () => {
  expect(I.loginTimeout("http://browser:9222", "20")).toBe(20 * 60_000)
  expect(I.loginTimeout("", "2")).toBe(2 * 60_000)
  expect(I.loginTimeout("http://browser:9222", "0")).toBe(15 * 60_000)
  expect(I.loginTimeout("", "61")).toBe(5 * 60_000)
  expect(I.loginTimeout("", "soon")).toBe(5 * 60_000)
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
  const p = I.createPlugin({ fetchImpl: g, browser, browserList: () => ["/opt/chromium/chrome", "/opt/edge/msedge"] })
  expect(p.auth.methods[0].prompts?.[0]).toMatchObject({ type: "select", key: "browser" })
  expect(p.auth.methods[0].prompts[0].options).toEqual([
    { label: "Chrome", value: "/opt/chromium/chrome", hint: "/opt/chromium/chrome" },
    { label: "Edge", value: "/opt/edge/msedge", hint: "/opt/edge/msedge" },
  ])
  const flow = await p.auth.methods[0].authorize({ browser: "/opt/edge/msedge" })
  expect(flow.type).toBeUndefined()
  const saved = await flow.callback()
  expect(saved.type).toBe("failed") // fake signIn returns no cookies
  expect(seen).toEqual(["/opt/edge/msedge"])
  await (await p.auth.methods[0].authorize({})).callback()
  expect(seen[1]).toBeUndefined()
})

test("the picked browser reaches the opener's sign-in window", async () => {
  // B.signIn forwards browser to opener; replacing B.signIn alone cannot
  // catch a drop between signIn and open (reviewer 62ac569f). Assert at the
  // opener seam instead, with a window that ends with no session.
  const seen = []
  const opener = async (_profile, _url, opts) => {
    seen.push(opts?.browser)
    return { exited: false, cookies: async () => ({}), close: async () => {}, pages: async () => [] }
  }
  const r = await B.signIn("/p", { opener, poll: 1, settle: 1, recheck: 0, timeout: 20, ready: async () => null, browser: "/opt/edge/msedge" })
  expect(r.state).toBe("none")
  expect(seen).toEqual(["/opt/edge/msedge"])
  await B.signIn("/p", { opener, poll: 1, settle: 1, recheck: 0, timeout: 20, ready: async () => null })
  expect(seen[1]).toBeUndefined()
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
    await B.renew(dir, { opener, browser: "/opt/edge/msedge", timeout: 20, poll: 1 })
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
  expect(ok.refresh.startsWith("/root/")).toBe(true)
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

test("browser select deduplicates alternatives and suffixes same-name entries", async () => {
  const dirA = mkdtempSync(join(tmpdir(), "browser-a-"))
  const dirB = mkdtempSync(join(tmpdir(), "browser-b-"))
  try {
    const chromeA = join(dirA, "chrome")
    const chromeLink = join(dirA, "google-chrome")
    const chromeB = join(dirB, "chrome")
    writeFileSync(chromeA, "")
    symlinkSync(chromeA, chromeLink)
    writeFileSync(chromeB, "")
    const p = I.createPlugin({ browserList: () => [chromeA, chromeLink, chromeB] })
    const m = p.auth.methods.find((m) => m.prompts?.[0]?.key === "browser")
    expect(m).toBeTruthy()
    expect(m.prompts[0].options).toEqual([
      { label: "Chrome 1", value: chromeA, hint: chromeA },
      { label: "Chrome 2", value: chromeB, hint: chromeB },
    ])
  } finally {
    rmSync(dirA, { recursive: true, force: true })
    rmSync(dirB, { recursive: true, force: true })
  }
})

test("browser select resolves two names of one real binary to the first candidate", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-realpath-"))
  const other = mkdtempSync(join(tmpdir(), "browser-other-"))
  try {
    const chromium = join(dir, "chromium")
    const googleChrome = join(dir, "google-chrome")
    const edge = join(other, "msedge")
    writeFileSync(chromium, "")
    writeFileSync(edge, "")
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
  const auth = { type: "oauth", access: JSON.stringify({ cookies: COOKIES }), refresh: "/root/prof", metadata: { browser: "/opt/edge/msedge" } }
  const p = I.createPlugin({ fetchImpl: g, browser })
  // the missing page token ends in a sign-in error: that part is expected,
  // the renewal browser is the thing under test
  await p.provider.models({}, { auth }).catch(() => {})
  expect(seen).toContain("/opt/edge/msedge")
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
  const p = I.createPlugin({ fetchImpl: g, browser, browserList: () => ["/opt/chromium/chrome", "/opt/edge/msedge"] })
  const saved = await (await p.auth.methods[0].authorize({ browser: "/opt/edge/msedge" })).callback()
  expect(saved.type).toBe("success")
  expect(saved.metadata).toEqual({ browser: "/opt/edge/msedge" })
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
  const env = { HOME: "/home/ada" }
  const promptsFor = (paths) => {
    const p = I.createPlugin({ browserList: () => browserCandidates("linux", env, { exists: (x) => paths.includes(x) }) })
    return p.auth.methods[0].prompts ?? []
  }
  expect(promptsFor(["/usr/bin/brave-browser"])).toEqual([])
  expect(promptsFor([])).toEqual([])
  const two = promptsFor(["/usr/bin/brave-browser", "/usr/bin/google-chrome"])
  expect(two[0]).toMatchObject({ type: "select", key: "browser" })
  expect(two[0].options.map((o) => o.label)).toEqual(["Chrome", "Brave"])
  expect(two[0].options.map((o) => o.value)).toEqual(["/usr/bin/google-chrome", "/usr/bin/brave-browser"])
  const three = promptsFor(["/usr/bin/brave-browser", "/usr/bin/microsoft-edge", "/usr/bin/google-chrome"])
  expect(three[0].options.map((o) => o.label)).toEqual(["Chrome", "Edge", "Brave"])
})

test("two symlinks to one Brave binary count as one browser, so no prompt", () => {
  const d = mkdtempSync(join(tmpdir(), "brave-"))
  try {
    const brave = join(d, "brave")
    const link = join(d, "brave-browser")
    writeFileSync(brave, "")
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

test("the signed-in card opens Google's monthly credit instructions without a daily check-in", async () => {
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
  expect(auth.checkin).toBeUndefined()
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
  const p = I.createPlugin({ fetchImpl: fakeGoogle({ generate: () => [raw] }), newId: () => "call_json_1" })
  const { fetch } = await p.auth.loader(async () => SIGNED_IN)
  const res = await fetch(I.BASE + "/chat/completions", {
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
})

test("non-streaming completion flattens tool history, tool_choice and json_schema response_format", async () => {
  const g = fakeGoogle({ generate: () => [reply(PONG, '{"ok":true}')] })
  const p = I.createPlugin({ fetchImpl: g })
  const { fetch } = await p.auth.loader(async () => SIGNED_IN)
  const res = await fetch(I.BASE + "/chat/completions", {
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
  const sent = JSON.parse(JSON.parse(g.generates()[0].body["f.req"])[1])[0][0]
  expect(sent).toContain("You must call the tool ping now.")
  expect(sent).toContain("[image omitted: only text reaches this model]")
  expect(sent).toContain("[tool result of ping]\npong")
  expect(sent).toContain('It must match this JSON Schema: {"type":"object"}')
})

test("invalid route or malformed JSON body returns 404 or 400", async () => {
  const p = I.createPlugin({ fetchImpl: fakeGoogle() })
  const { fetch } = await p.auth.loader(async () => SIGNED_IN)
  expect((await fetch(I.BASE + "/models", { method: "GET" })).status).toBe(404)
  expect((await fetch(I.BASE + "/chat/completions", { method: "POST", body: "{not json" })).status).toBe(400)
})
