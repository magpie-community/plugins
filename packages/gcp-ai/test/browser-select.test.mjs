import "./network.mjs"
import assert from "node:assert/strict"
import test from "./serial.mjs"
import { EventEmitter } from "node:events"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin, { browserPromptCandidates, settings } from "../index.mjs"
import { browserReadOptions } from "../lib/credits.mjs"
import {
  browserCandidates, chromeExecutable, closeKeptBrowsers, openBrowser, withPage,
} from "../lib/browser.mjs"
import { openBrowser as runtimeOpen } from "../lib/browser-runtime.mjs"
import { startLogin } from "../lib/credentials.mjs"

process.env.VERTEX_CHROME_IDLE = "0"

const temp = () => mkdtempSync(join(tmpdir(), "gcp-ai-select-"))

// A recording spawn for the shared Runtime: it answers the CDP handshake and
// records the executable and full argument list handed to spawn.
function recordingSpawn(calls) {
  const stream = () => Object.assign(new EventEmitter(), { write() {}, destroy() {}, setEncoding() {} })
  return (executable, args, options) => {
    const input = stream(), output = stream()
    input.write = (text) => output.emit("data", JSON.stringify({ id: JSON.parse(text).id, result: {} }) + "\0")
    const child = Object.assign(new EventEmitter(), {
      pid: 4242, exitCode: null, signalCode: null,
      stdio: [null, null, stream(), input, output],
      kill: () => { child.exitCode = 0; queueMicrotask(() => child.emit("exit", 0)); return true },
    })
    calls.push({ executable, args, options })
    queueMicrotask(() => child.emit("spawn"))
    return child
  }
}

test("browser select shows installed browsers by name, path in hint", async () => {
  const a = temp(), b = temp()
  try {
    const chrome = join(a, "chrome"), edge = join(b, "msedge")
    writeFileSync(chrome, ""); writeFileSync(edge, "")
    chmodSync(chrome, 0o755); chmodSync(edge, 0o755)
    const hooks = await plugin({}, { browserCandidates: () => [chrome, edge] })
    const select = hooks.auth.methods[0].prompts.find((p) => p.type === "select" && p.key === "browser")
    assert.ok(select)
    assert.deepEqual(select.options, [
      { label: "Chrome", value: chrome, hint: chrome },
      { label: "Edge", value: edge, hint: edge },
    ])
  } finally { rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true }) }
})

test("VERTEX_CHROME_PATH joins a multi-browser candidate list", async () => {
  const dir = temp()
  try {
    const custom = join(dir, "custom", "chrome")
    const edge = join(dir, "edge", "msedge")
    mkdirSync(join(dir, "custom"), { recursive: true })
    mkdirSync(join(dir, "edge"), { recursive: true })
    for (const file of [custom, edge]) {
      writeFileSync(file, "#!/bin/sh"); chmodSync(file, 0o755)
    }
    const previous = process.env.VERTEX_CHROME_PATH
    process.env.VERTEX_CHROME_PATH = custom
    try {
      // Only these two files exist; production composes preferred + discovery.
      const discovered = browserPromptCandidates({
        exists: (p) => p === custom || p === edge, paths: [edge],
      })
      assert.ok(discovered.includes(custom), "the custom path must be preferred")
      assert.ok(discovered.includes(edge), "the discovered browser must remain")
      const hooks = await plugin({}, {
        browserCandidates: () => browserPromptCandidates({
          exists: (p) => p === custom || p === edge, paths: [edge],
        }),
      })
      const select = hooks.auth.methods[0].prompts.find((p) => p.type === "select")
      assert.ok(select)
      assert.ok(select.options.some((o) => o.value === custom))
      assert.ok(select.options.some((o) => o.value === edge))
    } finally {
      if (previous === undefined) delete process.env.VERTEX_CHROME_PATH
      else process.env.VERTEX_CHROME_PATH = previous
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("browser select is omitted with zero or one installed browser", async () => {
  const dir = temp()
  try {
    const chrome = join(dir, "chrome")
    writeFileSync(chrome, "")
    chmodSync(chrome, 0o755)
    const notExecutable = join(dir, "noexec")
    const notExecutable2 = join(dir, "msedge-noexec")
    writeFileSync(notExecutable, "")
    writeFileSync(notExecutable2, "")
    chmodSync(notExecutable, 0o644)
    chmodSync(notExecutable2, 0o644)
    for (const list of [[], [join(dir, "missing")], [notExecutable], [notExecutable, notExecutable2], [chrome]]) {
      const hooks = await plugin({}, { browserCandidates: () => list })
      assert.equal(hooks.auth.methods[0].prompts.some((p) => p.type === "select"), false, JSON.stringify(list))
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("browser select deduplicates links before counting", async () => {
  const dir = temp()
  try {
    const chrome = join(dir, "chrome"), link = join(dir, "google-chrome")
    writeFileSync(chrome, ""); chmodSync(chrome, 0o755); symlinkSync(chrome, link)
    const hooks = await plugin({}, { browserCandidates: () => [chrome, link] })
    assert.equal(hooks.auth.methods[0].prompts.some((p) => p.type === "select"), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("two installs of the same browser get distinct labels", async () => {
  const dir = temp()
  try {
    const a = join(dir, "a", "chrome"), b = join(dir, "b", "chrome")
    mkdirSync(join(dir, "a"), { recursive: true }); mkdirSync(join(dir, "b"), { recursive: true })
    writeFileSync(a, ""); writeFileSync(b, "")
    chmodSync(a, 0o755); chmodSync(b, 0o755)
    const hooks = await plugin({}, { browserCandidates: () => [a, b] })
    const select = hooks.auth.methods[0].prompts.find((p) => p.type === "select")
    assert.deepEqual(select.options.map((o) => o.label), ["Chrome 1", "Chrome 2"])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

const fakeLogin = (seen) => async (_options, _unused, chosenBrowser) => {
  seen.push(chosenBrowser)
  return {
    result: Promise.resolve({ project: "example-project", authMode: "gcloud", accountId: "me@example.com" }),
    close: async () => {},
  }
}

test("the selected browser reaches startLogin and is stored on the account", async () => {
  const seen = []
  const hooks = await plugin({}, {
    browserExecutable: async (choice) => choice,
    startLogin: fakeLogin(seen),
  })
  const flow = await hooks.auth.methods[0].authorize({ browser: "/opt/edge/msedge" })
  assert.deepEqual(seen, ["/opt/edge/msedge"])
  const record = await flow.callback()
  assert.equal(record.chosenBrowser, "/opt/edge/msedge")
  assert.equal(settings({}, record).chosenBrowser, "/opt/edge/msedge")
})

test("separate accounts retain independent browser choices", async () => {
  const seen = []
  const hooks = await plugin({}, {
    browserExecutable: async (choice) => choice,
    startLogin: fakeLogin(seen),
  })
  const a = await (await hooks.auth.methods[0].authorize({ browser: "/opt/edge/msedge" })).callback()
  const b = await (await hooks.auth.methods[0].authorize({ browser: "/usr/bin/brave-browser" })).callback()
  assert.equal(settings({}, a).chosenBrowser, "/opt/edge/msedge")
  assert.equal(settings({}, b).chosenBrowser, "/usr/bin/brave-browser")
})

test("an invalid explicit browser fails before startLogin", async () => {
  let opened = 0
  const hooks = await plugin({}, {
    // No browserExecutable injection: the real shared-Runtime validation must
    // reject a path that does not exist before any login window is opened.
    startLogin: async () => { opened++; throw new Error("must not start") },
  })
  await assert.rejects(
    () => hooks.auth.methods[0].authorize({ browser: "/no/such/edge" }),
    /does not exist or is not executable/,
  )
  assert.equal(opened, 0)
})

test("startLogin hands the chosen browser to openSignInWindow", { timeout: 20000 }, async () => {
  const seen = []
  const openWindow = async ({ chosenBrowser }) => {
    seen.push(chosenBrowser)
    return { ended: Promise.resolve(), openTab: async () => true, close: async () => {} }
  }
  const login = await startLogin(
    { account: "me@example.com", adcRoot: temp(), authMode: "gcloud", loginTimeout: 1000 },
    openWindow,
    "/opt/edge/msedge",
  )
  await login.result.catch(() => {})
  await login.close()
  assert.ok(seen.includes("/opt/edge/msedge"), JSON.stringify(seen))
})

test("openSignInWindow launches the chosen browser through the shared Runtime", { timeout: 15000 }, async () => {
  const dir = temp()
  try {
    const edge = join(dir, "msedge")
    writeFileSync(edge, "#!/bin/sh"); chmodSync(edge, 0o755)
    const calls = []
    const { openSignInWindow } = await import("../lib/browser.mjs")
    const window = await Promise.race([
      openSignInWindow({
        profile: join(dir, "profile"), url: "about:blank", chosenBrowser: edge,
        runtimeOptions: { spawnProcess: recordingSpawn(calls) },
      }),
      new Promise((resolve) => setTimeout(() => resolve(null), 350)),
    ])
    await window?.close().catch(() => {})
    assert.equal(calls.length, 1)
    assert.equal(calls[0].executable, edge)
    assert.ok(calls[0].args.includes("--edge-skip-compat-layer-relaunch"), JSON.stringify(calls[0].args))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("browserReadOptions carries the stored browser into credit reads", () => {
  assert.deepEqual(browserReadOptions({ profile: "/p", profileDirectory: "Profile 1", chosenBrowser: "/opt/edge/msedge" }), {
    profile: "/p", profileDirectory: "Profile 1", headless: true, chosenBrowser: "/opt/edge/msedge",
  })
  assert.equal(browserReadOptions({ profile: "/p" }).chosenBrowser, undefined)
})

test("withPage launches the chosen browser through the shared Runtime spawn", { timeout: 15000 }, async () => {
  const dir = temp()
  try {
    const edge = join(dir, "msedge")
    writeFileSync(edge, "#!/bin/sh"); chmodSync(edge, 0o755)
    const calls = []
    // withPage -> launchChrome -> shared Runtime openBrowser -> spawn. The
    // recording spawn is the narrowest boundary that proves the executable.
    await Promise.race([
      withPage({
        profile: join(dir, "profile"), chosenBrowser: edge, runtimeOptions: { spawnProcess: recordingSpawn(calls) },
      }, async () => "ok").catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 350)),
    ])
    assert.equal(calls.length, 1)
    assert.equal(calls[0].executable, edge)
    assert.ok(calls[0].args.includes("--remote-debugging-pipe"))
    assert.ok(calls[0].args.includes("--edge-skip-compat-layer-relaunch"), JSON.stringify(calls[0].args))
  } finally {
    await closeKeptBrowsers()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Edge gets the shared compatibility argument at the Runtime spawn", { timeout: 15000 }, async () => {
  const dir = temp()
  try {
    const edge = join(dir, "msedge")
    writeFileSync(edge, "")
    const calls = []
    try {
      await runtimeOpen({ browser: edge, profile: join(dir, "profile"), transport: "pipe", spawnProcess: recordingSpawn(calls) })
    } catch {}
    assert.equal(calls.length, 1)
    assert.ok(calls[0].args.includes("--edge-skip-compat-layer-relaunch"), JSON.stringify(calls[0].args))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("chromeExecutable validates an explicit path", async () => {
  const dir = temp()
  try {
    const edge = join(dir, "msedge")
    writeFileSync(edge, "#!/bin/sh"); chmodSync(edge, 0o755)
    assert.equal(await chromeExecutable(edge), edge)
    await assert.rejects(() => chromeExecutable(join(dir, "missing")), /does not exist or is not executable/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
