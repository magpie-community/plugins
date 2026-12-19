import { test, expect } from "bun:test"
import { encodeCreateTask, enterpriseChat, fields, FrameParser, parseStream, sapisidHash, webChannelError } from "./enterprise-http.mjs"

process.env.GEMINI_WEB_ENTERPRISE_MIN_GAP_MS = "0"
process.env.GEMINI_WEB_ENTERPRISE_RETRY_BACKOFF_MS = "0,0"

const ACCOUNT = "yybemybest1314520@nthlan.com"
const AGENT = "projects/316939334561/locations/global/agents/i7ljmy3a-102426147079865891493"
const COOKIES = { SAPISID: "sapisid", "__Secure-1PAPISID": "p1", "__Secure-3PAPISID": "p3", "__Secure-1PSID": "psid" }

// Real payloads captured from CreateTaskBidiStream while the page answered (haiku run, and 2+2 run).
const H6 = "GnhiCENBRVlCVEFCUAQKLmIsEiNSIRofV3JpdGluZyBhIGhhaWt1IGFib3V0IGF1dHVtbi4uLgoFbW9kZWxqC0gAOABYAIABADAAWI3jh/e54JgDQiRkNWQ2OWE5Ni1jZGI1LTRmZjQtODM3Yy03ZGFiYjFkMDk4M2E="
const H7 = "Gr4CYghDQUVZQnpBQlAFCoACGv0BEvoBUvcBGvQBKipEcmFmdGluZyBhbiBhdXR1bW4gaGFpa3UqKgoKSSBhbSBwcmVwYXJpbmcgYSBjb25jaXNlLCBldm9jYXRpdmUgdGhyZWUtbGluZSBwb2VtIGNlbGVicmF0aW5nIGF1dHVtbiwgY2FyZWZ1bGx5IGJhbGFuY2luZyB0aGUgdHJhZGl0aW9uYWwgc3lsbGFibGUgc3RydWN0dXJlIHRvIGNhcHR1cmUgdGhlIHNlYXNvbidzIGNyaXNwIGFlc3RoZXRpYyBhbmQgZmFsbGluZyBsZWF2ZXMgYmVmb3JlIGZpbmFsaXppbmcgdGhlIHZlcnNlLljtya35ueCYA0IkZDVkNjlhOTYtY2RiNS00ZmY0LTgzN2MtN2RhYmIxZDA5ODNh"
const H8 = "GroBYghDQUVZQ2pBQlAGCmtiaRJgUl4aXEdvbGQgbGVhdmVzIGRyaWZ0IHRvIGVhcnRoLApDb29sIHdpbmQgd2hpc3BlcnMgdGhyb3VnaCB0aGUgcGluZXMsCkNyaXNwIGFpciBncmVldHMgdGhlIGR1c2suCgVtb2RlbGoQSAA43ZACWBeAAbMCMKeTAlj2w7f5ueCYA0IkZDVkNjlhOTYtY2RiNS00ZmY0LTgzN2MtN2RhYmIxZDA5ODNh"
const H9 = "GhliCENBRVlEVEFCUAcSAggBWPOm3Pm54JgD"
const T6 = "GlxiCENBRVlCakFCUAQKEGIOEgVSAxoBNAoFbW9kZWxqDUgAONkVWAGAAQAw2hVYn+D91LngmANCJDUzMmJjN2ZlLTBkNGEtNDMxMC1iMjc0LWFiYmIzOGFiZWM5OA=="
const T7 = "GhliCENBRVlDVEFCUAUSAggBWOjrktW54JgD"
const TASKN = "OoQBYWdlbnRzLmdsb2JhbC5vcmctOTQyMDkzNDg2OTQzLnN5c3RlbS5pZC5nb29nL3Jlc291cmNlcy9haXBsYXRmb3JtL3Byb2plY3RzLzMxNjkzOTMzNDU2MS9sb2NhdGlvbnMvZ2xvYmFsL2FnZW50cy80OTI4NTA5NDc3OTI3MjU2MDY0CpgBEi50YXNrLWJpZGktYWQyYmUxZWItY2RiYS00MGU3LWE5NWItNTczMzgwZGNjNjU1CmZwcm9qZWN0cy8zMTY5MzkzMzQ1NjEvbG9jYXRpb25zL2dsb2JhbC9hZ2VudHMvaTdsam15M2EtMTAyNDI2MTQ3MDc5ODY1ODkxNDkzL3Rhc2tzLzU4OTM2MzQyNTA0ODEwNzQxNzY="

const frame = (item) => { const json = JSON.stringify([item]); return json.length + "\n" + json }

test("encodeCreateTask carries prompt, agent, model, effort, timezone and labels", () => {
  const buf = Buffer.from(encodeCreateTask(AGENT, "What is 2+2?", { modelId: "gemini-4-neon", effort: "high", timezone: "Asia/Shanghai" }))
  const strings = []
  const walk = (b) => { for (const f of fields(b)) { if (f.w === 2) { const s = Buffer.from(f.b).toString("utf8"); if (/^[\x20-\x7e]+$/.test(s)) strings.push(s); else try { walk(f.b) } catch {} } } }
  walk(buf)
  expect(strings).toContain("What is 2+2?")
  expect(strings).toContain("publishers/google/models/gemini-4-neon")
  expect(strings).toContain("high")
  expect(strings).toContain("Asia/Shanghai")
  expect(strings).toContain("connector_consent_banner")
  expect(strings.filter((s) => s.startsWith("u_i7ljmy3a-102426147079865891493_")).length).toBeGreaterThan(0)
  expect(strings).toContain(AGENT)
  // no model config for Auto
  const auto = Buffer.from(encodeCreateTask(AGENT, "hi", { modelId: null, effort: "high", timezone: "UTC" }))
  expect(auto.includes(Buffer.from("publishers/google/models/"))).toBe(false)
})

test("FrameParser reads length-prefixed WebChannel chunks across arbitrary splits", () => {
  const text = frame([1, ["noop"]]) + frame([2, ["abc"]]) + frame([3, ["def"]])
  const parser = new FrameParser()
  const out = []
  for (let i = 0; i < text.length; i += 7) out.push(...parser.feed(text.slice(i, i + 7)))
  expect(out).toEqual([["noop"], ["abc"], ["def"]])
  expect(parser.pending).toBe(false)
})

test("parseStream reads the answer, thoughts, narration and usage from real task events", () => {
  const a = parseStream(Buffer.from(H8, "base64"))
  expect(a.role).toBe("model")
  expect(a.text).toContain("Gold leaves drift to earth,")
  expect(a.text).toContain("Crisp air greets the dusk.")
  expect(a.isNarration).toBe(false)
  expect(a.usage.total_tokens).toBeGreaterThan(100)
  const th = parseStream(Buffer.from(H7, "base64"))
  expect(th.thought).toContain("Drafting an autumn haiku")
  expect(th.text).toBe("")
  const nar = parseStream(Buffer.from(H6, "base64"))
  expect(nar.text).toContain("Writing a haiku about autumn")
  expect(nar.isNarration).toBe(true) // usage all zero -> narration, not the answer
  const short = parseStream(Buffer.from(T6, "base64"))
  expect(short.text).toBe("4")
  expect(short.role).toBe("model")
  expect(short.isNarration).toBe(false)
  expect(short.usage.total_tokens).toBe(2778)
  expect(parseStream(Buffer.from(T7, "base64")).taskState).toBe(1)
  expect(parseStream(Buffer.from(H9, "base64")).taskState).toBe(1)
})

test("sapisidHash signs the SAPISID cookies the way the page does", () => {
  const h = sapisidHash(COOKIES, "https://enterprise.gemini.google.com", 1700000000000)
  expect(h).toContain("SAPISIDHASH 1700000000_")
  expect(h).toContain("SAPISID1PHASH 1700000000_")
  expect(h).toContain("SAPISID3PHASH 1700000000_")
})

test("enterpriseChat runs handshake -> CreateTask -> stream over HTTP and returns the answer", async () => {
  const calls = []
  const enc = new TextEncoder()
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const u = String(url)
    if (u.includes("listAvailableAgentViews")) return Response.json({ agentViews: [{ name: "projects/316939334561/locations/global/collections/default_collection/engines/global-gemini-enterprise/assistants/default_assistant/agents/i7ljmy3a-102426147079865891493" }] })
    if (init.method === "POST" && init.body === "count=0") return new Response(frame([0, ["c", "SID123", "", 8, 15, 30000]]), { headers: { "x-http-session-id": "GSES1" } })
    if (init.method === "POST" && String(init.body).includes("req0___data__")) return new Response("[0,0,7]")
    if (init.method === "POST" && u.includes("TYPE=terminate")) return new Response("")
    if (init.method === "PATCH" && u.includes("updateMask=labels.archived")) return new Response("{}")
    if (init.method === "GET" && u.includes("RID=rpc")) {
      const text = frame([1, ["noop"]]) + frame([2, [TASKN]]) + frame([3, [T6]]) + frame([4, [T7]])
      const bytes = enc.encode(text)
      const body = new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, 40)); c.enqueue(bytes.slice(40)); c.close() } })
      return new Response(body, { status: 200, headers: { "content-type": "text/plain" } })
    }
    throw new Error("unexpected fetch " + u)
  }
  const updates = []
  const r = await enterpriseChat("What is 2+2? Answer with just the number.", { cookies: COOKIES, project: "316939334561", model: "gemini-4-neon", onUpdate: (u) => updates.push(u), fetchImpl })
  expect(r.text).toBe("4")
  expect(updates.at(-1).text).toBe("4")
  const handshake = calls.find((c) => c.init.body === "count=0")
  expect(handshake.init.headers.authorization).toContain("SAPISIDHASH ")
  expect(handshake.init.headers.cookie).toContain("SAPISID=sapisid")
  expect(handshake.url).toContain("VER=8")
  const forward = calls.find((c) => String(c.init.body || "").includes("req0___data__"))
  expect(forward.url).toContain("SID=SID123")
  expect(forward.url).toContain("gsessionid=GSES1")
  expect(calls.some((c) => c.init.method === "GET" && c.url.includes("RID=rpc"))).toBe(true)
  expect(calls.some((c) => c.url.includes("TYPE=terminate"))).toBe(true)
  const archive = calls.find((c) => c.init.method === "PATCH")
  expect(archive.url).toContain("updateMask=labels.archived")
  expect(archive.url).toContain("tasks/5893634250481074176")
  expect(JSON.parse(archive.init.body)).toEqual({ name: "projects/316939334561/locations/global/agents/i7ljmy3a-102426147079865891493/tasks/5893634250481074176", labels: { archived: "true" } })
})

const AGENT_VIEWS = { agentViews: [{ name: "projects/316939334561/locations/global/collections/default_collection/engines/global-gemini-enterprise/assistants/default_assistant/agents/i7ljmy3a-102426147079865891493" }] }

test("a 401 is surfaced as a signed-out error with signIn so the app can ask to log in again", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("listAvailableAgentViews")) return Response.json(AGENT_VIEWS)
    return new Response("no", { status: 401 })
  }
  let err
  try { await enterpriseChat("hi", { cookies: COOKIES, project: "316939334561", fetchImpl }) } catch (e) { err = e }
  expect(err?.signIn).toBe(true)
  expect(err?.status).toBe(401)
  expect(err?.code).toBe("gemini_signed_out")
})

test("a 429 before any output is retried with backoff and the next attempt answers", async () => {
  let fails = 1
  const calls = []
  const enc = new TextEncoder()
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const u = String(url)
    if (u.includes("listAvailableAgentViews")) return Response.json(AGENT_VIEWS)
    if (init.method === "POST" && init.body === "count=0") {
      if (fails-- > 0) return new Response("rate", { status: 429 })
      return new Response(frame([0, ["c", "SID123", "", 8, 15, 30000]]), { headers: { "x-http-session-id": "GSES1" } })
    }
    if (init.method === "POST" && String(init.body).includes("req0___data__")) return new Response("[0,0,7]")
    if (init.method === "POST" && u.includes("TYPE=terminate")) return new Response("")
    if (init.method === "PATCH") return new Response("{}")
    if (init.method === "GET" && u.includes("RID=rpc")) {
      const bytes = enc.encode(frame([1, ["noop"]]) + frame([2, [T6]]) + frame([3, [T7]]))
      return new Response(new ReadableStream({ start(c) { c.enqueue(bytes); c.close() } }))
    }
    throw new Error("unexpected fetch " + u)
  }
  const r = await enterpriseChat("hi", { cookies: COOKIES, project: "316939334561", fetchImpl })
  expect(r.text).toBe("4")
  expect(calls.filter((c) => c.init.body === "count=0").length).toBe(2)
})

test("webChannelError reads a __sm__ error payload and ignores normal frames", () => {
  const w = webChannelError({ __sm__: { status: [[{ error: { code: 429, message: "Too many requests" } }]] } })
  expect(w).toEqual({ code: 429, message: "Too many requests" })
  expect(webChannelError(["noop"])).toBe(null)
  expect(webChannelError({ other: 1 })).toBe(null)
})
