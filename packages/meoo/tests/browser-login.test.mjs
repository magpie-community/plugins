import test from "node:test"
import { createServer } from "node:http"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer as createHttpsServer } from "node:https"
import { tmpdir } from "node:os"
import { join, win32 } from "node:path"
import { openBrowser } from "../browser-runtime.mjs"
import { MeooAuthPlugin } from "../index.mjs"

const { browserCandidates, chromiumLogin, findBrowser, selectCookies } = await import("../src/browser-login.mjs")

const chromium = ["1", "true"].includes(process.env.BROWSER_TEST)
  ? findBrowser()?.path : process.env.BROWSER_TEST

test("Meoo returns the verified HttpOnly login cookie from Chromium", { skip: !chromium }, async () => {
  const verified = Promise.withResolvers()
  const server = createServer(async (req, res) => {
    if (req.url === "/") {
      res.setHeader("Content-Type", "text/html")
      res.setHeader("Set-Cookie", ["sid=pending; HttpOnly", "other=ignored"])
      return res.end('<script>fetch("/login")</script>')
    }
    if (req.url === "/login") {
      await verified.promise
      res.setHeader("Set-Cookie", "sid=abc; HttpOnly")
    }
    res.end()
  })
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  try {
    const result = await chromiumLogin({
      browser: { name: "Chromium", path: chromium },
      url: `http://127.0.0.1:${server.address().port}/`,
      headless: true,
      timeoutMs: 6000,
      cookieNames: ["sid"],
      until: async (cookies, found) => {
        verified.resolve()
        return found.sid === "abc" && cookies.some(cookie => cookie.name === "sid" && cookie.httpOnly)
      },
    })
    assert.deepEqual(result, { browser: "Chromium", cookie: "sid=abc", found: { sid: "abc" } })
  } finally {
    server.close()
  }
})

test("Linux lists system Chromium alongside per-user installations", () => {
  const list = browserCandidates({ platform: "linux", env: { HOME: "/home/user" } })
  assert.ok(list.some(b => b.name === "Chromium" && b.path === "/usr/bin/chromium"))
  assert.ok(list.some(b => b.name === "Chromium" && b.path === "/home/user/.config/chromium/chrome"))
})

test("Windows 候选：注册表命中优先，Chrome 在 Edge 前，国产浏览器在列", () => {
  const env = {
    LOCALAPPDATA: "C:\\Users\\x\\AppData\\Local",
    APPDATA: "C:\\Users\\x\\AppData\\Roaming",
    PROGRAMFILES: "C:\\Program Files",
    "PROGRAMFILES(X86)": "C:\\Program Files (x86)",
  }
  const lookup = (exe) => (exe === "360ChromeX.exe" ? "C:\\360\\360ChromeX.exe" : "")
  const list = browserCandidates({ platform: "win32", env, lookup })
  const names = list.map((b) => b.name)
  assert.equal(list[0].path, "C:\\360\\360ChromeX.exe", "注册表命中的 360 极速应排最前")
  assert.ok(names.indexOf("Chrome") < names.indexOf("Edge"), "Chrome 在 Edge 之前")
  assert.ok(list.some(b => b.name === "Chromium" && b.path === win32.join(env.LOCALAPPDATA, "Chromium/Application/chrome.exe")))
  assert.ok(names.some((n) => n.includes("QQ")), "QQ 浏览器在候选里")
  assert.ok(list.every((b) => b.path), "候选不应有空路径")
})

test("Windows keeps a portable default browser ahead of conventional installs", () => {
  const list = browserCandidates({
    platform: "win32", env: { PROGRAMFILES: "C:\\PF" },
    defaultBrowser: '"D:\\Portable\\msedge.exe" --single-argument %1',
  })
  assert.deepEqual(list[0], { name: "Edge", path: "D:\\Portable\\msedge.exe" })
})

test("findBrowser 只返回真实存在的候选；找不到返回 null", () => {
  const env = { PROGRAMFILES: "C:\\PF", LOCALAPPDATA: "C:\\L" }
  const chrome = win32.join("C:\\PF", "Google", "Chrome", "Application", "chrome.exe")
  const found = findBrowser({
    platform: "win32",
    env,
    lookup: () => "",
    exists: (p) => p === chrome,
  })
  assert.equal(found.name, "Chrome")
  assert.equal(findBrowser({ platform: "win32", env, lookup: () => "", exists: () => false }), null)
})

test("selectCookies 只取需要的名字，忽略空值，拼成 Cookie header", () => {
  const cookies = [
    { name: "sid", value: "abc" },
    { name: "uid", value: "42" },
    { name: "other", value: "no" },
    { name: "empty", value: "" },
  ]
  assert.deepEqual(selectCookies(cookies, ["sid", "uid", "empty"]), {
    header: "sid=abc; uid=42",
    found: { sid: "abc", uid: "42" },
  })
  assert.deepEqual(selectCookies(null, ["sid"]), { header: "", found: {} })
})

test("Meoo rejects invalid CDP configuration without opening a local browser or echoing credentials", async () => {
  const previous = process.env.MEOO_BROWSER_CDP
  try {
    process.env.MEOO_BROWSER_CDP = "http://test:fake-secret@127.0.0.1/"
    const plugin = await MeooAuthPlugin({ magpie: {} })
    const flow = await plugin.auth.methods.find(m => m.label.includes("浏览器登录")).authorize()
    const result = await flow.callback(null, { signal: AbortSignal.timeout(3000) })
    assert.equal(result.type, "failed")
    assert.match(result.error, /MEOO_BROWSER_CDP/)
    assert.doesNotMatch(result.error, /fake-secret/)
  } finally {
    if (previous === undefined) delete process.env.MEOO_BROWSER_CDP
    else process.env.MEOO_BROWSER_CDP = previous
  }
})

test("Meoo keeps browser accounts isolated on an external Chromium", { skip: !chromium, timeout: 60000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "meoo-cdp-"))
  const previous = process.env.MEOO_BROWSER_CDP
  let runtime
  t.after(async () => {
    if (previous === undefined) delete process.env.MEOO_BROWSER_CDP
    else process.env.MEOO_BROWSER_CDP = previous
    await runtime?.close()
    await rm(dir, { recursive: true, force: true })
  })
  const key = join(dir, "key.pem"), cert = join(dir, "cert.pem")
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=meoo.com", "-keyout", key, "-out", cert], { stdio: "ignore" })
  let login, rejectIdentity, rejectCheckin, cancelLogin
  const navigations = []
  const site = createHttpsServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    if (req.url === "/" && cancelLogin) cancelLogin.abort()
    if (req.url === "/" && login) {
      res.setHeader("Set-Cookie", `__Host-session=${login}; Path=/; Secure; HttpOnly`)
    }
    if (req.url === "/" && !login) {
      const cookie = req.headers.cookie
      navigations.push(cookie)
      const session = /^__Host-session=([ab])$/.exec(cookie)?.[1]
      if (session) res.setHeader("Set-Cookie", `__Host-session=fresh-${session}; Path=/; Secure; HttpOnly`)
    }
    res.end("<html>Meoo</html>")
  })
  const api = createServer((req, res) => {
    const session = /^__Host-session=(?:fresh-)?([ab])$/.exec(req.headers.cookie)?.[1]
    if (!session || (rejectIdentity && req.url === "/api/v1/user/me")) return res.writeHead(401).end()
    res.setHeader("Content-Type", "application/json")
    if (req.url === "/api/v1/user/me") return res.end(JSON.stringify({ success: true, data: { userId: `u-${session}` } }))
    if (req.url === "/api/v1/user/api-keys") return res.end(JSON.stringify({ success: true, data: { apiKey: `meoo_ak_${session}` } }))
    if (req.url === "/api/mc/entitlement/init") {
      if (rejectCheckin || !req.headers.cookie.includes("fresh-")) return res.writeHead(401).end()
      return res.end(JSON.stringify({ success: true, data: { dailyLoginGranted: true, dailyLoginGrantAmount: 100 } }))
    }
    res.writeHead(404).end()
  })
  for (const server of [api, site]) {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
    t.after(() => { server.close(); server.closeAllConnections() })
  }
  const fetchImpl = (url, init) => fetch(`http://127.0.0.1:${api.address().port}${new URL(url).pathname}`, init)
  const launch = async () => {
    runtime = await openBrowser({
      browser: chromium, profile: dir, headless: true,
      args: ["--ignore-certificate-errors", "--no-proxy-server", `--host-resolver-rules=MAP meoo.com 127.0.0.1:${site.address().port}, MAP * ~NOTFOUND`],
    })
    const [port] = (await readFile(join(dir, "DevToolsActivePort"), "utf8")).split("\n")
    process.env.MEOO_BROWSER_CDP = `http://127.0.0.1:${port}`
    await runtime.send("Storage.setCookies", { cookies: [{ name: "__Host-session", value: "default", secure: true, url: "https://meoo.com/" }] })
  }
  const contexts = async () => (await runtime.send("Target.getBrowserContexts")).browserContextIds.sort()
  const signIn = async id => {
    login = id
    const plugin = await MeooAuthPlugin({ magpie: {} }, { fetchImpl })
    const method = plugin.auth.methods.find(m => m.label.includes("浏览器登录"))
    const flow = await method.authorize()
    const account = await flow.callback(null, { signal: AbortSignal.timeout(8000) })
    assert.equal(account.type, "success", account.error)
    assert.equal(account.uid, `u-${id}`)
    assert.equal(JSON.parse(account.access).cookie, `__Host-session=${id}`)
    assert.deepEqual(Object.keys(account.metadata), ["browserContextId"])
    const { cookies } = await runtime.send("Storage.getCookies", account.metadata)
    assert.equal(cookies.find(c => c.name === "__Host-session").value, id)
    return { ...account, type: "oauth" }
  }
  await launch()
  const a = await signIn("a"), b = await signIn("b")
  assert.notEqual(a.metadata.browserContextId, b.metadata.browserContextId)
  assert.deepEqual(await contexts(), [a.metadata.browserContextId, b.metadata.browserContextId].sort())
  assert.equal((await runtime.cookies()).find(c => c.name === "__Host-session").value, "default")

  login = null
  await runtime.close()
  await launch()
  assert.deepEqual(await contexts(), [])
  const store = join(dir, "auth.json")
  let destination = store
  const client = { auth: { set: ({ body }) => writeFile(destination, JSON.stringify(body)).catch(error => ({ error })) } }
  const plugin = await MeooAuthPlugin({ magpie: {}, client }, { fetchImpl })
  const checkin = account => plugin.auth.checkin(async () => account, { id: "meoo" })
  const restored = []
  for (const account of [a, b]) {
    const result = await checkin(account)
    assert.equal(result.outcome, "claimed", result.message)
    const saved = JSON.parse(await readFile(store, "utf8"))
    assert.notEqual(saved.metadata.browserContextId, account.metadata.browserContextId)
    assert.deepEqual(saved, {
      ...account, metadata: { browserContextId: saved.metadata.browserContextId },
      access: account.access.replace("__Host-session=", "__Host-session=fresh-"),
    })
    restored.push(saved)
  }
  assert.deepEqual(navigations, ["__Host-session=a", "__Host-session=b"])
  assert.equal((await checkin(restored[0])).outcome, "claimed")
  assert.deepEqual(await contexts(), restored.map(a => a.metadata.browserContextId).sort())
  assert.equal((await runtime.cookies()).find(c => c.name === "__Host-session").value, "default")

  const kept = await contexts()
  const saved = await readFile(store, "utf8")
  const failsWithoutSaving = async account => {
    const result = await checkin(account)
    assert.equal(result.outcome, "failed")
    assert.deepEqual(await contexts(), kept)
    assert.equal(await readFile(store, "utf8"), saved)
  }
  let active = a
  const switched = await plugin.auth.checkin(async () => {
    const current = active
    active = b
    return current
  }, { id: "meoo" })
  assert.equal(switched.outcome, "failed")
  assert.deepEqual(await contexts(), kept)
  assert.equal(await readFile(store, "utf8"), saved)
  const foreign = { ...JSON.parse(a.access), cookie: JSON.parse(b.access).cookie }
  await failsWithoutSaving({ ...a, access: JSON.stringify(foreign) })
  assert.equal(navigations.at(-1), "__Host-session=b")
  rejectIdentity = true
  await failsWithoutSaving(a)
  rejectIdentity = false
  rejectCheckin = true
  await failsWithoutSaving(a)
  rejectCheckin = false
  destination = dir
  await failsWithoutSaving(a)
  destination = store
  await failsWithoutSaving({ ...a, access: JSON.stringify({ ...JSON.parse(a.access), cookie: "" }) })
  assert.equal((await runtime.cookies()).find(c => c.name === "__Host-session").value, "default")

  cancelLogin = new AbortController()
  const flow = await plugin.auth.methods.find(m => m.label.includes("浏览器登录")).authorize()
  const cancelled = await flow.callback(null, { signal: cancelLogin.signal })
  assert.equal(cancelled.type, "failed")
  assert.match(cancelled.error, /取消/)
  assert.deepEqual(await contexts(), kept)

  delete process.env.MEOO_BROWSER_CDP
  const local = await MeooAuthPlugin({ magpie: {}, client }, { fetchImpl })
  const missing = await local.auth.checkin(async () => restored[0], { id: "meoo" })
  assert.equal(missing.outcome, "failed")
  assert.match(missing.message, /MEOO_BROWSER_CDP/)
  assert.equal((await checkin({ ...restored[0], metadata: {} })).outcome, "claimed")
  assert.deepEqual(await contexts(), kept)
})
