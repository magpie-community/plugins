import "./network.mjs"
import { afterEach, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ColabAuthPlugin, createPlugin, _internal } from "../index.mjs"
import { fakeCli, fakeEngine, LOGIN_URL } from "./fake.mjs"
import { PRESETS, seedModels } from "../lib/models.mjs"
import { endpoints, idleTimers } from "../lib/session.mjs"

const dirs = []
const engines = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
  for (const engine of engines.splice(0)) await engine.close()
  for (const timer of idleTimers.values()) clearTimeout(timer)
  idleTimers.clear()
  endpoints.clear()
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-"))
  dirs.push(root)
  const engine = await fakeEngine()
  engines.push(engine)
  const cli = fakeCli({ engine })
  const plugin = createPlugin({ cli, fetchImpl: fetch, allowWindows: true, client: { auth: { set: async () => {} } } })
  await plugin.config({ provider: { colab: { options: { profilesRoot: root } } } })
  return { root, engine, cli, plugin }
}

test("check-shape: auth provider, loader, oauth methods, openai-compatible config", async () => {
  const hooks = await ColabAuthPlugin({ client: {} })
  expect(hooks.auth.provider).toBe("colab")
  expect(typeof hooks.auth.loader).toBe("function")
  expect(hooks.auth.methods.length).toBeGreaterThanOrEqual(2)
  expect(hooks.auth.methods.every((m) => m.type === "oauth" && typeof m.authorize === "function")).toBe(true)
  const cfg = { provider: {} }
  await hooks.config(cfg)
  expect(cfg.provider.colab.npm).toBe("@ai-sdk/openai-compatible")
  expect(Object.keys(cfg.provider.colab.models)).toEqual(Object.keys(seedModels()))
  expect(hooks.provider.id).toBe("colab")
  expect(typeof hooks.provider.models).toBe("function")
})

test("login writes ADC only under the named profile", async () => {
  const { plugin, cli, root } = await fixture()
  const method = plugin.auth.methods[0]
  const a = await method.authorize({ profile: "work" })
  expect(a.method).toBe("code")
  expect(a.url).toBe(LOGIN_URL)
  const got = await a.callback("ok-code")
  expect(got.type).toBe("success")
  expect(got.accountId).toBe("ada@example.com")
  expect(got.profile).toBe("work")
  expect(got.authMode).toBe("adc")
  expect(got.cloudsdkConfig.startsWith(root)).toBe(true)
  const adc = JSON.parse(await readFile(got.cloudsdkConfig + "/application_default_credentials.json", "utf8"))
  expect(adc.type).toBe("authorized_user")
  expect(adc.refresh_token).toBe("fake-refresh-not-a-google-token")
  expect(cli.adcWrites).toEqual([got.cloudsdkConfig + "/application_default_credentials.json"])
})

test("two logins keep separate ADC directories", async () => {
  const { plugin } = await fixture()
  const method = plugin.auth.methods[0]
  const work = await (await method.authorize({ profile: "work" })).callback("ok-code")
  const home = await (await method.authorize({ profile: "home" })).callback("ok-code")
  expect(work.type).toBe("success")
  expect(home.type).toBe("success")
  expect(work.cloudsdkConfig).not.toBe(home.cloudsdkConfig)
  const a = JSON.parse(await readFile(work.cloudsdkConfig + "/application_default_credentials.json", "utf8"))
  const b = JSON.parse(await readFile(home.cloudsdkConfig + "/application_default_credentials.json", "utf8"))
  expect(a.refresh_token).toBe("fake-refresh-not-a-google-token")
  expect(b.refresh_token).toBe("fake-refresh-not-a-google-token")
  expect(work.colabConfig).not.toBe(home.colabConfig)
})

test("list-models follows the fake session plus presets", async () => {
  const { plugin, engine } = await fixture()
  const auth = { type: "oauth", profile: "work", engine: "attached", baseURL: engine.baseURL }
  const models = await plugin.provider.models({ models: seedModels() }, { auth })
  expect(models["session-current"]).toBeTruthy()
  expect(models["t4-small"]).toBeTruthy()
  expect(models["l4-mid"]).toBeTruthy()
  expect(models["session-qwen"]).toBeTruthy()
  expect(models["session-qwen"].name).toBe("session-qwen")
})

test("listing models with a stored ADC login does not start or probe a runtime", async () => {
  const { plugin, cli } = await fixture()
  const got = await (await plugin.auth.methods[0].authorize({ profile: "gpu1" })).callback("ok-code")
  expect(got.authMode).toBe("adc")
  cli.calls.length = 0
  const models = await plugin.provider.models({ models: seedModels() }, { auth: got })
  expect(models["t4-small"]).toBeTruthy()
  expect(cli.calls.some((c) => c.op === "new" || c.op === "exec")).toBe(false)
})

test("completion streams from the fake local /v1", async () => {
  const { plugin, engine } = await fixture()
  const auth = { type: "oauth", profile: "work", engine: "attached", baseURL: engine.baseURL }
  const loaded = await plugin.auth.loader(async () => auth)
  expect(loaded.baseURL).toBe(engine.baseURL)
  const res = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "session-qwen", messages: [{ role: "user", content: "hi" }], stream: true }),
  })
  expect(res.ok).toBe(true)
  const text = await res.text()
  expect(text).toContain("hello from colab")
  expect(engine.seen.some((r) => r.path.endsWith("/chat/completions"))).toBe(true)
})

test("loader refuses a non-loopback request", async () => {
  const { plugin, engine } = await fixture()
  const auth = { type: "oauth", profile: "work", engine: "attached", baseURL: engine.baseURL }
  const loaded = await plugin.auth.loader(async () => auth)
  expect(loaded.fetch("https://example.com/v1/chat/completions", { method: "POST" })).rejects.toMatchObject({ code: "not_loopback" })
})

test("attach login probes the fake engine and stores a loopback base URL", async () => {
  const { plugin, engine } = await fixture()
  const a = await plugin.auth.methods[1].authorize({ profile: "local", baseURL: engine.baseURL })
  const got = await a.callback()
  expect(got.type).toBe("success")
  expect(got.engine).toBe("attached")
  expect(got.baseURL).toBe(engine.baseURL)
})

test("attach login refuses a public URL", async () => {
  const { plugin } = await fixture()
  const a = await plugin.auth.methods[1].authorize({ profile: "x", baseURL: "https://api.openai.com/v1" })
  const got = await a.callback()
  expect(got.type).toBe("failed")
  expect(got.error).toMatch(/127\.0\.0\.1|localhost/)
})

test("provision path uses isolated ADC and the fake CLI", async () => {
  const { plugin, cli, engine, root } = await fixture()
  const method = plugin.auth.methods[0]
  const got = await (await method.authorize({ profile: "gpu1" })).callback("ok-code")
  const loaded = await plugin.auth.loader(async () => got)
  const res = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "t4-small", messages: [{ role: "user", content: "hi" }] }),
  })
  expect(res.ok).toBe(true)
  expect(cli.calls.some((c) => c.op === "new" || c.op === "sessions")).toBe(true)
  expect(cli.calls.every((c) => !c.cloudsdkConfig || c.cloudsdkConfig.startsWith(root))).toBe(true)
  expect(engine.seen.some((r) => r.path.endsWith("/chat/completions"))).toBe(true)
})

test("usage reads fake compute-unit balance", async () => {
  const { plugin } = await fixture()
  const usage = await plugin.auth.usage(async () => ({ type: "oauth", profile: "work", authMode: "adc" }))
  expect(usage.balance).toBe("42.5 CU")
  expect(usage.windows[0].unit).toBe("CU")
  expect(usage.signIn).toBe("kept")
})

test("internals stay available to tests without being OpenCode 1.x plugins", () => {
  expect(_internal.ID).toBe("colab")
  expect(_internal.NPM).toBe("@ai-sdk/openai-compatible")
})

test("a t4-small chat sends the preset GGUF and T4 GPU to bootstrap", async () => {
  const { plugin, cli } = await fixture()
  const got = await (await plugin.auth.methods[0].authorize({ profile: "gpu1" })).callback("ok-code")
  const loaded = await plugin.auth.loader(async () => got)
  await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "t4-small", messages: [{ role: "user", content: "hi" }] }),
  })
  const boot = cli.execStdin.find((s) => s.includes("MAGPIE_COLAB_HF_FILE"))
  expect(boot).toContain('"qwen2.5-1.5b-instruct-q4_k_m.gguf"')
  expect(boot).toContain('"Qwen/Qwen2.5-1.5B-Instruct-GGUF"')
  expect(cli.calls.some((c) => c.op === "new" && c.gpu === "T4")).toBe(true)
})

test("settings() for l4-mid is the preset GPU and shard GGUF, not an empty modelFile", () => {
  const s = _internal.settings({}, { model: "l4-mid" })
  expect(s.gpu).toBe("L4")
  expect(s.modelFile).toBe("Qwen/Qwen2.5-7B-Instruct-GGUF")
  expect(s.hfFile).toBe("qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf")
  expect(_internal.settings({}, {}).hfFile).toBe("qwen2.5-1.5b-instruct-q4_k_m.gguf")
})

async function signedIn(extra = {}) {
  const f = await fixture()
  const got = await (await f.plugin.auth.methods[0].authorize({ profile: "gpu1" })).callback("ok-code")
  const loaded = await f.plugin.auth.loader(async () => ({ ...got, ...extra }))
  const chat = (model) => loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
  })
  return { ...f, chat }
}

const ops = (cli, op) => cli.calls.filter((c) => c.op === op)
const bootstraps = (cli) => cli.execStdin.filter((code) => code.includes("MAGPIE_COLAB_HF_FILE"))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test("two first requests at once bring up one runtime", async () => {
  const { cli, chat } = await signedIn()
  const answers = await Promise.all([chat("t4-small"), chat("t4-small")])
  expect(answers.map((res) => res.status)).toEqual([200, 200])
  expect(ops(cli, "new")).toHaveLength(1)
  expect(bootstraps(cli)).toHaveLength(1)
})

test("l4-mid after t4-small gets its own L4 runtime, and session-current stays on the last one", async () => {
  const { cli, chat } = await signedIn()
  for (const model of ["t4-small", "l4-mid", "session-current", "t4-small"]) {
    expect((await chat(model)).status).toBe(200)
  }
  expect(ops(cli, "new").map((c) => [c.session.split("-").slice(-2).join("-"), c.gpu])).toEqual([["t4-small", "T4"], ["l4-mid", "L4"]])
  const boots = bootstraps(cli)
  expect(boots).toHaveLength(2)
  expect(boots[0]).toContain(JSON.stringify(PRESETS["t4-small"].hfFile))
  expect(boots[1]).toContain(JSON.stringify(PRESETS["l4-mid"].hfFile))
})

test("requests push the idle stop back; after it the next request brings up a new runtime", async () => {
  const { cli, chat } = await signedIn({ idleStopMinutes: 0.01 }) // 600 ms
  for (let i = 0; i < 6; i++) {
    expect((await chat("t4-small")).status).toBe(200)
    await wait(150)
  }
  expect(ops(cli, "stop")).toHaveLength(0)
  await wait(1000)
  expect(ops(cli, "stop")).toHaveLength(1)
  expect((await chat("t4-small")).status).toBe(200)
  expect(ops(cli, "new")).toHaveLength(2)
})
