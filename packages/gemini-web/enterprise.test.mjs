import { test, expect } from "bun:test"
import { Session, MODELS, pageTokens } from "./gemini.mjs"
import { enterpriseModels, enterprisePage } from "./enterprise-page.mjs"
import { _internal as I, cookiesOf } from "./index.mjs"

const COOKIES = { "__Secure-1PSID": "psid", "__Secure-1PSIDTS": "ts1", NID: "nid" }
const ACCOUNT = "someone@workspace.example"
// the page Google sends a Workspace account to (fields carrying the page tokens)
const ENTERPRISE_PAGE =
  '<html><script>WIZ_global_data = {"SNlM0e":"entToken","cfb2h":"boq_cloud-ai-geminienterprise-ui_20261217.18","FdrFJe":"-4096","oPEP7c":"' + ACCOUNT + '"};</script></html>'

function enterpriseFetch({ page = ENTERPRISE_PAGE } = {}) {
  const calls = []
  const f = async (url, init = {}) => {
    const u = new URL(String(url))
    calls.push({ host: u.hostname, path: u.pathname, redirect: init.redirect })
    if (u.hostname === "gemini.google.com" && u.pathname === "/app")
      return new Response(null, { status: 302, headers: { location: "https://enterprise.gemini.google.com" } })
    if (u.hostname === "enterprise.gemini.google.com" && u.pathname === "/") return new Response(page, { status: 200 })
    return new Response("?", { status: 404 })
  }
  f.calls = calls
  return f
}

test("a Workspace account's /app redirect is followed to enterprise.gemini.google.com for its tokens", async () => {
  const g = enterpriseFetch()
  const s = new Session({ cookies: COOKIES, fetchImpl: g })
  const t = await s.page()
  expect(t).toMatchObject({ at: "entToken", bl: "boq_cloud-ai-geminienterprise-ui_20261217.18", email: ACCOUNT })
  expect(g.calls[1]).toMatchObject({ host: "enterprise.gemini.google.com", path: "/", redirect: "manual" })
  expect(g.calls.filter((c) => c.host === "gemini.google.com" && c.path === "/app").length).toBe(1)
  expect(await s.isEnterprise()).toBe(true)
})

test("an expired Workspace session's Enterprise redirect becomes moved and does not mark the account enterprise", async () => {
  const g = async (url) => {
    const u = new URL(String(url))
    if (u.pathname === "/app") return new Response(null, { status: 302, headers: { location: "https://enterprise.gemini.google.com" } })
    if (u.hostname === "enterprise.gemini.google.com") return new Response(null, { status: 302, headers: { location: "https://accounts.google.com/ServiceLogin?continue=https://enterprise.gemini.google.com/" } })
    return new Response("?", { status: 404 })
  }
  const s = new Session({ cookies: COOKIES, fetchImpl: g })
  const t = await s.page()
  expect(t.at).toBe("")
  expect(t.moved).toContain("accounts.google.com/ServiceLogin")
  expect(s.ent).toBe(false)
})

test("a Workspace /sorry/ redirect is a blocked error rather than a silent fall-through", async () => {
  const g = async (url) => {
    const u = new URL(String(url))
    if (u.pathname === "/app") return new Response(null, { status: 302, headers: { location: "https://enterprise.gemini.google.com" } })
    if (u.hostname === "enterprise.gemini.google.com") return new Response(null, { status: 302, headers: { location: "https://www.google.com/sorry/index?continue=https://enterprise.gemini.google.com/" } })
    return new Response("?", { status: 404 })
  }
  const s = new Session({ cookies: COOKIES, fetchImpl: g })
  let err
  try { await s.page() } catch (e) { err = e }
  expect(err?.code).toBe("gemini_blocked")
})

test("an enterprise account's model list is read from its Enterprise picker, not from otAQ7b", async () => {
  const g = enterpriseFetch()
  const seen = []
  const workspace = {
    models: async (options) => { seen.push(options); return { "gemini-auto": { name: "Auto" }, "gemini-helium": { name: "Helium" } } },
    page: async () => { throw new Error("not called") },
  }
  const p = I.createPlugin({ fetchImpl: g, browser: { profileRoot: () => "/root", signIn: async () => null, renew: async () => null }, workspace })
  const out = await p.provider.models(undefined, { auth: { access: JSON.stringify({ cookies: COOKIES }), refresh: "/root/p", accountId: ACCOUNT } })
  expect(Object.keys(out)).toEqual(["gemini-auto", "gemini-helium"])
  expect(out["gemini-helium"].name).toBe("Helium")
  expect(seen[0]).toMatchObject({ account: ACCOUNT, profile: "/root/p" })
  expect(g.calls.some((c) => c.path.endsWith("/batchexecute") || c.path.endsWith("/StreamGenerate"))).toBe(false)
})

test("a consumer account is not affected by the enterprise path", async () => {
  const g = async (url) => {
    const u = new URL(String(url))
    if (u.pathname === "/app") return new Response('<html>{"SNlM0e":"at","cfb2h":"bl","FdrFJe":"-1","oPEP7c":"someone@example.com"}</html>', { status: 200 })
    return new Response("?", { status: 404 })
  }
  const s = new Session({ cookies: COOKIES, fetchImpl: g })
  const t = await s.page()
  expect(t.email).toBe("someone@example.com")
  expect(s.ent).toBe(false)
})

test("the sign-in method succeeds for an enterprise account and names it by its Workspace email", async () => {
  const g = enterpriseFetch()
  const signedIn = async (_p, { ready }) => {
    const t = await ready({ ...COOKIES })
    return t ? { cookies: { ...COOKIES }, ready: t } : { state: "refused", error: "" }
  }
  const browser = { profileRoot: () => "/root", signIn: signedIn, renew: async () => null }
  const p = I.createPlugin({ fetchImpl: g, browser })
  const ok = await (await p.auth.methods[0].authorize()).callback()
  expect(ok).toMatchObject({ type: "success", accountId: ACCOUNT })
  expect(cookiesOf(ok)).toEqual(COOKIES)
})

test("enterpriseModels reads the picker menu and names each model by its own id", async () => {
  const events = []
  const page = {
    async goto(url) { events.push("goto") },
    async evaluate(fn) {
      if (fn.name === "openModelMenu") return true
      if (fn.name === "modelItems") return [
        { id: "Auto", label: "Auto", checked: true },
        { id: "gemini-helium", label: "Gemini Helium", checked: false },
        { id: "gemini-4-neon", label: "Gemini Neon", checked: false },
        { id: "gemini-4-hydrogen-fast", label: "Gemini Hydrogen", checked: false },
        { id: "gemini-4-carbon", label: "Gemini Carbon", checked: false },
      ]
      throw new Error("unexpected evaluate " + fn.name)
    },
    async send() {},
    async close() { events.push("page closed") },
  }
  const launch = async () => ({ newPage: async () => page, close: async () => { events.push("browser closed") } })
  const table = await enterpriseModels({ account: ACCOUNT, profile: "/root/p", browser: "/opt/chrome", launch, wait: async () => {} })
  expect(Object.keys(table)).toEqual(["gemini-auto", "gemini-helium", "gemini-4-neon", "gemini-4-hydrogen-fast", "gemini-4-carbon"])
  expect(table["gemini-helium"].name).toBe("Helium")
  expect(table["gemini-auto"].name).toBe("Auto")
  expect(events).toContain("page closed")
})

test("enterprisePage picks the requested model in the Enterprise picker before sending", async () => {
  const prompt = "hi"
  const events = []
  let chosen = null, polls = 0
  const page = {
    async goto() { events.push("goto") },
    async evaluate(fn, arg) {
      switch (fn.name) {
        case "focusComposer": return true
        case "openModelMenu": events.push("open menu"); return true
        case "modelItems": return [{ id: "Auto", label: "Auto", checked: false }, { id: "gemini-4-hydrogen-fast", label: "Gemini Hydrogen", checked: true }]
        case "chooseModel": chosen = arg; events.push("choose " + arg); return "Gemini Hydrogen"
        case "modelButton": return "Switch model: Gemini Hydrogen"
        case "composerState": return events.some((e) => e.startsWith("insert ")) ? { present: true, length: prompt.length, head: prompt } : { present: true, length: 0, head: "" }
        case "turns": return 1
        case "answer": polls++; return { text: "4", busy: false, thinking: false }
        default: throw new Error("unexpected evaluate " + fn.name)
      }
    },
    async send(method, params) { if (method === "Input.insertText") events.push("insert " + params.text) },
    async close() {},
  }
  const launch = async () => ({ newPage: async () => page, close: async () => {} })
  const result = await enterprisePage(prompt, { account: ACCOUNT, profile: "/root/p", browser: "/opt/chrome", model: "gemini-4-hydrogen-fast", launch, wait: async () => {} })
  expect(result.text).toBe("4")
  expect(chosen).toBe("gemini-4-hydrogen-fast")
  expect(events.indexOf("choose gemini-4-hydrogen-fast")).toBeLessThan(events.findIndex((e) => e.startsWith("insert ")))
})

test("enterprisePage: types the prompt into the composer, sends it and reads the streamed answer", async () => {
  const prompt = "What is 2+2? Answer with just the number."
  const events = []
  let polls = 0
  let sent = false
  const page = {
    async goto(url) { events.push("goto " + url) },
    async evaluate(fn) {
      if (fn.name === "focusComposer") return true
      if (fn.name === "composerState") return events.some((e) => e.startsWith("insert ")) ? { present: true, length: prompt.length, head: prompt.slice(0, 60) } : { present: true, length: 0, head: "" }
      if (fn.name === "turns") return sent ? 1 : 0
      if (fn.name === "submit") { sent = true; events.push("submit"); return true }
      if (fn.name === "answer") { polls++; return polls < 2 ? { text: "", busy: true, thinking: false } : polls < 3 ? { text: "Working through that problem...", busy: true, thinking: true } : { text: "4", busy: false, thinking: false } }
      throw new Error("unexpected evaluate " + fn.name)
    },
    async send(method, params) { if (method === "Input.insertText") { events.push("insert " + params.text); } },
    async close() { events.push("page closed") },
  }
  const launch = async (options) => { events.push("launch " + options.profile); return { newPage: async () => page, close: async () => { events.push("browser closed") } } }
  const updates = []
  const result = await enterprisePage(prompt, { account: ACCOUNT, profile: "/root/p", browser: "/opt/chrome", launch, wait: async () => {}, onUpdate: (u) => updates.push(u.text) })
  expect(result).toEqual({ text: "4", reasoning: "" })
  expect(events).toEqual(["launch /root/p", "goto https://enterprise.gemini.google.com/", "insert " + prompt, "submit", "page closed", "browser closed"])
  expect(updates).toContain("4")
  expect(updates.some((u) => u.includes("Working through"))).toBe(false)
})

test("enterprisePage refuses missing identity and oversized prompts before launching anything", async () => {
  await expect(enterprisePage("ping", { profile: "/root/p", launch: () => { throw new Error("must not launch") } })).rejects.toThrow("identity")
  await expect(enterprisePage("x".repeat(600_001), { account: ACCOUNT, profile: "/root/p", launch: () => { throw new Error("must not launch") } })).rejects.toMatchObject({ code: "context_length_exceeded" })
})

test("an Enterprise page's HTML yields the projectNumber and the resolvedModels list without a browser", () => {
  const data = {
    engineResourceDetails: { projectNumber: "123456789012" },
    modelConfigInfo: {
      resolvedModels: [
        { displayName: "Auto", label: "Auto" },
        { modelId: "gemini-helium", displayName: "Gemini Helium", label: "Helium" },
        { modelId: "gemini-4-neon", displayName: "Gemini Neon", label: "Neon" },
        { modelId: "gemini-4-hydrogen-fast", displayName: "Gemini Hydrogen", label: "Hydrogen" },
        { modelId: "gemini-4-carbon", displayName: "Gemini Carbon", label: "Carbon" },
      ],
    },
  }
  const html = "<html>WIZ_global_data = " + JSON.stringify(data).replaceAll('"', '\\"').replaceAll(",", ",\\n") + "</html>"
  const t = pageTokens(html)
  expect(t.project).toBe("123456789012")
  expect(Object.keys(t.models)).toEqual(["gemini-auto", "gemini-helium", "gemini-4-neon", "gemini-4-hydrogen-fast", "gemini-4-carbon"])
  expect(t.models["gemini-helium"].name).toBe("Helium")
  expect(t.models["gemini-auto"].name).toBe("Auto")
})

const PNG = "data:image/png;base64,iVBORw0KGgo="
const JPG = "data:image/jpeg;base64,/9j/4AAQ"
const image = (url, name) => ({ type: "image_url", image_url: { url }, ...(name ? { name } : {}) })
// client asks a Workspace account's plugin; chat stands for the agent and gets what would be sent.
async function client(chat, options = {}, page) {
  const p = I.createPlugin({
    fetchImpl: enterpriseFetch({ page }), browser: { profileRoot: () => "/root", signIn: async () => null, renew: async () => null },
    workspace: { models: async () => ({ "gemini-auto": { name: "Auto" }, "gemini-neon": { name: "Neon" } }), chat }, ...options,
  })
  const auth = { access: JSON.stringify({ cookies: COOKIES }), refresh: "/root/p", accountId: ACCOUNT }
  const l = await p.auth.loader(async () => auth)
  const ask = (body) => l.fetch(l.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "gemini-auto", ...body }) })
  return { ask, models: () => p.provider.models(undefined, { auth }) }
}

test("a Workspace account's models take images and its measured limits, a consumer account's keep theirs", async () => {
  const mine = await (await client()).models()
  expect(mine["gemini-auto"]).toMatchObject({ attachment: true, modalities: { input: ["text", "image", "pdf"], output: ["text"] }, limit: { context: 262_144, output: 40_000 } })
  // 4 Neon through a browser's page is typed there as text.
  const byPage = await (await client(undefined, { neonCdpURL: "http://127.0.0.1:9223" })).models()
  expect(byPage["gemini-neon"]).toMatchObject({ attachment: false, limit: { context: 128_000, output: 32_768 } })
  expect(byPage["gemini-auto"].attachment).toBe(true)
  const others = I.models({ "gemini-auto": { name: "Auto" } })
  expect(others["gemini-auto"]).toEqual({ name: "Auto", limit: { context: 128_000, output: 32_768 }, tool_call: true, reasoning: false, attachment: false, modalities: { input: ["text"], output: ["text"] } })
})

test("a conversation's images go along once each and are named where they stood", async () => {
  const asked = []
  const { ask } = await client(async (text, o) => { asked.push({ text, files: o.files }); return { text: "Coral", reasoning: "" } })
  const r = await ask({ messages: [
    { role: "user", content: [{ type: "text", text: "first" }, image(PNG, "image.png")] },
    { role: "assistant", content: "seen" },
    { role: "user", content: [{ type: "text", text: "second" }, image(JPG, "image.png"), image(PNG, "image.png")] },
    { role: "user", content: [{ type: "text", text: "a link" }, image("https://example.com/a.png")] },
  ] })
  expect(r.status).toBe(200)
  expect((await r.json()).choices[0]).toMatchObject({ message: { content: "Coral" }, finish_reason: "stop" })
  const { text, files } = asked[0]
  expect(files.map((f) => f.mime)).toEqual(["image/png", "image/jpeg"])
  expect(new Set(files.map((f) => f.name)).size).toBe(2)
  const at = (s) => text.indexOf(s)
  const [png, jpg] = files.map((f) => `[Task file: /workspace/userdata/${f.name}]`)
  expect(at("first")).toBeLessThan(at(png))
  expect(at(png)).toBeLessThan(at("seen"))
  expect(at("second")).toBeLessThan(at(jpg))
  expect(text.split(png).length - 1).toBe(2)
  expect(text).toContain("Open it and look at it before you answer.")
  // A link is not the file.
  expect(text.slice(at("a link"))).toContain("[image omitted: only text reaches this model]")
})

test("a conversation without a file asks as it always did", async () => {
  const asked = []
  const { ask } = await client(async (text, o) => { asked.push({ text, files: o.files }); return { text: "hi", reasoning: "" } })
  await ask({ messages: [{ role: "user", content: "hello" }] })
  expect(asked[0].files).toEqual([])
  expect(asked[0].text).not.toContain("Task file")
})

test("an answer its deadline cut ends as length, also in the middle of a tool call", async () => {
  const tools = [{ type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
  const messages = [{ role: "user", content: "write" }]
  const cut = 'Here is the file.\n{"tool_calls": [{"name": "read", "arguments": {"path": "/a'
  let asks = 0, state = ""
  const { ask } = await client(async (_text, o) => { asks++; o.onUpdate?.({ text: state, reasoning: "" }); return { text: state, reasoning: "", partial: true } })
  for (const [said, shown] of [["Once upon a", "Once upon a"], [cut, "Here is the file."]]) {
    state = said; asks = 0
    const whole = await (await ask({ messages, tools })).json()
    expect(whole.choices[0]).toMatchObject({ finish_reason: "length", message: { content: shown } })
    expect(asks).toBe(1)
    const lines = (await (await ask({ messages, tools, stream: true })).text()).split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)))
    expect(lines.some((l) => l.error)).toBe(false)
    expect(lines.map((l) => l.choices[0]?.delta?.content ?? "").join("").trim()).toBe(shown)
    expect(lines.map((l) => l.choices[0]?.finish_reason).filter(Boolean)).toEqual(["length"])
  }
})
