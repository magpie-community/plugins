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
  await expect(enterprisePage("x".repeat(1_500_001), { account: ACCOUNT, profile: "/root/p", launch: () => { throw new Error("must not launch") } })).rejects.toMatchObject({ code: "context_length_exceeded" })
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
