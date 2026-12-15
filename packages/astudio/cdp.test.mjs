import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { createServer as createSecureServer } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { browserCandidates, openBrowser } from "./browser-runtime.mjs"
import { _internal } from "./index.mjs"

const chromium = ["1", "true"].includes(process.env.BROWSER_TEST)
  ? browserCandidates({ explicit: process.env.ASTUDIO_CHROME_PATH })[0] : process.env.BROWSER_TEST
const real = { skip: !chromium, timeout: 45_000 }

async function loopback(t) {
  const root = await mkdtemp(join(tmpdir(), "astudio-cdp-"))
  let runtime
  t.after(async () => {
    await runtime?.close()
    await rm(root, { recursive: true, force: true })
  })
  const listen = async server => {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
    t.after(() => server.close())
    return server.address().port
  }
  const key = join(root, "key.pem"), cert = join(root, "cert.pem")
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=agent.xfyun.cn", "-keyout", key, "-out", cert], { stdio: "ignore" })
  const state = { visits: [] }
  const port = await listen(createSecureServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    if (req.url !== "/studio-credits") return res.writeHead(404).end()
    state.visits.push(req.headers.cookie)
    const uid = /\bssoSessionId=session-([AB])\b/.exec(req.headers.cookie)?.[1]
    if (uid && req.headers.cookie.includes(`account_id=${uid}`)) {
      res.setHeader("Set-Cookie", `ssoSessionId=fresh-${uid}; Path=/; Secure; HttpOnly`)
    } else if (state.login) res.setHeader("Set-Cookie", [
      `account_id=${state.login}; Path=/; Secure; HttpOnly`,
      `ssoSessionId=session-${state.login}; Path=/; Secure; HttpOnly`,
    ])
    res.end("ok")
  }))
  const api = await listen(createServer((req, res) => {
    const uid = /\bssoSessionId=(?:session|fresh)-([AB])\b/.exec(req.headers.cookie)?.[1]
    if (!uid || !req.headers.cookie.includes(`account_id=${uid}`)) return res.writeHead(401).end()
    const send = data => res.end(JSON.stringify({ flag: true, code: 0, data }))
    const fresh = req.headers.cookie.includes(`ssoSessionId=fresh-${uid}`)
    if (req.url.endsWith("/membership/me")) {
      if (fresh) state.onVerify?.()
      if (fresh && state.reject) return res.writeHead(401).end()
      return send({ uid: fresh ? state.member ?? uid : state.loginMember ?? uid })
    }
    if (req.url.endsWith("/points/balance")) return send({ totalBalance: fresh ? 7900 : 1100 })
    if (req.url.endsWith("/membership/plan-config") && fresh) return send({ dailyLoginEnabled: false })
    if (req.url.endsWith("/auth/bearer-token") && req.method === "POST") return send({ modelBearerToken: `key-${uid}` })
    res.writeHead(404).end()
  }))
  const profile = join(root, "profile")
  const launch = async () => {
    runtime = await openBrowser({ browser: chromium, profile, headless: true, args: [
      ...(process.platform === "darwin" ? ["--use-mock-keychain"] : []),
      "--ignore-certificate-errors", "--no-proxy-server", `--host-resolver-rules=MAP agent.xfyun.cn 127.0.0.1:${port}, MAP * ~NOTFOUND`,
    ] })
    const endpoint = `http://127.0.0.1:${(await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0]}`
    const file = uid => join(root, `${uid}.json`)
    const read = async uid => JSON.parse(await readFile(file(uid), "utf8"))
    const plugin = _internal.createPlugin({
      client: { auth: { set: ({ body }) => writeFile(file(body.accountId), JSON.stringify(body)) } },
      env: { ASTUDIO_BROWSER_CDP: endpoint, ASTUDIO_CHROME_PATH: join(root, "missing") },
      fetchImpl: (url, init) => fetch(`http://127.0.0.1:${api}${new URL(url).pathname}`, init),
    })
    const contexts = async () => (await runtime.send("Target.getBrowserContexts")).browserContextIds.sort()
    const login = async uid => {
      state.login = uid
      const flow = await plugin.auth.methods[0].authorize({})
      const result = await flow.callback()
      assert.equal(result.type, "success", result.error)
      assert.equal(result.accountId, uid)
      assert.deepEqual(result.metadata.session, { accountId: uid, ssoSessionId: `session-${uid}` })
      assert.ok(result.metadata.browserContextId)
      return { ...result, type: "api" }
    }
    return { runtime, contexts, login, plugin, read, file }
  }
  return { launch, state }
}

test("CDP sign-in keeps two AStudio accounts isolated and leaves the default profile alone", real, async t => {
  const { launch } = await loopback(t)
  const { runtime, contexts, login } = await launch()
  await runtime.send("Storage.setCookies", { cookies: [
    { name: "account_id", value: "default", url: _internal.STUDIO_WEB_URL },
    { name: "ssoSessionId", value: "default-session", url: _internal.STUDIO_WEB_URL },
  ] })
  const before = await runtime.cookies()
  const tabs = await runtime.pages()
  const a = await login("A"), b = await login("B")
  assert.notEqual(a.metadata.browserContextId, b.metadata.browserContextId)
  assert.deepEqual(await contexts(), [a.metadata.browserContextId, b.metadata.browserContextId].sort())
  assert.deepEqual(await runtime.cookies(), before)
  const deadline = Date.now() + 3000
  while ((await runtime.pages()).length > tabs.length && Date.now() < deadline) await sleep(20)
  assert.deepEqual(await runtime.pages(), tabs)
})

test("after Chromium restarts, usage and check-in restore each saved account and keep its rotated session", real, async t => {
  const { launch, state } = await loopback(t)
  const first = await launch()
  const a = await first.login("A"), b = await first.login("B")
  await first.runtime.close()
  state.login = undefined
  const { runtime, contexts, plugin, read } = await launch()
  assert.deepEqual(await contexts(), [])
  const [usage, checkin] = await Promise.all([
    plugin.auth.usage(async () => a),
    plugin.auth.checkin(async () => a),
  ])
  assert.equal(checkin.outcome, "inactive")
  assert.equal(usage.user, "A")
  assert.equal(usage.windows[0].balance, 7900)
  assert.equal((await plugin.auth.checkin(async () => b)).outcome, "inactive")
  const ids = []
  for (const account of [a, b]) {
    const uid = account.accountId
    const saved = await read(uid)
    const { browserContextId } = saved.metadata
    assert.notEqual(browserContextId, account.metadata.browserContextId)
    ids.push(browserContextId)
    assert.deepEqual(saved, { ...account, metadata: { ...account.metadata, browserContextId,
      session: { accountId: uid, ssoSessionId: `fresh-${uid}` } } })
    const jar = await runtime.send("Storage.getCookies", { browserContextId })
    assert.deepEqual(jar.cookies.map(c => c.value).sort(), [uid, `fresh-${uid}`])
    assert.equal((await plugin.auth.usage(() => read(uid))).user, uid)
  }
  assert.deepEqual(await contexts(), ids.sort())
  assert.deepEqual(await runtime.cookies(), [])
  assert.deepEqual(state.visits.slice(2).map(c => c.split("; ").sort()), [
    ["account_id=A", "ssoSessionId=session-A"], ["account_id=B", "ssoSessionId=session-B"],
  ])
})

test("a foreign member, rejected session or failed save discards the new context and keeps the original session", real, async t => {
  const { launch, state } = await loopback(t)
  const first = await launch()
  const a = await first.login("A")
  await first.runtime.close()
  state.login = undefined
  const { contexts, plugin, read, file } = await launch()
  const fallback = async account => {
    const usage = await plugin.auth.usage(async () => account)
    assert.equal(usage.user, "A")
    assert.equal(usage.windows[0].balance, 1100)
    assert.deepEqual(await contexts(), [])
  }
  state.member = "B"
  await fallback(a)
  assert.match(state.visits.at(-1), /ssoSessionId=session-A/)
  await assert.rejects(read("A"), { code: "ENOENT" })
  await fallback({ ...a, metadata: { ...a.metadata, uid: "B" } })
  const swapped = { ...a, metadata: { ...a.metadata, session: { accountId: "B", ssoSessionId: "session-B" } } }
  assert.equal((await plugin.auth.usage(async () => swapped)).signIn, "expired")
  await assert.rejects(plugin.auth.checkin(async () => swapped), { signIn: "expired" })
  state.member = undefined
  await fallback({ ...a, accountId: undefined, metadata: { ...a.metadata, uid: undefined } })
  state.reject = true
  await fallback(a)
  await assert.rejects(read("A"), { code: "ENOENT" })
  state.reject = false
  await mkdir(file("A"))
  await fallback(a)
})

test("CDP sign-in discards an inconsistent identity and a manually closed login tab", real, async t => {
  const { launch, state } = await loopback(t)
  const { runtime, plugin, contexts } = await launch()
  state.login = "A"
  state.loginMember = "B"
  const flow = await plugin.auth.methods[0].authorize({})
  assert.equal((await flow.callback()).type, "failed")
  assert.deepEqual(await contexts(), [])
  state.login = undefined
  const next = await plugin.auth.methods[0].authorize({})
  const deadline = Date.now() + 3000
  while (state.visits.length < 2 && Date.now() < deadline) await sleep(20)
  const [id] = await contexts()
  assert.ok(id)
  const { targetInfos } = await runtime.send("Target.getTargets")
  const tab = targetInfos.find(target => target.type === "page" && target.browserContextId === id)
  assert.ok(tab, "Expected the AStudio login tab in the new browser context")
  await runtime.send("Target.closeTarget", { targetId: tab.targetId })
  assert.equal((await next.callback()).type, "failed")
  assert.deepEqual(await contexts(), [])
})

test("a recovery started before an account switch cannot replace the active account", real, async t => {
  const { launch, state } = await loopback(t)
  const first = await launch()
  const a = await first.login("A"), b = await first.login("B")
  await first.runtime.close()
  state.login = undefined
  const { plugin, read, contexts } = await launch()
  let active = a
  state.onVerify = () => { active = b }
  await plugin.auth.usage(async () => active)
  assert.equal(active.accountId, "B")
  assert.deepEqual(await contexts(), [])
  await assert.rejects(read("A"), { code: "ENOENT" })
  await assert.rejects(read("B"), { code: "ENOENT" })
})

test("an invalid CDP endpoint reports the setting without exposing it or searching for local Chrome", async () => {
  for (const endpoint of ["file:///invalid", "ws://user:private@127.0.0.1/"]) {
    const plugin = _internal.createPlugin({ env: { ASTUDIO_BROWSER_CDP: endpoint, ASTUDIO_CHROME_PATH: "/missing" } })
    const flow = await plugin.auth.methods[0].authorize({})
    const result = await flow.callback()
    assert.equal(result.type, "failed")
    assert.match(result.error, /ASTUDIO_BROWSER_CDP/)
    assert.doesNotMatch(result.error, /private/)
  }
})
