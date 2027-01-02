// A China build account signed in on Linux goes as the CLI its maker ships
// there, from the sign-in to every chat (plugins#3155, issenn); one signed
// in before, WorkBuddy AI, and a Mac or Windows go as the desktop app.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { WorkBuddyAIAuthPlugin, WorkBuddyAuthPlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
beforeEach(() => { _internal.HOST.os = "linux" })
afterEach(() => {
  globalThis.fetch = real
  _internal.HOST.os = ""
  delete process.env.WORKBUDDY_CLIENT
  _internal.refusedRefresh.clear()
  _internal.unsure.clear()
})

const UA = "CLI/2.191.3 CodeBuddy/2.191.3"
const ok = (data) => Response.json({ code: 0, msg: "OK", data })
const serve = (chat = () => new Response("data: [DONE]\n\n")) => {
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    calls.push({ path: url.pathname, search: url.search, headers: new Headers(init.headers ?? input.headers) })
    if (url.pathname === "/v2/plugin/auth/state") return ok({ state: "s", authUrl: "https://copilot.tencent.com/login?state=s" })
    if (url.pathname === "/v2/plugin/auth/token") return ok({ accessToken: "a", refreshToken: "r", expiresIn: 3600 })
    if (url.pathname === "/v2/plugin/login/account") return ok({ uid: "u", nickname: "me" })
    if (url.pathname === "/v2/plugin/auth/token/refresh") return ok({ accessToken: "a2", refreshToken: "r2", expiresIn: 3600 })
    if (url.pathname === "/v2/plugin/accounts") return ok({ accounts: [] })
    if (url.pathname.endsWith("/chat/completions")) return chat()
    return ok({})
  }
  return calls
}
const at = (calls, path) => calls.find((c) => c.path.endsWith(path))
const signIn = async (id = "workbuddy") => {
  const calls = serve()
  const flow = await _internal.browserSignIn(_internal.SITES[id])
  return { calls, url: new URL(flow.url), got: await flow.callback() }
}
const chat = async (auth, plugin = WorkBuddyAuthPlugin, host = "copilot.tencent.com") => {
  const calls = serve()
  const hooks = await plugin({ client: { auth: { set: async () => {} } } })
  const opts = await hooks.auth.loader(async () => auth)
  const res = await opts.fetch(`https://${host}/v2/chat/completions`, {
    method: "POST", headers: { "x-session-id": "ses_1" }, body: JSON.stringify({ model: "m", stream: true, messages: [{ role: "user", content: "hi" }] }) })
  await res.text()
  return calls
}
const account = (more = {}) => ({ type: "oauth", access: "a", refresh: "r", expires: Date.now() + 3600_000, uid: "u", ...more })
const CLI_ONLY = ["x-client-version", "x-client-platform", "x-client-product", "x-agent-core", "x-feature-module", "x-root-request-id"]

test("a sign-in on Linux is the CLI's at every step, and the account says so", async () => {
  const { calls, url, got } = await signIn()
  expect(got.type).toBe("success")
  expect(got.as).toBe("cli")
  const state = at(calls, "/auth/state")
  expect(state.search).toBe("?platform=CLI")
  for (const path of ["/auth/state", "/auth/token", "/login/account"]) {
    const h = at(calls, path).headers
    expect([path, h.get("user-agent"), h.get("x-product")]).toEqual([path, UA, "SaaS"])
    expect(h.get("x-request-id")).toMatch(/^[0-9a-f]{32}$/)
    expect(h.get("x-no-department-info")).toBe("true")
  }
  expect([state.headers.get("x-client-version"), state.headers.get("x-client-platform"), state.headers.get("x-client-product")])
    .toEqual(["2.191.3", "linux", "CodeBuddy"])
  expect(at(calls, "/auth/token").headers.get("x-no-authorization")).toBe("true")
  expect([url.searchParams.get("version"), url.searchParams.has("loginSessionId")]).toEqual(["2.191.3", false])
})

test("the device id is made up, the same each time, and neither the computer's name nor a device token goes out", async () => {
  const { calls } = await signIn()
  const h = at(calls, "/auth/state").headers
  expect(h.get("x-device-id")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(h.get("x-channel-device-id")).toBe(h.get("x-device-id"))
  expect(_internal.deviceID()).toBe(h.get("x-device-id"))
  for (const c of calls) {
    expect([c.path, c.headers.has("x-device-name"), c.headers.has("x-device-token")]).toEqual([c.path, false, false])
    if (c !== at(calls, "/auth/state")) expect([c.path, c.headers.has("x-device-id")]).toEqual([c.path, false])
  }
})

test("its chats go as the CLI too, and nothing is reported in the desktop's name", async () => {
  const calls = await chat(account({ as: "cli" }))
  const h = at(calls, "/chat/completions").headers
  expect(Object.fromEntries(["user-agent", "x-ide-type", "x-ide-name", "x-ide-version", "x-agent-runtime", "x-agent-core", "x-feature-module",
    "x-client-version", "x-client-platform", "x-client-product", "x-agent-type", "x-agent-intent", "x-agent-purpose", "x-private-data"].map((k) => [k, h.get(k)]))).toEqual({
    "user-agent": UA, "x-ide-type": "CLI", "x-ide-name": "CLI", "x-ide-version": "2.191.3", "x-agent-runtime": "other",
    "x-agent-core": "agent-cli", "x-feature-module": "cli_local", "x-client-version": "2.191.3", "x-client-platform": "linux",
    "x-client-product": "CodeBuddy", "x-agent-type": "main", "x-agent-intent": "craft", "x-agent-purpose": "conversation", "x-private-data": "true",
  })
  expect(h.get("x-root-request-id")).toMatch(/^[0-9a-f]{32}$/)
  expect(h.get("x-root-request-id")).toBe(h.get("x-conversation-request-id"))
  await new Promise((r) => setTimeout(r, 50))
  expect(calls.filter((c) => c.path === "/v2/report")).toEqual([])
})

test("its token is renewed as the CLI, and the renewed account stays it", async () => {
  const calls = serve()
  const saved = []
  const a = await _internal.fresh(_internal.SITES.workbuddy, { auth: { set: async (x) => void saved.push(x) } }, account({ as: "cli", expires: 1 }))
  const h = at(calls, "/auth/token/refresh").headers
  expect([h.get("user-agent"), h.get("x-product"), h.get("x-auth-refresh-source"), h.get("x-refresh-token")]).toEqual([UA, "SaaS", "plugin", "r"])
  expect([a.access, a.as]).toEqual(["a2", "cli"])
})

test("an account signed in before, or as the desktop app, stays the desktop app on Linux", async () => {
  for (const as of [undefined, "desktop"]) {
    const h = at(await chat(account(as ? { as } : {})), "/chat/completions").headers
    expect(h.get("user-agent")).toStartWith("WorkBuddy/")
    expect([h.get("x-ide-name"), h.get("x-agent-runtime")]).toEqual(["WorkBuddy", "local-agent"])
    expect(CLI_ONLY.filter((k) => h.has(k))).toEqual([])
  }
})

test("WORKBUDDY_CLIENT=desktop signs in as the desktop app on Linux", async () => {
  process.env.WORKBUDDY_CLIENT = " Desktop "
  const { calls, url, got } = await signIn()
  expect(at(calls, "/auth/state").search).toBe("?platform=workbuddy")
  expect(at(calls, "/auth/state").headers.get("user-agent")).toStartWith("WorkBuddy/")
  expect([got.as, url.searchParams.has("loginSessionId")]).toEqual(["desktop", true])
})

test("a Mac, Windows and WorkBuddy AI sign in and chat as the desktop app", async () => {
  for (const os of ["darwin", "win32"]) {
    _internal.HOST.os = os
    const { calls, got } = await signIn()
    expect([os, at(calls, "/auth/state").search, got.as]).toEqual([os, "?platform=workbuddy", undefined])
    // an account made on Linux and carried here goes as what runs here
    expect(at(await chat(account({ as: "cli" })), "/chat/completions").headers.get("user-agent")).toStartWith("WorkBuddy/")
  }
  _internal.HOST.os = "linux"
  const { calls, got } = await signIn("workbuddy-ai")
  expect(at(calls, "/auth/state").search).not.toBe("?platform=CLI")
  expect(got.as).toBeUndefined()
  const h = at(await chat(account({ as: "cli" }), WorkBuddyAIAuthPlugin, "www.workbuddy.ai"), "/chat/completions").headers
  expect(h.get("user-agent")).toStartWith("WorkBuddy/")
  expect(CLI_ONLY.filter((k) => h.has(k))).toEqual([])
})
