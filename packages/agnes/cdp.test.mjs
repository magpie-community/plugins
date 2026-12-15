import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openBrowser } from "./browser-runtime.mjs"
import { _internal } from "./index.mjs"

const enabled = process.env.BROWSER_TEST
const browser = enabled === "1" ? _internal.findBrowser() : enabled
const origin = "https://platform.agnes-ai.com"

test.skipIf(!browser)("Agnes recovers each isolated console after Chromium restarts and refuses a foreign console token", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agnes-cdp-"))
  const key = join(dir, "key.pem"), cert = join(dir, "cert.pem")
  const saved = join(dir, "account.json")
  let runtime, site, api, login
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=platform.agnes-ai.com", "-keyout", key, "-out", cert], { stdio: "ignore" })
    site = Bun.serve({
      hostname: "127.0.0.1", port: 0, tls: { key: readFileSync(key), cert: readFileSync(cert) },
      fetch() {
        const script = login ? `localStorage.setItem('token', ${JSON.stringify(login)})` : ""
        return new Response(`<script>${script}</script>`, { headers: { "content-type": "text/html" } })
      },
    })
    api = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(req) {
        const user = /^Bearer console-([ab])$/.exec(req.headers.get("authorization"))?.[1]
        if (!user) return new Response(null, { status: 401 })
        const data = {
          "/api/user/self": {},
          "/api/token": { items: [{ id: 7, key_profile: "default", status: 1 }] },
          "/api/token/7/key": { id: 7, key: `key-${user}` },
          "/api/user/balance": { available_total_minor: user === "a" ? 100 : 200 },
        }[new URL(req.url).pathname]
        return data ? Response.json({ code: 200, data }) : new Response(null, { status: 404 })
      },
    })
    const launch = () => openBrowser({
      browser, profile: join(dir, "browser"), headless: true,
      args: ["--no-proxy-server", "--ignore-certificate-errors", `--host-resolver-rules=MAP platform.agnes-ai.com 127.0.0.1:${site.port}, MAP * ~NOTFOUND`],
    })
    const contexts = async () => (await runtime.send("Target.getBrowserContexts")).browserContextIds.sort()
    const plugin = () => _internal.createPlugin({
      cdpURL: "http://127.0.0.1:" + readFileSync(join(dir, "browser", "DevToolsActivePort"), "utf8").split(/\r?\n/)[0],
      fetchImpl: (url, init) => fetch(new URL(new URL(url).pathname, api.url), init),
      client: { auth: { set: async ({ body }) => writeFileSync(saved, JSON.stringify(body)) } },
    })
    runtime = await launch()
    const signin = plugin().auth.methods[1]
    const accounts = []
    for (const id of ["a", "b"]) {
      login = `console-${id}`
      const flow = await signin.authorize()
      const result = await flow.callback()
      expect(result).toMatchObject({ type: "success", access: `key-${id}`, consoleToken: login })
      accounts.push({ ...result, type: "oauth" })
    }
    expect(accounts[0].accountId).not.toBe(accounts[1].accountId)
    expect(await contexts()).toEqual(accounts.map(a => a.metadata.browserContextId).sort())
    await runtime.close()
    runtime = await launch()
    const { usage } = plugin().auth
    login = "default-console"
    const unrelated = await runtime.newPage()
    await unrelated.goto(origin)
    await unrelated.waitForURL(url => url.startsWith(origin))
    expect(await unrelated.evaluate('localStorage.getItem("token")')).toBe(login)
    login = null
    for (const consoleToken of ["console-b", "expired"]) {
      const card = await usage(async () => ({ ...accounts[0], consoleToken }))
      expect(card.error).toContain("sign in again")
      expect(await contexts()).toEqual([])
      expect(existsSync(saved)).toBe(false)
    }
    const detached = _internal.createPlugin({ cdpURL: "" })
    expect((await detached.auth.loader(async () => accounts[0])).apiKey).toBe("key-a")
    expect(await contexts()).toEqual([])
    const before = accounts[0]
    let active = before
    const stale = await usage(async () => {
      const current = active
      active = accounts[1]
      return current
    })
    expect(stale.error).toContain("sign in again")
    expect(await contexts()).toEqual([])
    expect(existsSync(saved)).toBe(false)
    const ids = []
    for (const [i, account] of accounts.entries()) {
      const [first, second] = await Promise.all([usage(async () => account), usage(async () => account)])
      expect(first.balance).toBe(`$${i + 1}.00`)
      expect(second).toEqual(first)
      const current = JSON.parse(readFileSync(saved, "utf8"))
      expect(current.access).toBe(account.access)
      const { browserContextId } = current.metadata
      expect(browserContextId).not.toBe(account.metadata.browserContextId)
      ids.push(browserContextId)
      expect(await usage(async () => current)).toEqual(first)
      expect(await contexts()).toEqual(ids.sort())
      const { targetId } = await runtime.send("Target.createTarget", { browserContextId, url: `${origin}/check-${i}` })
      const page = await runtime.page({ match: url => url === `${origin}/check-${i}` })
      await page.waitForURL(url => url === `${origin}/check-${i}`)
      expect(await page.evaluate('localStorage.getItem("token")')).toBe(account.consoleToken)
      await runtime.send("Target.closeTarget", { targetId })
    }
    expect(await unrelated.evaluate('localStorage.getItem("token")')).toBe("default-console")
  } finally {
    await runtime?.close()
    api?.stop(true)
    site?.stop(true)
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}, 60_000)
