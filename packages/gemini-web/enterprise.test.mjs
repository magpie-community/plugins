import { test, expect } from "bun:test"
import { Session, MODELS } from "./gemini.mjs"
import { enterprisePage } from "./enterprise-page.mjs"
import { _internal as I, cookiesOf } from "./index.mjs"

const COOKIES = { "__Secure-1PSID": "psid", "__Secure-1PSIDTS": "ts1", NID: "nid" }
const ACCOUNT = "yybemybest1314520@nthlan.com"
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
  expect(g.calls[1]).toMatchObject({ host: "enterprise.gemini.google.com", path: "/", redirect: "follow" })
  expect(g.calls.filter((c) => c.host === "gemini.google.com" && c.path === "/app").length).toBe(1)
  expect(await s.isEnterprise()).toBe(true)
})

test("an enterprise account lists only gemini-auto and never calls the consumer batchexecute", async () => {
  const g = enterpriseFetch()
  const s = new Session({ cookies: COOKIES, fetchImpl: g })
  expect(Object.keys(await s.models())).toEqual(["gemini-auto"])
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

test("provider.models returns gemini-auto for an enterprise auth", async () => {
  const g = enterpriseFetch()
  const p = I.createPlugin({ fetchImpl: g, browser: { profileRoot: () => "/root", signIn: async () => null, renew: async () => null } })
  const out = await p.provider.models(undefined, { auth: { access: JSON.stringify({ cookies: COOKIES }), refresh: "/root/p", accountId: ACCOUNT } })
  expect(Object.keys(out)).toEqual(["gemini-auto"])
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
