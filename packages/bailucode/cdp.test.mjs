import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { browserCandidates, openBrowser } from "./browser-runtime.mjs"
import { BailucodeAuthPlugin } from "./index.mjs"

const realBrowser = test.skipIf(!process.env.BROWSER_TEST)
const browser = process.env.BROWSER_TEST === "1" ? browserCandidates()[0] : process.env.BROWSER_TEST

async function withPortal(run) {
  const dir = mkdtempSync(join(tmpdir(), "bailu-cdp-"))
  const previous = process.env.BAILUCODE_BROWSER_CDP
  let runtime, site
  try {
    const key = join(dir, "key.pem"), cert = join(dir, "cert.pem")
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=bailucode.com",
      "-addext", "subjectAltName=DNS:bailucode.com,IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" })
    const ca = readFileSync(cert)
    let login, restarted = false
    const faults = {}
    const stored = join(dir, "auth.json")
    site = Bun.serve({
      hostname: "127.0.0.1", port: 0, tls: { key: readFileSync(key), cert: ca },
      async fetch(req) {
        const path = new URL(req.url).pathname
        if (path === "/auth/login") {
          const headers = new Headers()
          headers.append("Set-Cookie", `__Host-session_token=${login}; Path=/; Secure; HttpOnly`)
          return new Response("signed in", { headers })
        }
        const cookie = req.headers.get("cookie") || ""
        const id = /__Host-session_token=([ab])(?:-renewed)?(?:;|$)/.exec(cookie)?.[1]
        if (!id) return new Response(null, { status: 401 })
        if (path === "/auth/") {
          if (restarted && !cookie.includes("-renewed")) {
            if (req.headers.get("sec-fetch-mode") !== "navigate") return new Response(null, { status: 401 })
            return new Response("renewed", { headers: { "Set-Cookie": `__Host-session_token=${id}-renewed; Path=/; Secure; HttpOnly` } })
          }
          if (faults.reject) return new Response(null, { status: 401 })
          if (faults.switchTo) writeFileSync(stored, JSON.stringify(faults.switchTo))
          const wallet = { claims: [{ id: "checkin", claimed: true }], seed: `${id}@example.com`, code: { planRemain: 8000, planQuota: 8000, addonTokens: 13500000 } }
          return new Response(`<script>var S = ${JSON.stringify(wallet)};</script>`)
        }
        if (path === "/api/api_keys" && (await req.json()).action === "get_keys") {
          if (faults.keys) return Response.json({ success: false, message: cookie }, { status: 403 })
          return Response.json({ success: true, keys: [{ api_key_full: `sk-${id}-12345678`, is_active: 1 }] })
        }
        return new Response(null, { status: 404 })
      },
    })
    const launch = async () => {
      const profile = join(dir, "chromium")
      runtime = await openBrowser({ browser, profile, headless: true, args: [
        ...process.platform === "darwin" ? ["--use-mock-keychain"] : [], "--no-proxy-server", "--ignore-certificate-errors",
        `--host-resolver-rules=MAP bailucode.com 127.0.0.1:${site.port}, MAP * ~NOTFOUND`,
      ] })
      process.env.BAILUCODE_BROWSER_CDP = "http://127.0.0.1:" + readFileSync(join(profile, "DevToolsActivePort"), "utf8").split(/\r?\n/)[0]
      await runtime.send("Storage.setCookies", { cookies: [{ url: "https://bailucode.com/", name: "__Host-session_token", value: "default", secure: true }] })
    }
    await launch()
    const restart = async () => {
      await runtime.close()
      restarted = true
      await launch()
      expect(await contexts()).toEqual([])
    }
    const save = async ({ body }) => {
      if (faults.save) return { error: new Error("storage unavailable") }
      writeFileSync(stored, JSON.stringify(body))
    }
    const plugin = () => BailucodeAuthPlugin({ client: { auth: { set: save } } }, {
      browser: "/missing/local/browser", loginTimeoutMs: 4000,
      fetch: (url, init) => fetch(new URL(new URL(url).pathname, site.url), { ...init, tls: { ca } }),
    })
    const loginResult = async (hooks, id) => {
      login = id
      const flow = await hooks.auth.methods.find(m => m.type === "oauth").authorize()
      return flow.callback()
    }
    const signIn = async (hooks, id) => {
      const result = await loginResult(hooks, id)
      expect(result).toMatchObject({ type: "success", accountId: `${id}@example.com` })
      return { ...result, type: "oauth" }
    }
    const contexts = async () => (await runtime.send("Target.getBrowserContexts")).browserContextIds.sort()
    const jar = async (browserContextId) => (await runtime.send("Storage.getCookies", { browserContextId })).cookies.map(c => c.value)
    const closeLogin = async () => {
      for (const deadline = Date.now() + 3000; Date.now() < deadline; await Bun.sleep(20)) {
        const { targetInfos } = await runtime.send("Target.getTargets")
        const target = targetInfos.find(t => t.type === "page" && t.url.startsWith("https://bailucode.com/auth/login"))
        if (target) return runtime.send("Target.closeTarget", { targetId: target.targetId })
      }
      throw new Error("Login tab did not open")
    }
    await run({ plugin, loginResult, signIn, contexts, jar, restart, stored, faults, closeLogin })
  } finally {
    if (previous === undefined) delete process.env.BAILUCODE_BROWSER_CDP
    else process.env.BAILUCODE_BROWSER_CDP = previous
    await runtime?.close()
    site?.stop(true)
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

realBrowser("CDP sign-ins keep each account's key and portal session separate from the default profile", () => withPortal(async ({ plugin, signIn, contexts, jar }) => {
  const hooks = await plugin()
  const a = await signIn(hooks, "a"), b = await signIn(hooks, "b")
  const ids = [a, b].map(account => account.metadata.browserContextId)
  expect(ids[0]).not.toBe(ids[1])
  expect(await contexts()).toEqual(ids.sort())
  for (const [id, account] of [["a", a], ["b", b]]) {
    expect(account.metadata).toEqual({ browserContextId: expect.any(String) })
    expect(await jar(account.metadata.browserContextId)).toEqual([id])
    expect((await hooks.auth.loader(async () => account)).apiKey).toBe(`sk-${id}-12345678`)
    expect((await hooks.auth.usage(async () => account)).user).toBe(`${id}@example.com`)
  }
  expect(await jar()).toEqual(["default"])
  const switched = { ...a, metadata: b.metadata }
  expect((await hooks.auth.usage(async () => switched)).error).toContain("BAILUCODE_BROWSER_CDP")
  expect((await hooks.auth.checkin(async () => switched)).outcome).toBe("failed")
  expect(await contexts()).toEqual(ids)
  delete process.env.BAILUCODE_BROWSER_CDP
  const offline = await plugin()
  expect((await offline.auth.checkin(async () => a)).outcome).toBe("failed")
  expect((await offline.auth.loader(async () => a)).apiKey).toBe("sk-a-12345678")
}), 30_000)

realBrowser("after Chromium restarts, quota and check-in restore the right sessions and keep the new IDs", () => withPortal(async ({ plugin, signIn, contexts, jar, restart, stored }) => {
  const hooks = await plugin()
  const a = await signIn(hooks, "a"), b = await signIn(hooks, "b")
  await restart()
  const { auth } = await plugin()
  const ids = []
  for (const [id, account] of [["a", a], ["b", b]]) {
    if (id === "a") expect((await auth.usage(async () => account)).user).toBe("a@example.com")
    else expect((await auth.checkin(async () => account)).outcome).toBe("done")
    const saved = JSON.parse(readFileSync(stored, "utf8"))
    expect(saved).toMatchObject({ type: "oauth", accountId: account.accountId, access: account.access })
    expect(saved.metadata).toEqual({ browserContextId: expect.any(String) })
    expect(saved.metadata.browserContextId).not.toBe(account.metadata.browserContextId)
    expect(await jar(saved.metadata.browserContextId)).toEqual([`${id}-renewed`])
    expect(saved.refresh).toContain(`${id}-renewed`)
    ids.push(saved.metadata.browserContextId)
    expect((await auth.checkin(async () => saved)).outcome).toBe("done")
    expect(await contexts()).toEqual(ids.sort())
  }
  expect(await jar()).toEqual(["default"])
}), 30_000)

realBrowser("recovery rejects another signed-in account, rejected sessions and failed saves without retaining a context", () => withPortal(async ({ plugin, signIn, contexts, jar, restart, stored, faults }) => {
  const hooks = await plugin()
  const a = await signIn(hooks, "a"), b = await signIn(hooks, "b")
  await restart()
  const { auth } = await plugin()
  const refused = async account => {
    expect((await auth.checkin(async () => account)).outcome).toBe("failed")
    expect(existsSync(stored)).toBe(false)
    expect(await contexts()).toEqual([])
    expect(await jar()).toEqual(["default"])
  }
  await refused({ ...a, refresh: b.refresh })
  await refused({ ...a, accountId: undefined })
  await refused({ ...a, metadata: {} })
  await refused({ ...a, refresh: "invalid" })
  faults.reject = true
  await refused(a)
  faults.reject = false
  faults.save = true
  await refused(a)
  expect((await auth.usage(async () => a)).error).toContain("BAILUCODE_BROWSER_CDP")
  expect(await contexts()).toEqual([])
  faults.save = false
  const [checkin, usage] = await Promise.all([auth.checkin(async () => a), auth.usage(async () => a)])
  expect(checkin.outcome).toBe("done")
  expect(usage.user).toBe("a@example.com")
  expect(await contexts()).toHaveLength(1)
  await restart()
  faults.switchTo = b
  const resumed = await plugin()
  expect((await resumed.auth.checkin(async () => JSON.parse(readFileSync(stored, "utf8")))).outcome).toBe("failed")
  expect(JSON.parse(readFileSync(stored, "utf8"))).toEqual(b)
  expect(await contexts()).toEqual([])
}), 30_000)

realBrowser("a failed key request releases the new context and keeps session cookies out of the error", () => withPortal(async ({ plugin, loginResult, contexts, faults }) => {
  faults.keys = true
  const result = await loginResult(await plugin(), "a")
  expect(result.type).toBe("failed")
  expect(await contexts()).toEqual([])
  expect(result.error).not.toContain("__Host-session_token=")
}), 30_000)

realBrowser("closing the sign-in tab cancels only that login and releases its context", () => withPortal(async ({ plugin, closeLogin, contexts, jar }) => {
  const { auth } = await plugin()
  const flow = await auth.methods.find(m => m.type === "oauth").authorize()
  expect(flow.url).toBe("")
  const pending = flow.callback()
  await closeLogin()
  expect(await pending).toMatchObject({ type: "failed" })
  expect(await contexts()).toEqual([])
  expect(await jar()).toEqual(["default"])
}), 30_000)

test("invalid explicit CDP endpoints never open a local browser or echo the address", async () => {
  const previous = process.env.BAILUCODE_BROWSER_CDP
  try {
    for (const address of ["file:///secret", "http://secret@127.0.0.1:9222"]) {
      process.env.BAILUCODE_BROWSER_CDP = address
      const { auth } = await BailucodeAuthPlugin({}, { browser: "/missing/local/browser" })
      const flow = await auth.methods.find(m => m.type === "oauth").authorize()
      const result = await flow.callback()
      expect(result.type).toBe("failed")
      expect(result.error).toContain("BAILUCODE_BROWSER_CDP")
      expect(result.error).not.toContain("secret")
    }
  } finally {
    if (previous === undefined) delete process.env.BAILUCODE_BROWSER_CDP
    else process.env.BAILUCODE_BROWSER_CDP = previous
  }
})
