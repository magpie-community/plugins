// plugins#1766: after about an hour on macOS every agy-cli account failed
// with tools_not_loaded until magpie restarted. The bridge made its `nc`
// shim dir and its control server once for the host's life: with the dir
// gone ($TMPDIR cleaned) agy ran whatever `nc` came next in PATH, and a
// closed control server was handed to every later agy. Both are checked
// before each agy and request now and made again, in the same place where
// that is safe, so the next turn works without a restart.
//
// bun test ./bridge-heal.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { READ_TOOL, baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const LINUX = { platform: "linux" }

// As agy does: it runs `nc` from PATH, and only the bridge's own shim, there
// and executable, reaches the MCP server. Anything else lists nothing.
function shimFirst(env) {
  const file = path.join(String(env.PATH).split(path.delimiter)[0], "nc")
  try {
    if (!fs.statSync(file).isFile() || !fs.statSync(file).size) return false
    fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function withKit(options, fn) {
  const kit = await createBridgeKit({
    ...LINUX, listTools: shimFirst, ...options,
    env: { AGY_BRIDGE_TOOL_LIST_WAIT_MS: "200", ...(options.env || {}) },
  })
  kit.defaultPrompt = async (agent) => {
    await agent.text("ok")
    return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
  }
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

const shimDirOf = (spawn) => String(spawn.env.PATH).split(path.delimiter)[0]
const portOf = (spawn) => Number(spawn.env.AGY_BRIDGE_CONTROL_PORT)
const conversation = (name, extra = {}) => baseBody({ tools: [READ_TOOL], system: name, messages: [{ role: "user", content: name }], ...extra })
const followUp = (name) => baseBody({
  tools: [READ_TOOL], system: name,
  messages: [{ role: "user", content: name }, { role: "assistant", content: "ok" }, { role: "user", content: "again" }],
})

async function ok(kit, body) {
  const parsed = await readSse(await kit.request(body))
  assert.equal(parsed.error, null, JSON.stringify(parsed.error))
  assert.equal(parsed.stopReason, "end_turn")
  return parsed
}

test("the shim dir taken between two turns is made again where it was, and the next turn lists the tools", async () => {
  await withKit({}, async (kit) => {
    await ok(kit, conversation("one"))
    const dir = shimDirOf(kit.acpSpawns[0])
    assert.ok(shimFirst(kit.acpSpawns[0].env), "the first agy never had the shim")
    // what a temp cleaner does
    fs.rmSync(dir, { recursive: true, force: true })

    await ok(kit, conversation("two"))
    assert.equal(kit.acpSpawns.length, 2)
    assert.equal(shimDirOf(kit.acpSpawns[1]), dir, "the shim moved, leaving the agy already started on the old dir")
    assert.ok(shimFirst(kit.acpSpawns[1].env))
    // a POSIX mode is no window's: NTFS reports 0o666 for a folder the bridge
    // made 0o700 (plugins#2404, the class of #1584)
    if (process.platform !== "win32") assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
    assert.ok(kit.listings.some((listing) => listing.spawn === 1 && listing.tools.includes("Read")),
      `the second agy never listed Read: ${JSON.stringify(kit.listings)}`)
  })
})

test("a shim left without its execute bit is written again", { skip: process.platform === "win32" }, async () => {
  await withKit({}, async (kit) => {
    await ok(kit, conversation("one"))
    const file = path.join(shimDirOf(kit.acpSpawns[0]), "nc")
    fs.chmodSync(file, 0o600)
    await ok(kit, conversation("two"))
    assert.ok(shimFirst(kit.acpSpawns[1].env))
  })
})

test("a shim dir someone else holds now is left for a new one, and an agy on the old one is not reused", async () => {
  await withKit({}, async (kit) => {
    await ok(kit, conversation("one"))
    const dir = shimDirOf(kit.acpSpawns[0])
    // the freed name taken by a dir anyone can write (Linux's shared /tmp)
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir)
    fs.chmodSync(dir, 0o777)
    await ok(kit, followUp("one"))
    assert.equal(kit.acpSpawns.length, 2, "the follow-up stayed on the agy whose `nc` reaches nothing")
    const moved = shimDirOf(kit.acpSpawns[1])
    assert.notEqual(moved, dir)
    assert.ok(shimFirst(kit.acpSpawns[1].env))
    assert.equal(fs.existsSync(path.join(dir, "nc")), false, "a shim was written into a dir others can write")
  })
})

test("a control server that closed between two turns is made again on its port, and the live agy reaches it", async () => {
  await withKit({}, async (kit) => {
    await ok(kit, conversation("one"))
    const port = portOf(kit.acpSpawns[0])
    kit.controlServer().close()
    await new Promise((resolve) => setImmediate(resolve))

    // the live agy of "one" calls the bridge again on its own port
    kit.prompts[1] = async (agent) => {
      const reply = await agent.listTools()
      assert.ok((reply?.result?.tools || []).some((tool) => tool.name === "Read"), `no tools: ${JSON.stringify(reply)}`)
      await agent.text("ok")
      return { stopReason: "end_turn" }
    }
    await ok(kit, followUp("one"))
    assert.equal(kit.acpSpawns.length, 1)
    assert.equal(kit.controlServer()?.port, port)

    await ok(kit, conversation("two"))
    assert.equal(portOf(kit.acpSpawns[1]), port)
    assert.ok(kit.listings.some((listing) => listing.spawn === 1 && listing.tools.includes("Read")))
  })
})

test("a control server whose port was taken meanwhile listens on another, and the agy on the old port is replaced", async () => {
  await withKit({}, async (kit) => {
    await ok(kit, conversation("one"))
    const port = portOf(kit.acpSpawns[0])
    kit.controlServer().close()
    kit.busyPorts.add(port)
    await new Promise((resolve) => setImmediate(resolve))

    await ok(kit, followUp("one"))
    assert.equal(kit.acpSpawns.length, 2, "the follow-up stayed on an agy whose port reaches nothing")
    assert.notEqual(portOf(kit.acpSpawns[1]), port)
    assert.equal(portOf(kit.acpSpawns[1]), kit.controlServer().port)
    assert.ok(kit.listings.some((listing) => listing.spawn === 1 && listing.tools.includes("Read")))
  })
})

// the bridge's own log lines, "[agy-bridge] {json}" on stderr
function captureStderr() {
  const lines = []
  const original = process.stderr.write
  process.stderr.write = function write(chunk, ...rest) {
    const text = String(chunk)
    if (text.startsWith("[agy-bridge] ")) {
      try { lines.push(JSON.parse(text.slice("[agy-bridge] ".length))) } catch {}
      return true
    }
    return original.call(this, chunk, ...rest)
  }
  return { lines, restore: () => { process.stderr.write = original } }
}

test("tools_not_loaded from a shim gone as agy started says why, makes the shim again, and the session opens in a new agy", async () => {
  let taken = false
  const listTools = (env) => {
    if (!taken) {
      taken = true
      fs.rmSync(shimDirOf({ env }), { recursive: true, force: true })
      kit.acpSpawns.at(-1).child.stderr.emit("data", "mcp: ide-tools: exited before answering\n")
    }
    return shimFirst(env)
  }
  let kit
  const log = captureStderr()
  try {
    await withKit({ listTools }, async (made) => {
      kit = made
      // the request itself is answered, by an agy the made-again shim reaches
      await ok(kit, conversation("one"))
      assert.equal(kit.acpSpawns.length, 2)
      assert.ok(kit.listings.some((listing) => listing.spawn === 1 && listing.tools.includes("Read")))
      const unloaded = log.lines.filter((line) => line.action === "tools_not_loaded")
      assert.equal(unloaded.length, 1, JSON.stringify(log.lines))
      assert.equal(unloaded[0].shim, "missing")
      assert.equal(unloaded[0].healed, true)
    })
  } finally {
    log.restore()
  }
})

test("tools_not_loaded with the shim and the control server fine says so", async () => {
  await withKit({ listTools: false }, async (kit) => {
    const response = await kit.request(conversation("one"))
    const text = await response.text()
    assert.equal(response.status, 502, text)
    const message = JSON.parse(text).error.message
    assert.match(message, /nc shim: ok; its runtime: ok; MCP server: ok; control port \d+: listening; agy stderr: \(empty\)/)
    assert.doesNotMatch(message, /made again/)
  })
})
