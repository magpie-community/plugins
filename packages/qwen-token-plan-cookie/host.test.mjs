// Run explicitly; not part of the credential-free default bun test suite.
// The actual host runs in an isolated HOME with a deterministic fetch stub.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, resolve } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import test from "node:test"

const root = dirname(fileURLToPath(import.meta.url))
const hostPath = process.env.MAGPIE_HOST_PATH
const bun = process.env.MAGPIE_BUN_PATH ?? "bun"
const provider = "qwen-token-plan-cookie"

function envelope(data) {
  return { code: "200", data: { DataV2: { ret: ["SUCCESS::ok"], data: { success: true, code: "SUCCESS", data } } } }
}

function syntheticFetch() {
  return async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined))
    assert.ok(["platform-home.qianwenai.com", "cs-data.qianwenai.com", "token-plan.maas.qianwenaiapi.com"].includes(url.hostname))
    if (url.hostname === "token-plan.maas.qianwenaiapi.com") {
      assert.equal(headers.get("cookie"), null)
      return Response.json({ data: [{ id: "qwen4-max" }, { id: "qwen3.8-max" }, { id: "deepseek-v4.1-flash-1017" }] })
    }
    assert.equal(headers.get("authorization"), null)
    assert.equal(headers.get("cookie"), "sid=synthetic; login_ticket=synthetic")
    if (url.hostname === "platform-home.qianwenai.com") return Response.json({ data: { secToken: "synthetic-short-token" } })
    const action = url.searchParams.get("api")?.split("/").at(-1)
    if (action === "usage") return Response.json(envelope({ per1MonthPercentage: 0.5, per1MonthResetTime: 1_797_350_400_000 }))
    if (action === "subscription") return Response.json(envelope({ specCode: "standard", status: "VALID" }))
    if (action === "quota-config") return Response.json(envelope({ standard: { monthly: 80000 } }))
    return new Response("not found", { status: 404 })
  }
}

async function actualHost(t, home) {
  const directory = resolve(home, "plugin")
  const authPath = resolve(home, "plugin-auth.json")
  await copyFile(resolve(root, "index.mjs"), resolve(home, "index.mjs"))
  await copyFile(resolve(root, "opencode.mjs"), resolve(home, "opencode.mjs"))
  const child = spawn(bun, ["--eval", `
    globalThis.envelope = ${envelope.toString()};
    globalThis.fetch = ${syntheticFetch.toString()}();
    await import(${JSON.stringify(hostPath)});
  `], {
    cwd: home,
    stdio: ["pipe", "pipe", "pipe"],
    env: { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: resolve(home, ".config"), XDG_CACHE_HOME: resolve(home, ".cache"), PATH: process.env.PATH ?? "" },
  })
  const pending = new Map()
  let next = 0
  let errors = ""
  child.stderr.on("data", (data) => { errors += data })
  createInterface({ input: child.stdout }).on("line", (line) => {
    const msg = JSON.parse(line)
    if (msg.event === "log") return
    const waiter = pending.get(msg.id)
    if (!waiter) return
    pending.delete(msg.id)
    clearTimeout(waiter.timer)
    if (msg.error) waiter.reject(new Error(msg.error.message))
    else waiter.resolve(msg.result)
  })
  const stop = () => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error(`Host stopped: ${errors}`))
    }
    pending.clear()
  }
  child.on("error", stop)
  child.on("exit", stop)
  t.after(() => { child.kill() })
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`${method} timed out: ${errors}`))
    }, 15_000)
    pending.set(id, { resolve, reject, timer })
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n")
  })
  const init = await rpc("init", { authPath, directory, plugins: [{ spec: "qwen-cookie-test", target: home }] })
  assert.equal(init.plugins[0].error, undefined)
  assert.deepEqual(init.plugins[0].provides, [provider])
  return { rpc, authPath }
}

for (const first of ["cookie", "key"]) {
  test(`actual Magpie host merges Cookie usage and API-key models: ${first} first`, {
    timeout: 30_000,
    skip: !process.env.RUN_MAGPIE_HOST_TEST || !hostPath
      ? "Explicit opt-in: set RUN_MAGPIE_HOST_TEST=1 and MAGPIE_HOST_PATH to Magpie's internal/plugin/host.js"
      : false,
  }, async (t) => {
    const home = await mkdtemp(resolve(tmpdir(), "qwen-cookie-host-"))
    t.after(() => rm(home, { recursive: true, force: true }))
    const { rpc, authPath } = await actualHost(t, home)
    const addCookie = () => rpc("apiKey", { provider, method: 1, inputs: { cookie: "sid=synthetic; login_ticket=synthetic" } })
    const addKey = () => rpc("apiKey", { provider, method: 0, key: "sk-sp-synthetic" })
    const added = await (first === "cookie" ? addCookie() : addKey())
    assert.equal(added.ok, true, added.error)
    assert.equal(added.account, provider)
    const second = await (first === "cookie" ? addKey() : addCookie())
    assert.equal(second.ok, true, second.error)

    const rows = await rpc("providers")
    assert.equal(rows.length, 1)
    assert.equal(rows[0].id, provider)
    assert.deepEqual(rows[0].models.map((model) => model.id), ["qwen4-max", "qwen3.8-max", "deepseek-v4.1-flash-1017"])
    assert.equal(rows[0].accounts.length, 2)
    const cookieAccount = rows[0].accounts.find((account) => account.accountId.includes("Standard"))
    // Magpie masks a native API key itself; the plugin does not add a
    // second identity or a redundant custom account label to it.
    const keyAccount = rows[0].accounts.find((account) => account.models?.length)
    assert.ok(cookieAccount, JSON.stringify(rows[0].accounts))
    assert.ok(keyAccount, JSON.stringify(rows[0].accounts))
    assert.deepEqual(cookieAccount.models, [])
    assert.deepEqual(keyAccount.models, ["qwen4-max", "qwen3.8-max", "deepseek-v4.1-flash-1017"])

    const usage = await rpc("usage", { provider, account: cookieAccount.key })
    assert.equal(usage.plan, "Standard")
    assert.equal(usage.signIn, "renewed")
    assert.equal(usage.windows[0].used, 50)
    assert.match(usage.windows[0].display, /40,000 \/ 80,000 Credits/)
    assert.equal(usage.windows[0].resetsAt, "2026-12-15T16:00:00.000Z")

    const loaded = await rpc("load", { provider, account: keyAccount.key })
    assert.equal(loaded.baseURL, "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1")
    assert.equal(loaded.apiKey, "sk-sp-synthetic")
    await assert.rejects(rpc("load", { provider, account: cookieAccount.key }), /仅供只读额度查询/)
    await assert.rejects(rpc("fetch", {
      provider,
      account: cookieAccount.key,
      model: "qwen4-max",
      npm: "@ai-sdk/openai-compatible",
      url: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/chat/completions",
      method: "POST",
      headers: {},
      body: Buffer.from("{}").toString("base64"),
    }), /仅供只读额度查询/)
    await assert.rejects(rpc("fetch", {
      provider, account: keyAccount.key, model: "qwen4-max", npm: "@ai-sdk/openai-compatible",
      url: "https://example.com/v1/chat/completions", method: "POST", headers: {}, body: Buffer.from("{}").toString("base64"),
    }), /仅允许发送到官方 API/)
    assert.equal((await stat(authPath)).mode & 0o777, 0o600)
    const auth = JSON.parse(await readFile(authPath, "utf8"))
    assert.equal(Object.keys(auth).length, 2)
    const sources = Object.values(auth).map((account) => account.metadata?.source)
    assert.ok(sources.includes("console-cookie"))
    assert.ok(sources.includes(undefined))
    // Do not print auth, complete account keys, request headers or responses.
    console.log(`✓ real host: ${first} first → 2 accounts, 3 models, usage; Cookie load/fetch refused`)
  })
}
