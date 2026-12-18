import "./network.mjs"
import assert from "node:assert/strict"
import test from "./serial.mjs"
import { EventEmitter } from "node:events"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin, { browserPromptCandidates, settings } from "../index.mjs"
import { browserReadOptions } from "../lib/credits.mjs"
import {
  chromeExecutable, closeKeptBrowsers, openBrowser, openSignInWindow, profileLock, withPage,
} from "../lib/browser.mjs"
import { openBrowser as runtimeOpen } from "../lib/browser-runtime.mjs"
import { startLogin } from "../lib/credentials.mjs"

process.env.VERTEX_CHROME_IDLE = "0"

const temp = () => mkdtempSync(join(tmpdir(), "gcp-ai-select-"))

// A deterministic simulated Chromium for the shared Runtime. Its stdio carry
// the CDP pipe (`pipe` transport); it answers the requests the Runtime makes
// and emits `exit` when Browser.close arrives or kill() is called. Tests can
// therefore await the real open/close calls; nothing is timer-raced.
function createCdpMock() {
  const calls = []
  const children = []
  const spawn = (executable, args, options) => {
    const stream = () => Object.assign(new EventEmitter(), { write() {}, destroy() {}, setEncoding() {} })
    const toChild = stream(), fromChild = stream()
    const child = Object.assign(new EventEmitter(), {
      // A string pid can never be killed by pid at the OS level: on POSIX a
      // pipe close goes through CDP Browser.close, on Windows a `none`
      // close path asks taskkill and fails harmlessly on this fake id.
      pid: "mock-child",
      exitCode: null,
      signalCode: null,
      stdio: [null, null, stream(), toChild, fromChild],
      kill: () => {
        if (child.exitCode !== null || child.signalCode !== null) return true
        child.exitCode = 0
        queueMicrotask(() => child.emit("exit", 0, null))
        return true
      },
    })
    toChild.write = (raw) => {
      const text = String(raw).replace(/\0+$/, "")
      if (!text) return
      const message = JSON.parse(text)
      const reply = (result) => fromChild.emit("data", JSON.stringify({ id: message.id, result }) + "\0")
      switch (message.method) {
        case "Browser.getVersion": return reply({})
        case "Target.createTarget": return reply({ targetId: "target-1" })
        case "Target.attachToTarget": return reply({ sessionId: "session-1" })
        case "Target.getTargets": return reply({ targetInfos: [{ targetId: "target-1", type: "page", url: "about:blank" }] })
        case "Page.getFrameTree": return reply({ frameTree: { frame: { url: "about:blank" } } })
        case "Browser.close":
          reply({})
          return child.kill()
        default: return reply({})
      }
    }
    calls.push({ executable, args, options })
    children.push(child)
    queueMicrotask(() => child.emit("spawn"))
    return child
  }
  return { spawn, calls, children }
}

// Keep the GCP profile lock out of the real cache directory and hand tests the
// lock path so they can prove it is released.
async function withCacheRoot(dir, fn) {
  const previous = process.env.XDG_CACHE_HOME
  process.env.XDG_CACHE_HOME = join(dir, "cache")
  try { return await fn() } finally {
    if (previous === undefined) delete process.env.XDG_CACHE_HOME
    else process.env.XDG_CACHE_HOME = previous
  }
}

const allExited = (mock) => mock.children.every(child => child.exitCode !== null || child.signalCode !== null)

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

test("a missing or non-executable VERTEX_CHROME_PATH creates no phantom option", async () => {
  const dir = temp()
  try {
    const edge = join(dir, "edge", "msedge")
    const chrome = join(dir, "chrome", "chrome")
    const noexec = join(dir, "noexec", "chrome")
    const asDir = join(dir, "asdir", "chrome")
    for (const d of ["edge", "chrome", "noexec", "asdir"]) mkdirSync(join(dir, d), { recursive: true })
    writeFileSync(edge, "#!/bin/sh"); chmodSync(edge, 0o755)
    writeFileSync(chrome, "#!/bin/sh"); chmodSync(chrome, 0o755)
    writeFileSync(noexec, ""); chmodSync(noexec, 0o644)
    mkdirSync(asDir) // a directory can never be an executable file
    const missing = join(dir, "missing", "chrome")
    const previous = process.env.VERTEX_CHROME_PATH
    try {
      // Missing paths and directories are rejected on every platform; a 0o644
      // file is rejected on POSIX (X_OK) and accepted on Windows (F_OK is the
      // whole test there).
      const bogus = [missing, asDir, ...(process.platform === "win32" ? [] : [noexec])]
      for (const choice of bogus) {
        process.env.VERTEX_CHROME_PATH = choice
        const hooks = await plugin({}, {
          browserCandidates: () => browserPromptCandidates({
            exists: (p) => [edge, chrome, noexec].includes(p), paths: [edge, chrome],
          }),
        })
        const select = hooks.auth.methods[0].prompts.find((p) => p.type === "select")
        assert.ok(select, "the two real browsers still produce the prompt")
        assert.equal(select.options.length, 2, JSON.stringify(select.options))
        assert.ok(select.options.every((o) => o.value !== choice), `no phantom option for ${choice}`)
        assert.ok(select.options.some((o) => o.value === edge))
        assert.ok(select.options.some((o) => o.value === chrome))
      }
    } finally {
      if (previous === undefined) delete process.env.VERTEX_CHROME_PATH
      else process.env.VERTEX_CHROME_PATH = previous
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("a VERTEX_CHROME_PATH symlink to a discovered browser deduplicates by realpath", async () => {
  const dir = temp()
  try {
    const chrome = join(dir, "chrome")
    const link = join(dir, "google-chrome")
    writeFileSync(chrome, "#!/bin/sh"); chmodSync(chrome, 0o755)
    symlinkSync(chrome, link)
    const previous = process.env.VERTEX_CHROME_PATH
    process.env.VERTEX_CHROME_PATH = link
    try {
      const discovered = browserPromptCandidates({ exists: (p) => p === chrome || p === link, paths: [chrome] })
      assert.equal(discovered.length, 2, "both spellings enter the candidate list")
      const hooks = await plugin({}, {
        browserCandidates: () => discovered,
      })
      // Only one real browser after realpath dedup -> no select prompt.
      assert.equal(hooks.auth.methods[0].prompts.some((p) => p.type === "select"), false)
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
    const asDirectory = join(dir, "chrome-dir")
    mkdirSync(asDirectory)
    // On POSIX a 0o644 file is not executable (X_OK fails) and is excluded; on
    // Windows isExecutableFile is F_OK, so an existing file is a valid browser.
    for (const [list, expectSelect] of [
      [[], false], [[join(dir, "missing")], false], [[notExecutable], false], [[chrome], false],
      [[notExecutable, notExecutable2], process.platform === "win32"],
      [[chrome, asDirectory], false],
    ]) {
      const hooks = await plugin({}, { browserCandidates: () => list })
      assert.equal(hooks.auth.methods[0].prompts.some((p) => p.type === "select"), expectSelect, JSON.stringify(list))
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

test("an external CDP endpoint hides the local browser select", async () => {
  const a = temp(), b = temp()
  const previous = process.env.GCP_AI_BROWSER_CDP
  try {
    const chrome = join(a, "chrome"), edge = join(b, "msedge")
    writeFileSync(chrome, ""); writeFileSync(edge, "")
    chmodSync(chrome, 0o755); chmodSync(edge, 0o755)
    const candidates = () => [chrome, edge]
    // Two local browsers normally produce the select box.
    delete process.env.GCP_AI_BROWSER_CDP
    const local = await plugin({}, { browserCandidates: candidates })
    assert.ok(local.auth.methods[0].prompts.some((p) => p.type === "select" && p.key === "browser"),
      "the prompt shows when no external endpoint is set")
    // With GCP_AI_BROWSER_CDP configured, authorize() drives the external browser
    // and discards any local pick (chosen && !cdpURL), so the select box must not
    // appear — offering it would present a choice that does nothing.
    process.env.GCP_AI_BROWSER_CDP = "http://127.0.0.1:9222"
    const external = await plugin({}, { browserCandidates: candidates })
    assert.equal(external.auth.methods[0].prompts, undefined)
    // Whitespace-only trims to empty, which cdpEndpoint() reads as "no endpoint",
    // so the prompt must come back — the gate and cdpEndpoint() agree.
    process.env.GCP_AI_BROWSER_CDP = "   "
    const blank = await plugin({}, { browserCandidates: candidates })
    assert.ok(blank.auth.methods[0].prompts.some((p) => p.type === "select"),
      "a blank endpoint is no endpoint; the prompt returns")
    // A non-loopback endpoint that fails cdpEndpoint() validation still hides the
    // prompt: the getter gates on presence, and authorize() owns the error.
    process.env.GCP_AI_BROWSER_CDP = "ftp://127.0.0.1:21"
    const bad = await plugin({}, { browserCandidates: candidates })
    assert.equal(bad.auth.methods[0].prompts, undefined)
  } finally {
    if (previous === undefined) delete process.env.GCP_AI_BROWSER_CDP
    else process.env.GCP_AI_BROWSER_CDP = previous
    rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true })
  }
})

test("a configured external CDP still lets authorize ignore the local pick", async () => {
  const seen = []
  const previous = process.env.GCP_AI_BROWSER_CDP
  try {
    process.env.GCP_AI_BROWSER_CDP = "http://127.0.0.1:9222"
    const hooks = await plugin({}, {
      browserExecutable: async (choice) => { throw new Error(`must not resolve ${choice}`) },
      startLogin: async (options, _unused, executable) => {
        seen.push({ cdpURL: options.cdpURL, executable })
        return { result: Promise.resolve({ project: "p", authMode: "gcloud", accountId: "me@example.com" }), close: async () => {} }
      },
    })
    // Even if a browser value is handed in, the external path must not resolve a
    // local executable; cdpURL carries the endpoint instead.
    const flow = await hooks.auth.methods[0].authorize({ browser: "/opt/edge/msedge" })
    assert.deepEqual(seen[0].executable, undefined)
    assert.ok(seen[0].cdpURL, "the external endpoint reaches startLogin")
    assert.equal((await flow.callback()).chosenBrowser, undefined, "no local browser is stored in external mode")
  } finally {
    if (previous === undefined) delete process.env.GCP_AI_BROWSER_CDP
    else process.env.GCP_AI_BROWSER_CDP = previous
  }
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

test("an explicit choice wins over VERTEX_CHROME_PATH and auto-discovery", async () => {
  const dir = temp()
  try {
    const envPath = join(dir, "google-chrome")
    const chosen = join(dir, "brave")
    writeFileSync(envPath, "#!/bin/sh"); chmodSync(envPath, 0o755)
    writeFileSync(chosen, "#!/bin/sh"); chmodSync(chosen, 0o755)
    const previous = process.env.VERTEX_CHROME_PATH
    process.env.VERTEX_CHROME_PATH = envPath
    try {
      assert.equal(await chromeExecutable(chosen), chosen)
      const seen = []
      const hooks = await plugin({}, { startLogin: fakeLogin(seen) })
      await hooks.auth.methods[0].authorize({ browser: chosen })
      assert.deepEqual(seen, [chosen])
    } finally {
      if (previous === undefined) delete process.env.VERTEX_CHROME_PATH
      else process.env.VERTEX_CHROME_PATH = previous
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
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

test("openSignInWindow launches the chosen browser through the shared Runtime", { timeout: 30000 }, async () => {
  const dir = temp()
  const mock = createCdpMock()
  try {
    await withCacheRoot(dir, async () => {
      const edge = join(dir, "msedge")
      writeFileSync(edge, "#!/bin/sh"); chmodSync(edge, 0o755)
      const profile = join(dir, "profile")
      const window = await openSignInWindow({
        profile, url: "about:blank", chosenBrowser: edge,
        runtimeOptions: { spawnProcess: mock.spawn, lockRoot: join(dir, "locks") },
      })
      // Startup completed (spawn happened). Close the window explicitly and
      // wait for its ended promise too, so no pending lifecycle remains.
      await window.close()
      await window.ended
      assert.equal(mock.calls.length, 1)
      assert.equal(mock.calls[0].executable, edge)
      assert.ok(mock.calls[0].args.includes("--edge-skip-compat-layer-relaunch"), JSON.stringify(mock.calls[0].args))
      assert.ok(allExited(mock), "the simulated sign-in process exited")
      assert.equal(existsSync(`${profileLock(profile)}.lock`), false, "the profile lock was released")
    })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("browserReadOptions carries the stored browser into credit reads", () => {
  assert.deepEqual(browserReadOptions({ profile: "/p", profileDirectory: "Profile 1", chosenBrowser: "/opt/edge/msedge" }), {
    profile: "/p", profileDirectory: "Profile 1", headless: true, chosenBrowser: "/opt/edge/msedge",
  })
  assert.equal(browserReadOptions({ profile: "/p" }).chosenBrowser, undefined)
})

test("withPage launches the chosen browser through the shared Runtime spawn", { timeout: 30000 }, async () => {
  const dir = temp()
  const mock = createCdpMock()
  try {
    await withCacheRoot(dir, async () => {
      const edge = join(dir, "msedge")
      writeFileSync(edge, "#!/bin/sh"); chmodSync(edge, 0o755)
      const profile = join(dir, "profile")
      // withPage -> launchChrome -> shared Runtime openBrowser -> spawn.
      const result = await withPage({
        profile, chosenBrowser: edge,
        runtimeOptions: { spawnProcess: mock.spawn, lockRoot: join(dir, "locks") },
      }, async (page) => {
        assert.equal(typeof page.close, "function")
        return "ok"
      })
      assert.equal(result, "ok")
      assert.equal(mock.calls.length, 1)
      assert.equal(mock.calls[0].executable, edge)
      assert.ok(mock.calls[0].args.includes("--remote-debugging-pipe"))
      assert.ok(mock.calls[0].args.includes("--edge-skip-compat-layer-relaunch"), JSON.stringify(mock.calls[0].args))
      assert.equal(existsSync(`${profileLock(profile)}.lock`), true, "the kept browser holds the profile lock")
      await closeKeptBrowsers()
      assert.ok(allExited(mock), "the kept browser process exited")
      assert.equal(existsSync(`${profileLock(profile)}.lock`), false, "the profile lock was released")
      assert.equal(readdirSync(join(dir, "locks")).length, 0, "no runtime lock directories remain")
    })
  } finally {
    await closeKeptBrowsers().catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Edge gets the shared compatibility argument at the Runtime spawn", { timeout: 30000 }, async () => {
  const dir = temp()
  const mock = createCdpMock()
  try {
    const edge = join(dir, "msedge")
    writeFileSync(edge, "#!/bin/sh"); chmodSync(edge, 0o755)
    const handle = await runtimeOpen({
      browser: edge, profile: join(dir, "profile"), transport: "pipe",
      spawnProcess: mock.spawn, lockRoot: join(dir, "locks"),
    })
    assert.equal(mock.calls.length, 1)
    assert.equal(mock.calls[0].executable, edge)
    assert.ok(mock.calls[0].args.includes("--edge-skip-compat-layer-relaunch"), JSON.stringify(mock.calls[0].args))
    await handle.close()
    assert.ok(allExited(mock), "the simulated process exited")
    assert.equal(readdirSync(join(dir, "locks")).length, 0, "no runtime lock directories remain")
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
