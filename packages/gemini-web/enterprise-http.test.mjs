import { test, expect } from "bun:test"
import { A2UI_CATALOG_URLS, encodeCreateTask, ENTERPRISE_MAX_PROMPT, enterpriseChat, enterpriseUpload, fields, FrameParser, mayBeAborted, mergeThought, parseStream, safeFileName, sapisidHash, serverAborted, webChannelError } from "./enterprise-http.mjs"

process.env.GEMINI_WEB_ENTERPRISE_MIN_GAP_MS = "0"
process.env.GEMINI_WEB_ENTERPRISE_RETRY_BACKOFF_MS = "0,0"

const ACCOUNT = "someone@workspace.example"
const AGENT = "projects/123456789012/locations/global/agents/i8ljmy4a-213537258180976902504"
const COOKIES = { SAPISID: "sapisid", "__Secure-1PAPISID": "p1", "__Secure-3PAPISID": "p3", "__Secure-1PSID": "psid" }

// Real payloads captured from CreateTaskBidiStream while the page answered (haiku run, and 2+2 run).
const H6 = "GnhiCENBRVlCVEFCUAQKLmIsEiNSIRofV3JpdGluZyBhIGhhaWt1IGFib3V0IGF1dHVtbi4uLgoFbW9kZWxqC0gAOABYAIABADAAWI3jh/e54JgDQiRkNWQ2OWE5Ni1jZGI1LTRmZjQtODM3Yy03ZGFiYjFkMDk4M2E="
const H7 = "Gr4CYghDQUVZQnpBQlAFCoACGv0BEvoBUvcBGvQBKipEcmFmdGluZyBhbiBhdXR1bW4gaGFpa3UqKgoKSSBhbSBwcmVwYXJpbmcgYSBjb25jaXNlLCBldm9jYXRpdmUgdGhyZWUtbGluZSBwb2VtIGNlbGVicmF0aW5nIGF1dHVtbiwgY2FyZWZ1bGx5IGJhbGFuY2luZyB0aGUgdHJhZGl0aW9uYWwgc3lsbGFibGUgc3RydWN0dXJlIHRvIGNhcHR1cmUgdGhlIHNlYXNvbidzIGNyaXNwIGFlc3RoZXRpYyBhbmQgZmFsbGluZyBsZWF2ZXMgYmVmb3JlIGZpbmFsaXppbmcgdGhlIHZlcnNlLljtya35ueCYA0IkZDVkNjlhOTYtY2RiNS00ZmY0LTgzN2MtN2RhYmIxZDA5ODNh"
const H8 = "GroBYghDQUVZQ2pBQlAGCmtiaRJgUl4aXEdvbGQgbGVhdmVzIGRyaWZ0IHRvIGVhcnRoLApDb29sIHdpbmQgd2hpc3BlcnMgdGhyb3VnaCB0aGUgcGluZXMsCkNyaXNwIGFpciBncmVldHMgdGhlIGR1c2suCgVtb2RlbGoQSAA43ZACWBeAAbMCMKeTAlj2w7f5ueCYA0IkZDVkNjlhOTYtY2RiNS00ZmY0LTgzN2MtN2RhYmIxZDA5ODNh"
const H9 = "GhliCENBRVlEVEFCUAcSAggBWPOm3Pm54JgD"
const T6 = "GlxiCENBRVlCakFCUAQKEGIOEgVSAxoBNAoFbW9kZWxqDUgAONkVWAGAAQAw2hVYn+D91LngmANCJDUzMmJjN2ZlLTBkNGEtNDMxMC1iMjc0LWFiYmIzOGFiZWM5OA=="
const T7 = "GhliCENBRVlDVEFCUAUSAggBWOjrktW54JgD"
const TASKN = "OoQBYWdlbnRzLmdsb2JhbC5vcmctMDUzMTA0NTk3MDU0LnN5c3RlbS5pZC5nb29nL3Jlc291cmNlcy9haXBsYXRmb3JtL3Byb2plY3RzLzEyMzQ1Njc4OTAxMi9sb2NhdGlvbnMvZ2xvYmFsL2FnZW50cy81MDM5NjEwNTg4MDM4MzY3MTc1CpgBEi50YXNrLWJpZGktMDAwMDAwMDAtMDAwMC00MDAwLTgwMDAtMDAwMDAwMDAwMDAxCmZwcm9qZWN0cy8xMjM0NTY3ODkwMTIvbG9jYXRpb25zL2dsb2JhbC9hZ2VudHMvaThsam15NGEtMjEzNTM3MjU4MTgwOTc2OTAyNTA0L3Rhc2tzLzY5MDQ3NDUzNjE1OTIxODUyODc="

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
  expect(strings.filter((s) => s.startsWith("u_i8ljmy4a-213537258180976902504_")).length).toBeGreaterThan(0)
  expect(strings).toContain(AGENT)
  // no model config for Auto
  const auto = Buffer.from(encodeCreateTask(AGENT, "hi", { modelId: null, effort: "high", timezone: "UTC" }))
  expect(auto.includes(Buffer.from("publishers/google/models/"))).toBe(false)
})

test("encodeCreateTask carries the workspace environment (skills, tools) and the a2ui catalog", () => {
  const scope = { sources: [{ type: "SKILL_REGISTRY", source: "projects/system/locations/global/skills/x", target: "./skills" }], toolNames: ["projects/p/locations/global/mcpServers/a"] }
  const buf = Buffer.from(encodeCreateTask(AGENT, "hi", { scope }))
  const strings = []
  const walk = (b) => { for (const f of fields(b)) { if (f.w === 2) { const s = Buffer.from(f.b).toString("utf8"); if (/^[\x20-\x7e]+$/.test(s)) strings.push(s); else try { walk(f.b) } catch {} } } }
  walk(buf)
  expect(strings).toContain("projects/system/locations/global/skills/x")
  expect(strings).toContain("./skills")
  expect(strings).toContain("projects/p/locations/global/mcpServers/a")
  for (const u of A2UI_CATALOG_URLS) expect(strings).toContain(u)
  const f1 = fields(buf).find((f) => f.f === 1)
  const cfg = fields(fields(f1.b).find((f) => f.f === 3).b).find((f) => f.f === 5)
  expect(fields(cfg.b).some((f) => f.f === 2)).toBe(true)
  expect(fields(cfg.b).some((f) => f.f === 7)).toBe(true)
  // without a scope there is no environment block
  const plain = Buffer.from(encodeCreateTask(AGENT, "hi"))
  const p1 = fields(plain).find((f) => f.f === 1)
  const pcfg = fields(fields(p1.b).find((f) => f.f === 3).b).find((f) => f.f === 5)
  expect(fields(pcfg.b).some((f) => f.f === 2)).toBe(false)
})

test("mergeThought extends a thought across steps instead of overwriting it", () => {
  expect(mergeThought("", "A")).toBe("A")
  expect(mergeThought("A", "AB")).toBe("AB")
  expect(mergeThought("AB", "A")).toBe("AB")
  expect(mergeThought("A", "B")).toBe("A\n\nB")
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
    if (u.includes("listAvailableAgentViews")) return Response.json({ agentViews: [{ name: "projects/123456789012/locations/global/collections/default_collection/engines/global-gemini-enterprise/assistants/default_assistant/agents/i8ljmy4a-213537258180976902504" }] })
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
  const r = await enterpriseChat("What is 2+2? Answer with just the number.", { cookies: COOKIES, project: "123456789012", model: "gemini-4-neon", onUpdate: (u) => updates.push(u), fetchImpl })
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
  expect(archive.url).toContain("tasks/6904745361592185287")
  expect(JSON.parse(archive.init.body)).toEqual({ name: "projects/123456789012/locations/global/agents/i8ljmy4a-213537258180976902504/tasks/6904745361592185287", labels: { archived: "true" } })
})

const AGENT_VIEWS = { agentViews: [{ name: "projects/123456789012/locations/global/collections/default_collection/engines/global-gemini-enterprise/assistants/default_assistant/agents/i8ljmy4a-213537258180976902504" }] }

test("a 401 is surfaced as a signed-out error with signIn so the app can ask to log in again", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("listAvailableAgentViews")) return Response.json(AGENT_VIEWS)
    return new Response("no", { status: 401 })
  }
  let err
  try { await enterpriseChat("hi", { cookies: COOKIES, project: "123456789012", fetchImpl }) } catch (e) { err = e }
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
  const r = await enterpriseChat("hi", { cookies: COOKIES, project: "123456789012", fetchImpl })
  expect(r.text).toBe("4")
  expect(calls.filter((c) => c.init.body === "count=0").length).toBe(2)
})

test("webChannelError reads a __sm__ error payload and ignores normal frames", () => {
  const w = webChannelError({ __sm__: { status: [[{ error: { code: 429, message: "Too many requests" } }]] } })
  expect(w).toEqual({ code: 429, message: "Too many requests" })
  expect(webChannelError(["noop"])).toBe(null)
  expect(webChannelError({ other: 1 })).toBe(null)
})

// The server closes a long poll after about a minute while the task keeps running: the next poll
// carries the rest of the answer, so closing early must not end the turn.
test("a long poll that closes before the task settles is opened again", async () => {
  const enc = new TextEncoder()
  let polls = 0
  const fetchImpl = async (url, init = {}) => {
    const u = String(url)
    if (u.includes("listAvailableAgentViews")) return Response.json(AGENT_VIEWS)
    if (init.method === "POST" && init.body === "count=0") return new Response(frame([0, ["c", "SID123", "", 8, 15, 30000]]), { headers: { "x-http-session-id": "GSES1" } })
    if (init.method === "POST" && String(init.body).includes("req0___data__")) return new Response("[0,0,7]")
    if (init.method === "POST" && u.includes("TYPE=terminate")) return new Response("")
    if (init.method === "PATCH") return new Response("{}")
    if (init.method === "GET" && u.includes("RID=rpc")) {
      polls += 1
      const text = polls === 1 ? frame([1, ["noop"]]) : frame([2, [T6]]) + frame([3, [T7]])
      const bytes = enc.encode(text)
      return new Response(new ReadableStream({ start(c) { c.enqueue(bytes); c.close() } }))
    }
    throw new Error("unexpected fetch " + u)
  }
  const r = await enterpriseChat("What is 2+2?", { cookies: COOKIES, project: "123456789012", fetchImpl, scope: null })
  expect(r.text).toBe("4")
  expect(polls).toBe(2)
})

// An over-long request ends with the server writing a transport error where the answer goes;
// handing that back as the answer is what made an oversized turn look like a model reply.
test("an answer the server ended with a transport error is not handed back as text", () => {
  expect(serverAborted("Error: Agent execution terminated due to error.")).toBe(true)
  expect(serverAborted("  Error: Agent execution terminated")).toBe(true)
  expect(serverAborted("The answer is 4")).toBe(false)
  expect(serverAborted("")).toBe(false)
})

test("an attachment is uploaded into a host task and named in the chat prompt", async () => {
  const enc = new TextEncoder()
  const calls = []
  let polls = 0
  let chatProto = null
  const hostTask = AGENT + "/tasks/6904745361592185287"
  const fetchImpl = async (url, init = {}) => {
    const u = String(url)
    calls.push({ url: u, init })
    if (u.includes("listAvailableAgentViews")) return Response.json(AGENT_VIEWS)
    if (u.includes(":upload") && init.method === "POST") return new Response("{}", { headers: { "x-goog-upload-url": "https://aiplatform.clients6.google.com/session?upload_id=abc&upload_protocol=resumable" } })
    if (u.startsWith("https://aiplatform.clients6.google.com/session")) return new Response("")
    if (init.method === "POST" && init.body === "count=0") return new Response(frame([0, ["c", "SID123", "", 8, 15, 30000]]), { headers: { "x-http-session-id": "GSES1" } })
    if (init.method === "POST" && String(init.body).includes("req0___data__")) { chatProto = Buffer.from(new URLSearchParams(init.body).get("req0___data__"), "base64"); return new Response("[0,0,7]") }
    if (init.method === "POST" && u.includes("TYPE=terminate")) return new Response("")
    if (init.method === "PATCH") return new Response("{}")
    if (init.method === "GET" && u.includes("RID=rpc")) {
      polls += 1
      const text = polls === 1 ? frame([1, [TASKN]]) : frame([1, [T6]]) + frame([2, [T7]])
      const bytes = enc.encode(text)
      return new Response(new ReadableStream({ start(c) { c.enqueue(bytes); c.close() } }))
    }
    throw new Error("unexpected fetch " + u)
  }
  const file = { name: "red.png", mime: "image/png", bytes: Buffer.from("89504e470d0a1a0a", "hex") }
  const r = await enterpriseChat("What colour is this image?", { cookies: COOKIES, project: "123456789012", fetchImpl, scope: null, files: [file] })
  expect(r.text).toBe("4")
  const start = calls.find((c) => c.url.includes(":upload") && c.init.method === "POST")
  expect(start.url).toContain(hostTask + ":upload")
  expect(start.init.headers["x-goog-upload-protocol"]).toBe("resumable")
  expect(start.init.headers["x-goog-upload-command"]).toBe("start")
  expect(start.init.headers["x-goog-upload-header-content-type"]).toBe("image/png")
  expect(JSON.parse(start.init.body)).toEqual({ path: "/workspace/userdata/red.png" })
  const put = calls.find((c) => c.init.method === "PUT")
  expect(put.url).toContain("upload_id=abc")
  expect(put.init.headers["x-goog-upload-command"]).toBe("upload, finalize")
  expect(Buffer.from(put.init.body).toString("hex")).toBe("89504e470d0a1a0a")
  expect(chatProto.toString("latin1")).toContain("[Task file: /workspace/userdata/red.png]")
  // The task that only held the file is archived like the chat's own.
  const archived = calls.filter((c) => c.init.method === "PATCH").map((c) => c.url)
  expect(archived.some((u) => u.includes(hostTask))).toBe(true)
})

test("enterpriseUpload validates the task and file name", async () => {
  expect(safeFileName("../../etc/pa ss wd.png")).toBe("pa_ss_wd.png")
  expect(safeFileName("")).toBe("file")
  await expect(enterpriseUpload({ cookies: COOKIES, taskName: "not-a-task", name: "a.png", bytes: Buffer.from("x") })).rejects.toMatchObject({ code: "gemini_enterprise_upload" })
  await expect(enterpriseUpload({ cookies: COOKIES, taskName: AGENT + "/tasks/2", name: "a.png", bytes: Buffer.alloc(0) })).rejects.toMatchObject({ code: "gemini_enterprise_upload" })
})

// serve answers one chat; poll(n, url) gives the n-th long poll, as text or a Response.
const serve = (poll, seen = []) => {
  let polls = 0
  return async (url, init = {}) => {
    const u = String(url)
    seen.push({ url: u, init })
    if (u.includes("listAvailableAgentViews")) return Response.json(AGENT_VIEWS)
    if (init.method === "POST" && init.body === "count=0") return new Response(frame([0, ["c", "SID123", "", 8, 15, 30000]]), { headers: { "x-http-session-id": "GSES1" } })
    if (init.method === "POST" && String(init.body).includes("req0___data__")) return new Response("[0,0,7]")
    if (init.method === "POST" && u.includes("TYPE=terminate")) return new Response("")
    if (init.method === "PATCH") return new Response("{}")
    if (init.method === "GET" && u.includes("RID=rpc")) { const got = await poll(++polls, u); return got instanceof Response ? got : new Response(got) }
    throw new Error("unexpected fetch " + u)
  }
}
// answerFrame is T6 (an answer of one character, "4") with other words in it.
const varint = (n) => { const out = []; while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128) } out.push(n); return Buffer.from(out) }
const answerFrame = (text) => {
  const swap = (buf) => Buffer.concat(fields(buf).map((f) => {
    if (f.w !== 2) return Buffer.concat([varint(f.f * 8 + f.w), f.w === 0 ? varint(Number(f.v ?? f.n ?? f.b)) : Buffer.from(f.b)])
    let b = Buffer.from(f.b)
    if (b.equals(Buffer.from([0x1a, 0x01, 0x34]))) b = Buffer.concat([Buffer.from([0x1a]), varint(Buffer.byteLength(text)), Buffer.from(text)])
    else if (b.includes(Buffer.from([0x1a, 0x01, 0x34]))) b = swap(b)
    return Buffer.concat([varint(f.f * 8 + 2), varint(b.length), b])
  }))
  return swap(Buffer.from(T6, "base64")).toString("base64")
}
const CHAT = { cookies: COOKIES, project: "123456789012", scope: null }

test("answerFrame, the helper, says what it was given", () => {
  expect(parseStream(Buffer.from(answerFrame("hello there"), "base64"))).toMatchObject({ text: "hello there", role: "model", isNarration: false })
})

test("a new poll says what was read, and what the server sends again is not added twice", async () => {
  const seen = []
  const one = frame([1, ["noop"]]), two = frame([2, [answerFrame("Hello ")]]), three = frame([3, [answerFrame("world")]])
  const fetchImpl = serve((n) => n === 1 ? one + two + three.slice(0, 20) : two + three + frame([4, [T7]]), seen)
  const r = await enterpriseChat("hi", { ...CHAT, fetchImpl })
  expect(r.text).toBe("Hello world")
  const aids = seen.filter((c) => c.url.includes("RID=rpc")).map((c) => new URL(c.url).searchParams.get("AID"))
  expect(aids).toEqual(["0", "2"])
})

test("a running task is not given up because one new poll was refused", async () => {
  const r = await enterpriseChat("hi", { ...CHAT, fetchImpl: serve((n) => n === 1 ? frame([1, [answerFrame("Hello ")]]) : n === 2 ? new Response("busy", { status: 503 }) : frame([2, [answerFrame("world")]]) + frame([3, [T7]])) })
  expect(r.text).toBe("Hello world")
})

test("the server's own error is never shown as the start of an answer", async () => {
  const shown = []
  const parts = ["Error: ", "Agent execution terminated", " due to error."]
  const fetchImpl = serve(() => parts.map((t, i) => frame([i + 1, [answerFrame(t)]])).join("") + frame([9, [T7]]))
  await expect(enterpriseChat("hi", { ...CHAT, fetchImpl, onUpdate: (u) => shown.push(u.text) })).rejects.toMatchObject({ code: "context_length_exceeded", status: 413 })
  expect(shown.join("")).toBe("")
  // An answer that only begins like it is shown as soon as it differs.
  const said = []
  const ok = await enterpriseChat("hi", { ...CHAT, fetchImpl: serve(() => frame([1, [answerFrame("Error: ")]]) + frame([2, [answerFrame("404 means not found")]]) + frame([3, [T7]])), onUpdate: (u) => said.push(u.text) })
  expect(ok.text).toBe("Error: 404 means not found")
  expect(said.at(-1)).toBe("Error: 404 means not found")
  expect(mayBeAborted("")).toBe(false)
  expect(mayBeAborted("Err")).toBe(true)
  expect(mayBeAborted("Errors happen")).toBe(false)
})

test("a prompt past the web app's own cap still goes to a Workspace agent, up to 1.5M characters", async () => {
  const answer = () => frame([1, [T6]]) + frame([2, [T7]])
  expect(ENTERPRISE_MAX_PROMPT).toBe(1_500_000)
  expect((await enterpriseChat("x".repeat(600_001), { ...CHAT, fetchImpl: serve(answer) })).text).toBe("4")
  await expect(enterpriseChat("x".repeat(1_500_001), { ...CHAT, fetchImpl: async () => { throw new Error("must not be sent") } })).rejects.toMatchObject({ code: "context_length_exceeded", status: 413 })
})

test("the account's cookies go to no upload address but Google's", async () => {
  const task = { cookies: COOKIES, taskName: AGENT + "/tasks/2", name: "a.png", bytes: Buffer.from("x") }
  for (const to of ["https://upload.example/s", "http://storage.googleapis.com/s", "https://evilgoogle.com/s", "https://google.com.evil.example/s"]) {
    const asked = []
    await expect(enterpriseUpload({ ...task, fetchImpl: async (url) => { asked.push(String(url)); return new Response("{}", { headers: { "x-goog-upload-url": to } }) } })).rejects.toMatchObject({ code: "gemini_enterprise_upload" })
    expect(asked.length).toBe(1)
  }
})
